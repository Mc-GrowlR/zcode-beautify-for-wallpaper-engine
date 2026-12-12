/**
 * Minimal Chrome DevTools Protocol client for the target desktop renderer.
 *
 * Production builds start without a debug port; the launcher must start the
 * app with `--remote-debugging-port=<port>` before this module can connect.
 */

import { bubbleRecipes, rewriteCustomBubbleCss, BUBBLE_SELECTOR_REAL, BUBBLE_ROW_SELECTOR_REAL } from "./bubbleRecipes.js";
import { buildPrismEngineScript, DEFAULT_PRISM } from "./prism.js";
import { buildWallpaperRenderEngine } from "./wallpaperWebgl.js";
import { WALLPAPER_GL_CANVAS_ID, WALLPAPER_GL_STYLE_ID } from "./wallpaperWebgl.js";
import { TARGETS, target, type AppTarget } from "./target.js";
import { startupProbeJs } from "./startupProbe.js";
// Type-only: erased at compile time, so no runtime cycle with inject.js.
import type { BubbleLookConfig } from "./inject.js";
import type { PrismConfig } from "./prism.js";
import type { WallpaperRenderPayload, WallpaperEffectsPayload } from "./wallpaperRender.js";

export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export class CdpError extends Error {}

export async function listTargets(port: number, host = "127.0.0.1"): Promise<CdpTarget[]> {
  let res: Response;
  try {
    res = await fetch(`http://${host}:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
  } catch {
    const app = target();
    throw new CdpError(
      `Cannot reach CDP at ${host}:${port} — is ${app.appName} running with --remote-debugging-port=${port}?`
    );
  }
  if (!res.ok) throw new CdpError(`CDP /json/list returned HTTP ${res.status}`);
  return (await res.json()) as CdpTarget[];
}

/** The main chat window renderer; excludes helper pages and overlay panels. */
export function pickRendererTargets(targets: CdpTarget[], app: AppTarget = target()): CdpTarget[] {
  const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  const main = pages.filter(
    (t) =>
      app.rendererUrlIncludes.some((frag) => t.url.includes(frag)) ||
      app.rendererTitles.includes(t.title)
  );
  if (main.length > 0) return main;
  // Fallback for dev builds / renamed bundles: any page that is not another
  // known client's renderer. Without this, a WorkBuddy target could grab the
  // ZCode window (both URLs contain "renderer/index.html") and repaint it
  // with the wrong token family.
  const others = Object.values(TARGETS).filter((t) => t.id !== app.id);
  const isForeign = (url: string) =>
    others.some((o) => o.rendererUrlIncludes.some((frag) => url.includes(frag)));
  return pages.filter((t) => !t.url.includes("devtools://") && !isForeign(t.url));
}

/**
 * The app's update-status window (download/install progress dialog): the same
 * renderer page with `windowKind=update-status` in the query. Beautifying it
 * is opt-in (config.showOnUpdater) — by default the plugin leaves it stock.
 */
export function isUpdaterTarget(t: { url?: string }): boolean {
  const markers = ((): string[] => {
    try {
      return target().updaterUrlIncludes;
    } catch {
      return ["windowKind=update-status"];
    }
  })();
  return typeof t.url === "string" && markers.some((m) => m && t.url!.includes(m));
}

export class CdpConnection {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private eventHandlers = new Map<string, Set<(params: any) => void>>();
  readonly targetUrl: string;

  private constructor(wsUrl: string) {
    this.targetUrl = wsUrl;
    this.ws = new WebSocket(wsUrl);
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new CdpError(`${msg.error.message} (code ${msg.error.code})`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        this.eventHandlers.get(msg.method)?.forEach((h) => h(msg.params));
      }
    });
    this.ws.addEventListener("close", () => {
      for (const p of this.pending.values()) p.reject(new CdpError("CDP connection closed"));
      this.pending.clear();
    });
  }

  static connect(wsUrl: string): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      const conn = new CdpConnection(wsUrl);
      const timer = setTimeout(() => reject(new CdpError("CDP websocket connect timeout")), 5000);
      conn.ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(conn);
      });
      conn.ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new CdpError(`CDP websocket error for ${wsUrl}`));
      });
    });
  }

  get isOpen(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(event: string, handler: (params: any) => void): void {
    let set = this.eventHandlers.get(event);
    if (!set) this.eventHandlers.set(event, (set = new Set()));
    set.add(handler);
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

export interface InjectionPayload {
  /** CSS text covering :root/.dark variable overrides + wallpaper layer styling. */
  css: string;
  /** Optional data-URI wallpaper image; empty to skip the wallpaper layer. */
  wallpaperDataUri?: string;
  /**
   * Optional scene-wallpaper loop video URL (http://127.0.0.1 from serve).
   * Rendered as a <video> inside the wallpaper layer container: file:/// URLs
   * are unreliable in the renderer, and a 1080p data URI would blow the
   * localStorage quota, so scene videos skip persistence entirely.
   */
  videoSrc?: string;
  /** Cached poster for the current loop; last-resort picture on source failure. */
  posterSrc?: string;
  /** Unique-ish id so re-injection is idempotent. */
  marker?: string;
  /** "contain" additionally drives a blurred backdrop layer behind the image. */
  fit?: "cover" | "contain";
  /** Switching effect played by the transition overlay (default "fade"). */
  transition?: string;
  /** Slow pan/zoom breathing on a static image wallpaper (Ken Burns). */
  kenBurns?: boolean;
  /** Video wallpaper audio 0-100 (0/absent = muted). */
  videoVolume?: number;
  /** Zone-refined chat-area masks + column width (聊天界面); absent = stock. */
  chatLook?: { chatDim: number; maskTop: number; maskBottom: number; frost: number; widthCapRem: number; widthInsetRem: number; perfSmooth: number; hideElapsedDecimal: number; dragResize: number; sessionHover: number; sessionHoverSide: number; sessionHoverMax: number; titleCites: number };
  /** User message bubble look (聊天气泡); absent/preset default = stock. */
  bubbleLook?: BubbleLookConfig;
  /** Prism 主题 options; `enabled: false`/absent keeps the original look. */
  prism?: PrismConfig;
  /**
   * Session-list running indicator look (运行中图标); `image` is the already
   * resolved paint URL. absent/mode "default" = stock spinner.
   */
  spinnerLook?: { mode: "default" | "image"; image: string; spin: boolean; size: number };
  chatLoadLook?: { mode: "default" | "classic" | "image"; image: string; spin: boolean; size: number };
  /** Sidebar session-list paging (会话列表分页); initial 0 = stock behaviour. */
  listPaging?: { initial: number; step: number; collapse: number; showTotal: number; collapseAll: number };
  /** Defer mounting until the app's startup screen finished (default true). */
  startupClean?: boolean;
  /** False when the client has no chat-area extras wired (non-ZCode targets). */
  chatUi?: boolean;
  /** Startup-screen probe flavour; defaults to zcode's body-class check. */
  startupProbe?: "zcode-body-class" | "workbuddy-skeleton";
  /**
   * 会话概览悬停卡 data source: serve's /api/session-preview URL incl. the
   * per-start token. Empty/absent = feature off (no listeners mounted).
   */
  previewApi?: string;
  /**
   * 标题 goal 标记 data source: serve's /api/goal-sessions URL incl. the
   * per-start token. Empty/absent = no goal chips in the sidebar titles.
   */
  goalApi?: string;
  /**
   * Optional WebGL2 renderer for blurred dynamic wallpapers (手动试验/自动).
   * `allow` is resolved by buildPayload from the engine setting plus the
   * payload's own video/blur/fit state; the engine re-checks platform gates
   * and always falls back to the native <video>.
   */
  wallpaperRender?: WallpaperRenderPayload;
  /**
   * 互动粒子 payload: `allow` resolved serve-side; URLs are tokenized. The
   * engine only creates a Worker/WASM when allow && enabled.
   */
  wallpaperEffects?: WallpaperEffectsPayload;
}

/**
 * Injects CSS + a persistence script into one renderer target. The script is
 * registered via Page.addScriptToEvaluateOnNewDocument so it survives reloads
 * for as long as this CDP session lives.
 */
export async function injectIntoTarget(
  target: CdpTarget,
  payload: InjectionPayload
): Promise<void> {
  const conn = await CdpConnection.connect(target.webSocketDebuggerUrl!);
  try {
    await conn.send("Page.enable");
    await conn.send("Runtime.enable");
    const bootstrap = buildBootstrapScript(payload);
    await conn.send("Page.addScriptToEvaluateOnNewDocument", { source: bootstrap });
    // Runtime.evaluate does NOT reject when the script throws — surface it or
    // a broken bootstrap (e.g. a fast path hitting a late-initialized var)
    // fails silently while applyToZCode reports success.
    const evalResult = await conn.send("Runtime.evaluate", {
      expression: bootstrap,
      returnByValue: true,
    });
    if (evalResult?.exceptionDetails) {
      throw new Error(
        `bootstrap threw in "${target.title}": ${JSON.stringify(evalResult.exceptionDetails).slice(0, 400)}`
      );
    }
  } finally {
    conn.close();
  }
}

export function buildBootstrapScript(payload: InjectionPayload): string {
  const marker = payload.marker ?? "zcode-beautify";
  const videoSrc = payload.videoSrc ?? "";
  return `(function(){
  var MARKER = ${JSON.stringify(marker)};
  var ZB_NAV_T0 = (window.performance && performance.now) ? performance.now() : Date.now();
  // Disable teardown marker: old Page.addScriptToEvaluateOnNewDocument
  // registrations replay on every reload, so a disabled plugin would otherwise
  // repaint the wallpaper/theme from a previous generation's baked payload.
  // A live serve clears the marker before injecting again.
  try { if (localStorage.getItem(MARKER + ':disabled') === '1') return; } catch (e) {}
  var STARTUP_CLEAN = ${JSON.stringify(payload.startupClean !== false)};
  var CHAT_UI = ${JSON.stringify(payload.chatUi !== false)};
  var PROBE = ${JSON.stringify(payload.startupProbe ?? "zcode-body-class")};
  // The startup screen phase covers the window with loading art — a wallpaper
  // layer and the panel FAB on top of it look broken. With startupClean the
  // whole bootstrap (and the panel) waits for the app shell; without it
  // everything mounts at once. The probe handles both ZCode 3.18 (body class)
  // and 4.0 (class-less body + #loading overlay) — see startupProbe.ts.
${startupProbeJs(payload.startupProbe ?? "zcode-body-class")}
  // A startup screen that never clears must not suppress the look forever:
  // after this cap the bootstrap mounts anyway (better late than never).
  var MAX_STARTUP_WAIT_MS = 15000;
  var runBootstrapBody = function() {
  if (!window.__zcodeBeautify) window.__zcodeBeautify = {};
  // Prism follow-model fallback: capture the HOST accent BEFORE this
  // generation's stylesheet is applied (reading it later would return our own
  // override). Cached for the page lifetime so re-injections keep the original
  // host/Monet accent instead of drifting to a Prism palette value.
  if (!window.__zcodeBeautify.hostAccent) {
    try {
      window.__zcodeBeautify.hostAccent =
        (getComputedStyle(document.documentElement).getPropertyValue('--color-primary') || '').trim();
    } catch (e) {}
  }
  var VIDEO_SRC = ${JSON.stringify(videoSrc)};
  var POSTER_SRC = ${JSON.stringify(payload.posterSrc ?? "")};
  var WP_IMG = ${JSON.stringify(payload.wallpaperDataUri ?? "")};
  var VOL = Math.max(0, Math.min(100, Math.round(${JSON.stringify(payload.videoVolume ?? 0)})));
  var CHAT = ${JSON.stringify(JSON.stringify(payload.chatLook ?? { chatDim: 0, maskTop: 0, maskBottom: 0, frost: 0, widthCapRem: 0, widthInsetRem: 0, perfSmooth: 0, hideElapsedDecimal: 0, dragResize: 0, composerFade: 0, sessionHover: 0, sessionHoverSide: 1, sessionHoverMax: 10, titleCites: 1 }))};
  // Width changes can take the chat-only fast path, so its handlers need
  // their selectors and drag constants before any early return.
  var CHAT_LOOK_VER = '5';
  var chatChanged = window.__zcodeBeautify.chatKey !== CHAT
    || window.__zcodeBeautify.chatStamp !== CHAT_LOOK_VER;
  var V4_TIMELINE = '[data-v4-timeline-scroll]';
  var LEGACY_COLUMNS = '[class*="conversation:max-w-4xl"],[class*="conversation:max-w-6xl"]';
  // 3.x has the same data attributes, but its populated columns use the
  // responsive 4xl/6xl classes. Keep those columns on the legacy rules.
  var V4_COLUMNS = ':is([data-v4-timeline-content-column],[data-v4-composer-dock-content]):not(' + LEGACY_COLUMNS + ')';
  var V4_WIDTH_BREAKPOINT = 624;
  var GRIP_KEY = 'zcode-beautify:chat-drag-pct';
  var GRIP_MIN = 460;
  var GRIP_MARGIN = 16;
  var GRIP_STEP = 8; // pointer px per update; each step moves the width by 16px
  // 会话概览悬停卡: the serve endpoint (token included) the hover card
  // fetches its prompt list from; empty = the feature stays unmounted.
  // A serve restart rotates the token while css/chat stay identical — the
  // identity checks below would then early-return this eval and leave EARLIER
  // generations' hover listeners bound. The slot below is refreshed by every
  // eval (this line runs before any fast path), so those listeners keep
  // reading the FRESHEST endpoint; PREV_API additionally feeds the final
  // identity check so a token rotation re-runs the full apply (same
  // semantics as a wallpaper URL rotation re-running the transition).
  var PREVIEW_API = ${JSON.stringify(payload.previewApi ?? "")};
  var PREV_API = window.__zcodeBeautify.previewApi;
  window.__zcodeBeautify.previewApi = PREVIEW_API;
  // 标题 goal 标记: goal sessions get a generated title without the /goal
  // command; this endpoint (token included) maps session ids → goal status so
  // the title engine can put the chip back. Refreshed by every eval (same
  // stale-closure defense as previewApi).
  var GOAL_API = ${JSON.stringify(payload.goalApi ?? "")};
  var PREV_GOAL_API = window.__zcodeBeautify.goalApi || '';
  window.__zcodeBeautify.goalApi = GOAL_API;

  // --- optional WebGL2 wallpaper renderer (blurred dynamic wallpapers) ------
  // Installed before every fast path so an appearance-only push still updates
  // shader parameters synchronously. The engine binds the LIVE <video> (same
  // decoder, volume, loop and progress); it never creates a second one. Any
  // failure restores the native picture first and releases GL afterwards.
${buildWallpaperRenderEngine(marker)}
  var RENDER_JSON = ${JSON.stringify(JSON.stringify(payload.wallpaperRender ?? null))};
  var RENDER_CFG = null;
  try { RENDER_CFG = JSON.parse(RENDER_JSON); } catch (e) { RENDER_CFG = null; }
  var EFFECTS_JSON = ${JSON.stringify(JSON.stringify(payload.wallpaperEffects ?? null))};
  var EFFECTS_CFG = null;
  try { EFFECTS_CFG = JSON.parse(EFFECTS_JSON); } catch (e) { EFFECTS_CFG = null; }
  if (RENDER_CFG) RENDER_CFG.effects = EFFECTS_CFG;
  var zbRenderCtl = function() {
    return window.__zcodeBeautify && window.__zcodeBeautify.wallpaperRender;
  };
  // Fire-and-forget: a broken controller must never take the wallpaper down.
  var zbRenderConfigure = function() {
    var R = zbRenderCtl();
    if (!R) return;
    try { R.configure(RENDER_CFG); } catch (e) {}
  };
  var zbRenderSync = function() {
    var R = zbRenderCtl();
    if (!R) return;
    try { R.sync(); } catch (e) {}
  };
  var zbRenderSuspend = function() {
    var R = zbRenderCtl();
    if (!R) return;
    try { R.suspend(); } catch (e) {}
  };
  var zbRenderResume = function() {
    var R = zbRenderCtl();
    if (!R) return;
    try { R.resume(); } catch (e) {}
  };
  var zbRenderTeardown = function() {
    var R = zbRenderCtl();
    if (!R) return;
    try { R.destroy(); } catch (e) {}
  };
  // Switch to a DIFFERENT loop: invalidate this generation's scheduling and
  // put the native picture (old video, still playing) back before the warm-up/
  // transition. The promoted element re-binds and the engine draws again.
  var zbRenderPrepareSwitch = function() {
    var R = zbRenderCtl();
    if (!R || !R.prepareSwitch) return;
    try { R.prepareSwitch(); } catch (e) {}
  };
  // The test-only direct-pass mode (blur 0) must still upload frames, so the
  // config is pushed even when the resolved policy says "native".
  zbRenderConfigure();

  // --- wallpaper video playback lifecycle (single source of truth) ----------
  // Runs BEFORE every fast path so a new build's controller lands even when
  // the push itself is a no-op. Rules: play only while the wallpaper video
  // exists (the wallpaper is enabled) AND the renderer is actually visible.
  // Focus loss alone is NOT invisibility — a wallpaper window sitting next to
  // the editor keeps playing; only visibilitychange (minimize/hide) pauses the
  // decoder, and focus/pageshow merely re-sync the current instance.
  // PLAY_VER stamps this controller: a serve restart that ships fixed
  // lifecycle code re-installs over the previous generation's listeners;
  // identical stamps keep them instead of stacking duplicates.
  var PLAY_VER = '3';
  var zbVideoEl = function() {
    var v = document.getElementById(MARKER + '-video');
    return v && !v.dataset.zbRetired ? v : null;
  };
  var zbVisible = function() {
    return !document.hidden;
  };
  var zbStopWatchdog = function() {
    var S = window.__zcodeBeautify;
    if (!S) return;
    if (S.watchdog) { clearInterval(S.watchdog); S.watchdog = null; }
    S.lastClock = -1;
    S.stallCount = 0;
  };
  var zbStartWatchdog = function() {
    var S = window.__zcodeBeautify;
    if (!S || S.watchdog) return;
    S.watchdog = setInterval(function() {
      var T = window.__zcodeBeautify;
      if (!T) return;
      var v = zbVideoEl();
      // Hidden/minimized (or no live element): the watchdog has nothing to do
      // — stop the timer instead of waking every 2s for a decoder that is
      // deliberately parked.
      if (!v || !zbVisible()) { zbStopWatchdog(); return; }
      if (v.ended || v.paused) {
        T.stallCount = 0;
        v.play().catch(function() {});
      } else if (v.readyState >= 2 && T.lastClock === v.currentTime) {
        // Nominally playing but the media clock is frozen.
        T.stallCount++;
        if (T.stallCount >= 2) {
          var now = Date.now();
          // load() re-fetches the media and rebuilds the decoder. Retrying it
          // every 4s while the clock never moves turned one suspension into a
          // permanent decode/network tax; one attempt per 30s is enough.
          if (!T.lastLoadAt || now - T.lastLoadAt > 30000) {
            T.lastLoadAt = now;
            try { v.load(); } catch (e) {}
            v.play().catch(function() {});
          }
          T.stallCount = 0;
        }
      } else {
        T.stallCount = 0;
      }
      T.lastClock = v.currentTime;
    }, 2000);
  };
  var zbSyncPlayback = function() {
    var v = zbVideoEl();
    if (!v) { zbStopWatchdog(); zbRenderSuspend(); return; }
    if (!zbVisible()) {
      try { v.pause(); } catch (e) {}
      zbStopWatchdog();
      zbRenderSuspend();
      return;
    }
    if (v.paused || v.ended) v.play().catch(function() {});
    zbStartWatchdog();
    zbRenderResume();
  };
  var zbInstallLifecycle = function() {
    var S = window.__zcodeBeautify;
    if (!S) return;
    if (S.playVer === PLAY_VER && S.playCleanup) return;
    if (S.playCleanup) { try { S.playCleanup(); } catch (e) {} }
    // A pre-PLAY_VER generation's interval lives in the same slot with the
    // old unthrottled load() retry — kill it before arming this one.
    zbStopWatchdog();
    var onVisible = function() { zbSyncPlayback(); };
    var onPageShow = function() { zbSyncPlayback(); };
    var onFocus = function() { zbSyncPlayback(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);
    S.playVer = PLAY_VER;
    S.playCleanup = function() {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onFocus);
      zbStopWatchdog();
    };
    zbSyncPlayback();
  };
  // Pending transition timers (warm-up kick, promote watchdog). Kept in one
  // list so a switch, a teardown or a reset can retire them instead of letting
  // a stale callback promote a wallpaper that no longer exists.
  var zbLater = function(fn, ms) {
    var S = window.__zcodeBeautify;
    if (!S.transitionTimers) S.transitionTimers = [];
    var id = setTimeout(function() {
      var i = S.transitionTimers.indexOf(id);
      if (i >= 0) S.transitionTimers.splice(i, 1);
      fn();
    }, ms);
    S.transitionTimers.push(id);
    return id;
  };
  var zbClearTimers = function() {
    var S = window.__zcodeBeautify;
    if (!S || !S.transitionTimers) return;
    for (var i = 0; i < S.transitionTimers.length; i++) clearTimeout(S.transitionTimers[i]);
    S.transitionTimers = [];
  };
  zbInstallLifecycle();

  var BUBBLE = ${JSON.stringify(JSON.stringify(payload.bubbleLook ?? { preset: "default", tint: 28, radius: 12, width: 70, align: "right" }))};
  var SPIN = ${JSON.stringify(JSON.stringify(payload.spinnerLook ?? { mode: "default", image: "", spin: true, size: 16 }))};
  var LOAD = ${JSON.stringify(JSON.stringify(payload.chatLoadLook ?? { mode: "default", image: "", spin: true, size: 16 }))};
  // 会话列表分页 (sidebar list paging): {initial, step, collapse, showTotal,
  // collapseAll} — initial 0 = the stock 5/+5 paging with no collapse control;
  // showTotal 1 renders a 还有 N 条 indicator after 显示更多; collapseAll 0
  // makes 收起 step back by the step size per click instead of one shot.
  var LIST = ${JSON.stringify(JSON.stringify(payload.listPaging ?? { initial: 0, step: 0, collapse: 0, showTotal: 0, collapseAll: 0 }))};
  // Generation stamp: the BUILD version of the paging engine. Older
  // generations (their addScriptToEvaluateOnNewDocument registrations outlive
  // the serve restart that shipped fixed code) leave identical css/chat/list
  // keys — without the stamp the newer eval would early-return on the
  // identity check and the OLD machinery (buggy scan, stale closures) would
  // keep running. A plain eval-instance marker would be wrong: every
  // Runtime.evaluate creates fresh closures, so same-build pushes would
  // always full-apply and replay the wallpaper transition. Bump
  // LIST_PAGING_VER whenever the paging code below changes.
  var LIST_VER = ${JSON.stringify(LIST_PAGING_VER)};
  // Bubble recipe tables must be initialized HERE, before the fast paths run:
  // applyBubbleLook() is reachable from the volume fast path at the top of
  // this function body, and var initializers down below would still be
  // undefined at that point (undefined[preset] throws and kills the whole
  // bootstrap silently).
  var BUB = '[data-v4-user-input-bubble]';
  var BUB_ROW = '[class~="group/user-row"]';
  // 会话概览悬停卡 state — initialized HERE, above the fast paths, for the
  // same reason as BUB/RECIPES below: applyChatLook (→ zbHoverApply, which
  // binds listeners closing over these) is reachable from the volume/chat
  // fast paths at the top of this body, and a generation that takes a fast
  // path NEVER executes the var initializers further down — its listeners
  // would then read undefined forever (live hit: toggling the panel switch
  // rebound with zbHoverCache undefined; every hover threw and the card
  // stayed empty).
  var zbHoverTimer = 0;
  var zbHoverCloseTimer = 0;
  var zbHoverCur = '';
  var zbHoverPend = '';
  var zbHoverCache = {};
  var zbHoverRowEl = null;
  var zbHoverRectTop = 0;
  var zbHoverRectLeft = 0;
  // Turn-tick preview state: the hovered tick's data-turn-id (matched against
  // a prompt row's mid), and whether the card was opened FROM KEYBOARD focus
  // (in which case the matched row takes focus once the data lands).
  var zbHoverTurnMid = '';
  var zbHoverFocusOpen = false;
  // Input modality: focusin may open the turn card ONLY when the user reached
  // the tick with Tab, never when a mouse click merely focused it.
  var zbHoverKeyNav = false;
  // 标题文件引用 (title file citations) state + tables — top-of-body for the
  // same hoisting reason as the hover slots above: applyChatLook calls into
  // the title engine from the fast paths, before the helper section below
  // has run, so every table it reads must already be initialized here.
  // The grammar mirrors the message bubble's own mention parser
  // (packages/ui mentions/mentionMarkdown.ts) — a title auto-generated from
  // "[file](./path/file)" must convert into the same icon+label chip.
  // Version stamp: the BUILD version of the title-cite engine. Older
  // generations' addScriptToEvaluateOnNewDocument registrations replay after a
  // reload / serve restart and bind their own observer first; without the
  // stamp the newest eval would keep that stale closure (which, e.g., knows
  // nothing about goal markers and restores plain titles). Bump whenever the
  // title engine's behavior changes.
  var TC_VER = '5';
  var TC_SEL = '[data-task-title-copy]';
  var TC_SRC_CLS = 'zb-tc-src';
  var TC_VIEW_CLS = 'zb-tc-view';
  var TC_LINK = /\\[((?:\\\\.|[^\\\\\\]])*)\\]\\((?:<((?:\\\\.|[^>])*?)>|((?:\\\\.|[^)])*))\\)/g;
  // A first-input title is capped at 60 characters by ZCode itself, ellipsis
  // included, so a mention link can lose its ")" (or its whole destination).
  // This anchors the SAME link grammar at the end of the title.
  var TC_LINK_CUT = /\\[((?:\\\\.|[^\\\\\\]])*)\\]\\(([^)]*)$/;
  var TC_INLINE = /(^|\\s)(\\$[a-zA-Z0-9._-]+|\\/[a-zA-Z0-9._-]+|@[a-zA-Z0-9._-]+|#(?:sess|session)_[a-zA-Z0-9._-]+)(?=$|\\s)/g;
  // Extension → material-icons/<name>.svg, ported from ZCode's
  // lib/fileDisplayHelpers.ts (aliases only where the extension and the asset
  // name differ; everything else resolves by extension name).
  var TC_EXT_ICONS = ${JSON.stringify({
    backup: "document",
    bash: "console",
    cjs: "javascript",
    cts: "typescript",
    css: "css",
    doc: "word",
    docx: "word",
    js: "javascript",
    jsx: "react",
    jsonl: "json",
    mjs: "javascript",
    md: "markdown",
    m4a: "audio",
    m4v: "video",
    flac: "audio",
    mov: "video",
    mp3: "audio",
    mp4: "video",
    ogg: "audio",
    opus: "audio",
    mts: "typescript",
    jpeg: "image",
    jpg: "image",
    png: "image",
    gif: "image",
    webp: "image",
    avif: "image",
    bmp: "image",
    ico: "image",
    pdf: "pdf",
    pptx: "powerpoint",
    ppt: "powerpoint",
    py: "python",
    rs: "rust",
    sh: "console",
    zsh: "console",
    sql: "database",
    svg: "svg",
    toml: "toml",
    ts: "typescript",
    tsx: "react_ts",
    txt: "document",
    wav: "audio",
    weba: "audio",
    webm: "video",
    xlsx: "table",
    xls: "table",
    csv: "table",
    yaml: "yaml",
    yml: "yaml",
  } as Record<string, string>)};
  var TC_NAME_ICONS = ${JSON.stringify({
    ".editorconfig": "editorconfig",
    ".env": "settings",
    ".gitattributes": "git",
    ".gitignore": "git",
    ".npmrc": "npm",
    ".nvmrc": "nodejs_alt",
    ".prettierrc": "prettier",
    ".yarnrc": "yarn",
    dockerfile: "docker",
    makefile: "makefile",
    readme: "readme",
    tsconfig: "tsconfig",
  } as Record<string, string>)};
  // Non-file mention chips reuse the bubble's lucide glyphs, inlined as
  // static SVG (fixed markup — never user data).
  var TC_SVG = {
    skill: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 20.5 15 9"/><path d="M15.5 3.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/><path d="M19.5 12.5l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z"/></svg>',
    session: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    plugin: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 2v5M15 2v5"/><path d="M6 7h12v4a6 6 0 0 1-12 0z"/><path d="M12 17v5"/></svg>',
    subagent: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="7" width="16" height="12" rx="2.5"/><path d="M12 3v4M9 13h.01M15 13h.01M9.5 16.5h5"/></svg>',
    element: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3l7.2 17 2.6-7.2 7.2-2.6z"/></svg>',
    command: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 4 8 20"/></svg>',
    goal: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg>',
  };
  // rAF-coalesced work list: streaming + marquee rebuilds mutate the sidebar
  // often; a Set-like array keeps each span processed once per frame.
  var tcQueue = [];
  var tcRaf = false;
  // --zb-bubble-tint holds 0-1; the mixes scale it back to a percentage.
  // Recipes + custom CSS are baked serve-side from core/bubbleRecipes.ts so
  // this table and the panel preview share one source of truth. The custom
  // CSS arrives already sanitized and rewritten to the real selectors.
  var RECIPES = ${JSON.stringify(bubbleRecipes(BUBBLE_SELECTOR_REAL))};
  var CUSTOM_CSS = ${JSON.stringify(rewriteCustomBubbleCss(payload.bubbleLook?.customCss ?? "", BUBBLE_SELECTOR_REAL, BUBBLE_ROW_SELECTOR_REAL))};
  // Prism 主题 engine: booted BEFORE the fast paths. Motion/follow-model/
  // ripple/caret options live only in this script (not in the CSS text), so a
  // changes-only push would otherwise be swallowed by the identity guards and
  // never reach the renderer. It tears the previous generation down first.
${buildPrismEngineScript(payload.prism ?? DEFAULT_PRISM)}
  // Volume-only fast path: changing just the audio must not rebuild the
  // video (instant switch would retire + re-create the decoder). VOL must be
  // declared ABOVE this block — it used to sit below the fast path, which
  // therefore read undefined, unmuted the video and wrote NaN volume (the
  // serve-side volume re-evaluate fallback was masking exactly this).
  if (VIDEO_SRC && VOL !== (window.__zcodeBeautify.vol ?? 0)
      && window.__zcodeBeautify.cssText === ${JSON.stringify(payload.css)}
      && window.__zcodeBeautify.videoSrc === VIDEO_SRC
      && window.__zcodeBeautify.kb === ${JSON.stringify(Boolean(payload.kenBurns))}
      && window.__zcodeBeautify.listStamp === LIST_VER) {
    var liveVid = document.getElementById(MARKER + '-video');
    if (liveVid) {
      liveVid.muted = VOL === 0;
      liveVid.volume = VOL / 100;
      // Visibility-aware: a volume push must not wake a parked decoder in a
      // hidden/minimized window (the lifecycle controller owns playback).
      zbSyncPlayback();
    }
    window.__zcodeBeautify.vol = VOL;
    if (chatChanged) {
      window.__zcodeBeautify.chatKey = CHAT;
      applyChatLook();
    }
    if (window.__zcodeBeautify.bubbleKey !== BUBBLE) {
      window.__zcodeBeautify.bubbleKey = BUBBLE;
      applyBubbleLook();
    }
    if (window.__zcodeBeautify.spinnerKey !== SPIN) {
      window.__zcodeBeautify.spinnerKey = SPIN;
      applySpinnerLook();
    }
    if (window.__zcodeBeautify.loadKey !== LOAD) {
      window.__zcodeBeautify.loadKey = LOAD;
      applyLoadLook();
    }
    if (window.__zcodeBeautify.listKey !== LIST) {
      window.__zcodeBeautify.listKey = LIST;
      window.__zcodeBeautify.listStamp = LIST_VER;
      applyListPaging();
    }
    return;
  }

  // Chat-look fast path: the zone masks are standalone CSS-var layers, so a
  // slider drag must not replay the wallpaper transition. When ONLY the chat
  // look changed (wallpaper state identical + style element alive), apply it
  // and bail before any wallpaper work.
  if (chatChanged) {
    var chatOnly = window.__zcodeBeautify.cssText === ${JSON.stringify(payload.css)}
      && window.__zcodeBeautify.videoSrc === VIDEO_SRC
      && window.__zcodeBeautify.wpImg === WP_IMG
      && window.__zcodeBeautify.kb === ${JSON.stringify(Boolean(payload.kenBurns))}
      && window.__zcodeBeautify.vol === VOL
      && window.__zcodeBeautify.bubbleKey === BUBBLE
      && window.__zcodeBeautify.spinnerKey === SPIN
      && window.__zcodeBeautify.loadKey === LOAD
      && document.getElementById(MARKER + '-style');
    window.__zcodeBeautify.chatKey = CHAT;
    applyChatLook();
    if (chatOnly) return;
  }

  // Bubble-look fast path (same shape as chat): the bubble rules live in
  // their own style element driven by --zb-bubble-* vars, so preset/slider
  // tweaks never touch the wallpaper layer.
  if (window.__zcodeBeautify.bubbleKey !== BUBBLE) {
    var bubbleOnly = window.__zcodeBeautify.cssText === ${JSON.stringify(payload.css)}
      && window.__zcodeBeautify.videoSrc === VIDEO_SRC
      && window.__zcodeBeautify.wpImg === WP_IMG
      && window.__zcodeBeautify.kb === ${JSON.stringify(Boolean(payload.kenBurns))}
      && window.__zcodeBeautify.vol === VOL
      && window.__zcodeBeautify.chatKey === CHAT
      && window.__zcodeBeautify.spinnerKey === SPIN
      && window.__zcodeBeautify.loadKey === LOAD
      && document.getElementById(MARKER + '-style');
    window.__zcodeBeautify.bubbleKey = BUBBLE;
    applyBubbleLook();
    if (bubbleOnly) return;
  }

  // Spinner-look fast path: the running-indicator rules live in their own
  // style element, so swapping the sidebar spinner image never replays the
  // wallpaper transition either. bubbleOnly above already refuses to bail
  // while the spinner changed, so a combined push lands both.
  if (window.__zcodeBeautify.spinnerKey !== SPIN) {
    var spinnerOnly = window.__zcodeBeautify.cssText === ${JSON.stringify(payload.css)}
      && window.__zcodeBeautify.videoSrc === VIDEO_SRC
      && window.__zcodeBeautify.wpImg === WP_IMG
      && window.__zcodeBeautify.kb === ${JSON.stringify(Boolean(payload.kenBurns))}
      && window.__zcodeBeautify.vol === VOL
      && window.__zcodeBeautify.chatKey === CHAT
      && window.__zcodeBeautify.bubbleKey === BUBBLE
      && window.__zcodeBeautify.loadKey === LOAD
      && document.getElementById(MARKER + '-style');
    window.__zcodeBeautify.spinnerKey = SPIN;
    applySpinnerLook();
    if (spinnerOnly) return;
  }

  // Chat-load fast path (会话底部加载图标): same shape as the spinner — its
  // rules live in their own style element, swapping the icon must not replay
  // the wallpaper transition.
  if (window.__zcodeBeautify.loadKey !== LOAD) {
    var loadOnly = window.__zcodeBeautify.cssText === ${JSON.stringify(payload.css)}
      && window.__zcodeBeautify.videoSrc === VIDEO_SRC
      && window.__zcodeBeautify.wpImg === WP_IMG
      && window.__zcodeBeautify.kb === ${JSON.stringify(Boolean(payload.kenBurns))}
      && window.__zcodeBeautify.vol === VOL
      && window.__zcodeBeautify.chatKey === CHAT
      && window.__zcodeBeautify.bubbleKey === BUBBLE
      && window.__zcodeBeautify.spinnerKey === SPIN
      && document.getElementById(MARKER + '-style');
    window.__zcodeBeautify.loadKey = LOAD;
    applyLoadLook();
    if (loadOnly) return;
  }

  // List-paging fast path (会话列表分页): the paging state machine lives in
  // its own observer + per-container attrs, so re-counting rows must not
  // replay the wallpaper transition either.
  if (window.__zcodeBeautify.listKey !== LIST) {
    var listOnly = window.__zcodeBeautify.cssText === ${JSON.stringify(payload.css)}
      && window.__zcodeBeautify.videoSrc === VIDEO_SRC
      && window.__zcodeBeautify.wpImg === WP_IMG
      && window.__zcodeBeautify.kb === ${JSON.stringify(Boolean(payload.kenBurns))}
      && window.__zcodeBeautify.vol === VOL
      && window.__zcodeBeautify.chatKey === CHAT
      && window.__zcodeBeautify.bubbleKey === BUBBLE
      && window.__zcodeBeautify.spinnerKey === SPIN
      && window.__zcodeBeautify.loadKey === LOAD
      && document.getElementById(MARKER + '-style');
    window.__zcodeBeautify.listKey = LIST;
    window.__zcodeBeautify.listStamp = LIST_VER;
    applyListPaging();
    if (listOnly) return;
  }

  // State alone is not proof the DOM work succeeded: an earlier run may have
  // died halfway (e.g. aborted mid-transition) leaving state set but no style
  // element — without the element check every later injection would silently
  // no-op and the page would never heal. kb participates too: toggling Ken
  // Burns alone changes no CSS, and without it the toggle would early-return
  // before applyKb ever runs.
  if (window.__zcodeBeautify.cssText === ${JSON.stringify(payload.css)} && window.__zcodeBeautify.videoSrc === VIDEO_SRC && window.__zcodeBeautify.wpImg === WP_IMG && window.__zcodeBeautify.kb === ${JSON.stringify(Boolean(payload.kenBurns))} && window.__zcodeBeautify.vol === VOL && window.__zcodeBeautify.chatKey === CHAT && window.__zcodeBeautify.bubbleKey === BUBBLE && window.__zcodeBeautify.spinnerKey === SPIN && window.__zcodeBeautify.loadKey === LOAD && window.__zcodeBeautify.listKey === LIST && window.__zcodeBeautify.listStamp === LIST_VER && PREV_API === PREVIEW_API && PREV_GOAL_API === GOAL_API && document.getElementById(MARKER + '-style')) return;
  window.__zcodeBeautify.cssText = ${JSON.stringify(payload.css)};
  window.__zcodeBeautify.videoSrc = VIDEO_SRC;
  window.__zcodeBeautify.wpImg = WP_IMG;
  window.__zcodeBeautify.kb = ${JSON.stringify(Boolean(payload.kenBurns))};
  window.__zcodeBeautify.vol = VOL;

  var style = document.getElementById(MARKER + '-style');
  if (!style) {
    style = document.createElement('style');
    style.id = MARKER + '-style';
    (document.head || document.documentElement).appendChild(style);
  }
  // Theme CSS (Monet palette) invalidates the WHOLE document's styles; applying
  // it mid-animation costs a 50-80ms main-thread task that stutters the effect.
  // When a transition plays, the swap is deferred to the promote step; instant
  // switches apply it right away. Base wallpaper rules are identical between
  // injections, so holding the old content for one transition is safe.
  var CSS_TEXT = ${JSON.stringify(payload.css)};
  var cssDeferred = false;

  // --- wallpaper application with transition effect --------------------------
  // The OLD content stays visible while a temporary overlay carrying the NEW
  // wallpaper animates in on top; on completion the new content is promoted
  // into the main layer and the overlay removed. TRANSITION picks the effect:
  // fade (crossfade), slide (new wallpaper sweeps in from the right), zoom
  // (scales down while fading in), blur (sharpens while fading in), or none
  // (instant swap). The first injection (nothing on screen yet) and every
  // change from a blank state apply instantly. The overlay is a plain child
  // of the wallpaper layer, so the ::after dim mask keeps painting above it.
  var wp = document.getElementById(MARKER + '-wallpaper');
  var HAS_NEW = ${JSON.stringify(Boolean(payload.wallpaperDataUri))} || VIDEO_SRC;
  var TRANSITION = ${JSON.stringify(payload.transition ?? "fade")};
  var KB_ON = ${JSON.stringify(Boolean(payload.kenBurns))} && !VIDEO_SRC;
  /** Ken Burns breathing on the settled wallpaper layer (image only): the
   *  running animation's transform outranks the stylesheet's static scale,
   *  and the payload only arms it when blur is off, so the two never fight.
   *  Re-assigning the same animation is a no-op — clear + reflow restarts it
   *  so every switch begins the pan from its first keyframe. */
  var applyKb = function(on) {
    if (!wp) return;
    if (!on) {
      wp.style.animation = '';
      return;
    }
    wp.style.animation = 'none';
    void wp.offsetWidth;
    wp.style.animation = MARKER + '-kb 26s ease-in-out infinite alternate';
  };
  if (HAS_NEW && !wp) {
    wp = document.createElement('div');
    wp.id = MARKER + '-wallpaper';
    document.documentElement.appendChild(wp);
  }
  // A transition still in flight (rapid switches) is promoted immediately
  // first so only one overlay ever exists. Its pending timers are retired
  // first: promote() is called synchronously below, and a late callback must
  // not fire against the wallpaper state this push is about to rebuild.
  zbClearTimers();
  if (window.__zcodeBeautify.finishFade) window.__zcodeBeautify.finishFade();

  // Retiring a video pauses and hides it but leaves the element in the DOM:
  // detaching a video's compositor surface mid-transition makes Windows flash
  // a black rectangle on screen (invisible to CDP captures, very visible to
  // the user). The retired element is swept at the START of the next switch,
  // when the fresh transition masks any surface churn. Clearing src + load()
  // also RELEASES the hardware decoder session right away — a paused <video>
  // keeps its decoder (and its GPU budget) alive until unloaded.
  var retireVideo = function(v) {
    if (!v) return;
    v.removeAttribute('id');
    try { v.pause(); } catch (e) {}
    try { v.removeAttribute('src'); v.load(); } catch (e) {}
    v.style.opacity = '0';
    v.style.pointerEvents = 'none';
    v.dataset.zbRetired = '1';
    zbStopWatchdog();
  };
  if (wp) {
    var strays = wp.querySelectorAll('video');
    for (var si = 0; si < strays.length; si++) {
      var sv = strays[si];
      if (sv.dataset.zbRetired) { sv.remove(); continue; }
      if (sv.id !== MARKER + '-video') { retireVideo(sv); sv.remove(); }
    }
  }

  if (!HAS_NEW) {
    // Switching to a static wallpaper / empty state: stop the decoder and
    // clear its source explicitly (a detached <video> may keep its decoder
    // until GC on some platforms), then drop the layer and every pending
    // callback that could revive it.
    zbClearTimers();
    window.__zcodeBeautify.finishFade = null;
    if (wp) {
      var deadVids = wp.querySelectorAll('video');
      for (var di = 0; di < deadVids.length; di++) retireVideo(deadVids[di]);
      wp.remove();
    }
    zbStopWatchdog();
    window.__zcodeBeautify.lastLoadAt = 0;
    // The renderer's source element is gone: release GL resources and the
    // canvas now, keep only the passive controller for the next video.
    zbRenderSync();
  } else {
    var oldVid = document.getElementById(MARKER + '-video');
    // Same loop URL already live: an appearance-only push (blur/dim/palette)
    // must NOT rebuild the element. Keeping it preserves the decoder session,
    // buffered ranges and currentTime, and avoids warming a second decoder for
    // a transition that would show the identical picture.
    var reuseVid = Boolean(VIDEO_SRC && oldVid && !oldVid.dataset.zbRetired
      && oldVid.getAttribute('src') === VIDEO_SRC);
    var oldImg = wp.style.backgroundImage && wp.style.backgroundImage !== 'none';
    // Video -> video switch: restore the native display first (the old element
    // keeps playing under the CSS blur) so no stale GL generation paints the
    // transition. The new element clears the hold when it is bound.
    if (VIDEO_SRC && oldVid && !reuseVid) zbRenderPrepareSwitch();
    var animate = Boolean((oldVid || oldImg) && TRANSITION !== 'none') && !reuseVid;

    // The image transition runs on a temporary overlay div. Videos NEVER live
    // in that overlay: promote would have to reparent the <video> into the
    // wallpaper layer, and reparenting (or removing) a playing video rebuilds
    // its compositor surface — the black flash this whole block exists to
    // avoid. A transition video is born inside the wallpaper layer, parked at
    // opacity 0, and the effect animation runs on the element itself.
    // Keyframes live OUTSIDE the animate branch: applyKb at the tail needs
    // -kb on instant switches too (first apply, transition "none").
    if (!document.getElementById(MARKER + '-fade-style')) {
      var fs = document.createElement('style');
      fs.id = MARKER + '-fade-style';
      fs.textContent = ''
        + '@keyframes ' + MARKER + '-fx-fade { from { opacity: 0; } to { opacity: 1; } }'
        + '@keyframes ' + MARKER + '-fx-slide { from { transform: translateX(100%); } to { transform: translateX(0); } }'
        + '@keyframes ' + MARKER + '-fx-zoom { from { opacity: 0; transform: scale(1.15); } to { opacity: 1; transform: scale(1); } }'
        + '@keyframes ' + MARKER + '-fx-blur { from { opacity: 0; filter: blur(24px); } to { opacity: 1; filter: blur(0px); } }'
        + '@keyframes ' + MARKER + '-kb { from { transform: scale(1) translate(0%, 0%); } to { transform: scale(1.08) translate(-1.6%, -1.1%); } }';
      (document.head || document.documentElement).appendChild(fs);
    }
    var holder = null;
    var vidBase = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;';
    var vidFx = '';
    // blur(24px) is a per-frame GPU filter over the FULL screen — on a video
    // target it costs far more than the crossfade look justifies. Filter-type
    // effects downgrade to the compositor-cheap fade; transform/opacity ones
    // (slide/zoom) stay.
    var EFFECT = VIDEO_SRC && TRANSITION === 'blur' ? 'fade' : TRANSITION;
    if (animate) {
      cssDeferred = true; // theme swap moves to promote(); see CSS_TEXT above
      if (EFFECT === 'slide') {
        vidFx = 'animation:' + MARKER + '-fx-slide 650ms cubic-bezier(.22,.61,.36,1) forwards;';
      } else if (EFFECT === 'zoom') {
        vidFx = 'opacity:0;animation:' + MARKER + '-fx-zoom 650ms ease forwards;';
      } else if (EFFECT === 'blur') {
        vidFx = 'opacity:0;animation:' + MARKER + '-fx-blur 650ms ease forwards;';
      } else {
        vidFx = 'opacity:0;animation:' + MARKER + '-fx-fade 650ms ease forwards;';
      }
      if (!VIDEO_SRC) {
        holder = document.createElement('div');
        holder.id = MARKER + '-fade';
        // Parked invisible at first; the animation css (below) is applied only
        // once the new content has decoded, so decoder spin-up long tasks land
        // while the screen is still static instead of stuttering the motion.
        // CSS animations (compositor-driven for opacity/transform) instead of
        // JS-started transitions: throttled/occluded renderers never fire rAF
        // and delay timers past 1s — animations keep running.
        var fxBase = 'position:absolute;inset:0;background-size:inherit;background-position:inherit;background-repeat:inherit;';
        var fxAnim = vidFx;
        holder.style.cssText = fxBase + 'opacity:0;';
        wp.appendChild(holder);
      }
    }

    var newVid = null;
    if (VIDEO_SRC) {
      // The video paints over the whole layer; a leftover poster background
      // from a static state would keep an extra full-screen image composited
      // behind it (and show through the fade on the next switch). During a
      // transition the OLD image must stay until promote, or the screen goes
      // blank while the new video warms up.
      if (!animate) wp.style.backgroundImage = 'none';
      if (reuseVid) {
        // Appearance-only push: the live element already carries this exact
        // src. Keep playing (or stay parked while hidden) and let the CSS
        // swap below do the whole job — no second decoder, no progress reset.
        window.__zcodeBeautify.lastLoadAt = 0;
      } else {
        var nv = document.createElement('video');
        // NO autoplay attribute: the element must stay parked until the
        // transition arms (autoplay would start playback on attach and defeat
        // the single-decoder warm-up).
        nv.setAttribute('loop', '');
        nv.setAttribute('playsinline', '');
        // Born in the wallpaper layer — its final home. NOT playing yet: the
        // warm-up only needs the FIRST frame (preload decodes it), so the old
        // wallpaper keeps the only active decoder until the animation starts.
        // Two parallel 1080p decodes during warm-up was a real GPU spike.
        nv.setAttribute('preload', 'auto');
        nv.muted = VOL === 0;
        nv.volume = VOL / 100;
        nv.style.cssText = vidBase + (animate ? 'opacity:0;' : '');
        // WebGL2 texture uploads need an untainted video: crossOrigin must be
        // set BEFORE src/load, on a freshly created element only. Videos that
        // predate this build keep the native pipeline (the engine reports
        // "reload-required" and the panel hints the next load will engage).
        if (RENDER_CFG && RENDER_CFG.allow) {
          try { nv.setAttribute('crossorigin', 'anonymous'); } catch (e) {}
        }
        nv.setAttribute('src', VIDEO_SRC);
        // Source failure (decode error / vanished file): keep the cached
        // poster as the picture instead of exposing the bare desktop.
        if (POSTER_SRC) {
          nv.addEventListener('error', function() {
            var W = document.getElementById(MARKER + '-wallpaper');
            if (W) W.style.backgroundImage = 'url(' + ${JSON.stringify(JSON.stringify(payload.posterSrc ?? ""))} + ')';
          });
        }
        nv.load();
        wp.appendChild(nv);
        newVid = nv;
        if (!animate) {
          retireVideo(document.getElementById(MARKER + '-video'));
          nv.id = MARKER + '-video';
          window.__zcodeBeautify.lastLoadAt = 0;
          zbSyncPlayback();
          zbRenderSync();
          applyKb(false);
        }
      }
    } else if (${JSON.stringify(Boolean(payload.wallpaperDataUri))}) {
      if (!animate) retireVideo(document.getElementById(MARKER + '-video'));
      if (!holder) holder = wp; // instant image switch paints the main layer directly
      holder.style.backgroundImage = 'url(' + ${JSON.stringify(payload.wallpaperDataUri ?? "")} + ')';
    }

    if (animate) {
      var overlay = holder; // null for video switches: the video animates itself
      var done = false;
      var started = false;
      var promote = function() {
        if (done) return;
        done = true;
        window.__zcodeBeautify.finishFade = null;
        style.textContent = CSS_TEXT; // deferred theme swap — motion is over
        // The panel's live preview writes inline filter/transform on the
        // wallpaper layer; once the real stylesheet lands it is authoritative.
        if (wp) { wp.style.filter = ''; wp.style.transform = ''; }
        // The outgoing video is retired, not removed — see retireVideo.
        retireVideo(document.getElementById(MARKER + '-video'));
        if (VIDEO_SRC) {
          wp.style.backgroundImage = 'none';
          applyKb(false);
          if (newVid) {
            newVid.id = MARKER + '-video';
            // Settle in place (opacity 1, animation styles dropped). No DOM
            // move: reparenting would rebuild the video surface.
            newVid.style.cssText = vidBase;
            window.__zcodeBeautify.lastLoadAt = 0;
            // Visibility-aware: a window hidden during the transition must
            // not start decoding behind the scenes; becoming visible again
            // re-syncs this exact instance.
            zbSyncPlayback();
            zbRenderSync();
          }
        } else if (overlay && overlay.parentNode) {
          wp.style.backgroundImage = overlay.style.backgroundImage;
          overlay.remove();
          applyKb(KB_ON);
        }
      };
      window.__zcodeBeautify.finishFade = promote;
      var startAnim = function() {
        if (started || done) return;
        started = true;
        if (overlay) {
          // cssText is replaced wholesale to arm the animation — the parked
          // background image (set before parking) must survive that swap, or
          // the effect animates an empty layer and promote clears the wallpaper
          // (every other image click failed exactly this way).
          var parkedBg = overlay.style.backgroundImage;
          overlay.style.cssText = fxBase + fxAnim;
          overlay.style.backgroundImage = parkedBg;
          overlay.addEventListener('animationend', promote);
        } else if (newVid) {
          newVid.style.cssText = vidBase + vidFx;
          // Playback starts WITH the animation — the parked element held no
          // decoder session until this exact moment. A hidden window keeps
          // the element parked; promote installs it and sync pauses it.
          if (zbVisible()) newVid.play().catch(function() {});
          newVid.addEventListener('animationend', promote);
        }
        zbLater(promote, 780);
      };
      // Warm the new content first: a parked (paused) video needs
      // readyState >= 2 — the first frame decoded and renderable — before the
      // animation exposes it (requestVideoFrameCallback is playback-driven
      // and never fires while parked). Images wait for decode(). A timeout
      // keeps the switch landing even if the event never fires.
      if (newVid) {
        if (newVid.readyState >= 2) startAnim();
        else {
          newVid.addEventListener('loadeddata', startAnim);
          zbLater(startAnim, 900);
        }
      } else {
        var im = new Image();
        var imSrc = overlay.style.backgroundImage.replace(/^url\\(["']?/, '').replace(/["']?\\)$/, '');
        var warm = function() { if (im.decode) im.decode().then(startAnim, startAnim); else startAnim(); };
        im.onload = warm;
        im.onerror = startAnim;
        im.src = imSrc;
        zbLater(startAnim, 600);
      }
    }
  }

  if (!cssDeferred) {
    style.textContent = CSS_TEXT;
    // Drop a stale panel-preview inline override: the stylesheet now carries
    // the pushed blur/transform, and an old inline value would silently win.
    if (wp) { wp.style.filter = ''; wp.style.transform = ''; }
  }
  // Instant switches (and option-only pushes) settle Ken Burns right away.
  if (HAS_NEW) applyKb(KB_ON);
  // One entry point after the DOM work: plays/pauses and arms the watchdog
  // according to the live element + real visibility (also covers reuseVid).
  zbSyncPlayback();

  var FIT = ${JSON.stringify(payload.fit ?? "cover")};
  var bp = document.getElementById(MARKER + '-backdrop');
  if (FIT === 'contain' && ${JSON.stringify(Boolean(payload.wallpaperDataUri))}) {
    if (!bp) {
      bp = document.createElement('div');
      bp.id = MARKER + '-backdrop';
      document.documentElement.appendChild(bp);
    }
    bp.style.backgroundImage = 'url(' + ${JSON.stringify(payload.wallpaperDataUri ?? "")} + ')';
    bp.dataset.on = '1';
  } else if (bp) {
    bp.dataset.on = '0';
  }

  // --- chat-area zone look (聊天界面) ----------------------------------------
  // Four independent masks layered OVER the wallpaper but UNDER the UI (same
  // stacking model as the dim ::after): a white frost sheet, a top/bottom
  // edge gradient, and an extra darkening behind the conversation column —
  // set as the scroller's own background so messages stay readable above it.
  // All are static composited layers; no per-frame cost.
  window.__zcodeBeautify.chatKey = CHAT;
  applyChatLook();
  window.__zcodeBeautify.bubbleKey = BUBBLE;
  applyBubbleLook();
  window.__zcodeBeautify.spinnerKey = SPIN;
  applySpinnerLook();
  window.__zcodeBeautify.loadKey = LOAD;
  applyLoadLook();
  window.__zcodeBeautify.listKey = LIST;
  window.__zcodeBeautify.listStamp = LIST_VER;
  applyListPaging();

  function applyChatLook() {
    window.__zcodeBeautify.chatStamp = CHAT_LOOK_VER;
    if (typeof CHAT_UI !== 'undefined' && !CHAT_UI) return;
    var C;
    try { C = JSON.parse(CHAT); } catch (e) { return; }
    var masksOn = C.chatDim > 0 || C.maskTop > 0 || C.maskBottom > 0 || C.frost > 0;
    // Column width (消息流宽度): 0 = stock. Formulas only — a rem ceiling plus
    // a calc(100% - inset) width keeps the column tracking the window exactly
    // like ZCode's own container-query tiers (verified: fixed px widths would
    // overflow on shrink and width:auto collapses the composer to ~32px).
    var cap = Number(C.widthCapRem) > 0 ? Number(C.widthCapRem) : 0;
    var widthOn = cap >= 40;
    var inset = Math.max(0, Math.min(24, Number(C.widthInsetRem) || 0));
    // 大会话流畅模式: content-visibility on conversation rows. ZCode only
    // ships this for the SHARE view — the main chat's dynamic-height
    // virtualizer measures rows live, and a plain contain-intrinsic-size
    // would fight it (off-screen rows would report the estimate forever).
    // The 'auto' keyword fixes that: a row keeps its LAST MEASURED size while
    // skipped, so the virtualizer's cached heights stay valid; only the very
    // first pass uses the 420px estimate (same value ZCode's share view uses).
    var perfOn = Number(C.perfSmooth) === 1;
    var decOn = Number(C.hideElapsedDecimal) === 1;
    var dragOn = Number(C.dragResize) === 1;
    // 4.0 uses the same width for virtual history, live messages and the
    // composer dock. Use a percentage for drag so every pane still fits its
    // own timeline. With neither a preset nor a drag, leave native caps in place.
    var v4Columns = V4_TIMELINE + ' ' + V4_COLUMNS;
    var v4DragColumns = 'html.zb-chat-width-dragged ' + v4Columns;
    var v4Preset = 'min(100%,' + cap + 'rem,max(' + GRIP_MIN + 'px,calc(100% - ' + inset + 'rem)))';
    var v4DragWidth = 'min(100%,clamp(' + GRIP_MIN + 'px,var(--zb-chat-width-pct),calc(100% - ' + GRIP_MARGIN + 'px)))';
    // 标题文件引用: sidebar titles parse like the message bubble (default on).
    var tcOn = Number(C.titleCites) === 1;
    // 会话概览悬停卡: needs the serve endpoint; without it the toggle is a
    // no-op (nothing mounts, the native hover card stays).
    var hoverOn = Number(C.sessionHover) === 1 && typeof PREVIEW_API === 'string' && PREVIEW_API.length > 0;
    // 会话概览 two dials, published to SLOTS so every listener generation
    // (including stale closures from older bootstrap registrations) reads the
    // CURRENT config at event/fill time — same pattern as previewApi.
    //   hoverSide: 0 = the LEFT task-list rows stop opening the card (the
    //              sidebar keeps ZCode's own workspace hover card).
    //   hoverMax:  visible-row cap; excess prompts live in the scroll area.
    if (window.__zcodeBeautify) {
      window.__zcodeBeautify.hoverSide = Number(C.sessionHoverSide) === 0 ? 0 : 1;
      var hm = Math.round(Number(C.sessionHoverMax));
      window.__zcodeBeautify.hoverMax = Number.isFinite(hm) && hm >= 1 ? Math.min(60, hm) : 10;
    }
    // 输入框透明度: T is the composer background's transparency in %. The
    // token's OWN alpha is REPLACED by the slider's (rgb(from … r g b) strips
    // it, then color-mix scales toward transparent) — ZCode 3.18 ships
    // --color-input at .5 alpha natively and the wallpaper bridge keeps that,
    // so "0 = native" read as still-half-transparent; the slider is now the
    // single source of truth: 0 = solid, 100 = invisible, 50 ≈ the stock look.
    var fade = Math.max(0, Math.min(100, Math.round(Number(C.composerFade) >= 0 && Number(C.composerFade) <= 100 ? Number(C.composerFade) : 50)));
    var st = document.getElementById(MARKER + '-chatlook-style');
    var fr = document.getElementById(MARKER + '-frost');
    var zm = document.getElementById(MARKER + '-zonemask');
    // Feature teardown — but NOT of the style element itself: the composer
    // fade rule is always-on (its 50 default reproduces the stock look), so
    // the style stays mounted and the flow falls through to rewrite it.
    if (!masksOn && !widthOn && !perfOn && !decOn && !dragOn) {
      if (fr) fr.remove();
      if (zm) zm.remove();
      if (window.__zcodeBeautify.chatObs) {
        try { window.__zcodeBeautify.chatObs.disconnect(); } catch (e) {}
        window.__zcodeBeautify.chatObs = null;
      }
      if (window.__zcodeBeautify.elapsedObs) {
        try { window.__zcodeBeautify.elapsedObs.disconnect(); } catch (e) {}
        window.__zcodeBeautify.elapsedObs = null;
      }
      zbGripClean();
    }
    if (!hoverOn) zbHoverClean();
    if (!st) {
      st = document.createElement('style');
      st.id = MARKER + '-chatlook-style';
      (document.head || document.documentElement).appendChild(st);
    }
    st.textContent = ':root{--zb-chat-dim:' + (C.chatDim / 100) + ';--zb-mask-top:' + (C.maskTop / 100)
      + ';--zb-mask-bot:' + (C.maskBottom / 100) + ';--zb-frost:' + (C.frost / 100)
      + ';--zb-composer-fade:' + fade + '}'
      + (masksOn
        ? '#' + MARKER + '-frost{position:fixed;inset:0;z-index:-2147483645;pointer-events:none;background:rgb(255 255 255 / var(--zb-frost))}'
          + '#' + MARKER + '-zonemask{position:fixed;inset:0;z-index:-2147483644;pointer-events:none;'
          + 'background:linear-gradient(to bottom,rgb(0 0 0 / var(--zb-mask-top)),rgb(0 0 0 / 0) 30%,rgb(0 0 0 / 0) 70%,rgb(0 0 0 / var(--zb-mask-bot)))}'
          // The conversation scroller carries distinctive Tailwind arbitrary
          // classes; .zb-chat-col is the version-proof fallback (markChatCol).
          + 'div[class*="scrollbar-gutter:stable"][class*="overflow-y-auto"],.zb-chat-col'
          + '{background-color:rgb(0 0 0 / var(--zb-chat-dim)) !important}'
        : '')
      + (fade >= 0
        // 输入框透明度: [data-composer-layout] is the composer's painted box
        // (bg-input → var(--color-input), 3.18). rgb(from … r g b / 1) takes
        // the token's COLOR but FORCES alpha 1 — the omitted-alpha form would
        // keep the token's own .5 (spec: alpha defaults to the origin's) and
        // every level would read half-transparent. color-mix then applies
        // exactly the slider's transparency. The focus ring / border are
        // separate tokens and stay untouched. The var indirection gives the
        // panel's slider an instant inline-var preview (same as the masks).
        ? '[data-composer-layout]{background-color:color-mix(in srgb, rgb(from var(--color-input, rgba(128,128,128,.35)) r g b / 1) calc(100% - var(--zb-composer-fade, 50)*1%), transparent) !important}'
        : '')
      + (widthOn && !dragOn
        // Mirrors ZCode's own tiers against the "conversation" container so
        // nothing changes below 864px: wide tier gets both the raised ceiling
        // and the slimmer side inset; the mid tier only its ceiling raised
        // (stock calc(100% - 6rem) width keeps governing it). The three
        // aligned holders (messages ×2 + composer) share these class names.
        // Skipped while dragResize is on — the drag tiers below carry the
        // same formula as their var fallbacks.
        ? '@container conversation (min-width:1280px){'
          + '[class*="conversation:max-w-6xl"]{max-width:' + cap + 'rem!important;width:calc(100% - ' + inset + 'rem)!important}'
          + '}'
          + '@container conversation (min-width:864px){'
          + '[class*="conversation:max-w-4xl"]{max-width:' + cap + 'rem!important}'
          + '}'
        : '')
      + (widthOn || dragOn
        ? '@container conversation (min-width:' + V4_WIDTH_BREAKPOINT + 'px){'
          + (widthOn ? v4Columns + '{width:' + v4Preset + '!important;max-width:none!important}' : '')
          + (dragOn ? v4DragColumns + '{width:' + v4DragWidth + '!important;max-width:none!important}' : '')
          + (widthOn ? v4Columns : v4DragColumns) + ' .chat-composer-region{max-width:none!important}'
          + '}'
        : '')
      + (dragOn
        // 两侧拖拽调宽 width tiers: two px vars read by BOTH classes so the
        // three aligned holders move together — --zb-chat-w is the dragged
        // ceiling, --zb-chat-inset is derived per layout (max(16px,
        // container − W)) so dragging can push the column nearly full width
        // (a fixed 24rem inset would dead-stop the drag at 100% − 384px).
        // The fallbacks reproduce the stock tiers — or the config tier when
        // a cap is set — exactly, so nothing changes until the first drag
        // writes the vars. calc(100% − inset) keeps ZCode's native window-
        // tracking shape (fixed px widths overflow on shrink), and the
        // derived inset is never < 16px, so the width can never go negative.
        // Mid rule FIRST: where an element carries both classes the wide
        // tier must win (same specificity → the later rule decides).
        ? '@container conversation (min-width:864px){'
          + '[class*="conversation:max-w-4xl"]{max-width:var(--zb-chat-w,' + (widthOn ? cap : 56) + 'rem)!important;'
          + 'width:calc(100% - var(--zb-chat-inset,6rem))!important}'
          + '}'
          + '@container conversation (min-width:1280px){'
          + '[class*="conversation:max-w-6xl"]{max-width:var(--zb-chat-w,' + (widthOn ? cap : 72) + 'rem)!important;'
          + 'width:calc(100% - var(--zb-chat-inset,' + (widthOn ? inset : 24) + 'rem))!important}'
          + '}'
          // The strips: fixed 9px hit zones hugging the column edges,
          // invisible until hover (a 3px accent line), col-resize cursor.
          // z-index 40 stays under Tailwind's z-50 dropdown/modals.
          + '#' + MARKER + '-grip-l,#' + MARKER + '-grip-r{position:fixed;top:-200px;left:0;width:9px;height:120px;cursor:col-resize;z-index:40;touch-action:none;user-select:none;-webkit-user-select:none}'
          + '#' + MARKER + '-grip-l::after,#' + MARKER + '-grip-r::after{content:"";position:absolute;top:0;bottom:0;left:3px;width:3px;border-radius:3px;background:var(--color-primary,#7aa2f7);opacity:0;transition:opacity .12s}'
          + '#' + MARKER + '-grip-l:hover::after,#' + MARKER + '-grip-r:hover::after,'
          + '#' + MARKER + '-grip-l.zb-grip-drag::after,#' + MARKER + '-grip-r.zb-grip-drag::after{opacity:.55}'
          + 'html.zb-grip-active{user-select:none!important;-webkit-user-select:none!important}'
          // Drag perf (实测: the holders carry transition-[width,max-width]
          // duration-150 — every width-var write animated for 150ms, so the
          // layout never settled and each drag step stacked ~9 animated
          // relayouts on top of the virtualizer's re-measure). While a drag
          // is active the transition is cut and the width updates in
          // quantized 16px steps (see GRIP_STEP) instead of every pointermove.
          + 'html.zb-grip-active :is(' + LEGACY_COLUMNS + ',' + v4Columns + '){transition:none!important}'
          // Composer floor (实测: if a width var ever goes invalid the calc
          // becomes unset → the composer holder, a flex-row child, collapses
          // to min-content (~40px strip) while block-parented message holders
          // just fill. A literal floor can never go invalid).
          + 'html.zb-grip-active :is(' + LEGACY_COLUMNS + '){min-width:460px!important}'
        : '')
      // 标题文件引用 chips: the sidebar title is plain text, so the converted
      // parts render through these rules. Colors ride the same
      // --color-*-node-foreground tokens the bubble's mention chips use (a
      // Monet re-theme restyles them with zero extra work); metrics mirror
      // the bubble chip (16px icon, 4px gap, 500 weight, inherited size).
      + (tcOn
        ? '.zb-tc{display:inline-flex;max-width:100%;align-items:center;gap:4px;'
          + 'margin:0 2px;vertical-align:middle;font-weight:500;line-height:inherit;'
          + 'white-space:nowrap;cursor:default}'
          + '.zb-tc[data-k="file"],.zb-tc[data-k="dir"],.zb-tc[data-k="element"]{color:var(--color-file-node-foreground,#8fc5ef)}'
          + '.zb-tc[data-k="skill"]{color:var(--color-skill-node-foreground,#bda5e6)}'
          + '.zb-tc[data-k="session"]{color:var(--color-session-node-foreground,#93d8d2)}'
          + '.zb-tc[data-k="plugin"]{color:var(--color-plugin-node-foreground,#efc58f)}'
          + '.zb-tc[data-k="subagent"]{color:var(--color-subagent-node-foreground,#c8cd90)}'
          + '.zb-tc[data-k="command"]{color:var(--color-command-node-foreground,#b5c0cc)}'
          + '.zb-tc>img,.zb-tc>svg{flex:none;display:block;width:16px;height:16px}'
          + '.zb-tc>.zb-tc-t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
        : '');
    if (masksOn) {
      if (!fr) { fr = document.createElement('div'); fr.id = MARKER + '-frost'; }
      if (!zm) { zm = document.createElement('div'); zm.id = MARKER + '-zonemask'; }
      document.documentElement.appendChild(fr);
      document.documentElement.appendChild(zm);
    } else {
      // A width-only look must not inherit stale mask sheets from before.
      if (fr) fr.remove();
      if (zm) zm.remove();
    }
    // Route changes (chat <-> settings) recreate the column, so keep tagging
    // it while the darkening is on. rAF-coalesced: streaming mutates a lot.
    if (C.chatDim > 0 && !window.__zcodeBeautify.chatObs) {
      markChatCol();
      var chatPend = false;
      var obs = new MutationObserver(function() {
        if (chatPend) return;
        chatPend = true;
        requestAnimationFrame(function() { chatPend = false; markChatCol(); });
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      window.__zcodeBeautify.chatObs = obs;
    }
    // 大会话流畅模式 engine: measure-then-skip per row. A global
    // content-visibility rule with a 420px estimate was measured to shrink
    // the virtualizer's total size 6x (scrollbar distortion) because the
    // dynamic-height virtualizer reads the PLACEHOLDER before any real
    // measurement sticks. Instead: on scroll/DOM idle, rows far off-screen
    // get their REAL height baked into an inline contain-intrinsic-size
    // BEFORE content-visibility turns on — total size stays exact, the
    // virtualizer never sees a lie, and off-screen rows still skip layout.
    window.__zcodeBeautify.perfOn = perfOn;
    if (perfOn && !window.__zcodeBeautify.perfBound) {
      window.__zcodeBeautify.perfBound = true;
      window.addEventListener('scroll', perfSched, true);
      window.addEventListener('resize', perfSched);
      var perfMo = new MutationObserver(perfSched);
      perfMo.observe(document.documentElement, { childList: true, subtree: true });
      window.__zcodeBeautify.perfMo = perfMo;
      perfSched();
    } else if (!perfOn) {
      if (window.__zcodeBeautify.perfMo) {
        try { window.__zcodeBeautify.perfMo.disconnect(); } catch (e) {}
        window.__zcodeBeautify.perfMo = null;
      }
      var perfRows = document.querySelectorAll('[data-zb-cv="1"]');
      for (var pri = 0; pri < perfRows.length; pri++) {
        perfRows[pri].style.contentVisibility = '';
        perfRows[pri].style.containIntrinsicSize = '';
        perfRows[pri].removeAttribute('data-zb-cv');
      }
    }
    // 耗时秒数去小数: ZCode's live "working" row renders the elapsed time
    // ("1 时 17 分 53.4 秒") through a hardcoded toFixed(1) into ONE
    // aria-hidden text span under [data-zcode-chat-loading-animate]; CSS
    // cannot reach mid-string text, so watch the DOM and strip the fraction
    // ("53.4 秒" → "53 秒") after each 100ms React tick. Turning the option
    // off just drops the observer — the next tick re-writes the stock text.
    if (decOn && !window.__zcodeBeautify.elapsedObs) {
      var eObs = new MutationObserver(function(muts) {
        for (var mi = 0; mi < muts.length; mi++) {
          var mu = muts[mi];
          if (mu.type === 'characterData') {
            zbStripElapsed(mu.target.parentElement);
          } else {
            zbStripElapsed(mu.target);
            for (var mj = 0; mj < mu.addedNodes.length; mj++) {
              var mn = mu.addedNodes[mj];
              if (mn.nodeType === 1) zbElapsedSweep(mn);
            }
          }
        }
      });
      eObs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      window.__zcodeBeautify.elapsedObs = eObs;
      zbElapsedSweep(document);
    } else if (!decOn && window.__zcodeBeautify.elapsedObs) {
      try { window.__zcodeBeautify.elapsedObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.elapsedObs = null;
    }
    // 两侧拖拽调宽 engine: mount the strips and keep them glued to the live
    // column edges. Tracking = rAF-coalesced MutationObserver (route changes
    // recreate the column), a ResizeObserver on the scroller (sidebar/window
    // resizes without DOM mutations) and a window resize listener.
    window.__zcodeBeautify.dragOn = dragOn;
    if (dragOn) {
      // The version guards against a renderer reload re-running EVERY bootstrap
      // ever registered via addScriptToEvaluateOnNewDocument (they
      // accumulate; nothing can deregister them): the OLDEST script mounts
      // first and wires its own — possibly outdated — pointer handlers, and
      // every later script would skip mounting because the ids already
      // exist. Only the newest engine knows the current marker, sees the
      // legacy strips, and force-remounts them with live wiring. The remount
      // also disconnects whatever observers an older generation installed
      // (they share the window.__zcodeBeautify slots and would otherwise
      // keep feeding their outdated sync forever).
      // One-line migration: the pre-pct build stored an absolute rem width.
      try { localStorage.removeItem('zcode-beautify:chat-drag-w'); } catch (e5) {}
      var gl = document.getElementById(MARKER + '-grip-l');
      var gr = document.getElementById(MARKER + '-grip-r');
      if (gl && gl.getAttribute('data-zb-ver') !== CHAT_LOOK_VER) gl = null;
      if (gr && gr.getAttribute('data-zb-ver') !== CHAT_LOOK_VER) gr = null;
      if (!gl || !gr) {
        // Full clean slate: grips, observers, resize listener, drag state,
        // position/content caches — an older generation may have left any of
        // them behind, and the fresh wiring below must own the page alone.
        zbGripClean();
        gl = document.createElement('div');
        gl.id = MARKER + '-grip-l';
        gl.setAttribute('data-zb-ver', CHAT_LOOK_VER);
        gr = document.createElement('div');
        gr.id = MARKER + '-grip-r';
        gr.setAttribute('data-zb-ver', CHAT_LOOK_VER);
        document.documentElement.appendChild(gl);
        document.documentElement.appendChild(gr);
        zbGripWire(gl, false);
        zbGripWire(gr, true);
        document.addEventListener('keydown', zbGripEsc);
        window.__zcodeBeautify.gripKeydown = zbGripEsc;
        window.__zcodeBeautify.gripCleanup = zbGripClean;
      }
      if (!window.__zcodeBeautify.gripObs) {
        var gObs = new MutationObserver(zbGripSched);
        gObs.observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ['data-focused', 'hidden'] });
        window.__zcodeBeautify.gripObs = gObs;
      }
      if (!window.__zcodeBeautify.gripWinResize) {
        var grf = function() { zbGripSched(); };
        window.addEventListener('resize', grf);
        window.__zcodeBeautify.gripWinResize = grf;
      }
      // First positioning runs SYNCHRONOUSLY: Chromium throttles rAF to zero
      // in occluded/hidden windows, so a purely rAF-coalesced mount would
      // leave the strips at their off-screen CSS defaults until the window
      // is visible again (measured live). Later ticks stay rAF-coalesced.
      try { zbGripSync(); } catch (e4) {}
      zbGripSched();
    } else {
      zbGripClean();
    }
    // 会话概览悬停卡: idempotent mount/unmount riding the chat-look push.
    zbHoverApply(hoverOn);
    // 标题文件引用: idempotent observer mount + immediate sweep; off restores
    // the raw markdown text (no wrappers left behind). The slot mirrors
    // perfOn/dragOn so tests and one-off probes can see the live state.
    window.__zcodeBeautify.tcOn = tcOn ? 1 : 0;
    zbTcApply(tcOn);
  }

  // --- 会话概览悬停卡 (session hover preview) ---------------------------------
  // TWO anchors open the card after a 300ms hover:
  //   · sidebar session rows  — [data-testid^="task-item-"] (both renderers)
  //   · conversation turn ticks — [data-testid^="v4-turn-navigator-item-"],
  //     the 对话概要标示 strip at the conversation's left edge; a tick shows
  //     the OPEN conversation's list (resolved via the sidebar's selected row)
  // Card look follows the user's reference image: a HEADLESS flat dark panel
  // holding nothing but the session's real user prompts as left-aligned
  // single-line rows (ZCode's list is on the LEFT, so the content faces the
  // list: dash-led lines flush left, long ones ellipsized at the right end),
  // the newest row bold + near-white.
  // While mounted, ZCode's own hover cards for both surfaces are hidden
  // ([data-testid="task-row-details"] workspace info + the per-turn
  // v4-turn-navigator-tooltip preview); turning the feature off restores
  // them. Prompt data comes from the serve daemon's /api/session-preview
  // (ZCode's local session db). All timing is setTimeout-based: rAF throttles
  // to zero in occluded renderers (measured — see the grip sync note) and
  // would swallow the open delay entirely. Prompt text is user data — every
  // node is built through textContent, never innerHTML.
  function zbHoverRow(el) {
    if (!el || el.nodeType !== 1 || !el.closest) return null;
    var hit = el.closest('[data-testid^="task-item-"],[data-testid^="v4-turn-navigator-item-"]');
    if (!hit) return null;
    // sessionHoverSide=0 (设置: 侧栏标题不弹卡): the LEFT task-list rows are
    // not anchors — only the conversation's turn ticks keep opening the card.
    // Read the SLOT, not a closure var: older listener generations must see
    // the current config too.
    if ((hit.getAttribute('data-testid') || '').indexOf('task-item-') === 0
        && window.__zcodeBeautify && window.__zcodeBeautify.hoverSide === 0) return null;
    return hit;
  }
  function zbHoverSessionId(anchor) {
    var tid = anchor && anchor.getAttribute('data-testid') || '';
    if (tid.indexOf('task-item-') === 0) return tid.slice('task-item-'.length);
    if (tid.indexOf('v4-turn-navigator-item-') === 0) {
      // The tick belongs to the OPEN conversation; its testid carries a
      // message row id, not a session id — resolve through the sidebar's
      // selected row (bg-selected), falling back to the running one.
      var run = document.querySelector('[data-testid^="task-item-"] .animate-spin');
      var act = document.querySelector('[data-testid^="task-item-"].bg-selected')
        || (run && run.closest ? run.closest('[data-testid^="task-item-"]') : null);
      if (!act) return '';
      var atid = act.getAttribute('data-testid') || '';
      return atid.indexOf('task-item-') === 0 ? atid.slice('task-item-'.length) : '';
    }
    return '';
  }
  /** Conversation turn tick → its message id (the data-turn-id ANCHOR); ''
   *  for sidebar rows and anything else. */
  function zbHoverTurnOf(anchor) {
    var tid = (anchor && anchor.getAttribute('data-testid')) || '';
    return tid.indexOf('v4-turn-navigator-item-') === 0
      ? (anchor.getAttribute('data-turn-id') || '')
      : '';
  }
  function zbHoverCardEl() {
    return document.getElementById(MARKER + '-hover-card');
  }
  function zbHoverClose() {
    clearTimeout(zbHoverCloseTimer);
    var card = zbHoverCardEl();
    if (card) card.remove();
    zbHoverCur = '';
    zbHoverPend = '';
    zbHoverRowEl = null;
    zbHoverTurnMid = '';
    zbHoverFocusOpen = false;
  }
  function zbHoverScheduleClose() {
    clearTimeout(zbHoverTimer);
    zbHoverPend = '';
    clearTimeout(zbHoverCloseTimer);
    // Grace window: crossing the gap row → card must not blink it away.
    zbHoverCloseTimer = setTimeout(zbHoverClose, 180);
  }
  function zbHoverOver(e) {
    var card = zbHoverCardEl();
    if (card && card.contains(e.target)) { clearTimeout(zbHoverCloseTimer); return; }
    var row = zbHoverRow(e.target);
    if (!row) return;
    var id = zbHoverSessionId(row);
    if (!id) return;
    var turnMid = zbHoverTurnOf(row);
    clearTimeout(zbHoverCloseTimer);
    if (zbHoverCur === id && card) {
      // Same conversation, another TICK: the data is already in the card —
      // just move the matched marker and re-anchor beside the new tick.
      // (A sidebar→tick move of the same session upgrades the skin too.)
      if (turnMid) zbHoverRetarget(card, row, turnMid);
      return;
    }
    // mouseover also fires when crossing INTO nested children of the row —
    // the pending delay tracks the session, not the element, so crossing
    // children never restarts the 300ms timer from zero. While pending, a
    // DIFFERENT tick of the same session becomes the anchor, so the card
    // opens beside the tick the pointer actually rests on.
    if (zbHoverPend === id) {
      if (turnMid) {
        zbHoverRowEl = row;
        var hrc1 = row.getBoundingClientRect();
        zbHoverRectTop = hrc1.top; zbHoverRectLeft = hrc1.left;
      }
      return;
    }
    clearTimeout(zbHoverTimer);
    zbHoverPend = id;
    zbHoverRowEl = row;
    var hrc = row.getBoundingClientRect();
    zbHoverRectTop = hrc.top; zbHoverRectLeft = hrc.left;
    zbHoverTimer = setTimeout(function() { zbHoverPend = ''; zbHoverOpen(zbHoverRowEl, id); }, 300);
  }
  function zbHoverOut(e) {
    var card = zbHoverCardEl();
    if (card && card.contains(e.target)) {
      // leaving the card: close unless the pointer moved onto the row/card gap
      if (card.contains(e.relatedTarget)) return;
      zbHoverScheduleClose();
      return;
    }
    var row = zbHoverRow(e.target);
    if (!row) return;
    var nextRow = zbHoverRow(e.relatedTarget);
    if (nextRow === row) return; // still inside the row
    // Crossing the strip from one tick to another of the SAME conversation:
    // the pointer briefly leaves the old tick; close only when the 180ms
    // grace runs out without reaching the next tick (zbHoverOver retargets).
    if (card && nextRow && zbHoverSessionId(nextRow) === zbHoverCur) return;
    if (card && card.contains(e.relatedTarget)) return; // onto the card
    zbHoverScheduleClose();
  }
  function zbHoverData(id, cb) {
    var hit = zbHoverCache[id];
    if (hit && Date.now() - hit.at < 15000) return cb(hit.data);
    // Read the SLOT, not the closure var: this listener may belong to an
    // earlier bootstrap generation, and the slot always carries the newest
    // endpoint/token (see the PREVIEW_API note at the top of the body).
    var api = (window.__zcodeBeautify && window.__zcodeBeautify.previewApi) || PREVIEW_API;
    if (!api) return cb(null);
    var sep = api.indexOf('?') >= 0 ? '&' : '?';
    fetch(api + sep + 'session=' + encodeURIComponent(id), { cache: 'no-store' })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(j) {
        var data = j && j.ok === true ? j : null;
        if (data) zbHoverCache[id] = { at: Date.now(), data: data };
        cb(data);
      })
      .catch(function() { cb(null); });
  }
  function zbHoverText(t) {
    return String(t == null ? '' : t).replace(/\\s+/g, ' ').trim();
  }
  /** sessionHoverMax: the card's VISIBLE ROW COUNT (height window, not a
   *  data cap — every prompt stays rendered and older ones scroll). */
  function zbHoverMax() {
    var cap = window.__zcodeBeautify ? Number(window.__zcodeBeautify.hoverMax) : NaN;
    return Number.isFinite(cap) && cap >= 1 ? Math.min(60, Math.round(cap)) : 10;
  }
  /** Height window in px. Turn ticks use the taller 34px rows; the sidebar
   *  card keeps its 28px rows. Always leaves room for the card's padding and
   *  border inside the viewport. */
  function zbHoverWindowHeight(turn) {
    var rowH = turn ? 34 : 28;
    var vh = window.innerHeight || 800;
    var maxH = Math.max(72, Math.min(470, Math.round(vh * 0.56), zbHoverMax() * rowH));
    return Math.min(maxH, Math.max(72, vh - 80));
  }
  /** Mark the prompt row whose message id matches the hovered tick. The
   *  marker is a narrow accent bar + faint tint; the row is scrolled into
   *  view. Without a match the list keeps its default (newest-at-bottom)
   *  scroll position. */
  function zbHoverMarkTurn(card, mid, scroll) {
    var list = card.querySelector('.' + MARKER + '-hov-list');
    if (!list) return null;
    var rows = list.querySelectorAll('.' + MARKER + '-hov-row');
    var matched = null;
    for (var i = 0; i < rows.length; i++) {
      var on = !!(mid && rows[i].getAttribute('data-mid') === mid);
      rows[i].classList.toggle(MARKER + '-hov-match', on);
      if (on) { matched = rows[i]; rows[i].setAttribute('aria-current', 'true'); }
      else rows[i].removeAttribute('aria-current');
    }
    if (scroll) {
      if (matched) {
        var top = matched.offsetTop - Math.max(0, (list.clientHeight - matched.offsetHeight) / 2);
        list.scrollTop = Math.max(0, Math.min(top, list.scrollHeight - list.clientHeight));
      } else {
        list.scrollTop = list.scrollHeight;
      }
    }
    return matched;
  }
  /** Flip an existing card into the turn-tick skin (a same-session move from
   *  the sidebar row onto a tick); no-op when already there. */
  function zbHoverCardTurn(card, on) {
    if (!card) return;
    card.classList.toggle(MARKER + '-hov-turn', !!on);
    if (!on) return;
    card.setAttribute('role', 'dialog');
    if (!card.getAttribute('aria-label')) card.setAttribute('aria-label', '轮次标题');
    var list = card.querySelector('.' + MARKER + '-hov-list');
    if (!list) return;
    list.style.maxHeight = zbHoverWindowHeight(true) + 'px';
    // A card that opened from the sidebar may already hold rows; upgrade them
    // to the turn card's keyboard contract (new fills do this inline).
    var rows = list.querySelectorAll('.' + MARKER + '-hov-row');
    for (var i = 0; i < rows.length; i++) {
      var full = rows[i].textContent || '';
      rows[i].setAttribute('title', full);
      rows[i].setAttribute('role', 'button');
      rows[i].setAttribute('tabindex', '0');
      rows[i].setAttribute('aria-label', full);
    }
  }
  /** Same conversation, another tick: retarget the marker + anchor in place. */
  function zbHoverRetarget(card, row, mid) {
    zbHoverRowEl = row;
    var rc = row.getBoundingClientRect();
    zbHoverRectTop = rc.top; zbHoverRectLeft = rc.left;
    zbHoverTurnMid = mid;
    zbHoverCardTurn(card, true);
    zbHoverMarkTurn(card, mid, true);
    zbHoverPlace(card, rc);
  }
  /** Reposition after the async fill changes the card's height. */
  function zbHoverReposition(card) {
    if (!card || !zbHoverRowEl || !zbHoverRowEl.isConnected) return;
    zbHoverPlace(card, zbHoverRowEl.getBoundingClientRect());
  }
  /** Focus-only full-title bubble: a single-line row can't show its whole
   *  title, and ::title is hover-only. Shown only when the row actually
   *  overflows (short rows already read in full). */
  function zbHoverTip(card, row, show) {
    var tip = card.querySelector('.' + MARKER + '-hov-tip');
    if (!show) { if (tip) tip.remove(); return; }
    if (!row) return;
    if (row.scrollWidth <= row.clientWidth + 2) { if (tip) tip.remove(); return; }
    if (!tip) {
      tip = document.createElement('div');
      tip.className = MARKER + '-hov-tip';
      card.appendChild(tip);
    }
    tip.textContent = row.getAttribute('title') || row.textContent || '';
    var r = row.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    tip.style.maxWidth = Math.min(360, vw - 16) + 'px';
    // Measure the bubble at a neutral left edge FIRST: a fixed box with
    // width:auto inside this flex card can otherwise shrink to one character.
    tip.style.left = '8px';
    var tw = tip.offsetWidth || Math.min(360, vw - 16);
    tip.style.left = Math.max(8, Math.min(r.left, vw - 8 - tw)) + 'px';
    // Prefer above the row; flip below when the top edge would leave the view.
    tip.style.top = '0px';
    var th = tip.offsetHeight || 0;
    var top = r.top - th - 6;
    if (top < 8) top = Math.min(vh - th - 8, r.bottom + 6);
    tip.style.top = Math.max(8, Math.round(top)) + 'px';
  }
  function zbHoverFill(card, id, row) {
    var list = card.querySelector('.' + MARKER + '-hov-list');
    if (!list) return;
    zbHoverData(id, function(data) {
      if (zbHoverCur !== id) return; // switched rows / closed meanwhile
      // Read the skin at FILL time: a same-session sidebar→tick upgrade can
      // land while the fetch is in flight.
      var isTurn = card.classList.contains(MARKER + '-hov-turn');
      list.textContent = '';
      // re-seat the sliding indicator (the wipe above detached it)
      var ind2 = document.createElement('div');
      ind2.id = MARKER + '-hover-ind';
      list.appendChild(ind2);
      var finish = function () {
        // The async fill can change the card's height (rows/hints); re-place
        // immediately and once more after the browser settles the layout.
        zbHoverReposition(card);
        setTimeout(function () { zbHoverReposition(card); }, 0);
      };
      if (!data) {
        // serve down / token stale / db unreadable: still useful — the row's
        // marquee carries the FULL untruncated title (tick anchors fall back
        // to the selected sidebar row's marquee). 标题文件引用 blanks the
        // title's text node to '' and keeps the real string on the span —
        // read that first (textContent would lose it).
        var fbCopy = (row.querySelector('[data-task-title-copy="original"]')
          || document.querySelector('[data-testid^="task-item-"].bg-selected [data-task-title-copy="original"]'));
        var fbSrc = fbCopy
          ? (fbCopy.__zbTc && fbCopy.__zbTc.raw) || fbCopy.textContent || ''
          : '';
        if (fbSrc) {
          var fb = document.createElement('div');
          fb.className = MARKER + '-hov-row';
          fb.textContent = zbHoverText(fbSrc);
          fb.setAttribute('title', fb.textContent);
          list.appendChild(fb);
        }
        var hint = document.createElement('div');
        hint.className = MARKER + '-hov-hint';
        hint.textContent = '会话概览服务不可用(美化服务未运行)' + (fbSrc ? ',仅显示完整标题' : '');
        list.appendChild(hint);
        finish();
        return;
      }
      var ps = data.prompts || [];
      if (!ps.length) {
        var empty = document.createElement('div');
        empty.className = MARKER + '-hov-hint';
        empty.textContent = '(还没有用户提问)';
        list.appendChild(empty);
        finish();
        return;
      }
      // 可见行数 (sessionHoverMax) is a WINDOW HEIGHT, not a data cap: every
      // returned prompt stays in the list and older ones are reachable by
      // scrolling. The old implementation sliced to the newest N, so a long
      // session's overview silently lost all earlier questions (user report).
      list.style.maxHeight = zbHoverWindowHeight(isTurn) + 'px';
      var frag = document.createDocumentFragment();
      var omitted = Math.max(0, Math.round(Number(data.omitted) || 0));
      if (omitted > 0) {
        // Safety cap only: tell the user older prompts exist beyond the
        // server's MAX_PROMPTS (1000), instead of silently dropping them.
        var older = document.createElement('div');
        older.className = MARKER + '-hov-hint';
        older.textContent = '还有 ' + omitted + ' 条更早的提问未载入';
        frag.appendChild(older);
      }
      for (var i = 0; i < ps.length; i++) {
        var r = document.createElement('div');
        r.className = MARKER + '-hov-row' + (i === ps.length - 1 ? ' ' + MARKER + '-hov-last' : '');
        var full = zbHoverText(ps[i].text);
        r.textContent = full;
        r.setAttribute('title', full);
        // Turn-card rows are keyboard targets: Tab reaches them, Enter/Space
        // activates the same jump as a click.
        if (isTurn) {
          r.setAttribute('role', 'button');
          r.setAttribute('tabindex', '0');
          r.setAttribute('aria-label', full);
        }
        if (ps[i].mid) r.setAttribute('data-mid', ps[i].mid);
        frag.appendChild(r);
      }
      list.appendChild(frag);
      if (isTurn) {
        var matched = zbHoverMarkTurn(card, zbHoverTurnMid, true);
        if (!matched) list.scrollTop = list.scrollHeight;
        if (zbHoverFocusOpen) {
          zbHoverFocusOpen = false;
          var focusRow = matched || list.querySelector('.' + MARKER + '-hov-row');
          if (focusRow && focusRow.focus) focusRow.focus();
        }
      } else {
        // Newest sits at the bottom (reference spec) — land the scroll there.
        list.scrollTop = list.scrollHeight;
      }
      finish();
    });
  }
  // Place the card beside the anchor rect: to its right, flipping left when
  // the window runs out of room, clamped into the viewport. Shared by the
  // open path and the scroll-follow reposition.
  function zbHoverPlace(card, rc) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var turn = card.classList.contains(MARKER + '-hov-turn');
    var cw = card.offsetWidth || (turn ? 400 : 420), ch = card.offsetHeight || 200;
    // Turn preview: right of the tick, flipping left when the right edge runs
    // out; both sides exhausted (narrow window) still clamps on-screen.
    var left = rc.right + 8;
    if (left + cw > vw - 8) left = rc.left - cw - 8;
    left = Math.max(8, Math.min(left, vw - 8 - cw));
    var top = rc.top - 6;
    if (top + ch > vh - 8) top = vh - 8 - ch;
    top = Math.max(8, Math.min(top, Math.max(8, vh - 8 - ch)));
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }
  function zbHoverOpen(row, id) {
    var rc = row.getBoundingClientRect();
    if (rc.width === 0 && rc.height === 0) return; // recycled/virtualized away
    // zbHoverClose clears the shared slots; a keyboard-driven open must carry
    // its focus intent across that reset so the matched row can take focus.
    var focusOpen = zbHoverFocusOpen;
    zbHoverClose();
    zbHoverFocusOpen = focusOpen;
    // Anchor the moved-check at the CURRENT rect (the schedule-time snapshot
    // may predate a tiny layout drift; only real movement should close).
    zbHoverRowEl = row;
    zbHoverRectTop = rc.top; zbHoverRectLeft = rc.left;
    var isTurn = !!zbHoverTurnOf(row);
    var card = document.createElement('div');
    card.id = MARKER + '-hover-card';
    card.setAttribute('role', isTurn ? 'dialog' : 'tooltip');
    // The redesigned skin is scoped to the conversation's turn ticks by this
    // class; the sidebar rows keep the original flat card.
    if (isTurn) {
      card.classList.add(MARKER + '-hov-turn');
      card.setAttribute('aria-label', '轮次标题');
      zbHoverTurnMid = zbHoverTurnOf(row);
    } else {
      zbHoverTurnMid = '';
    }
    // Reference design: a HEADLESS card — no title row, no meta line, just
    // the prompt list (the hovered row/tick itself names the session).
    var list = document.createElement('div');
    list.className = MARKER + '-hov-list';
    card.appendChild(list);
    var loading = document.createElement('div');
    loading.className = MARKER + '-hov-hint';
    loading.textContent = '正在读取会话…';
    list.appendChild(loading);
    // Sliding hover indicator (see the CSS block): one bar under the row the
    // pointer is on, top animating between rows as the pointer crosses them.
    // It lives INSIDE the scrolling list (positions via row offsetTop) and is
    // re-created by the fill passes (their textContent wipe detaches it);
    // the listeners ride the list element itself, which survives the wipes.
    var ind = document.createElement('div');
    ind.id = MARKER + '-hover-ind';
    list.appendChild(ind);
    list.addEventListener('mouseover', function(e2) {
      var rr = e2.target && e2.target.closest ? e2.target.closest('.' + MARKER + '-hov-row') : null;
      var bar = document.getElementById(MARKER + '-hover-ind');
      if (!bar) return;
      if (!rr) { bar.style.opacity = '0'; return; }
      bar.style.top = (rr.offsetTop + rr.offsetHeight - 2) + 'px';
      bar.style.opacity = '1';
    });
    list.addEventListener('mouseleave', function() {
      var bar = document.getElementById(MARKER + '-hover-ind');
      if (bar) bar.style.opacity = '0';
    });
    // Click/keyboard-to-jump (reference behavior): activating a prompt row
    // lands ON that prompt — not just on the session's tail — and the card
    // STAYS OPEN (the user asked for it: keep reading / clicking other
    // prompts after a jump; the card still closes via the normal paths —
    // pointer leaves it, Esc, click elsewhere). ZCode's turn-navigator tick
    // for a user message carries that message's id on data-turn-id, and the
    // tick is itself a native button that scrolls the conversation to its
    // turn; clicking the tick is the whole mechanism. For the OPEN
    // conversation (tick anchor / selected row) that click is immediate; a
    // DIFFERENT session opens first (sidebar row's native click →
    // onSelectTask) and a short poll lands on the turn once its strip mounts.
    // Delegated on the card so re-fills need no rebinding; hint rows carry no
    // -hov-row and stay inert. Both ids are re-whitelisted before entering a
    // selector.
    var jump = function(hit) {
      var mid = hit.getAttribute('data-mid') || '';
      if (!/^[A-Za-z0-9_-]{6,96}$/.test(id)) return;
      if (!/^msg_[A-Za-z0-9_-]{1,120}$/.test(mid)) mid = '';
      var tickOf = function() {
        return mid ? document.querySelector('[data-turn-id="' + mid + '"]') : null;
      };
      var sel = document.querySelector('[data-testid^="task-item-"].bg-selected');
      if (sel && (sel.getAttribute('data-testid') || '') === 'task-item-' + id) {
        var tk = tickOf();
        if (tk) tk.click();
        return;
      }
      var rowEl = document.querySelector('[data-testid="task-item-' + id + '"]');
      if (rowEl) rowEl.click();
      if (mid) {
        // Landing self-heal: a freshly-opened session's virtualizer mounts
        // with ESTIMATED row heights; the first tick click (scrollToIndex)
        // can therefore land the viewport off the mounted window — a blank
        // conversation (measured live: scrollHeight re-measured 2326→5942
        // only BECAUSE of the jump). So: click only once content rows are
        // mounted, then VERIFY rows are actually in the viewport; while not,
        // re-click the tick — the second scrollToIndex runs against real
        // measurements and lands correctly. Max 3 clicks, ~12s ceiling.
        var landed = function() {
          var ok = false;
          var vh = window.innerHeight;
          document.querySelectorAll('[data-row-id]').forEach(function(rr) {
            var b = rr.getBoundingClientRect();
            // small margins only — enough to tell "a row intersects the
            // viewport" from "landed off the mounted window (±thousands px)"
            if (b.top < vh - 24 && b.bottom > 24) ok = true;
          });
          return ok;
        };
        var tries = 0, clicked = 0;
        var timer = setInterval(function() {
          tries++;
          var tk2 = tickOf();
          var sc = document.querySelector('.zb-chat-col,div[class*="scrollbar-gutter:stable"]');
          var mounted = sc && sc.querySelector('[data-row-id]');
          if (!tk2 || !mounted) {
            if (tries > 24) clearInterval(timer); // strip/content never came
            return;
          }
          if (clicked > 0 && landed()) {
            // Stay ARMED for ~10s after landing: ZCode's scroll-memory
            // restore can fire very late (~8s live-measured on a big
            // session) and clobber the jump with a stale saved position,
            // re-blanking the viewport. Only leave the loop once the landing
            // has held past that window. (clicked > 0 — the jump itself must
            // happen even when the restore already left content visible.)
            if (tries >= 20) clearInterval(timer);
            return;
          }
          if (clicked >= 4 || tries > 24) { clearInterval(timer); return; }
          tk2.click();
          clicked++;
        }, 500);
      }
    };
    card.addEventListener('click', function(e) {
      var hit = e.target && e.target.closest ? e.target.closest('.' + MARKER + '-hov-row') : null;
      if (hit) jump(hit);
    });
    // Keyboard parity: the turn card's rows are real tab stops; Enter/Space
    // drives the same jump and keeps the card open.
    card.addEventListener('keydown', function(e) {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      var hit = e.target && e.target.closest ? e.target.closest('.' + MARKER + '-hov-row') : null;
      if (!hit) return;
      e.preventDefault();
      jump(hit);
    });
    // Keyboard focus can't rely on the native title tooltip; when a focused
    // row is truncated, float the full text above/below it.
    card.addEventListener('focusin', function(e) {
      var hit = e.target && e.target.closest ? e.target.closest('.' + MARKER + '-hov-row') : null;
      if (hit) zbHoverTip(card, hit, true);
    });
    card.addEventListener('focusout', function(e) {
      var hit = e.target && e.target.closest ? e.target.closest('.' + MARKER + '-hov-row') : null;
      if (hit) zbHoverTip(card, hit, false);
    });
    list.addEventListener('scroll', function() {
      // Scrolling the list repositions (or retires) the focus bubble with the
      // focused row; it must not simply vanish while the row keeps focus.
      var focused = card.contains(document.activeElement)
        ? document.activeElement.closest('.' + MARKER + '-hov-row')
        : null;
      zbHoverTip(card, focused, !!focused);
    });
    // Measure invisibly first (the CSS max-height caps it), then place.
    card.style.visibility = 'hidden';
    document.documentElement.appendChild(card);
    zbHoverPlace(card, rc);
    card.style.visibility = '';
    zbHoverCur = id;
    zbHoverFill(card, id, row);
  }
  function zbHoverOnKey(e) {
    if (e.key === 'Tab') zbHoverKeyNav = true;
    if (e.key === 'Escape') { clearTimeout(zbHoverTimer); zbHoverClose(); }
  }
  function zbHoverOnDown(e) {
    zbHoverKeyNav = false;
    var card = zbHoverCardEl();
    if (card && card.contains(e.target)) return;
    clearTimeout(zbHoverTimer);
    zbHoverClose();
  }
  function zbHoverOnScroll(e) {
    var card = zbHoverCardEl();
    if (card && card.contains(e.target)) return; // scrolling the card's own list
    if (!zbHoverRowEl) return; // nothing pending/open
    // A jump keeps the card OPEN; if its anchor row got recycled by the
    // post-open re-render (detached — rect all zeros), following it would
    // fling the card to the viewport corner. A dead anchor closes instead.
    if (!zbHoverRowEl.isConnected) { zbHoverClose(); return; }
    // Streaming sessions fire scroll STORMS from scrollers that never
    // actually move — measured live: the sidebar list's own overflow layer
    // emitted 47 scroll events in 12s (scrollTop pinned at 0) while a
    // session streamed, killing every hover attempt. Only a scroll that
    // MOVES the anchor matters: while OPEN the card follows the anchor
    // (native-popper behaviour — turn ticks scroll with streaming content);
    // while still PENDING a moved anchor means the user is scrolling, so
    // the open is cancelled.
    var rc = zbHoverRowEl.getBoundingClientRect();
    var moved = Math.abs(rc.top - zbHoverRectTop) >= 2 || Math.abs(rc.left - zbHoverRectLeft) >= 2;
    if (!moved) return;
    if (card) {
      zbHoverPlace(card, rc);
      zbHoverRectTop = rc.top; zbHoverRectLeft = rc.left;
      return;
    }
    clearTimeout(zbHoverTimer);
    zbHoverPend = '';
    zbHoverRowEl = null;
  }
  // Window resize while a card is open: recompute the row window and re-place
  // so the card (and its scroll area) stay inside the viewport.
  function zbHoverOnResize() {
    var card = zbHoverCardEl();
    if (!card || !zbHoverRowEl || !zbHoverRowEl.isConnected) return;
    var list = card.querySelector('.' + MARKER + '-hov-list');
    if (list) list.style.maxHeight = zbHoverWindowHeight(card.classList.contains(MARKER + '-hov-turn')) + 'px';
    zbHoverTip(card, null, false);
    zbHoverPlace(card, zbHoverRowEl.getBoundingClientRect());
  }
  // Keyboard route into the turn card: Tab reaches a tick → the card opens
  // after the same 300ms, and the matched row takes focus when the data lands.
  // Gated on the Tab modality so a mouse click that merely focuses the tick
  // never steals focus into the card.
  function zbHoverOnFocusIn(e) {
    if (!zbHoverKeyNav) return;
    var card = zbHoverCardEl();
    if (card && e.target && card.contains(e.target)) { clearTimeout(zbHoverCloseTimer); return; }
    var row = zbHoverRow(e.target);
    if (!row) return;
    var turnMid = zbHoverTurnOf(row);
    if (!turnMid) return; // turn ticks only
    var id = zbHoverSessionId(row);
    if (!id) return;
    clearTimeout(zbHoverCloseTimer);
    if (zbHoverCur === id && card) {
      zbHoverRetarget(card, row, turnMid);
      var matched = card.querySelector('.' + MARKER + '-hov-match');
      if (matched && matched.focus) matched.focus();
      return;
    }
    if (zbHoverPend === id) {
      zbHoverRowEl = row;
      var rc0 = row.getBoundingClientRect();
      zbHoverRectTop = rc0.top; zbHoverRectLeft = rc0.left;
      return;
    }
    clearTimeout(zbHoverTimer);
    zbHoverPend = id;
    zbHoverRowEl = row;
    var rc = row.getBoundingClientRect();
    zbHoverRectTop = rc.top; zbHoverRectLeft = rc.left;
    zbHoverFocusOpen = true;
    zbHoverTimer = setTimeout(function() { zbHoverPend = ''; zbHoverOpen(zbHoverRowEl, id); }, 300);
  }
  function zbHoverOnFocusOut(e) {
    var card = zbHoverCardEl();
    if (!card) {
      // Pending keyboard open whose tick lost focus before the delay: cancel.
      var pendingRow = zbHoverRow(e.target);
      if (pendingRow && zbHoverPend && e.relatedTarget !== pendingRow) {
        clearTimeout(zbHoverTimer);
        zbHoverPend = '';
        zbHoverRowEl = null;
        zbHoverFocusOpen = false;
      }
      return;
    }
    var to = e.relatedTarget;
    if (to && (card.contains(to) || zbHoverRow(to))) return;
    zbHoverScheduleClose();
  }
  function zbHoverUnbind() {
    var s = window.__zcodeBeautify;
    if (s && s.hoverListeners) {
      document.removeEventListener('mouseover', s.hoverListeners[0], true);
      document.removeEventListener('mouseout', s.hoverListeners[1], true);
      document.removeEventListener('keydown', s.hoverListeners[2], true);
      document.removeEventListener('pointerdown', s.hoverListeners[3], true);
      document.removeEventListener('scroll', s.hoverListeners[4], true);
      s.hoverListeners = null;
    }
    if (s) {
      if (s.hoverFocusIn) document.removeEventListener('focusin', s.hoverFocusIn, true);
      if (s.hoverFocusOut) document.removeEventListener('focusout', s.hoverFocusOut, true);
      if (s.hoverResize) window.removeEventListener('resize', s.hoverResize);
      s.hoverFocusIn = null;
      s.hoverFocusOut = null;
      s.hoverResize = null;
    }
  }
  function zbHoverClean() {
    zbHoverUnbind();
    var s = window.__zcodeBeautify;
    if (s) s.hoverTeardown = null;
    var st = document.getElementById(MARKER + '-hover-style');
    if (st) st.remove();
    var card = zbHoverCardEl();
    if (card) card.remove();
    clearTimeout(zbHoverTimer);
    clearTimeout(zbHoverCloseTimer);
    zbHoverCur = '';
    zbHoverCache = {};
  }
  function zbHoverApply(on) {
    var s = window.__zcodeBeautify;
    // Generation hand-off (same trap as the grip strips): every evaluation of
    // this bootstrap — a fresh injection AND every replay of older
    // addScriptToEvaluateOnNewDocument registrations after a reload — carries
    // its own closure with its own PREVIEW_API. The LAST evaluation to run
    // must own the hover bindings; an earlier closure left behind would keep
    // answering hovers with a STALE token (401 forever after a serve
    // restart). Evict any foreign binding, then (re)bind this closure's.
    if (s.hoverTeardown && s.hoverTeardown !== zbHoverClean) {
      try { s.hoverTeardown(); } catch (e) {}
    }
    if (!on) { zbHoverClean(); return; }
    var st = document.getElementById(MARKER + '-hover-style');
    if (!st) {
      st = document.createElement('style');
      st.id = MARKER + '-hover-style';
      (document.head || document.documentElement).appendChild(st);
    }
    // Card paint per the user's reference: a flat, near-black, borderless
    // panel with a big radius. It still RIDES ZCode's popover tokens (a Monet
    // re-theme restyles it) but color-mix pulls them 16% toward near-black so
    // the card stays dark and quiet even under a light theme.
    // task-row-details is the SIDEBAR rows' own native workspace card — hide
    // it only while OUR card answers sidebar hovers (sessionHoverSide=1);
    // with the side anchor off, the sidebar keeps ZCode's stock hover card.
    var sideOn = !(window.__zcodeBeautify && window.__zcodeBeautify.hoverSide === 0);
    st.textContent = ''
      + (sideOn ? '[data-testid="task-row-details"]{display:none!important}' : '')
      + '[data-testid^="v4-turn-navigator-tooltip-"]{display:none!important}'
      + '#' + MARKER + '-hover-card{position:fixed;z-index:60;width:420px;max-width:calc(100vw - 16px);'
      + 'background:color-mix(in srgb,var(--color-menu,var(--color-popover,#1e1e27)) 84%,#06060a);'
      + 'color:var(--color-popover-foreground,#e7e7ee);'
      + 'border-radius:16px;box-shadow:0 14px 40px rgba(0,0,0,.5);'
      + 'font-size:12.5px;line-height:1.55;padding:12px 0;pointer-events:auto;'
      + 'animation:' + MARKER + '-hov-in .16s ease-out}'
      + '@keyframes ' + MARKER + '-hov-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}'
      + '.' + MARKER + '-hov-list{max-height:min(56vh,470px);overflow-y:auto;padding:2px 20px 4px;position:relative}'
      + '.' + MARKER + '-hov-list::-webkit-scrollbar{width:8px}'
      + '.' + MARKER + '-hov-list::-webkit-scrollbar-thumb{background:rgba(127,127,127,.3);border-radius:4px;'
      + 'border:2px solid transparent;background-clip:content-box}'
      // Rows face the LIST side, mirroring the reference app (its list sits
      // on the RIGHT, so its rows hug the card's right edge). ZCode's list is
      // on the LEFT: rows hug the left — text flush left with the small gray
      // dash leading the line, overflowing ones cutting with an ellipsis at
      // the right end.
      + '.' + MARKER + '-hov-row{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:left;'
      + 'padding:4px 2px 4px 18px;position:relative;color:var(--color-foreground-subtle,#a4a4b0);'
      + 'cursor:pointer;transition:color .12s ease-out}'
      // Hover motion per the reference: no background slab — the row's text
      // brightens AND a short underline indicator slides under it (see the
      // -hover-ind rule below), while the session's CURRENT row keeps a
      // LONGER permanent underline (the reference's hovered bar is shorter
      // than the current one's).
      + '.' + MARKER + '-hov-row:hover{color:var(--color-foreground,#f4f4f8)}'
      + '.' + MARKER + '-hov-row::before{content:"–";position:absolute;left:0;top:4px;color:rgba(127,127,142,.55)}'
      + '.' + MARKER + '-hov-last{font-weight:700;color:var(--color-foreground,#f7f7fb)}'
      + '.' + MARKER + '-hov-last::before{color:rgba(200,200,214,.7)}'
      // the CURRENT row's long indicator — full content width
      + '.' + MARKER + '-hov-last::after{content:"";position:absolute;left:18px;right:2px;bottom:2px;'
      + 'height:1.5px;background:rgba(200,200,214,.4);border-radius:1px}'
      // the sliding HOVER indicator — shorter than the current row's bar,
      // transitions its top as the pointer crosses rows (the "motion")
      + '#' + MARKER + '-hover-ind{position:absolute;left:20px;width:78%;height:1.5px;'
      + 'background:var(--color-foreground,#e9e9f0);border-radius:1px;opacity:0;pointer-events:none;'
      + 'transition:top .14s ease-out,width .14s ease-out,opacity .12s ease-out}'
      + '.' + MARKER + '-hov-hint{padding:5px 2px 3px 18px;text-align:left;font-size:11.5px;'
      + 'color:var(--color-foreground-subtle,#8a8a96)}'
      // --- turn-tick preview: scoped to the ticks' card class ---------------
      // The redesigned surface: a host-popover panel (light/dark/contrast all
      // follow the theme tokens), fine border + soft shadow, 400px window,
      // 34px rows, a narrow accent bar + faint tint on the tick's own turn.
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn{width:min(400px,calc(100vw - 16px));'
      + 'background:var(--color-popover,var(--color-menu,#1e1e27));'
      + 'color:var(--color-popover-foreground,var(--color-foreground,#e7e7ee));'
      + 'border:1px solid var(--color-popover-border,var(--color-border,rgba(127,127,127,.28)));'
      + 'border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.24);'
      + 'font-size:13px;line-height:1.5;padding:6px 0;max-height:calc(100vh - 16px);'
      + 'display:flex;flex-direction:column;overflow:hidden}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-list{padding:2px 6px 4px;'
      + 'min-height:0;overscroll-behavior:contain}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-row{height:34px;min-height:34px;'
      + 'line-height:34px;padding:0 12px;display:block;border-radius:7px;'
      + 'color:var(--color-popover-foreground,var(--color-foreground,#1c1814));'
      + 'transition:background .12s ease-out,color .12s ease-out}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-row::before{content:none}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-row:hover{'
      + 'background:color-mix(in srgb,var(--color-foreground,#888) 8%,transparent);'
      + 'color:var(--color-foreground,#1c1814)}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-row:focus-visible{'
      + 'outline:2px solid color-mix(in srgb,var(--color-primary,#3b5bdb) 72%,transparent);outline-offset:-2px;'
      + 'background:color-mix(in srgb,var(--color-primary,#3b5bdb) 9%,transparent)}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-match{'
      + 'background:color-mix(in srgb,var(--color-primary,#3b5bdb) 10%,transparent);'
      + 'box-shadow:inset 3px 0 0 var(--color-primary,#3b5bdb)}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-last{font-weight:600;'
      + 'color:var(--color-popover-foreground,var(--color-foreground,#1c1814))}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-last::after{content:none}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-hint{padding:6px 12px;'
      + 'font-size:12px;color:var(--color-foreground-subtle,#8a8a96)}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn #' + MARKER + '-hover-ind{display:none}'
      + '#' + MARKER + '-hover-card.' + MARKER + '-hov-turn .' + MARKER + '-hov-list::-webkit-scrollbar-thumb{'
      + 'background:color-mix(in srgb,var(--color-foreground,#888) 22%,transparent)}'
      // keyboard-focus full-title bubble (hover relies on the row's title attr)
      + '.' + MARKER + '-hov-tip{position:fixed;z-index:61;width:max-content;'
      + 'max-width:min(360px,calc(100vw - 16px));max-height:min(240px,calc(100vh - 32px));overflow:hidden;'
      + 'padding:6px 9px;border-radius:8px;'
      + 'background:var(--color-popover,var(--color-menu,#1e1e27));'
      + 'color:var(--color-popover-foreground,var(--color-foreground,#e7e7ee));'
      + 'border:1px solid var(--color-popover-border,var(--color-border,rgba(127,127,127,.28)));'
      + 'box-shadow:0 8px 24px rgba(0,0,0,.24);font-size:12px;line-height:1.5;'
      + 'white-space:normal;word-break:break-word;pointer-events:none}';
    // NOTE: deliberately NO prefers-reduced-motion opt-out here. Measured on
    // the user's machine: the OS ships animations OFF (the media query
    // matches), and honoring it silently swallowed every motion this card
    // ships — the user asked for these effects explicitly. They are tiny
    // (≤160ms fades/slides on a hover overlay), so they stay unconditional.
    if (s.hoverTeardown === zbHoverClean) return; // this closure already owns the page
    // CAPTURE phase throughout: ZCode's React root sits between the sidebar
    // and document and can stopPropagation on bubbled mouseover/mouseout —
    // capture runs top-down and cannot be cut off by anything below document.
    document.addEventListener('mouseover', zbHoverOver, true);
    document.addEventListener('mouseout', zbHoverOut, true);
    document.addEventListener('keydown', zbHoverOnKey, true);
    document.addEventListener('pointerdown', zbHoverOnDown, true);
    document.addEventListener('scroll', zbHoverOnScroll, true);
    document.addEventListener('focusin', zbHoverOnFocusIn, true);
    document.addEventListener('focusout', zbHoverOnFocusOut, true);
    window.addEventListener('resize', zbHoverOnResize);
    s.hoverTeardown = zbHoverClean;
    s.hoverListeners = [zbHoverOver, zbHoverOut, zbHoverOnKey, zbHoverOnDown, zbHoverOnScroll];
    s.hoverFocusIn = zbHoverOnFocusIn;
    s.hoverFocusOut = zbHoverOnFocusOut;
    s.hoverResize = zbHoverOnResize;
  }
  // The duration span is a direct child of the loading row (verified in
  // ZCode's bundle: aria-hidden + font-mono next to the zcode-loading-label).
  function zbIsElapsedSpan(el) {
    return !!(el && el.tagName === 'SPAN' && el.getAttribute('aria-hidden') === 'true'
      && el.parentElement && el.parentElement.getAttribute('data-zcode-chat-loading-animate') === 'true');
  }
  // React keeps exactly ONE text child in that span and updates it via
  // firstChild.nodeValue — our textContent rewrite preserves that shape, so
  // React's fast path then edits OUR text node and the observer strips it
  // again. A rewrite without a decimal matches nothing and writes nothing,
  // so the loop always settles.
  function zbStripElapsed(el) {
    if (!zbIsElapsedSpan(el)) return;
    var t = el.textContent;
    if (t && t.indexOf('.') !== -1) {
      var s = t.replace(/(\\d+)\\.\\d+/g, '$1');
      if (s !== t) el.textContent = s;
    }
  }
  function zbElapsedSweep(root) {
    // document (nodeType 9) and elements both carry querySelectorAll — the
    // install-time call passes document itself.
    if (!root || !root.querySelectorAll) return;
    var spans = root.querySelectorAll('[data-zcode-chat-loading-animate="true"] > span[aria-hidden="true"]');
    for (var si = 0; si < spans.length; si++) zbStripElapsed(spans[si]);
  }
  // --- 标题文件引用 (title file citations) ----------------------------------
  // ZCode auto-generates a session title from the first user message and keeps
  // the message's mention markdown verbatim ("[穿戴引导表单.lua](./script/…)").
  // The message bubble re-parses that markdown into icon+label chips
  // (packages/ui mentions/mentionMarkdown.ts → ConversationUserInputContent),
  // but the sidebar title (TaskTitleOverflowText) is a plain-text component —
  // so the raw markdown leaks. This engine projects the bubble's grammar onto
  // each [data-task-title-copy] span at the DOM level:
  //   · the title's text node is NOT re-parented (React's reconciler keeps a
  //     direct-child reference and would throw removeChild on a moved node);
  //     it is blanked to '' and remembered — React's next title update writes
  //     nodeValue, our characterData observer re-blanks + re-renders;
  //   · a sibling .zb-tc-view layer renders the parsed parts (file/dir chips
  //     reuse the same material-icons assets the bubble uses);
  //   · the marquee's aria-hidden duplicate copy is processed the same way,
  //     and the original span's scrollWidth still measures the chip layer, so
  //     ZCode's own overflow/marquee logic stays intact.
  function zbTcUnescape(s) {
    return String(s == null ? '' : s).replace(/\\\\(.)/g, '$1');
  }
  function zbTcLeaf(path) {
    var p = String(path == null ? '' : path).replace(/\\\\/g, '/').replace(/\\/+$/, '');
    var seg = p.split('/');
    for (var i = seg.length - 1; i >= 0; i--) if (seg[i]) return seg[i];
    return String(path == null ? '' : path);
  }
  // A destination is a local file reference unless it carries a scheme. Anchors
  // (#section) are not files; Windows drive letters look like schemes (C:) but
  // are local; file:// URLs stay local.
  function zbTcLocal(dest) {
    if (!dest) return false;
    if (dest.charAt(0) === '#') return false;
    if (/^[a-zA-Z]:[\\\\/]/.test(dest)) return true;
    if (dest.indexOf('file://') === 0) return true;
    return !/^[a-zA-Z][a-zA-Z\\d+.-]*:/.test(dest);
  }
  function zbTcIconName(path) {
    var leaf = zbTcLeaf(path).toLowerCase();
    if (!leaf) return 'document';
    var dot = leaf.lastIndexOf('.');
    var stem = dot === -1 ? leaf : leaf.slice(0, dot);
    var cands = [leaf, stem];
    var seg = stem;
    while (seg.indexOf('.') !== -1) {
      seg = seg.slice(0, seg.lastIndexOf('.'));
      if (seg) cands.push(seg);
    }
    for (var i = 0; i < cands.length; i++) {
      var hit = TC_NAME_ICONS[cands[i]];
      if (hit) return hit;
    }
    if (dot === -1) return 'document';
    var ext = leaf.slice(dot + 1);
    return TC_EXT_ICONS[ext] || ext || 'document';
  }
  function zbTcSkillLabel(label) {
    var t = String(label || '').trim();
    if (!t || (t.indexOf(' ') !== -1 && t.indexOf('-') === -1 && t.indexOf('_') === -1)) return label;
    var words = t.split(/[-_]/);
    var out = [];
    for (var i = 0; i < words.length; i++) {
      if (!words[i]) continue;
      out.push(words[i].charAt(0).toUpperCase() + words[i].slice(1).toLowerCase());
    }
    return out.length ? out.join(' ') : label;
  }
  // Inline tokens are the same fallback the bubble uses for plain "$skill",
  // "/command", "@subagent" and "#sess_…" text outside markdown links.
  function zbTcInline(parts, seg) {
    if (!seg) return;
    TC_INLINE.lastIndex = 0;
    var cursor = 0;
    var m;
    while ((m = TC_INLINE.exec(seg))) {
      var token = m[2] || '';
      var start = m.index + (m[1] || '').length;
      if (!token) continue;
      if (start > cursor) parts.push({ t: 'text', v: seg.slice(cursor, start) });
      var ch = token.charAt(0);
      if (ch === '$') parts.push({ t: 'skill', label: zbTcSkillLabel(token.slice(1)) });
      else if (ch === '/') parts.push({ t: 'command', label: token.slice(1), cmd: token.slice(1) });
      else if (ch === '@') parts.push({ t: 'subagent', label: token.slice(1) });
      else if (ch === '#') parts.push({ t: 'session', label: token.slice(1) });
      else parts.push({ t: 'text', v: token });
      cursor = start + token.length;
    }
    if (cursor < seg.length) parts.push({ t: 'text', v: seg.slice(cursor) });
  }
  // A mention destination arrives markdown-escaped: Windows separators are
  // doubled ("C:\\\\Users") and parentheses/brackets are backslash-escaped.
  function zbTcHref(dest) {
    return String(dest == null ? '' : dest).replace(/\\\\([\\\\()[\\]<>])/g, '$1');
  }
  // A dangling link only renders when its destination still says "local
  // path": a plain-word tail like "[0](注释" must stay text, not lose 注释.
  function zbTcCutDest(dest) {
    if (!dest) return false;
    if (/^[a-zA-Z]:/.test(dest)) return true;
    if (dest.indexOf('file://') === 0) return true;
    if (dest.charAt(0) === '/' || dest.charAt(0) === '\\\\') return true;
    if (dest.indexOf('./') === 0 || dest.indexOf('../') === 0) return true;
    if (dest.indexOf('.\\\\') === 0 || dest.indexOf('..\\\\') === 0) return true;
    return false;
  }
  // One classifier for complete and truncated links: the grammar follows the
  // bubble's (mentionMarkdown.ts). Returns null when the link is a web URL.
  function zbTcLinkPart(label, dest, cut) {
    var cleanLabel = label.replace(/^@/, '');
    if (/^#(?:sess|session)_[a-zA-Z0-9._-]+$/.test(dest)) {
      return { t: 'session', label: label.replace(/^#/, '') };
    }
    if (dest.indexOf('zcode-element://') === 0) {
      return { t: 'element', label: cleanLabel, dest: dest };
    }
    if (dest.indexOf('plugin://') === 0) {
      return { t: 'plugin', label: cleanLabel, dest: dest };
    }
    if (label.charAt(0) === '$') {
      return { t: 'skill', label: zbTcSkillLabel(label.slice(1)), dest: zbTcHref(dest), cut: !!cut };
    }
    if (cut) {
      if (!zbTcCutDest(dest)) return null;
      if (/[\\\\/]$/.test(dest)) {
        return { t: 'dir', label: zbTcLeaf(cleanLabel) || cleanLabel, dest: zbTcHref(dest), cut: true };
      }
      return { t: 'file', label: zbTcLeaf(cleanLabel) || cleanLabel, dest: zbTcHref(dest), cut: true };
    }
    if (/[\\\\/]$/.test(dest)) {
      return { t: 'dir', label: zbTcLeaf(cleanLabel) || cleanLabel, dest: dest };
    }
    if (zbTcLocal(dest)) {
      return { t: 'file', label: zbTcLeaf(cleanLabel) || cleanLabel, dest: zbTcHref(dest) };
    }
    return null;
  }
  // The remainder after every complete link. ZCode's "..." is the truncation
  // marker, not part of the path: keep it visible, hide only the partial path.
  function zbTcTail(parts, seg) {
    var m = TC_LINK_CUT.exec(seg);
    if (m) {
      var cutLabel = zbTcUnescape(m[1]);
      var cutDest = m[2] || '';
      var marker = '';
      if (cutDest.slice(-3) === '...') marker = '...';
      else if (cutDest.slice(-1) === '…') marker = '…';
      if (marker) cutDest = cutDest.slice(0, cutDest.length - marker.length);
      var part = zbTcLinkPart(cutLabel, cutDest, true);
      if (part) {
        if (m.index > 0) zbTcInline(parts, seg.slice(0, m.index));
        parts.push(part);
        if (marker) parts.push({ t: 'text', v: marker });
        return;
      }
    }
    zbTcInline(parts, seg);
  }
  // The bubble's grammar (mentionMarkdown.ts parseMentionMarkdown), minus the
  // transport-only schemes: any markdown link becomes a colored chip; file
  // chips need a local destination, web links keep their label as plain text.
  function zbTcParts(text) {
    var parts = [];
    var cursor = 0;
    TC_LINK.lastIndex = 0;
    var m;
    while ((m = TC_LINK.exec(text))) {
      var full = m[0] || '';
      if (m.index > cursor) zbTcInline(parts, text.slice(cursor, m.index));
      var label = zbTcUnescape(m[1]);
      var dest = m[2] != null ? m[2] : (m[3] != null ? m[3] : '');
      var part = zbTcLinkPart(label, dest, false);
      parts.push(part || { t: 'text', v: label });
      cursor = m.index + full.length;
    }
    if (cursor < text.length) zbTcTail(parts, text.slice(cursor));
    if (!parts.length) parts.push({ t: 'text', v: text });
    return parts;
  }
  function zbTcHasPart(parts) {
    for (var i = 0; i < parts.length; i++) if (parts[i].t !== 'text') return true;
    return false;
  }
  // --- goal sessions (标题 goal 标记) ---------------------------------------
  // A session started with /goal gets a generated title that no longer carries
  // the command ("/goal 测试" → "测试"), so the sidebar row no longer shows
  // that it is a goal session. The serve's /api/goal-sessions maps session
  // ids → goal status/title; rows in that map get the same goal chip the
  // verbatim "/goal …" titles already render.
  function zbTcGoalRowId(span) {
    var row = span && span.closest ? span.closest('[data-testid^="task-item-"]') : null;
    if (!row) return '';
    var tid = row.getAttribute('data-testid') || '';
    return tid.indexOf('task-item-') === 0 ? tid.slice('task-item-'.length) : '';
  }
  function zbTcGoalOf(span) {
    var S = window.__zcodeBeautify;
    if (!S || !S.goals) return null;
    var id = zbTcGoalRowId(span);
    return (id && S.goals[id]) || null;
  }
  // Only the LEADING command counts as the marker: a title that merely
  // mentions "/goal" later still gets the hook-in front chip.
  function zbTcHasGoalCommand(parts) {
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.t === 'text') {
        if (String(p.v || '').trim() === '') continue;
        return false;
      }
      return p.t === 'command' && String(p.cmd || '').toLowerCase() === 'goal';
    }
    return false;
  }
  function zbTcGoalRefresh(force) {
    var S = window.__zcodeBeautify;
    if (!S || !GOAL_API || Number(S.tcOn) !== 1) return;
    if (S.tcGoalBusy) return;
    var now = Date.now();
    if (!force && S.tcGoalAt && now - S.tcGoalAt < 8000) return;
    S.tcGoalAt = now;
    S.tcGoalBusy = true;
    try {
      fetch(GOAL_API, { cache: 'no-store' })
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(j) {
          S.tcGoalBusy = false;
          if (!j || j.ok !== true || !j.sessions) return;
          var next = j.sessions;
          var changed = JSON.stringify(next) !== JSON.stringify(S.goals || {});
          S.goals = next;
          if (changed) zbTcSweep(document);
        })
        .catch(function() { S.tcGoalBusy = false; });
    } catch (e) { S.tcGoalBusy = false; }
  }
  // A freshly created row's goal target lands in ZCode's db a beat after the
  // session row itself; retry once shortly after so the marker is not stuck
  // until the next poll.
  function zbTcGoalWatch(span) {
    var S = window.__zcodeBeautify;
    if (!S || !GOAL_API || Number(S.tcOn) !== 1) return;
    var id = zbTcGoalRowId(span);
    if (!id) return;
    zbTcGoalRefresh(false);
    if (S.goals && S.goals[id]) return;
    if (!S.tcGoalRetry) S.tcGoalRetry = {};
    if (S.tcGoalRetry[id]) return;
    S.tcGoalRetry[id] = 1;
    setTimeout(function() {
      delete S.tcGoalRetry[id];
      zbTcGoalRefresh(true);
    }, 2000);
  }
  function zbTcGoalStart() {
    var S = window.__zcodeBeautify;
    if (!GOAL_API || S.tcGoalTimer) return;
    S.tcGoalTimer = setInterval(function() { zbTcGoalRefresh(true); }, 15000);
  }
  function zbTcGoalStop() {
    var S = window.__zcodeBeautify;
    if (S.tcGoalTimer) { clearInterval(S.tcGoalTimer); S.tcGoalTimer = null; }
  }
  function zbTcFileIcon(name) {
    var img = document.createElement('img');
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.width = 16;
    img.height = 16;
    img.src = './material-icons/' + (name || 'document') + '.svg';
    img.addEventListener('error', function() {
      var cur = img.getAttribute('src') || '';
      if (cur.indexOf('document.svg') === -1) img.setAttribute('src', './material-icons/document.svg');
      else img.style.display = 'none';
    });
    return img;
  }
  function zbTcRender(view, parts) {
    view.textContent = '';
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.t === 'text') { view.appendChild(document.createTextNode(p.v)); continue; }
      var chip = document.createElement('span');
      chip.className = 'zb-tc';
      chip.setAttribute('data-k', p.t);
      if (p.goalStatus || p.goalTitle) {
        // Injected goal marker: hover reveals the goal state the generated
        // title dropped (status + summary).
        chip.title = 'goal' + (p.goalStatus ? ' · ' + p.goalStatus : '') + (p.goalTitle ? ' · ' + p.goalTitle : '');
      } else if (p.dest) chip.title = p.dest + (p.cut ? '…' : '');
      // A cut destination can lose its extension ("PersonalActivity.l…");
      // the link label is still the complete filename, so icon from it.
      if (p.t === 'file') chip.appendChild(zbTcFileIcon(zbTcIconName((p.cut ? p.label : p.dest) || p.label)));
      else if (p.t === 'dir') chip.appendChild(zbTcFileIcon('folder'));
      else if (p.t === 'command') chip.insertAdjacentHTML('beforeend', p.cmd === 'goal' || p.cmd === 'target' ? TC_SVG.goal : TC_SVG.command);
      else if (TC_SVG[p.t]) chip.insertAdjacentHTML('beforeend', TC_SVG[p.t]);
      var lab = document.createElement('span');
      lab.className = 'zb-tc-t';
      lab.textContent = p.label || '';
      chip.appendChild(lab);
      view.appendChild(chip);
    }
  }
  function zbTcDirectTexts(span) {
    var out = [];
    for (var n = span.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) out.push(n);
    return out;
  }
  function zbTcKids(span) {
    var src = null, view = null;
    for (var n = span.firstElementChild; n; n = n.nextElementSibling) {
      if (n.className === TC_SRC_CLS) src = n;
      else if (n.className === TC_VIEW_CLS) view = n;
    }
    return { src: src, view: view };
  }
  // Read the current title WITHOUT blanking: a node we already blanked keeps
  // its remembered value; a node React just rewrote reports its new text.
  function zbTcRead(span, st) {
    var nodes = zbTcDirectTexts(span);
    var raw = '';
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var rec = null;
      if (st) {
        for (var j = 0; j < st.nodes.length; j++) {
          if (st.nodes[j].n === n) { rec = st.nodes[j]; break; }
        }
      }
      raw += rec && n.nodeValue === '' ? rec.v : (n.nodeValue || '');
    }
    return raw;
  }
  // Adopt the title text node(s), remember their values, and blank them so
  // the chip layer is the only visible title. React keeps writing nodeValue
  // into these same nodes; the observer below picks that up.
  function zbTcCapture(span, st) {
    var nodes = zbTcDirectTexts(span);
    var next = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var rec = null;
      for (var j = 0; j < st.nodes.length; j++) {
        if (st.nodes[j].n === n) { rec = st.nodes[j]; break; }
      }
      if (!rec) {
        if (!n.nodeValue) continue; // empty node: nothing to remember
        rec = { n: n, v: n.nodeValue };
      } else if (n.nodeValue !== '' && n.nodeValue !== rec.v) {
        rec.v = n.nodeValue; // React wrote a fresh title
      }
      next.push(rec);
      if (n.nodeValue !== '') n.nodeValue = '';
    }
    st.nodes = next;
    var raw = '';
    for (var k = 0; k < next.length; k++) raw += next[k].v;
    span.__zbTcText = raw;
    return raw;
  }
  function zbTcRestore(span) {
    var kids = zbTcKids(span);
    var st = span.__zbTc || null;
    if (st) {
      for (var i = 0; i < st.nodes.length; i++) {
        var rec = st.nodes[i];
        if (rec.n.parentNode !== span) continue;
        // A title update may have landed between React's write and our
        // blanking: a non-empty nodeValue is React's newest text — keep it,
        // only fall back to the remembered value for OUR blank''.
        var cur = rec.n.nodeValue;
        var val = cur ? cur : rec.v;
        if (cur !== val) rec.n.nodeValue = val;
      }
    } else if (kids.view || kids.src) {
      // A previous generation left wrappers but no state: put SOMETHING back
      // rather than leaving a blank title.
      var saved = span.__zbTcText || (kids.view ? (kids.view.textContent || '') : '');
      if (saved && !zbTcRead(span, null)) span.textContent = saved;
    }
    if (kids.src) kids.src.remove();
    if (kids.view) kids.view.remove();
    try { delete span.__zbTc; } catch (e) { span.__zbTc = null; }
    span.removeAttribute('data-zb-tc');
  }
  function zbTcProcess(span) {
    if (!span || !span.isConnected) return;
    // Goal map may be stale (new /goal session, or a session that started
    // using the goal command mid-life): refresh in the background — throttled
    // — and let the changed-map sweep re-render.
    zbTcGoalWatch(span);
    var st = span.__zbTc || null;
    var kids = zbTcKids(span);
    var raw = zbTcRead(span, st);
    var parts = zbTcParts(raw);
    var goal = Number(window.__zcodeBeautify.tcOn) === 1 ? zbTcGoalOf(span) : null;
    var needGoal = !!goal && !zbTcHasGoalCommand(parts);
    if (!zbTcHasPart(parts) && !needGoal) {
      if (st) zbTcRestore(span);
      else if (kids.src || kids.view) zbTcRestore(span);
      return;
    }
    if (!st) st = span.__zbTc = { nodes: [], raw: '', rendered: '', view: null };
    raw = zbTcCapture(span, st);
    parts = zbTcParts(raw);
    needGoal = !!goal && !zbTcHasGoalCommand(parts);
    if (needGoal) {
      parts.unshift({
        t: 'command',
        label: 'goal',
        cmd: 'goal',
        goalStatus: goal.status || '',
        goalTitle: goal.title || '',
      });
      // The marker is synthesized, so no source whitespace separates it from
      // the (blanked) title text — add one (collapses with existing spaces).
      parts.splice(1, 0, { t: 'text', v: ' ' });
    }
    var view = kids.view;
    if (!view) {
      view = document.createElement('span');
      view.className = TC_VIEW_CLS;
      span.appendChild(view);
    }
    st.view = view;
    // The render key includes the engine version + goal marker: a map refresh
    // OR a newer engine generation can change the output even when the title
    // text is byte-identical (live hit: TC_VER bump alone left stale renders).
    var key = TC_VER + '\\u0000' + raw + '\\u0000' + (needGoal ? 'g:' + (goal.status || '') + ':' + (goal.title || '') : '');
    if (st.rendered !== key) {
      zbTcRender(view, parts);
      st.raw = raw;
      st.rendered = key;
    }
    if (span.getAttribute('data-zb-tc') !== '1') span.setAttribute('data-zb-tc', '1');
  }
  function zbTcOwner(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.closest) return null;
    if (el.closest('.zb-tc-view')) return null; // our own render churn
    var sp = el.closest(TC_SEL);
    return sp && sp.nodeType === 1 ? sp : null;
  }
  function zbTcQueue(sp) {
    if (!sp || !sp.isConnected) return;
    for (var i = 0; i < tcQueue.length; i++) if (tcQueue[i] === sp) return;
    tcQueue.push(sp);
    if (tcRaf) return;
    tcRaf = true;
    var run = function() {
      tcRaf = false;
      var list = tcQueue;
      tcQueue = [];
      for (var j = 0; j < list.length; j++) {
        try { zbTcProcess(list[j]); } catch (e) {}
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
  function zbTcMutations(muts) {
    for (var i = 0; i < muts.length; i++) {
      var mu = muts[i];
      if (mu.type === 'characterData') {
        var sp = zbTcOwner(mu.target);
        if (sp) zbTcQueue(sp);
        continue;
      }
      var target = mu.target;
      if (target && target.nodeType === 1) {
        if (target.matches && target.matches(TC_SEL)) { zbTcQueue(target); continue; }
        if (target.closest && target.closest('.zb-tc-view')) continue;
      }
      for (var j = 0; j < mu.addedNodes.length; j++) {
        var el = mu.addedNodes[j];
        if (!el || el.nodeType !== 1) continue;
        if (el.matches && el.matches(TC_SEL)) { zbTcQueue(el); continue; }
        // Titles only render inside the sidebar. Skipping chat-area subtrees
        // here matters: streaming re-renders add many elements per frame and a
        // querySelectorAll on each would scan the whole message body.
        if (!el.closest || !el.closest('aside')) continue;
        if (el.querySelectorAll) {
          var inner = el.querySelectorAll(TC_SEL);
          for (var k = 0; k < inner.length; k++) zbTcQueue(inner[k]);
        }
      }
    }
  }
  function zbTcSweep(root) {
    if (!root || !root.querySelectorAll) return;
    var spans = root.querySelectorAll(TC_SEL);
    for (var i = 0; i < spans.length; i++) zbTcProcess(spans[i]);
  }
  function zbTcApply(on) {
    var S = window.__zcodeBeautify;
    if (!on) {
      zbTcGoalStop();
      if (S.tcObs) {
        try { S.tcObs.disconnect(); } catch (e) {}
        S.tcObs = null;
      }
      var live = document.querySelectorAll(TC_SEL);
      for (var i = 0; i < live.length; i++) {
        try { zbTcRestore(live[i]); } catch (e2) {}
      }
      return;
    }
    // Generation handoff (same model as listObs): an observer bound by an
    // older eval keeps firing that generation's closure after a serve
    // restart, so the newest engine must own it.
    if (!S.tcObs || S.tcObsStamp !== TC_VER) {
      if (S.tcObs) {
        try { S.tcObs.disconnect(); } catch (e3) {}
      }
      var obs = new MutationObserver(zbTcMutations);
      obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      S.tcObs = obs;
      S.tcObsStamp = TC_VER;
    }
    // Goal map: initial load now, then a slow poll for sessions that start
    // using /goal after their row was already rendered.
    zbTcGoalStart();
    zbTcGoalRefresh(false);
    zbTcSweep(document);
  }
  function perfSched() {
    if (window.__zcodeBeautify.perfTimer) return;
    window.__zcodeBeautify.perfTimer = setTimeout(function() {
      window.__zcodeBeautify.perfTimer = null;
      if (!window.__zcodeBeautify.perfOn) return;
      try { perfApply(); } catch (e) {}
    }, 250);
  }
  function perfApply() {
    var rows = document.querySelectorAll('.history-message, [class~="group/assistant-turn"]');
    if (!rows.length) return;
    // v2 lifecycle (rebuilt after the 6.2.0 "unrendered stretches" bug):
    // the old engine only ever ADDED marks — baked contain-intrinsic-size
    // went stale on rows that keep growing while skipped, and the (3.18 v4)
    // virtualizer reads those placeholders as real heights — the total
    // height oscillated 8x in one scroll (86762↔10346 px measured). Now:
    //   · NO new marks while a turn is streaming (chat-loading present) and
    //     the LAST row is never marked (it is where the next turn grows);
    //   · rows returning near the viewport are unmarked, so the measurer
    //     always sees live layout where it looks;
    //   · marks only bake heights of STATIC rows (finished content), so the
    //     placeholder the virtualizer reads stays the truth.
    var streaming = !!document.querySelector('[data-testid="chat-loading"]');
    var vh = window.innerHeight || 800;
    // First read flushes any pending layout once; the rest read cached values.
    for (var i = 0; i < rows.length; i++) {
      var el = rows[i];
      if (el.querySelector('[data-testid="chat-loading"]')) continue;
      var r = el.getBoundingClientRect();
      // Well outside the viewport (a full viewport of slack both ways).
      if (r.bottom < -vh || r.top > 2 * vh) {
        if (!streaming && i < rows.length - 1 && el.getAttribute('data-zb-cv') !== '1') {
          el.setAttribute('data-zb-cv', '1');
          el.style.containIntrinsicSize = Math.round(r.width) + 'px ' + Math.round(r.height) + 'px';
          el.style.contentVisibility = 'auto';
        }
      } else if (el.getAttribute('data-zb-cv') === '1') {
        // back near the viewport: drop the marker + placeholder
        el.style.contentVisibility = '';
        el.style.containIntrinsicSize = '';
        el.removeAttribute('data-zb-cv');
      }
    }
  }
  // The composer's first TALL scroll ancestor is the conversation column.
  // (Not the composer itself — it is a small overflow-y-auto editor.)
  function markChatCol() {
    var el = document.querySelector('[contenteditable="true"]');
    el = el && el.parentElement;
    while (el && el !== document.body) {
      var oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.getBoundingClientRect().height > 300) {
        if (!el.classList.contains('zb-chat-col')) el.classList.add('zb-chat-col');
        return;
      }
      el = el.parentElement;
    }
  }
  // --- 两侧拖拽调宽 engine ---------------------------------------------------
  // Two invisible fixed strips hugging the conversation column's edges.
  // Dragging writes --zb-chat-w (px), which the drag tiers read with stock
  // fallbacks. The width persists in localStorage as a PERCENT of the
  // conversation container (DeepSeek's mechanism): maximize/restore rescale
  // the column proportionally on every sync — an absolute px/rem width would
  // pin full-width after a restore and dwarf on maximize. Double-clicking a
  // strip clears it back to the tier fallbacks. Outside the chat (no
  // scroller/holder — settings, route changes) the strips hide.
  // pct (0-100) → applied px for the CURRENT container, clamped to the drag
  // range. Zero-width layouts (jsdom, hidden) yield no usable clamp — caller
  // checks contentW first.
  function zbGripPctToPx(pct, contentW) {
    return Math.max(GRIP_MIN, Math.min(contentW - GRIP_MARGIN, pct / 100 * contentW));
  }
  function zbGripSetPct(pct) {
    var root = document.documentElement;
    var value = pct + '%';
    if (root.style.getPropertyValue('--zb-chat-width-pct') !== value) {
      root.style.setProperty('--zb-chat-width-pct', value);
    }
    root.classList.toggle('zb-chat-width-dragged', true);
  }
  // Width vars: --zb-chat-w is the dragged ceiling; --zb-chat-inset shrinks
  // with it (max(16px, container − W)) so the column can go nearly full
  // width. Only applied on a sane layout (jsdom measures 0 everywhere).
  function zbGripApply(px, contentW, pct) {
    // Hard gate: a non-finite px would write 'NaNpx' into the vars, and an
    // invalid var turns the tiers' width calc into unset → the composer
    // (flex-row child) collapses to min-content while the message holders
    // just fill their block parent. Measured live — never write garbage.
    px = Number(px);
    if (!isFinite(px) || px <= 0) return;
    var rs = document.documentElement.style;
    var v = Math.round(px) + 'px';
    if (rs.getPropertyValue('--zb-chat-w') !== v) rs.setProperty('--zb-chat-w', v);
    if (isFinite(contentW) && contentW > 100) {
      var iv = Math.max(GRIP_MARGIN, Math.round(contentW - px)) + 'px';
      if (rs.getPropertyValue('--zb-chat-inset') !== iv) rs.setProperty('--zb-chat-inset', iv);
      zbGripSetPct(pct ?? 100 * px / contentW);
    }
  }
  function zbGripClear() {
    var rs = document.documentElement.style;
    rs.removeProperty('--zb-chat-w');
    rs.removeProperty('--zb-chat-inset');
    rs.removeProperty('--zb-chat-width-pct');
    document.documentElement.classList.toggle('zb-chat-width-dragged', false);
  }
  function zbGripRestore() {
    var pct = parseFloat(localStorage.getItem(GRIP_KEY));
    var cw = window.__zcodeBeautify.gripContentW || 0;
    if (isFinite(pct) && pct > 0 && pct <= 100 && cw > 100) {
      zbGripApply(zbGripPctToPx(pct, cw), cw, pct);
    } else {
      zbGripClear();
    }
  }
  function zbGripClean() {
    var gl = document.getElementById(MARKER + '-grip-l');
    var gr = document.getElementById(MARKER + '-grip-r');
    if (gl) gl.remove();
    if (gr) gr.remove();
    if (window.__zcodeBeautify.gripObs) {
      try { window.__zcodeBeautify.gripObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.gripObs = null;
    }
    if (window.__zcodeBeautify.gripRO) {
      try { window.__zcodeBeautify.gripRO.disconnect(); } catch (e) {}
      window.__zcodeBeautify.gripRO = null;
    }
    if (window.__zcodeBeautify.gripWinResize) {
      window.removeEventListener('resize', window.__zcodeBeautify.gripWinResize);
      window.__zcodeBeautify.gripWinResize = null;
    }
    if (window.__zcodeBeautify.gripKeydown) {
      document.removeEventListener('keydown', window.__zcodeBeautify.gripKeydown);
      window.__zcodeBeautify.gripKeydown = null;
    }
    window.__zcodeBeautify.gripCleanup = null;
    if (window.__zcodeBeautify.gripRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(window.__zcodeBeautify.gripRaf);
    }
    window.__zcodeBeautify.gripRaf = 0;
    document.documentElement.classList.remove('zb-grip-active');
    // A drag whose pointerup was lost (capture dropped, route torn down
    // mid-drag) must not survive the cleanup: it would keep zbGripSched
    // silenced and block the fallback-var restore forever.
    window.__zcodeBeautify.gripDrag = null;
    zbGripClear();
    window.__zcodeBeautify.gripScroller = null;
    window.__zcodeBeautify.gripHolder = null;
    window.__zcodeBeautify.gripContentW = 0;
    // The position cache MUST die with the strips: a fresh mount creates new
    // elements with empty inline styles, and a stale "already written" cache
    // would suppress the repositioning forever (measured live: remounted
    // grips stuck at their off-screen CSS defaults).
    window.__zcodeBeautify.gripPos = null;
  }
  // Analytic strip positioning DURING a drag: the column grows symmetrically
  // around its pointerdown-time center, so each edge is cl0/cr0 ± half the
  // applied width delta — zero layout reads (getBoundingClientRect would
  // force a synchronous layout of the just-invalidated conversation on every
  // step). The full zbGripSync re-baselines everything on pointerup.
  function zbGripFollow(d) {
    var gl = document.getElementById(MARKER + '-grip-l');
    var gr = document.getElementById(MARKER + '-grip-r');
    if (!gl || !gr || !d) return;
    var px = parseFloat(document.documentElement.style.getPropertyValue('--zb-chat-w'));
    if (!isFinite(px) || px <= 0) return;
    var dw = px - d.w0;
    var glk = String(Math.round(d.cl0 - dw / 2) - 4);
    if (gl.style.left !== glk + 'px') gl.style.left = glk + 'px';
    var grk = String(Math.round(d.cr0 + dw / 2) - 5);
    if (gr.style.left !== grk + 'px') gr.style.left = grk + 'px';
  }
  function zbGripSched() {
    // While a drag is active the drag path owns positioning (zbGripFollow);
    // MO/RO storms from the re-rendering conversation must not queue syncs.
    if (window.__zcodeBeautify.gripDrag) return;
    if (window.__zcodeBeautify.gripRaf) return;
    window.__zcodeBeautify.gripRaf = requestAnimationFrame(function() {
      window.__zcodeBeautify.gripRaf = 0;
      if (window.__zcodeBeautify.dragOn) {
        try { zbGripSync(); } catch (e) {}
      }
    });
  }
  function zbGripFindTimeline() {
    var timelines = document.querySelectorAll(V4_TIMELINE);
    var firstVisible = null;
    for (var i = 0; i < timelines.length; i++) {
      var timeline = timelines[i];
      if (!timeline.clientWidth || !timeline.clientHeight) continue;
      if (timeline.closest('[data-pane-id][data-focused="true"]')) return timeline;
      if (!firstVisible) firstVisible = timeline;
    }
    return firstVisible;
  }
  function zbGripSync() {
    var gl = document.getElementById(MARKER + '-grip-l');
    var gr = document.getElementById(MARKER + '-grip-r');
    if (!gl || !gr || window.__zcodeBeautify.gripDrag) return;
    // Self-heal: garbage vars left by ANY older engine generation (they all
    // shared window.__zcodeBeautify and their observers could outlive them)
    // make the tiers' width calc invalid → composer min-content collapse.
    var rs0 = document.documentElement.style;
    for (var vi = 0; vi < 2; vi++) {
      var vn = vi === 0 ? '--zb-chat-w' : '--zb-chat-inset';
      var vv = rs0.getPropertyValue(vn);
      if (vv && !isFinite(parseFloat(vv))) rs0.removeProperty(vn);
    }
    var prevScroller = window.__zcodeBeautify.gripScroller;
    var scroller = zbGripFindTimeline() || prevScroller;
    if (!scroller || !scroller.isConnected || (!scroller.clientWidth && scroller.matches(V4_TIMELINE))) {
      // Older renderers without the timeline marker use the composer's
      // first tall scroll ancestor.
      scroller = null;
      var ed = document.querySelector('[contenteditable="true"]');
      var p = ed && ed.parentElement;
      while (p && p !== document.body) {
        var oy = getComputedStyle(p).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && p.getBoundingClientRect().height > 300) { scroller = p; break; }
        p = p.parentElement;
      }
    }
    if (scroller !== prevScroller) {
      window.__zcodeBeautify.gripScroller = scroller;
      if (window.__zcodeBeautify.gripRO) {
        try { window.__zcodeBeautify.gripRO.disconnect(); } catch (e) {}
        window.__zcodeBeautify.gripRO = null;
      }
      if (scroller && typeof ResizeObserver !== 'undefined') {
        try {
          var ro = new ResizeObserver(function() { zbGripSched(); });
          ro.observe(scroller);
          window.__zcodeBeautify.gripRO = ro;
        } catch (e2) {}
      }
    }
    var holder = scroller && scroller.querySelector(LEGACY_COLUMNS);
    var legacy = !!holder;
    if (!holder && scroller && scroller.matches(V4_TIMELINE)) holder = scroller.querySelector(V4_COLUMNS);
    var container = holder && holder.closest('[class~="@container/conversation"]');
    if (container && container.clientWidth < (legacy ? 864 : V4_WIDTH_BREAKPOINT)) holder = null;
    window.__zcodeBeautify.gripHolder = holder;
    // Content width the holder's percentage width resolves against (parent
    // content box) — the inset var derives from it. Cached for pointermove's
    // upper clamp.
    var contentW = 0;
    if (holder && holder.parentElement) {
      var par = holder.parentElement;
      var pcs = getComputedStyle(par);
      contentW = par.clientWidth - (parseFloat(pcs.paddingLeft) || 0) - (parseFloat(pcs.paddingRight) || 0);
      if (!isFinite(contentW) || contentW < 0) contentW = 0;
    }
    window.__zcodeBeautify.gripContentW = contentW;
    // The stored drag width is a percent of THIS container — re-derived on
    // every sync so maximize/restore (and any container resize) rescale the
    // column proportionally instead of pinning an absolute px width.
    var storedPct = parseFloat(localStorage.getItem(GRIP_KEY));
    var hasStoredWidth = isFinite(storedPct) && storedPct > 0 && storedPct <= 100;
    if (hasStoredWidth && contentW > 100) {
      zbGripApply(zbGripPctToPx(storedPct, contentW), contentW, storedPct);
    } else {
      zbGripClear();
      // A focused narrow pane or a hidden chat has no drag geometry, but
      // any other wide pane can still use the saved percentage in CSS.
      if (hasStoredWidth) zbGripSetPct(storedPct);
    }
    var sr = scroller ? scroller.getBoundingClientRect() : null;
    var hr = holder ? holder.getBoundingClientRect() : null;
    if (!scroller || !holder || !sr || !hr || hr.width < 40 || sr.height < 80) {
      if (gl.style.display !== 'none') { gl.style.display = 'none'; gr.style.display = 'none'; }
      return;
    }
    if (gl.style.display === 'none') { gl.style.display = ''; gr.style.display = ''; }
    // Write styles only on change — this sync runs on every rAF-coalesced
    // mutation tick while streaming.
    var gs = window.__zcodeBeautify.gripPos || (window.__zcodeBeautify.gripPos = {});
    var lt = Math.round(sr.top) + '|' + Math.round(sr.height) + '|' + Math.round(hr.left);
    if (gs.l !== lt) {
      gs.l = lt;
      gl.style.top = sr.top + 'px';
      gl.style.height = sr.height + 'px';
      gl.style.left = (Math.round(hr.left) - 4) + 'px';
    }
    var rt = Math.round(sr.top) + '|' + Math.round(sr.height) + '|' + Math.round(hr.right);
    if (gs.r !== rt) {
      gs.r = rt;
      gr.style.top = sr.top + 'px';
      gr.style.height = sr.height + 'px';
      gr.style.left = (Math.round(hr.right) - 5) + 'px';
    }
  }
  function zbGripEsc(e) {
    var d = window.__zcodeBeautify.gripDrag;
    if (e.key === 'Escape' && d && d.cancel) d.cancel();
  }
  function zbGripWire(g, isRight) {
    if (g.__zbGrip) return;
    g.__zbGrip = true;
    g.addEventListener('pointerdown', function(e) {
      if (e.button !== 0 || !window.__zcodeBeautify.dragOn) return;
      var holder = window.__zcodeBeautify.gripHolder;
      if (!holder || !holder.isConnected) return;
      e.preventDefault();
      // Hygiene: a previous drag whose pointerup was lost must not linger —
      // it would keep the observers silenced and the vars pinned mid-drag.
      // cancel() itself nulls gripDrag and restores the tier fallbacks.
      var stale = window.__zcodeBeautify.gripDrag;
      if (stale && stale.cancel) {
        try { stale.cancel(); } catch (e0) {}
      }
      // ONE layout read for the whole drag: the holder rect anchors both the
      // start width and the analytic edge positions zbGripFollow derives.
      var hr = holder.getBoundingClientRect();
      var d = { x0: e.clientX, w0: hr.width, cl0: hr.left, cr0: hr.right, q: 0 };
      d.cancel = function() {
        if (window.__zcodeBeautify.gripDrag !== d) return;
        window.__zcodeBeautify.gripDrag = null;
        zbGripRestore();
        g.classList.remove('zb-grip-drag');
        document.documentElement.classList.remove('zb-grip-active');
        zbGripSync();
      };
      window.__zcodeBeautify.gripDrag = d;
      try { g.setPointerCapture(e.pointerId); } catch (err) {}
      g.classList.add('zb-grip-drag');
      document.documentElement.classList.add('zb-grip-active');
    });
    g.addEventListener('pointermove', function(e) {
      var d = window.__zcodeBeautify.gripDrag;
      if (!d) return;
      // Symmetric growth: the column stays centered, so a 1px pointer move
      // widens it by 2px from either edge. The var write is cheap and runs
      // synchronously — rAF is throttled to zero in occluded windows, and a
      // drag must never depend on it. Updates are QUANTIZED to GRIP_STEP
      // (8 pointer px = 16 width px): each step costs the virtualizer a full
      // re-measure of the conversation, so per-pointermove updates reflow the
      // whole list 60×/s and the drag stutters (user-measured jank).
      var q = Math.round((e.clientX - d.x0) / GRIP_STEP);
      if (q === d.q) return;
      d.q = q;
      var w = d.w0 + q * GRIP_STEP * 2 * (isRight ? 1 : -1);
      if (!isFinite(w)) return;
      var cw = window.__zcodeBeautify.gripContentW;
      if (!isFinite(cw) || cw <= 100) {
        cw = window.__zcodeBeautify.gripScroller ? window.__zcodeBeautify.gripScroller.clientWidth : 0;
        if (!isFinite(cw) || cw <= 100) cw = (window.innerWidth || 1920) - 2 * GRIP_MARGIN;
      }
      var maxW = cw - GRIP_MARGIN;
      if (maxW < GRIP_MIN) maxW = GRIP_MIN;
      zbGripApply(Math.max(GRIP_MIN, Math.min(maxW, Math.round(w))), cw);
      zbGripFollow(d);
    });
    var up = function() {
      var d = window.__zcodeBeautify.gripDrag;
      if (!d) return;
      window.__zcodeBeautify.gripDrag = null;
      // Persist as a percent of the container (DeepSeek mechanism): the next
      // sync re-derives px from the live container, so maximize/restore
      // rescale proportionally. pxApplied is already drag-clamped, so the
      // pct lands inside the valid range by construction.
      var pxApplied = parseFloat(document.documentElement.style.getPropertyValue('--zb-chat-w'));
      if (!isFinite(pxApplied) || pxApplied <= 0) pxApplied = d.w0;
      var cwUp = window.__zcodeBeautify.gripContentW;
      if (isFinite(cwUp) && cwUp > 100) {
        var pctUp = Math.max(5, Math.min(100, Math.round(pxApplied / cwUp * 10000) / 100));
        try { localStorage.setItem(GRIP_KEY, String(pctUp)); } catch (e2) {}
      }
      g.classList.remove('zb-grip-drag');
      document.documentElement.classList.remove('zb-grip-active');
      zbGripSync();
    };
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', function() {
      var d = window.__zcodeBeautify.gripDrag;
      if (d && d.cancel) d.cancel();
    });
    // Double-click resets: the dragged width is gone, the tier fallbacks
    // (原生 or 消息流宽度档位) rule again on the next sync.
    g.addEventListener('dblclick', function() {
      try { localStorage.removeItem(GRIP_KEY); } catch (e3) {}
      zbGripClear();
      zbGripSync();
    });
  }

  // --- user message bubble look (聊天气泡) -----------------------------------
  // Targets the stable v4 data attribute (not Tailwind class hashes) and
  // color-mixes the live --color-* tokens, so a Monet re-theme restyles the
  // bubble with no re-injection. preset "default" removes the rules entirely
  // (stock bubble); unknown presets degrade the same way. BUB/BUB_ROW/RECIPES
  // are declared at the TOP of this body (fast-path ordering — see there).
  function applyBubbleLook() {
    if (typeof CHAT_UI !== 'undefined' && !CHAT_UI) return;
    var B;
    try { B = JSON.parse(BUBBLE); } catch (e) { return; }
    var st = document.getElementById(MARKER + '-bubble-style');
    // "custom" keeps the style even with empty CSS: the base rules below
    // (radius/max-width/alignment) still apply, driven by the sliders.
    if (!B || B.preset === 'default' || (B.preset !== 'custom' && !RECIPES[B.preset])) {
      if (st) st.remove();
      return;
    }
    if (!st) {
      st = document.createElement('style');
      st.id = MARKER + '-bubble-style';
      (document.head || document.documentElement).appendChild(st);
    }
    var r = Math.max(2, Math.round(B.radius || 12));
    // Tail keeps its stock 2px corner on the aligned edge; left mirrors it.
    var corners = B.align === 'left' ? '2px ' + r + 'px ' + r + 'px ' + r + 'px' : r + 'px 2px ' + r + 'px ' + r + 'px';
    st.textContent = ':root{--zb-bubble-tint:' + (Math.max(0, Math.min(100, B.tint || 0)) / 100)
      + ';--zb-bubble-radius:' + corners
      + ';--zb-bubble-maxw:' + Math.max(40, Math.min(90, B.width || 70)) + '%'
      + ';--zb-bubble-align:' + (B.align === 'left' ? 'flex-start' : 'flex-end') + '}'
      + BUB + '{border-radius:var(--zb-bubble-radius)!important;max-width:var(--zb-bubble-maxw)!important}'
      + BUB_ROW + '{align-items:var(--zb-bubble-align)!important}'
      + (B.preset === 'custom' ? CUSTOM_CSS : RECIPES[B.preset]);
  }

  // --- session-list running indicator (运行中图标) -----------------------------
  // Sidebar task rows show a spinning lucide LoaderIcon in their leading slot
  // while a session streams. The loading state exists in TWO renderers, both
  // anchored by data-testid^="task-item-": the plain/timeline list wraps the
  // svg in a span that carries animate-spin, grouped rows put animate-spin on
  // the svg itself. Lucide draws with currentColor strokes, so color:transparent
  // erases the stock glyph and a background paints the user image in its
  // place; spin=false drops the rotation (animated GIFs bring their own).
  // 运行完成标志 (完成未读点) and 出错标志 are separate slots: the plain
  // renderer marks them with data-unread-indicator / data-error-indicator;
  // grouped rows carry no attribute, so we anchor their Tailwind dot classes
  // (bg-sky-500 / bg-destructive + size-1.5) — brittle across ZCode updates,
  // but the worst case is the stock dot staying visible.
  // mode "default" or a missing image removes the loading rules; the terminal
  // slots live independently of mode.
  function applySpinnerLook() {
    if (typeof CHAT_UI !== 'undefined' && !CHAT_UI) return;
    var S;
    try { S = JSON.parse(SPIN); } catch (e) { return; }
    var loadingOn = S && S.mode === 'image' && S.image;
    var unreadOn = S && S.unreadImage;
    var errorOn = S && S.errorImage;
    var st = document.getElementById(MARKER + '-spinner-style');
    if (!loadingOn && !unreadOn && !errorOn) {
      if (st) st.remove();
      return;
    }
    if (!st) {
      st = document.createElement('style');
      st.id = MARKER + '-spinner-style';
      (document.head || document.documentElement).appendChild(st);
    }
    var size = Math.max(10, Math.min(24, Math.round(S.size || 16)));
    var ITEM = '[data-testid^="task-item-"]';
    var css = '';
    if (loadingOn) {
      var svg = ITEM + ' span.animate-spin > svg,' + ITEM + ' svg.animate-spin';
      css += svg + '{width:' + size + 'px!important;height:' + size + 'px!important;'
        + 'color:transparent!important;'
        + 'background:url("' + S.image + '") center/contain no-repeat!important;}';
      if (!S.spin) {
        css += ITEM + ' span.animate-spin,' + ITEM + ' svg.animate-spin{animation:none!important}';
      }
    }
    // A dot is an empty span painted by background-color: clear the color,
    // stretch it to the icon size and paint the image instead. The outer
    // 16px slot is a centered flex box, so an enlarged dot stays centered.
    function slotCss(sel, url) {
      return sel + '{width:' + size + 'px!important;height:' + size + 'px!important;'
        + 'background-color:transparent!important;'
        + 'background-image:url("' + url + '")!important;'
        + 'background-size:contain!important;background-position:center!important;'
        + 'background-repeat:no-repeat!important}';
    }
    if (unreadOn) {
      css += slotCss(ITEM + ' [data-unread-indicator="true"],' + ITEM + ' span.bg-sky-500.size-1\\\\.5', S.unreadImage);
    }
    if (errorOn) {
      css += slotCss(ITEM + ' [data-error-indicator="true"],' + ITEM + ' span.bg-destructive.size-1\\\\.5', S.errorImage);
    }
    st.textContent = css;
  }

  // 会话底部加载图标: ZCode 3.18 renders the conversation footer's status row
  // as [data-testid="chat-loading"] with the glyph inside
  // [data-chat-loading-icon="true"] (a brand-colored orbit svg). CSS-only
  // swap — React re-renders this row constantly while streaming, so DOM
  // surgery would fight the reconciler.
  //   classic: repaint the PRE-3.18 pixel wave — nine dots in a 3×3 grid
  //     (13px, 1.3px gaps), the ring pulsing clockwise (950ms cycle,
  //     110ms per-dot stagger, order 0,1,2,5,8,7,6,3), center dot static.
  //     Implemented as nine radial-gradient tiles; each dot's alpha rides a
  //     @property-registered number so the wave animates without extra DOM.
  //   image: paint the user picture over the glyph; optional CSS rotation.
  function applyLoadLook() {
    if (typeof CHAT_UI !== 'undefined' && !CHAT_UI) return;
    var L;
    try { L = JSON.parse(LOAD); } catch (e) { return; }
    var st = document.getElementById(MARKER + '-load-style');
    var mode = L && (L.mode === 'classic' || L.mode === 'image') ? L.mode : 'default';
    if (mode === 'image' && !L.image) mode = 'default';
    if (mode === 'default') {
      if (st) st.remove();
      var stale = document.querySelectorAll('.' + MARKER + '-ld-grid');
      for (var si = 0; si < stale.length; si++) stale[si].remove();
      if (window.__zcodeBeautify.loadObs) {
        try { window.__zcodeBeautify.loadObs.disconnect(); } catch (e) {}
        window.__zcodeBeautify.loadObs = null;
      }
      return;
    }
    if (!st) {
      st = document.createElement('style');
      st.id = MARKER + '-load-style';
      (document.head || document.documentElement).appendChild(st);
    }
    var ICON = '[data-chat-loading-icon="true"]';
    var size = Math.max(10, Math.min(28, Math.round(L.size || 16)));
    var css = '';
    // Sweep any injected pixel grids from a previous classic run first —
    // the default/image styles below must not coexist with them.
    var grids = document.querySelectorAll('.' + MARKER + '-ld-grid');
    for (var gi = 0; gi < grids.length; gi++) grids[gi].remove();
    if (mode === 'classic') {
      // Faithful port of upstream's pre-3.18 ChatLoadingPixels (zai-org/ZCode,
      // sync a60ba6a7): a 13px 3×3 grid of nine rounded dots, ring order
      // [0,1,2,5,8,7,6,3] each pulsing with a 110ms-per-step stagger (950ms
      // cycle, ease-in-out, peak at 35% with a 1.08 scale pop, dark themes
      // peak at full opacity), center dot static at .07. The 6.1.1 attempt
      // faked this with @property-driven gradient layers — dots rendered dim
      // and mushy; the real one is nine ELEMENTS animating opacity+transform,
      // so that is what we mount (a MutationObserver re-mounts after React
      // rebuilds the row).
      var isDark = /(^|\\s)(dark|theme-zai-dark)(\\s|$)/.test(document.documentElement.className || '');
      css += '.' + MARKER + '-ld-grid{display:grid!important;grid-template-columns:repeat(3,1fr)!important;'
        + 'grid-template-rows:repeat(3,1fr)!important;gap:1.3px!important;width:13px!important;height:13px!important;'
        + 'flex:none!important;color:var(--color-foreground,rgba(200,200,205,.9))!important}'
      // NO !important on the dot rules: an author !important BEATS CSS
      // animations in the cascade (and an !important animation shorthand
      // resets animation-delay, killing the ring stagger) — the 6.1.3 dots
      // rendered as a static dim grid because opacity:.15!important froze
      // the keyframes out. Namespaced selectors need no boosting anyway.
        + '.' + MARKER + '-ld-dot{width:100%;height:100%;border-radius:1px;'
        + 'background:currentColor;opacity:.15;'
        + 'animation:' + MARKER + '-ld-on 950ms ease-in-out infinite}'
        + '.' + MARKER + '-ld-dot.zb-ld-center{opacity:.07;animation:none}'
        + '@keyframes ' + MARKER + '-ld-on{0%,100%{opacity:.15;transform:scale(1)}'
        + '35%{opacity:' + (isDark ? '1' : '.75') + ';transform:scale(1.08)}}'
        // Ring delays: child index → ORBIT position × 110ms (center = child 5).
        + '.' + MARKER + '-ld-dot:nth-child(2){animation-delay:110ms}'
        + '.' + MARKER + '-ld-dot:nth-child(3){animation-delay:220ms}'
        + '.' + MARKER + '-ld-dot:nth-child(4){animation-delay:770ms}'
        + '.' + MARKER + '-ld-dot:nth-child(6){animation-delay:330ms}'
        + '.' + MARKER + '-ld-dot:nth-child(7){animation-delay:660ms}'
        + '.' + MARKER + '-ld-dot:nth-child(8){animation-delay:550ms}'
        + '.' + MARKER + '-ld-dot:nth-child(9){animation-delay:440ms}'
        // Hide the stock 3.18 glyph; our grid is a flex child of its slot.
        + ICON + '>*:not(.' + MARKER + '-ld-grid){display:none!important}';
      zbLdMount();
      if (!window.__zcodeBeautify.loadObs) {
        var ldPend = false;
        var ldObs = new MutationObserver(function() {
          if (ldPend) return;
          ldPend = true;
          requestAnimationFrame(function() { ldPend = false; zbLdMount(); });
        });
        ldObs.observe(document.documentElement, { childList: true, subtree: true });
        window.__zcodeBeautify.loadObs = ldObs;
      }
    } else {
      if (window.__zcodeBeautify.loadObs) {
        try { window.__zcodeBeautify.loadObs.disconnect(); } catch (e) {}
        window.__zcodeBeautify.loadObs = null;
      }
      css += ICON + '>*{display:none!important}'
        + ICON + '{width:' + size + 'px!important;height:' + size + 'px!important;'
        + 'background:url("' + L.image + '") center/contain no-repeat!important}';
      if (L.spin) {
        css += ICON + '{animation:zb-ld-rot 1s linear infinite!important}'
          + '@keyframes zb-ld-rot{to{transform:rotate(360deg)}}';
      }
    }
    st.textContent = css;
  }

  // Mounts the classic pixel grid into every live chat-loading icon slot that
  // does not carry one yet. Idempotent; called on every applyLoadLook pass and
  // from the rAF-coalesced MutationObserver (React recreates the row per turn).
  function zbLdMount() {
    var icons = document.querySelectorAll('[data-chat-loading-icon="true"]');
    for (var ii = 0; ii < icons.length; ii++) {
      var host = icons[ii];
      if (host.querySelector('.' + MARKER + '-ld-grid')) continue;
      var g = document.createElement('span');
      g.className = MARKER + '-ld-grid';
      g.setAttribute('aria-hidden', 'true');
      for (var k = 0; k < 9; k++) {
        var d = document.createElement('i');
        d.className = MARKER + '-ld-dot' + (k === 4 ? ' zb-ld-center' : '');
        g.appendChild(d);
      }
      host.appendChild(g);
    }
  }

  // --- 会话列表分页 (sidebar list paging) ------------------------------------
  // ZCode's ProjectTaskRows hardcodes the project card's session list to
  // "first 5 rows, +5 per 显示更多 click" with no way back. This re-implements
  // the paging on top of React's own list instead of patching it: rows beyond
  // the wanted count get an inline display:none, extra rows are render-ahead
  // by CLICKING the native 显示更多 button (the limit lives in React state —
  // clicking is the only sanctioned way to move it), and an optional 收起
  // control snaps the visible window back to the initial count. The whole
  // machine is idempotent and re-runs from a childList-only MutationObserver,
  // so React rebuilds (mount, limit growth, row swaps) re-converge on their
  // own. Scope: containers under [data-testid="virtual-project-tasks"] only —
  // the pinned / timeline / unread sections keep their stock behaviour.
  function zbListRows(container) {
    var out = [];
    var kids = container.children;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      // Row wrappers are plain divs; our toolbar div carries the marker attr
      // and the empty state ("还没有会话") is never a paged row.
      if (k.tagName === 'DIV' && !k.hasAttribute('data-zb-list-bar') && k.getAttribute('data-testid') !== 'project-no-tasks') out.push(k);
    }
    return out;
  }

  function zbListClean() {
    if (window.__zcodeBeautify.listObs) {
      try { window.__zcodeBeautify.listObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.listObs = null;
    }
    var st = document.getElementById(MARKER + '-list-style');
    if (st) st.remove();
    var hosts = document.querySelectorAll('[data-testid="virtual-project-tasks"]');
    for (var i = 0; i < hosts.length; i++) {
      var bars = hosts[i].querySelectorAll('[data-zb-list-bar]');
      for (var b = 0; b < bars.length; b++) bars[b].remove();
      var lists = hosts[i].querySelectorAll('[data-zb-paging]');
      for (var l = 0; l < lists.length; l++) {
        lists[l].removeAttribute('data-zb-paging');
        var rows = lists[l].children;
        for (var r = 0; r < rows.length; r++) {
          if (rows[r].style && rows[r].style.display === 'none') rows[r].style.display = '';
        }
      }
    }
  }

  function applyListPaging() {
    if (typeof CHAT_UI !== 'undefined' && !CHAT_UI) return;
    var L;
    try { L = JSON.parse(LIST); } catch (e) { return; }
    var init = Math.max(0, Math.round(Number(L && L.initial) || 0));
    if (init <= 0) { zbListClean(); return; }
    // Publish to SLOTS, never to closures: the observer created by an earlier
    // generation keeps firing this generation's scans (same pattern as
    // hoverSide/hoverMax) — closures here would go stale on config edits.
    window.__zcodeBeautify.listInit = init;
    window.__zcodeBeautify.listStep = Math.max(1, Math.round(Number(L && L.step) || 5));
    window.__zcodeBeautify.listCollapse = Number(L && L.collapse) === 1;
    window.__zcodeBeautify.listShowTotal = Number(L && L.showTotal) === 1;
    window.__zcodeBeautify.listCollapseAll = Number(L && L.collapseAll) === 1;

    // Static rule: the native button is replaced by our toolbar row. Its
    // element STAYS in the DOM (display:none) — render-ahead clicks it.
    var stEl = document.getElementById(MARKER + '-list-style');
    if (!stEl) {
      stEl = document.createElement('style');
      stEl.id = MARKER + '-list-style';
      (document.head || document.documentElement).appendChild(stEl);
    }
    // Bars built without a native template (a list too short to ever mount
    // 显示更多, or a rebuild after render-ahead retired it) hold plain
    // <button>s that inherit the container's 16px — the native ghost button
    // is 14px (--text-ui-base), so 显示更多/收起 used to grow next to the
    // 12px count. It also carries ml-8.5 (34px), which lines the toolbar up
    // with the row icons; without it the fallback sat flush against the
    // sidebar edge. [data-zb-list-fallback] marks exactly those buttons.
    var listCss = '[data-zb-paging] > button[data-task-list-show-more]{display:none!important}'
      + '[data-zb-list-bar] > button[data-zb-list-fallback]{font-family:inherit;font-size:var(--text-ui-base,14px);font-weight:400;line-height:1.5;color:var(--color-foreground-subtlest,inherit);background:transparent;border:0;padding:0;margin:0 0 0 calc(var(--spacing,0.25rem) * 8.5);cursor:pointer}'
      + '[data-zb-list-bar] > button[data-zb-list-fallback]:hover{color:var(--color-foreground,inherit)}';
    if (stEl.textContent !== listCss) stEl.textContent = listCss;

    // A container is the DEEPEST element whose relevant children are session
    // rows: either it owns the native paging button directly, or every div
    // child is a py-px row wrapper (toolbar/empty-state excluded). A fixed
    // DEPTH would break — CollapsibleContent grows an extra animation wrapper
    // after a collapse/expand cycle, moving the list one layer down (live:
    // depth-3 candidates became the pl-2 wrapper, whose container child got
    // paged as if it were a row). The "every div child is py-px" constraint
    // also keeps the pl-2 wrapper itself out: it owns the worktree-creating
    // py-px rows PLUS the non-py-px container div, so it never qualifies.
    function qualifies(c) {
      if (c.querySelector(':scope > button[data-task-list-show-more]')) return true;
      var kids = c.children;
      var saw = false;
      for (var k = 0; k < kids.length; k++) {
        var el = kids[k];
        if (el.hasAttribute('data-zb-list-bar')) continue;
        if (el.tagName !== 'DIV') return false;
        if (el.getAttribute('data-testid') === 'project-no-tasks') continue;
        if (String(el.className || '').indexOf('py-px') === -1) return false;
        saw = true;
      }
      return saw;
    }

    function zbListToolbar(container, state) {
      var native = container.querySelector(':scope > button[data-task-list-show-more]');
      var rows = zbListRows(container);
      // 显示更多 stays available whenever React still offers a page OR rows
      // are hidden locally: once render-ahead lifted the React limit past the
      // total the native button unmounts for good — without the second
      // condition a 收起 would leave the hidden rows unreachable.
      var needMore = Boolean(native) || rows.length > state.visible;
      var needCollapse = window.__zcodeBeautify.listCollapse && state.visible > window.__zcodeBeautify.listInit;
      // 还有 N 条: once the native button is retired the mounted row count IS
      // the total, so the still-hidden count is exact — the indicator reads
      // rows.length - visible and shrinks per 显示更多 click until it
      // disappears at full reveal. While React still offers pages we have not
      // pulled, the settled count is unknown and the indicator stays hidden
      // (showTotal render-aheads to that end on every scan).
      var needTotal = window.__zcodeBeautify.listShowTotal && !native && rows.length > state.visible;
      var bar = container.querySelector(':scope > div[data-zb-list-bar]');
      if (!needMore && !needCollapse && !needTotal) {
        if (bar) bar.remove();
        return;
      }
      var zh = (document.documentElement.lang || '').indexOf('zh') === 0;
      if (!bar) {
        bar = document.createElement('div');
        bar.setAttribute('data-zb-list-bar', '1');
        bar.style.display = 'flex';
        bar.style.alignItems = 'center';
        bar.style.gap = '12px';
        // Clone the native ghost button so the look tracks ZCode's own styles
        // (classes ship whatever theme tokens the row buttons use).
        var tpl = native ? native.cloneNode(true) : null;
        if (tpl) tpl.removeAttribute('data-task-list-show-more');
        var more = tpl || document.createElement('button');
        if (!tpl) more.setAttribute('data-zb-list-fallback', '1');
        more.type = 'button';
        more.textContent = native && native.textContent ? native.textContent : (zh ? '显示更多' : 'Show more');
        more.setAttribute('data-zb-list-more', '1');
        more.addEventListener('click', function() {
          state.visible += window.__zcodeBeautify.listStep;
          applyListContainer(container);
        });
        var less = (tpl ? tpl.cloneNode(true) : document.createElement('button'));
        if (!tpl) less.setAttribute('data-zb-list-fallback', '1');
        // tpl === more here, so the clone above also copied MORE's marker.
        less.removeAttribute('data-zb-list-more');
        less.type = 'button';
        less.textContent = (zh ? '收起' : 'Show less');
        less.setAttribute('data-zb-list-less', '1');
        less.addEventListener('click', function() {
          // collapseAll (default): one click snaps back to the initial count;
          // otherwise each 收起 steps back by the step size, floor at initial.
          state.visible = window.__zcodeBeautify.listCollapseAll
            ? window.__zcodeBeautify.listInit
            : Math.max(window.__zcodeBeautify.listInit, state.visible - window.__zcodeBeautify.listStep);
          applyListContainer(container);
        });
        var total = document.createElement('span');
        total.setAttribute('data-zb-list-total', '1');
        total.style.opacity = '0.65';
        // Auxiliary scale: the span inherits the row font otherwise, which
        // reads bigger than the ghost buttons and wraps inside the narrow
        // sidebar column (共 162 条 broke across lines).
        total.style.fontSize = '12px';
        total.style.whiteSpace = 'nowrap';
        total.style.flexShrink = '0';
        bar.appendChild(more);
        bar.appendChild(total);
        bar.appendChild(less);
      } else {
        // Refresh the cloned label from the live native button (locale swaps).
        var moreBtn = bar.querySelector('[data-zb-list-more]');
        if (moreBtn && native && native.textContent && moreBtn.textContent !== native.textContent) {
          moreBtn.textContent = native.textContent;
        }
        // A bar built by an older generation predates the total indicator —
        // graft the span in, or the count below would silently no-op forever.
        var tot = bar.querySelector('[data-zb-list-total]');
        if (!tot) {
          tot = document.createElement('span');
          tot.setAttribute('data-zb-list-total', '1');
          tot.style.opacity = '0.65';
          tot.style.fontSize = '12px';
          tot.style.whiteSpace = 'nowrap';
          tot.style.flexShrink = '0';
          var mref = bar.querySelector('[data-zb-list-more]');
          if (mref && mref.nextSibling) bar.insertBefore(tot, mref.nextSibling);
          else bar.appendChild(tot);
        } else {
          // Grafted-or-not, keep the style at the current values (an older
          // generation's span may carry stale inline styles).
          tot.style.opacity = '0.65';
          tot.style.fontSize = '12px';
          tot.style.whiteSpace = 'nowrap';
          tot.style.flexShrink = '0';
        }
      }
      // A bar built by an older generation holds plain classless buttons and
      // would keep inheriting the container's 16px until the page reloads —
      // mark them so the stylesheet above restyles them in place.
      var fbBtns = bar.querySelectorAll(':scope > button[data-zb-list-more],:scope > button[data-zb-list-less]');
      for (var fb = 0; fb < fbBtns.length; fb++) {
        if (!String(fbBtns[fb].className || '').trim() && fbBtns[fb].getAttribute('data-zb-list-fallback') !== '1') {
          fbBtns[fb].setAttribute('data-zb-list-fallback', '1');
        }
      }
      var moreB = bar.querySelector('[data-zb-list-more]');
      if (moreB) moreB.style.display = needMore ? '' : 'none';
      var lessB = bar.querySelector('[data-zb-list-less]');
      if (lessB) lessB.style.display = needCollapse ? '' : 'none';
      var totB = bar.querySelector('[data-zb-list-total]');
      if (totB) {
        var label = needTotal ? (zh ? '还有 ' + (rows.length - state.visible) + ' 条' : (rows.length - state.visible) + ' more') : '';
        if (totB.textContent !== label) totB.textContent = label;
        totB.style.display = needTotal ? '' : 'none';
      }
      // Keep the toolbar the LAST child (React appends new rows at the end).
      if (container.lastElementChild !== bar) container.appendChild(bar);
    }

    function applyListContainer(container) {
      var SLOTS = window.__zcodeBeautify;
      var state = container.__zbListVis;
      if (!state) state = container.__zbListVis = { visible: SLOTS.listInit, baseInit: SLOTS.listInit };
      // A config edit re-baselines: the new initial is the collapsed position
      // every list should show (an expanded position from the old setting
      // would otherwise linger until the page reloads).
      if (state.baseInit !== SLOTS.listInit) {
        state.baseInit = SLOTS.listInit;
        state.visible = SLOTS.listInit;
      }
      var rows = zbListRows(container);
      if (!rows.length) return;
      // Render-ahead: while fewer rows are mounted than wanted, click the
      // (hidden) native button — React raises its own limit by pageSize each
      // time. Discrete clicks flush synchronously; the cap only bounds a
      // pathological no-op loop, the observer self-heals any deferral.
      // showTotal needs the exact total, which only exists once every row is
      // mounted (React's hasMore gate) — with it on, render-ahead runs to the
      // end of the list (native retires) instead of stopping at visible.
      var guard = 0;
      var native = container.querySelector(':scope > button[data-task-list-show-more]');
      while (native && (SLOTS.listShowTotal || rows.length < state.visible) && guard < 400) {
        native.click();
        guard++;
        rows = zbListRows(container);
        native = container.querySelector(':scope > button[data-task-list-show-more]');
      }
      for (var r = 0; r < rows.length; r++) {
        var want = r < state.visible ? '' : 'none';
        if (rows[r].style.display !== want) rows[r].style.display = want;
      }
      if (container.getAttribute('data-zb-paging') !== 'on') container.setAttribute('data-zb-paging', 'on');
      zbListToolbar(container, state);
    }

    function scan() {
      var cands = document.querySelectorAll('[data-testid="virtual-project-tasks"] div');
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i];
        if (qualifies(c)) {
          applyListContainer(c);
        } else if (c.getAttribute('data-zb-paging') === 'on') {
          // Stale marking (structure changed, or a pre-fix generation paged
          // the wrong element): undo the takeover so nothing stays hidden.
          c.removeAttribute('data-zb-paging');
          var kids = c.children;
          for (var k = 0; k < kids.length; k++) {
            if (kids[k].style && kids[k].style.display === 'none') kids[k].style.display = '';
          }
          delete c.__zbListVis;
        }
      }
    }

    scan();
    // Generation handoff: an observer bound by an OLDER eval keeps firing that
    // generation's scan closure (its addScriptToEvaluateOnNewDocument entry
    // outlives serve restarts). Evict it so the live observer always belongs
    // to the newest generation's code (same model as the hover-card rebinding).
    if (!window.__zcodeBeautify.listObs || window.__zcodeBeautify.listObsStamp !== LIST_VER) {
      if (window.__zcodeBeautify.listObs) {
        try { window.__zcodeBeautify.listObs.disconnect(); } catch (e) {}
        window.__zcodeBeautify.listObs = null;
      }
      var listPend = false;
      var listKick = function() {
        if (listPend) return;
        listPend = true;
        requestAnimationFrame(function() { listPend = false; scan(); });
      };
      var obs = new MutationObserver(function(muts) {
        // Cheap pre-filter: only mutations touching a paging host matter —
        // chat-area ticks (100ms elapsed text updates) must not force a
        // sidebar rescan every frame.
        for (var m = 0; m < muts.length; m++) {
          var added = muts[m].addedNodes;
          for (var n = 0; n < added.length; n++) {
            var el = added[n];
            if (el && el.closest && el.closest('[data-testid="virtual-project-tasks"]')) { listKick(); return; }
          }
        }
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      window.__zcodeBeautify.listObs = obs;
      window.__zcodeBeautify.listObsStamp = LIST_VER;
    }
  }

  // Playback lifecycle, visibility handling and the stall watchdog are
  // installed at the TOP of this body (zbInstallLifecycle) so every push —
  // including the fast paths — carries the current controller. Nothing to do
  // here; a second copy would stack event listeners.

  // Persist for the panel's self-heal path (best effort; large wallpapers may
  // exceed the localStorage quota, in which case only the CSS is saved).
  // Scene videos are never persisted: the src is a serve URL and the loop
  // file itself would blow the quota.
  try {
    localStorage.setItem(MARKER + ':css', ${JSON.stringify(payload.css)});
    localStorage.setItem(MARKER + ':wallpaper', ${JSON.stringify(payload.wallpaperDataUri ?? "")});
  } catch (e) {}
  };
  var zbDisabled = function() {
    try { if (localStorage.getItem(MARKER + ':disabled') === '1') return true; } catch (e) {}
    return !!(window.__zcodeBeautify && window.__zcodeBeautify.disabled);
  };
  var zbRunBody = function() {
    var bodyAt = (window.performance && performance.now) ? performance.now() : Date.now();
    runBootstrapBody();
    if (window.__zcodeBeautify) {
      var t = window.__zcodeBeautify.timing || (window.__zcodeBeautify.timing = {});
      t.navStartMs = bodyAt - ZB_NAV_T0;
      t.bootstrapMs = ((window.performance && performance.now) ? performance.now() : Date.now()) - bodyAt;
    }
  };
  var zbMountPending = function() {
    var fn = window.__zcodeBeautify && window.__zcodeBeautify.pendingBootstrap;
    window.__zcodeBeautify.pendingBootstrap = null;
    if (typeof fn === 'function' && !zbDisabled()) fn();
  };
  var zbClearStartupWait = function() {
    if (window.__zcodeBeautify.startupMO) {
      try { window.__zcodeBeautify.startupMO.disconnect(); } catch (e) {}
      window.__zcodeBeautify.startupMO = null;
    }
    if (window.__zcodeBeautify.startupTimer) {
      clearTimeout(window.__zcodeBeautify.startupTimer);
      window.__zcodeBeautify.startupTimer = null;
    }
    if (window.__zcodeBeautify.startupCheckTimer) {
      clearTimeout(window.__zcodeBeautify.startupCheckTimer);
      window.__zcodeBeautify.startupCheckTimer = null;
    }
  };
  // Coalesce the startup-screen probe to at most once per 32 ms: the observer
  // sees every class/child mutation while React mounts, and an unthrottled
  // getComputedStyle per record is a needless main-thread tax during boot.
  var zbScheduleStartupCheck = function() {
    if (window.__zcodeBeautify.startupCheckTimer) return;
    window.__zcodeBeautify.startupCheckTimer = setTimeout(function() {
      window.__zcodeBeautify.startupCheckTimer = null;
      if (!window.__zcodeBeautify || zbDisabled()) return;
      if (!inStartupScreen()) { zbClearStartupWait(); zbMountPending(); }
    }, 32);
  };
  var runBootstrap = function() {
    if (!window.__zcodeBeautify) window.__zcodeBeautify = {};
    if (zbDisabled()) return;
    if (!STARTUP_CLEAN || !inStartupScreen()) {
      zbClearStartupWait();
      window.__zcodeBeautify.pendingBootstrap = null;
      zbRunBody();
      return;
    }
    // Every eval replaces the pending body, so a newer serve generation wins
    // over the closure an older registration armed. Idempotent: one MO only.
    window.__zcodeBeautify.pendingBootstrap = zbRunBody;
    if (!window.__zcodeBeautify.startupMO) {
      var mo = new MutationObserver(zbScheduleStartupCheck);
      window.__zcodeBeautify.startupMO = mo;
      mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    if (!window.__zcodeBeautify.startupTimer) {
      window.__zcodeBeautify.startupTimer = setTimeout(function() {
        window.__zcodeBeautify.startupTimer = null;
        if (zbDisabled()) return;
        // Hard cap: a startup screen that never clears must not suppress the
        // look forever. Mount even if the probe still says "startup".
        zbClearStartupWait();
        zbMountPending();
      }, MAX_STARTUP_WAIT_MS);
    }
  };
  // The addScriptToEvaluateOnNewDocument registration replays at document
  // creation, where documentElement is still null — appending the style or
  // wallpaper there throws and kills the run before anything mounts. Wait
  // for the parser to produce a root element (a few ms at most).
  if (document.documentElement) runBootstrap();
  else {
    var zbWaitMount = function() {
      if (!window.__zcodeBeautify) window.__zcodeBeautify = {};
      if (zbDisabled()) return;
      if (document.documentElement) runBootstrap();
      else setTimeout(zbWaitMount, 10);
    };
    zbWaitMount();
  }
})();`;
}

/** Removes everything the bootstrap script created. */
/**
 * Build version of the 会话列表分页 engine inside the bootstrap. The final
 * identity check compares it against window.__zcodeBeautify.listStamp so a
 * serve restart shipping FIXED paging code re-runs applyListPaging even when
 * css/chat/list keys are unchanged (older generations' registrations re-run
 * first and would otherwise mask the fix). Bump on any paging-code change.
 */
export const LIST_PAGING_VER = 9;

export function buildResetScript(
  marker = "zcode-beautify",
  opts: { disable?: boolean } = {}
): string {
  return `(function(){
  // Playback teardown FIRST: unpause is not enough — the decoder must be
  // released and every pending transition callback retired before the layer
  // is detached. Without this a reset could leave a hidden <video> decoding
  // (or a late promote resurrecting the wallpaper) after the look is gone.
  (function(){
    // WebGL2 renderer: stop scheduling, restore the native picture and release
    // programs/textures/FBO/VAO + canvas before anything else is detached.
    try { if (window.__zcodeBeautify && window.__zcodeBeautify.wallpaperRender) window.__zcodeBeautify.wallpaperRender.destroy(); } catch (e) {}
    var wp = document.getElementById(${JSON.stringify(marker)} + '-wallpaper');
    if (wp) wp.querySelectorAll('video').forEach(function(v){
      try { v.pause(); } catch (e) {}
      try { v.removeAttribute('src'); v.load(); } catch (e) {}
    });
    var S = window.__zcodeBeautify;
    if (!S) return;
    if (S.playCleanup) { try { S.playCleanup(); } catch (e) {} S.playCleanup = null; }
    S.playVer = null;
    if (S.watchdog) { clearInterval(S.watchdog); S.watchdog = null; }
    if (S.transitionTimers) {
      S.transitionTimers.forEach(function(t){ clearTimeout(t); });
      S.transitionTimers = [];
    }
    S.finishFade = null;
    S.lastClock = -1;
    S.stallCount = 0;
    S.lastLoadAt = 0;
  })();
  document.getElementById(${JSON.stringify(marker)} + '-style')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-fade-style')?.remove();
  document.getElementById(${JSON.stringify(WALLPAPER_GL_CANVAS_ID)})?.remove();
  document.getElementById(${JSON.stringify(WALLPAPER_GL_STYLE_ID)})?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-wallpaper')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-backdrop')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-chatlook-style')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-bubble-style')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-spinner-style')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-load-style')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-list-style')?.remove();
  // Prism 主题 teardown: stop the glow rAF, timers/observers, caret overlay,
  // ripples and every data-zb-prism-* attribute.
  try { window.__zbPrismEngine?.destroy?.(); } catch (e) {}
  document.querySelectorAll('.' + ${JSON.stringify(marker)} + '-ld-grid').forEach(function(n){n.remove()});
  // 会话列表分页 teardown: toolbars, container attrs and the inline row hides.
  document.querySelectorAll('[data-zb-list-bar]').forEach(function(n){n.remove()});
  document.querySelectorAll('[data-zb-paging]').forEach(function(n){
    n.removeAttribute('data-zb-paging');
    n.querySelectorAll(':scope > div').forEach(function(r){ if (r.style.display === 'none') r.style.display = ''; });
  });
  document.getElementById(${JSON.stringify(marker)} + '-frost')?.remove();
  document.getElementById(${JSON.stringify(marker)} + '-zonemask')?.remove();
  // 标题文件引用 teardown: the sidebar title's text node was blanked in place
  // and a chip layer rendered beside it — restore the raw text and drop the
  // layer, or removing only the CSS would leave empty-looking titles.
  document.querySelectorAll('[data-zb-tc]').forEach(function(n){
    var st = n.__zbTc;
    if (st && st.nodes) {
      st.nodes.forEach(function(rec){
        if (rec.n.parentNode !== n) return;
        var cur = rec.n.nodeValue;
        var val = cur ? cur : rec.v; // keep a newer React write; restore our blank'
        if (cur !== val) rec.n.nodeValue = val;
      });
    } else if (n.__zbTcText && !n.textContent) {
      n.textContent = n.__zbTcText;
    }
    n.querySelectorAll(':scope > .zb-tc-view,:scope > .zb-tc-src').forEach(function(c){ c.remove(); });
    n.removeAttribute('data-zb-tc');
    try { delete n.__zbTc; } catch (e) {}
  });
  // The bootstrap persists the CSS/wallpaper for the panel's offline self-heal;
  // a reset that left them would let the look walk right back after restart.
  try { localStorage.removeItem(${JSON.stringify(marker)} + ':css'); } catch (e) {}
  try { localStorage.removeItem(${JSON.stringify(marker)} + ':wallpaper'); } catch (e) {}
  if (window.__zcodeBeautify) {
    window.__zcodeBeautify.cssText = null; window.__zcodeBeautify.videoSrc = null;
    window.__zcodeBeautify.wpImg = null; window.__zcodeBeautify.finishFade = null;
    window.__zcodeBeautify.chatKey = null;
    window.__zcodeBeautify.chatStamp = null;
    window.__zcodeBeautify.dragOn = false;
    window.__zcodeBeautify.gripCleanup?.();
    window.__zcodeBeautify.bubbleKey = null;
    window.__zcodeBeautify.spinnerKey = null;
    window.__zcodeBeautify.loadKey = null;
    window.__zcodeBeautify.listKey = null;
    window.__zcodeBeautify.listStamp = null;
    if (window.__zcodeBeautify.chatObs) {
      try { window.__zcodeBeautify.chatObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.chatObs = null;
    }
    if (window.__zcodeBeautify.elapsedObs) {
      try { window.__zcodeBeautify.elapsedObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.elapsedObs = null;
    }
    if (window.__zcodeBeautify.loadObs) {
      try { window.__zcodeBeautify.loadObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.loadObs = null;
    }
    if (window.__zcodeBeautify.listObs) {
      try { window.__zcodeBeautify.listObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.listObs = null;
    }
    if (window.__zcodeBeautify.tcObs) {
      try { window.__zcodeBeautify.tcObs.disconnect(); } catch (e) {}
      window.__zcodeBeautify.tcObs = null;
    }
    if (window.__zcodeBeautify.tcGoalTimer) {
      clearInterval(window.__zcodeBeautify.tcGoalTimer);
      window.__zcodeBeautify.tcGoalTimer = null;
    }
    window.__zcodeBeautify.tcObsStamp = null;
    // A startup waiter armed by a previous injection must die with this
    // generation: without this, disabling the plugin while the client is
    // still on its startup screen lets the parked bootstrap fire when the
    // screen clears and repaint the look after the teardown.
    if (window.__zcodeBeautify.startupMO) {
      try { window.__zcodeBeautify.startupMO.disconnect(); } catch (e) {}
      window.__zcodeBeautify.startupMO = null;
    }
    if (window.__zcodeBeautify.startupTimer) {
      clearTimeout(window.__zcodeBeautify.startupTimer);
      window.__zcodeBeautify.startupTimer = null;
    }
    if (window.__zcodeBeautify.startupCheckTimer) {
      clearTimeout(window.__zcodeBeautify.startupCheckTimer);
      window.__zcodeBeautify.startupCheckTimer = null;
    }
    window.__zcodeBeautify.pendingBootstrap = null;
    if (window.__zcodeBeautify.panelMO) {
      try { window.__zcodeBeautify.panelMO.disconnect(); } catch (e) {}
      window.__zcodeBeautify.panelMO = null;
    }
    if (window.__zcodeBeautify.panelTimer) {
      clearTimeout(window.__zcodeBeautify.panelTimer);
      window.__zcodeBeautify.panelTimer = null;
    }
    if (window.__zcodeBeautify.panelCheckTimer) {
      clearTimeout(window.__zcodeBeautify.panelCheckTimer);
      window.__zcodeBeautify.panelCheckTimer = null;
    }
    window.__zcodeBeautify.pendingPanel = null;
  }
${opts.disable ? `  // 停用（与「还原外观」不同）：留下持久禁用标记，旧代
  // addScriptToEvaluateOnNewDocument 在下次 reload 时自检退出；同时把面板
  // 本体、浮层和它自己的定时器一并收掉。新 serve 启动注入前会清掉标记。
  try { localStorage.setItem(${JSON.stringify(marker + ":disabled")}, '1'); } catch (e) {}
  document.querySelectorAll('[id^="' + ${JSON.stringify(marker)} + '-"]').forEach(function(n){ n.remove(); });
  document.querySelectorAll('body > .zb-we-pop, body > .zb-dd-pop').forEach(function(n){ n.remove(); });
  try { (window.__zbTimers || []).forEach(function(t){ clearInterval(t); }); window.__zbTimers = []; } catch (e) {}
  if (window.__zcodeBeautify) window.__zcodeBeautify.disabled = true;
` : ''}})();`;
}
