/**
 * `serve` mode: a localhost-only control API plus persistent injection
 * sessions.
 *
 * The injected settings panel (src/panel) talks to this API to read and change
 * the live configuration. Injection connections are held open so that
 * Page.addScriptToEvaluateOnNewDocument keeps re-running across renderer
 * reloads for as long as this process lives — no polling reinjection needed
 * while a session is healthy.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  CdpConnection,
  buildResetScript,
  isUpdaterTarget,
  listTargets,
  pickRendererTargets,
} from "./cdp.js";
import { buildPayload, DEFAULT_CONFIG, isLibraryWallpaperPath, normalizeBubbleLook, normalizeChatLoadLook, normalizeChatLook, normalizeFabLook, normalizeListPaging, normalizeTaskSpinnerLook, resolveSpinnerImageRef, type BeautifyConfig, type RotationConfig, type RotationEntry, type RotationMode, type RotationPlan } from "./inject.js";
import { normalizeComponentLook } from "./componentLook.js";
import { normalizePrism } from "./prism.js";
import { mergeWallpaperRender, normalizeWallpaperRender, sanitizeWallpaperRenderPatch, mergeWallpaperEffects, normalizeWallpaperEffects, sanitizeWallpaperEffectsPatch } from "./wallpaperRender.js";
import { loadWallpaper, extractPalette, type WallpaperAssets } from "./monet.js";
import { themeFromSourceColor, argbFromRgb } from "@material/material-color-utilities";
import { buildPanelScript } from "../panel/panelScript.js";
import { VERSION, FORK_URL, cmpVersion } from "../version.js";
import { dataDir, loadConfig, saveConfig, updateConfig } from "./launch.js";
import { boundedSend, clearTheme, evaluateChecked, publishTheme, themeSnapshot, type ThemeSession } from "./themeSession.js";
import { fallbackCdpPorts, target as appTarget } from "./target.js";
import { cleanupLaunchEntries, markExperimentalDisabled } from "./experimental.js";
import { hostPluginDisabled } from "./pluginGate.js";
import { sendMediaFile } from "./media.js";
import { importScene, MissingDependencyError, type SceneImportResult } from "./scenePipeline.js";
import { listWeWallpapers, resolveWePreview, weDirForPath, weTitleForPath } from "./weLibrary.js";
import { getInstallGuide, checkFfmpeg } from "./dependencyCheck.js";
import { execFileP, openFolderCommand } from "./exec.js";
import { scenesCacheRoot } from "./cacheManager.js";
import { readGoalSessions, readSessionPreview, sessionDbPath } from "./sessionStore.js";
import { forRenderer } from "./cdp.js";
import { attachCodexPanel, codexFileUrl } from "./codexBridge.js";
import { installationId } from "./codexInstallation.js";
import { codexPanelProbe } from "./codexBridge.js";
import type { RepairReport } from "./launchers.js";

const MAX_WALLPAPER_BYTES = 20 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_WALLPAPER_BYTES + 1024 * 1024;
const POLL_MS = 1500;
/** Startup/injection cadence: a window that appears right after launch must
 *  not wait a full idle poll before it gets its wallpaper and FAB. */
const POLL_FAST_MS = 150;
/** How long the fast cadence survives without progress (app closed, injection
 *  failing) before it settles back to the idle 1.5 s probe. */
const POLL_BURST_MS = 30_000;
/**
 * How long a running serve stays dormant after the host plugin is switched
 * off, waiting for a quick re-enable (plugin manager off→on) before it exits.
 * ZCode does not relaunch the MCP process of an existing session on re-enable,
 * so without this grace a quick toggle could not bring the daemon back; the
 * MCP-side watchdog covers re-enables after this window / across restarts.
 */
const HOST_DISABLE_GRACE_MS = (() => {
  const raw = Number(process.env.ZCODE_BEAUTIFY_HOST_DISABLE_GRACE_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 2 * 60_000;
})();

export interface ServeOptions {
  cdpPort: number;
  apiPort: number;
}

interface HeldSession extends ThemeSession {
  conn: CdpConnection;
  panelReady?: boolean;
  documentRevision?: number;
}


// Decoded image + extracted theme, reused across slider updates so the panel
// feels instant. A small LRU (not a single slot): rotation and library clicks
// alternate between several wallpapers and a single slot re-decoded on every
// switch.
type AssetVersion = Pick<fs.Stats, "mtimeMs" | "ctimeMs" | "size">;
const assetsCache = new Map<string, { version: AssetVersion; assets: WallpaperAssets }>();
const pendingAssets = new Map<string, Promise<WallpaperAssets>>();

function sameVersion(left: AssetVersion, right: AssetVersion): boolean {
  return left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs && left.size === right.size;
}

function rememberAssets(file: string, version: AssetVersion, assets: WallpaperAssets): void {
  assetsCache.delete(file);
  assetsCache.set(file, { version, assets });
  if (assetsCache.size > 6) {
    assetsCache.delete(assetsCache.keys().next().value as string);
  }
}

/**
 * Cross-process Monet cache. Every serve restart used to re-decode the
 * wallpaper with jimp before the first injection (实测: ~235 ms for a single
 * 89 KB PNG; seconds for a 4K JPEG). The extracted theme/focus and the
 * processed data URI depend only on the source file, so persist them beside
 * the wallpaper library and skip the decoder on the next start.
 *
 * Keyed by resolved source path, invalidated by mtime+size, written
 * asynchronously after injection so the disk write never delays the first
 * paint. A schema bump discards old shapes.
 */
const ASSET_CACHE_SCHEMA = 4;
const ASSET_CACHE_MAX_DATA_URI = 12 * 1024 * 1024;
const ASSET_CACHE_MAX_FILES = 12;

function assetCacheFile(sourcePath: string): string {
  const key = crypto.createHash("sha1").update(path.resolve(sourcePath).toLowerCase()).digest("hex");
  return path.join(dataDir(), "assets", key + ".json");
}

function readAssetCache(sourcePath: string, version: AssetVersion, includeDataUri: boolean): WallpaperAssets | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(assetCacheFile(sourcePath), "utf8")) as {
      schema?: number;
      sourcePath?: string;
      mtimeMs?: number;
      ctimeMs?: number;
      size?: number;
      assets?: { dataUri?: string; sourceArgb?: number; focus?: WallpaperAssets["focus"] };
    };
    if (raw?.schema !== 3 && raw?.schema !== ASSET_CACHE_SCHEMA) return undefined;
    if (raw.sourcePath !== path.resolve(sourcePath) || raw.mtimeMs !== version.mtimeMs || raw.size !== version.size) return undefined;
    if (raw.schema === ASSET_CACHE_SCHEMA && raw.ctimeMs !== version.ctimeMs) return undefined;
    const cached = raw.assets;
    if (!cached || typeof cached.sourceArgb !== "number" || !cached.focus) return undefined;
    if ((cached.dataUri !== undefined || raw.schema === 3) && (typeof cached.dataUri !== "string" || !cached.dataUri)) return undefined;
    // TonalPalette/Scheme are class instances with methods — JSON would strip
    // tone()/etc. Rebuild the theme from the cached source ARGB (pure math,
    // ~1 ms) instead of persisting the instance.
    return {
      dataUri: includeDataUri ? cached.dataUri : undefined,
      sourceArgb: cached.sourceArgb,
      focus: cached.focus,
      theme: themeFromSourceColor(cached.sourceArgb),
    };
  } catch {
    return undefined;
  }
}

function writeAssetCache(sourcePath: string, version: AssetVersion, assets: WallpaperAssets): void {
  try {
    if (assets.dataUri && assets.dataUri.length > ASSET_CACHE_MAX_DATA_URI) return;
    const file = assetCacheFile(sourcePath);
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    const body = JSON.stringify({
      schema: ASSET_CACHE_SCHEMA,
      sourcePath: path.resolve(sourcePath),
      mtimeMs: version.mtimeMs,
      ctimeMs: version.ctimeMs,
      size: version.size,
      assets: {
        dataUri: assets.dataUri,
        sourceArgb: assets.sourceArgb,
        focus: assets.focus,
      },
    });
    fs.promises.mkdir(path.dirname(file), { recursive: true })
      .then(() => fs.promises.writeFile(temporary, body))
      .then(() => fs.promises.rename(temporary, file))
      .then(() => pruneAssetCache())
      .catch(() => fs.promises.rm(temporary, { force: true }).catch(() => {}));
  } catch {
    /* cache is best effort */
  }
}

async function pruneAssetCache(): Promise<void> {
  try {
    const dir = path.join(dataDir(), "assets");
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile() && e.name.endsWith(".json"));
    if (files.length <= ASSET_CACHE_MAX_FILES) return;
    const withTime = await Promise.all(files.map(async (e) => {
      const full = path.join(dir, e.name);
      const st = await fs.promises.stat(full).catch(() => undefined);
      return { full, at: st?.mtimeMs ?? 0 };
    }));
    withTime.sort((a, b) => a.at - b.at);
    for (const f of withTime.slice(0, withTime.length - ASSET_CACHE_MAX_FILES)) {
      await fs.promises.rm(f.full, { force: true }).catch(() => {});
    }
  } catch {
    /* no cache dir yet */
  }
}

// --- palette thumbs -----------------------------------------------------------
// jimp is a pure-JS decoder: an 8K wallpaper takes ~4s and blows its decode
// memory cap (the switch then silently loses the theme — or worse). ffmpeg
// downscales to a tiny thumb once; jimp only ever decodes that.
let ffmpegPathCache: string | undefined;
async function ffmpegPath(): Promise<string | undefined> {
  if (ffmpegPathCache !== undefined) return ffmpegPathCache || undefined;
  const st = await checkFfmpeg();
  ffmpegPathCache = st.ok && st.path ? st.path : "";
  return ffmpegPathCache || undefined;
}

function thumbDir(): string {
  return path.join(dataDir(), "thumbs");
}

/** The file Monet should sample: a generated thumb when possible, else the original. */
async function themeThumbFor(source: string): Promise<string> {
  if (!isInsideDataDir(source)) return source;
  const thumb = path.join(thumbDir(), path.basename(source) + ".jpg");
  try {
    if (!fs.existsSync(thumb) || fs.statSync(thumb).mtimeMs < fs.statSync(source).mtimeMs) {
      const exe = await ffmpegPath();
      if (!exe) return source;
      fs.mkdirSync(thumbDir(), { recursive: true });
      await execFileP(exe, ["-y", "-hide_banner", "-loglevel", "error", "-i", source, "-vf", "scale=160:-2", "-frames:v", "1", "-q:v", "4", thumb], { timeout: 20_000 });
    }
    return fs.existsSync(thumb) ? thumb : source;
  } catch {
    return source; // no ffmpeg / decode trouble: fall back to the original
  }
}

/** Applies the pinned theme color (🎨 lock) over extracted assets — cheap,
 *  recomputed on every call so pinning/unpinning never serves a stale theme. */
function withPinnedTheme(assets: WallpaperAssets, config: BeautifyConfig): WallpaperAssets {
  const hex = config.themeColor;
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return assets;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return { ...assets, theme: themeFromSourceColor(argbFromRgb(r, g, b)) };
}

async function loadAssetVersion(sourcePath: string, version: AssetVersion, includeDataUri: boolean, analysis?: WallpaperAssets): Promise<WallpaperAssets> {
  const existing = analysis ?? readAssetCache(sourcePath, version, includeDataUri);
  if (existing && (!includeDataUri || existing.dataUri)) {
    rememberAssets(sourcePath, version, existing);
    return existing;
  }
  const sample = isLibraryWallpaperPath(sourcePath) ? await themeThumbFor(sourcePath) : sourcePath;
  const assets = await loadWallpaper(sample, undefined, includeDataUri, existing);
  if (!sameVersion(version, fs.statSync(sourcePath))) throw new Error("Wallpaper changed during decoding");
  rememberAssets(sourcePath, version, assets);
  writeAssetCache(sourcePath, version, assets);
  return assets;
}

async function loadSourceAssets(wallpaperPath: string, config: BeautifyConfig): Promise<WallpaperAssets> {
  const video = config.mediaType === "video";
  if (video && !fs.existsSync(wallpaperPath)) throw new Error("Missing wallpaper video");
  const sourcePath = path.resolve(video ? path.join(path.dirname(wallpaperPath), "poster.jpg") : wallpaperPath);
  const includeDataUri = config.wallpaperVisible && !config.sceneVideoUrl && !isLibraryWallpaperPath(wallpaperPath);
  const version = fs.statSync(sourcePath);
  const cached = assetsCache.get(sourcePath);
  const current = cached && sameVersion(cached.version, version) ? cached.assets : undefined;
  if (current && (!includeDataUri || current.dataUri)) {
    rememberAssets(sourcePath, version, current);
    return current;
  }
  const key = JSON.stringify([sourcePath, version.mtimeMs, version.ctimeMs, version.size, includeDataUri]);
  let pending = pendingAssets.get(key);
  if (!pending) {
    pending = loadAssetVersion(sourcePath, version, includeDataUri, current).finally(() => pendingAssets.delete(key));
    pendingAssets.set(key, pending);
  }
  return pending;
}

export async function getAssets(config: BeautifyConfig): Promise<WallpaperAssets | undefined> {
  if (!config.wallpaperPath) return undefined;
  try {
    return withPinnedTheme(await loadSourceAssets(config.wallpaperPath, config), config);
  } catch {
    return undefined; // undecodable wallpaper: inject without Monet rather than not at all
  }
}

function currentConfig(): BeautifyConfig {
  return { ...DEFAULT_CONFIG, ...loadConfig() };
}

function backupFile(): string {
  return path.join(dataDir(), "config.backup.json");
}

function hasBackup(): boolean {
  return fs.existsSync(backupFile());
}

// --- WE import marks (已导入) --------------------------------------------------
// dir(lower) -> { hash }: which local WE wallpapers already live in the scene
// cache. Written at import completion, seeded by name matching at listing.
function weImportsFile(): string {
  return path.join(dataDir(), "we-imports.json");
}

function loadWeImports(): Record<string, { hash: string; seed?: boolean }> {
  try {
    return JSON.parse(fs.readFileSync(weImportsFile(), "utf8")) as Record<string, { hash: string; seed?: boolean }>;
  } catch {
    return {};
  }
}

function saveWeImports(map: Record<string, { hash: string; seed?: boolean }>): void {
  try {
    fs.writeFileSync(weImportsFile(), JSON.stringify(map, null, 1));
  } catch {
    /* advisory only */
  }
}

/** Cached scene display names -> hashes; skips hash8 fallback names. */
function cachedSceneNames(): Map<string, string[]> {
  const names = new Map<string, string[]>();
  try {
    for (const d of fs.readdirSync(scenesCacheRoot())) {
      try {
        const name = (JSON.parse(fs.readFileSync(path.join(scenesCacheRoot(), d, "name.json"), "utf8")) as { name?: string }).name;
        if (name && !/^[0-9a-f]{8}$/.test(name)) {
          names.set(name, [...(names.get(name) ?? []), d]);
        }
      } catch {
        /* unnamed entry */
      }
    }
  } catch {
    /* no scenes dir yet */
  }
  return names;
}

function isDayPeriod(dn: NonNullable<BeautifyConfig["dayNight"]>): boolean {
  const hhmm = `${String(new Date().getHours()).padStart(2, "0")}:${String(new Date().getMinutes()).padStart(2, "0")}`;
  return dn.start <= dn.end ? hhmm >= dn.start && hhmm < dn.end : hhmm >= dn.start || hhmm < dn.end;
}

/** Cached /api/update-check result (60s) — see the route handler. */
let updateCheckCache: { at: number; body: unknown } | null = null;

/**
 * Cached /api/goal-sessions result, keyed by the live db's mtime+size (and
 * its -wal, since ZCode runs WAL). Every beautified window polls this every
 * 15s (标题 goal 标记) and each uncached call opens ZCode's SQLite db and scans
 * session_target. Keying on the files keeps the answer fresh after any write
 * while idle windows stop re-opening the database; unlike a TTL there is no
 * window where a newly created goal session goes unseen.
 */
let goalSessionsCache: { key: string; body: unknown } | null = null;

function goalSessionsKey(): string {
  const db = sessionDbPath();
  const parts: string[] = [];
  for (const file of [db, `${db}-wal`]) {
    try {
      const st = fs.statSync(file);
      parts.push(`${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push("-");
    }
  }
  return parts.join("|");
}

/**
 * Latest GitHub release of the fork vs the running VERSION. Never throws:
 * network/parse problems degrade to { ok:false } so the panel can render a
 * plain "check failed" state. 404 (no releases yet) reads as "up to date".
 */
async function checkLatestRelease(): Promise<unknown> {
  const api = `${FORK_URL.replace("https://github.com", "https://api.github.com/repos")}/releases/latest`;
  try {
    const res = await fetch(api, {
      headers: { accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) {
      return { ok: true, current: VERSION, latest: null, hasUpdate: false, releaseUrl: `${FORK_URL}/releases` };
    }
    if (!res.ok) return { ok: false, error: `github_${res.status}`, current: VERSION };
    const rel = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
    const latest = String(rel.tag_name ?? "").replace(/^v/, "");
    if (!latest) return { ok: false, error: "no_tag", current: VERSION };
    return {
      ok: true,
      current: VERSION,
      latest,
      hasUpdate: cmpVersion(latest, VERSION) > 0,
      releaseUrl: typeof rel.html_url === "string" && rel.html_url ? rel.html_url : `${FORK_URL}/releases`,
    };
  } catch {
    return { ok: false, error: "network", current: VERSION };
  }
}

/** Cached /api/changelog payload — CHANGES.md never changes for an install. */
let changelogCache: { ok: true; version: string; markdown: string } | { ok: false; error: string } | null = null;

/**
 * The plugin's own CHANGES.md (关于页「更新日志」). Walks up from this module's
 * directory so both layouts resolve: the esbuild bundle (dist/cli.js → one
 * level up) and tsx dev/test runs (src/core/ → two levels up). Missing or
 * unreadable degrades to { ok:false } — the panel shows a plain "missing"
 * note instead of an empty modal.
 */
function readChangelog(): { ok: true; version: string; markdown: string } | { ok: false; error: string } {
  if (changelogCache) return changelogCache;
  let markdown: string | null = null;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const dir of [path.resolve(here, ".."), path.resolve(here, "..", ".."), process.cwd()]) {
      try {
        markdown = fs.readFileSync(path.join(dir, "CHANGES.md"), "utf8");
        break;
      } catch { /* next candidate */ }
    }
  } catch { /* import.meta.url unavailable — fall through to missing */ }
  changelogCache = markdown !== null
    ? { ok: true, version: VERSION, markdown }
    : { ok: false, error: "missing" };
  return changelogCache;
}

/** dist/wasm lives next to the bundle (dist/) or two levels above src/core. */
function wasmAssetDir(): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, "wasm"),
    path.join(here, "..", "..", "dist", "wasm"),
    path.join(process.cwd(), "dist", "wasm"),
  ];
  for (const dir of candidates) {
    try { if (fs.statSync(path.join(dir, "particles-manifest.json")).isFile()) return dir; } catch { /* next */ }
  }
  return undefined;
}

/** The dim/blur actually in effect: day/night schedule overrides the flat
 *  sliders while enabled (the sliders then edit the CURRENT period's value). */
function effectiveLook(config: BeautifyConfig): { dim: number; blur: number } {
  const dn = config.dayNight;
  if (!dn?.enabled) return { dim: config.dim, blur: config.blur };
  return isDayPeriod(dn) ? { dim: dn.dayDim, blur: dn.dayBlur } : { dim: dn.nightDim, blur: dn.nightBlur };
}

/** Config view with the day/night look applied — what payloads inject. */
function lookConfigFor(config: BeautifyConfig): BeautifyConfig {
  return { ...config, ...effectiveLook(config) };
}

function publicConfig(config: BeautifyConfig) {
  const look = effectiveLook(config);
  return {
    blur: look.blur,
    dim: look.dim,
    flatBlur: config.blur,
    flatDim: config.dim,
    sidebarDim: config.sidebarDim ?? 0,
    monet: config.monet,
    wallpaperVisible: config.wallpaperVisible,
    kenBurns: config.kenBurns ?? false,
    videoVolume: config.videoVolume ?? 0,
    themeColor: config.themeColor ?? null,
    dayNight: config.dayNight ?? null,
    chatLook: normalizeChatLook(config.chatLook),
    bubbleLook: normalizeBubbleLook(config.bubbleLook),
    // 组件精修 (WorkBuddy-only): normalized look for the panel's 组件 tab.
    componentLook: normalizeComponentLook(config.componentLook),
    // Prism 主题: normalized options for the 外观 tab. WorkBuddy hides the
    // section in the panel and buildPayload forces it off, but the stored
    // object is echoed so a config round-trip never loses the user's choices.
    prism: normalizePrism(config.prism),
    // 运行中图标: normalized look plus the RESOLVED paint URL so the panel can
    // preview exactly what the sidebar will show ("" = stock spinner). The
    // 完成未读 / 出错 slots get their own resolved preview URLs.
    taskSpinnerLook: normalizeTaskSpinnerLook(config.taskSpinnerLook),
    spinnerImageUrl:
      normalizeTaskSpinnerLook(config.taskSpinnerLook).mode === "image"
        ? resolveSpinnerImageRef(config.taskSpinnerLook?.image ?? "", config.apiPort ?? appTarget().apiPort, mediaToken)
        : "",
    spinnerUnreadUrl: resolveSpinnerImageRef(config.taskSpinnerLook?.unreadImage ?? "", config.apiPort ?? appTarget().apiPort, mediaToken),
    spinnerErrorUrl: resolveSpinnerImageRef(config.taskSpinnerLook?.errorImage ?? "", config.apiPort ?? appTarget().apiPort, mediaToken),
    // 会话底部加载图标: normalized look + resolved paint URL for the preview.
    chatLoadLook: normalizeChatLoadLook(config.chatLoadLook),
    chatLoadImageUrl: normalizeChatLoadLook(config.chatLoadLook).mode === "image"
      ? resolveSpinnerImageRef(config.chatLoadLook?.image ?? "", config.apiPort ?? appTarget().apiPort, mediaToken)
      : "",
    // 会话列表分页: normalized counts for the panel's sidebar controls.
    listPaging: normalizeListPaging(config.listPaging),
    // 动态壁纸渲染器: normalized config for the panel's engine/preset controls;
    // the runtime mode/fallback reason is read from the renderer itself.
    wallpaperRender: normalizeWallpaperRender(config.wallpaperRender),
    // 互动粒子: persisted settings for the panel; actual backend/reason is
    // read from the window controller (never persisted).
    wallpaperEffects: normalizeWallpaperEffects(config.wallpaperEffects),
    // 混合渲染总闸 (default on): false forces native + no Worker/WASM.
    hybridRender: config.hybridRender !== false,
    // 设置按钮 (panel-opener FAB): normalized look + resolved paint URL for
    // the preview; the FAB itself is styled panel-side from /api/config.
    fabLook: normalizeFabLook(config.fabLook),
    // Resolved whenever a ref EXISTS (not only in image mode): the panel can
    // switch modes locally and must be able to paint the ball immediately,
    // before the next beat brings the pushed config back around.
    fabImageUrl: normalizeFabLook(config.fabLook).image
      ? resolveSpinnerImageRef(config.fabLook?.image ?? "", config.apiPort ?? appTarget().apiPort, mediaToken)
      : "",
    startupClean: config.startupClean !== false,
    showOnUpdater: config.showOnUpdater === true,
    importRes: config.importRes ?? { mode: "auto" },
    fit: config.fit,
    wallpaperSet: Boolean(config.wallpaperPath && fs.existsSync(config.wallpaperPath)),
    hasBackup: hasBackup(),
    cdpPort: config.port,
    mediaType: config.mediaType ?? "image",
    sceneHash: config.sceneHash,
    /** Current wallpaper file (image mode) — lets the panel preselect it. */
    wallpaperPath: config.mediaType === "video" ? undefined : config.wallpaperPath,
    // Opt-in state for the 关于/通用 disclosure card (read-only mirror; the
    // gate itself flips via the experimental enable/disable surfaces).
    experimental: config.experimental ?? { enabled: false },
  };
}

function sanitize(body: any): Partial<BeautifyConfig> {
  const out: Partial<BeautifyConfig> = {};
  if (typeof body?.blur === "number" && body.blur >= 0 && body.blur <= 100) out.blur = body.blur;
  if (typeof body?.dim === "number" && body.dim >= 0 && body.dim <= 100) out.dim = body.dim;
  if (typeof body?.sidebarDim === "number" && body.sidebarDim >= 0 && body.sidebarDim <= 100) out.sidebarDim = Math.round(body.sidebarDim);
  if (typeof body?.monet === "boolean") out.monet = body.monet;
  if (typeof body?.wallpaperVisible === "boolean") out.wallpaperVisible = body.wallpaperVisible;
  if (typeof body?.kenBurns === "boolean") out.kenBurns = body.kenBurns;
  if (typeof body?.startupClean === "boolean") out.startupClean = body.startupClean;
  if (typeof body?.showOnUpdater === "boolean") out.showOnUpdater = body.showOnUpdater;
  if (typeof body?.hybridRender === "boolean") out.hybridRender = body.hybridRender;
  // Import resolution (录制分辨率): "auto" follows the wallpaper project's own
  // size; otherwise fixed WxH.
  const ir = body?.importRes;
  if (ir && typeof ir === "object") {
    out.importRes = {
      mode: ir.mode === "custom" || /\d+x\d+/.test(String(ir.mode ?? "")) ? ir.mode : "auto",
      width: typeof ir.width === "number" && ir.width >= 256 && ir.width <= 3840 ? Math.round(ir.width) : undefined,
      height: typeof ir.height === "number" && ir.height >= 144 && ir.height <= 2160 ? Math.round(ir.height) : undefined,
    };
  }
  if (typeof body?.videoVolume === "number" && body.videoVolume >= 0 && body.videoVolume <= 100) out.videoVolume = Math.round(body.videoVolume);
  if (body?.themeColor === null) out.themeColor = undefined;
  else if (typeof body?.themeColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.themeColor)) out.themeColor = body.themeColor;
  if (body?.fit === "cover" || body?.fit === "contain" || body?.fit === "smart") out.fit = body.fit;
  // Chat-area zone look (聊天界面): frost/edge masks + chat column dim +
  // conversation column width (消息流宽度: rem ceiling, 0 = stock).
  const cl = body?.chatLook;
  if (cl && typeof cl === "object") {
    const pct = (v: unknown): number | undefined =>
      typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : undefined;
    const cap = typeof cl.widthCapRem === "number" && Number.isFinite(cl.widthCapRem)
      ? Math.max(0, Math.min(120, Math.round(cl.widthCapRem)))
      : 0;
    const capOn = cap >= 40 ? cap : 0;
    out.chatLook = {
      chatDim: pct(cl.chatDim) ?? 0,
      maskTop: pct(cl.maskTop) ?? 0,
      maskBottom: pct(cl.maskBottom) ?? 0,
      frost: pct(cl.frost) ?? 0,
      widthCapRem: capOn,
      widthInsetRem: capOn > 0
        ? (typeof cl.widthInsetRem === "number" && Number.isFinite(cl.widthInsetRem)
            ? Math.max(0, Math.min(24, Math.round(cl.widthInsetRem)))
            : 12)
        : 0,
      perfSmooth: cl.perfSmooth === 1 || cl.perfSmooth === true ? 1 : 0,
      hideElapsedDecimal: cl.hideElapsedDecimal === 1 || cl.hideElapsedDecimal === true ? 1 : 0,
      dragResize: cl.dragResize === 1 || cl.dragResize === true ? 1 : 0,
      sessionHover: cl.sessionHover === 1 || cl.sessionHover === true ? 1 : 0,
      sessionHoverSide: cl.sessionHoverSide === 0 || cl.sessionHoverSide === false ? 0 : 1,
      sessionHoverMax:
        typeof cl.sessionHoverMax === "number" && Number.isFinite(cl.sessionHoverMax) && cl.sessionHoverMax >= 1
          ? Math.min(60, Math.round(cl.sessionHoverMax))
          : 10,
      composerFade: pct(cl.composerFade) ?? 50,
      // 标题文件引用: absent = 1 (existing configs upgrade into chips); an
      // explicit 0/false keeps the raw markdown titles.
      titleCites: cl.titleCites === 0 || cl.titleCites === false ? 0 : 1,
    };
  }
  // User message bubble look (聊天气泡): normalizeBubbleLook fills any field
  // the client omitted, so partial patches reset the rest to defaults.
  if (body?.bubbleLook && typeof body.bubbleLook === "object") {
    out.bubbleLook = normalizeBubbleLook(body.bubbleLook);
  }
  // 组件精修 (组件 tab, WorkBuddy-only): same full-object contract — the panel
  // posts every field, the normalizer clamps and fills the rest.
  if (body?.componentLook && typeof body.componentLook === "object") {
    out.componentLook = normalizeComponentLook(body.componentLook);
  }
  // Prism 主题: same full-object contract. Every write path (panel POST,
  // config import, MCP apply_options) funnels through here, so the validation
  // and merge rules stay identical.
  if (body?.prism && typeof body.prism === "object") {
    out.prism = normalizePrism(body.prism);
  }
  // 运行中图标: same contract as bubbleLook — the panel always posts the full
  // object; normalizeTaskSpinnerLook fills/clamps the rest. The image REF is
  // stored as-is; buildPayload resolves it to a paintable URL.
  if (body?.taskSpinnerLook && typeof body.taskSpinnerLook === "object") {
    out.taskSpinnerLook = normalizeTaskSpinnerLook(body.taskSpinnerLook);
  }
  // 会话底部加载图标: identical contract, mirrored normalizer.
  if (body?.chatLoadLook && typeof body.chatLoadLook === "object") {
    out.chatLoadLook = normalizeChatLoadLook(body.chatLoadLook);
  }
  // 会话列表分页: same full-object contract — initial 0 = stock paging.
  if (body?.listPaging && typeof body.listPaging === "object") {
    out.listPaging = normalizeListPaging(body.listPaging);
  }
  // 设置按钮 (FAB): same full-object contract.
  if (body?.fabLook && typeof body.fabLook === "object") {
    out.fabLook = normalizeFabLook(body.fabLook);
  }
  // 动态壁纸渲染器: FIELD-level contract — one changed dial must not reset the
  // others. Values are validated here; the merge with the stored object (and
  // the preset ⇒ scale/maxFps derivation) happens at the call site.
  const wr = sanitizeWallpaperRenderPatch(body?.wallpaperRender);
  if (Object.keys(wr).length > 0) out.wallpaperRender = wr;
  // 互动粒子: field-level contract, merged over the stored object below.
  const we = sanitizeWallpaperEffectsPatch(body?.wallpaperEffects);
  if (Object.keys(we).length > 0) out.wallpaperEffects = we;
  // Day/night look schedule (护眼): two dim/blur presets switch at times.
  const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const dn = body?.dayNight;
  if (dn && typeof dn === "object") {
    const num = (v: unknown, max: number): number | undefined =>
      typeof v === "number" && v >= 0 && v <= max ? Math.round(v) : undefined;
    const start = typeof dn.start === "string" && HHMM_RE.test(dn.start) ? dn.start : undefined;
    const end = typeof dn.end === "string" && HHMM_RE.test(dn.end) ? dn.end : undefined;
    out.dayNight = {
      enabled: dn.enabled === true,
      start: start ?? "06:00",
      end: end ?? "18:00",
      dayDim: num(dn.dayDim, 80) ?? 20,
      nightDim: num(dn.nightDim, 80) ?? 55,
      dayBlur: num(dn.dayBlur, 30) ?? 0,
      nightBlur: num(dn.nightBlur, 30) ?? 6,
    };
  }
  return out;
}

// --- scene import job (one at a time; the panel polls for progress) ----------

interface ImportJob {
  running: boolean;
  stage: string;
  detail?: string;
  error?: string;
  guide?: string;
  result?: { loopPath: string; posterPath: string; hash: string; fromCache: boolean };
}

let importJob: ImportJob = { running: false, stage: "idle" };

// --- injection session management -------------------------------------------

const held = new Map<string, HeldSession>();
/**
 * Set before the opt-out teardown starts. THE re-injection race: the poll loop
 * runs every 1.5s and used to re-hold/re-inject renderers while launcher
 * cleanup + the final response were still in flight; the process then exited
 * and left a freshly repainted wallpaper/panel behind. Every poll checks this
 * flag, and it stays true until the process exits (or host re-enable clears it
 * for the dormant serve path).
 */
let shuttingDown = false;
/** Update-status windows already scrubbed this serve run (for log de-dup). */
const scrubbedUpdaters = new Set<string>();

/**
 * Panel-only scrub for the update window in showOnUpdater mode: the wallpaper
 * stays, but no FAB/panel/popups — including ones a stale registration
 * replays. Companion to scrubTarget (which removes EVERYTHING).
 */
async function scrubPanelArtifacts(target: { webSocketDebuggerUrl?: string }): Promise<void> {
  if (!target.webSocketDebuggerUrl) return;
  const conn = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await conn.send("Runtime.evaluate", {
      expression: `(function(){
        var p = document.getElementById('zcode-beautify-panel-root'); if (p) p.remove();
        document.querySelectorAll('body > .zb-we-pop').forEach(function(e){e.remove();});
        try{(window.__zbTimers||[]).forEach(function(t){clearInterval(t)});window.__zbTimers=[];}catch(_){}
      })()`,
      returnByValue: true,
    });
  } finally {
    conn.close();
  }
}

/**
 * Idempotent scrub for windows we deliberately do NOT beautify (the update
 * dialog): removes every node/style this plugin ever mounted plus panel
 * intervals, so nothing from an earlier injection — or from an
 * evaluateOnNewDocument registration a previous serve left behind — survives.
 * Safe to run every poll tick; it also defeats replays after a page reload.
 */
async function scrubTarget(target: { webSocketDebuggerUrl?: string }): Promise<void> {
  if (!target.webSocketDebuggerUrl) return;
  const conn = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await conn.send("Runtime.evaluate", {
      expression: `(function(){
        ['zcode-beautify-style','zcode-beautify-wallpaper','zcode-beautify-fade','zcode-beautify-fade-style','zcode-beautify-chatlook-style','zcode-beautify-frost','zcode-beautify-zonemask','zcode-beautify-backdrop','zcode-beautify-panel-root'].forEach(function(i){var e=document.getElementById(i);if(e)e.remove();});
        document.querySelectorAll('body > .zb-we-pop, style[id^="zcode-beautify"]').forEach(function(e){e.remove();});
        try{(window.__zbTimers||[]).forEach(function(t){clearInterval(t)});window.__zbTimers=[];}catch(_){}
      })()`,
      returnByValue: true,
    });
  } finally {
    conn.close();
  }
}

/** Per-start random API token; handed to the injected panel and appended to
 *  media URLs. Without it any web page open on this machine could read the
 *  wallpaper library, delete entries, or exfiltrate images via CORS:*. */
let mediaToken = "";

function withMediaToken(url: string): string {
  if (!mediaToken) return url;
  return url + (url.includes("?") ? "&" : "?") + "t=" + mediaToken;
}

let sessionQueue = Promise.resolve();

function ordered<Result>(operation: () => Promise<Result>): Promise<Result> {
  const result = sessionQueue.then(operation);
  sessionQueue = result.then(() => {}, () => {});
  return result;
}

async function holdSession(
  target: { id: string; webSocketDebuggerUrl?: string },
  config: BeautifyConfig,
  apiPort: number,
  opts: { panel?: boolean } = {}
): Promise<void> {
  if (!target.webSocketDebuggerUrl) return;
  const conn = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await ordered(async () => {
      if (shuttingDown) throw new Error("Service is shutting down");
      await installSession(target.id, conn, { ...currentConfig(), port: config.port, apiPort }, apiPort, opts);
    });
  } catch (error) {
    conn.close();
    throw error;
  }
}

async function installSession(targetId: string, conn: CdpConnection, config: BeautifyConfig, apiPort: number, opts: { panel?: boolean }) {
  // Fast startup polling can reach a page target before its renderer is ready
  // to answer; an unbounded Page.enable would freeze the whole poll loop.
  await boundedSend(conn.send("Page.enable"), 4000);
  // A live serve is authoritative: clear the experimental opt-out marker
  // before the bootstrap/panel registration so this and future reloads inject.
  await boundedSend(conn.send("Runtime.evaluate", {
    expression: `try { localStorage.removeItem('zcode-beautify:disabled'); } catch (e) {}`,
  })).catch(() => {});
  const session: HeldSession = { conn };
  const injectAt = Date.now();
  const assets = await getAssets(config);
  const assetsMs = Date.now() - injectAt;
  const payload = buildPayload(lookConfigFor(config), assets, mediaToken);
  const bootstrapBytes = await publishTheme(session, themeSnapshot(payload));

  // The update-status window gets the wallpaper but never the panel — there
  // is nothing to interact with on a download-progress page.
  if (opts.panel === false) {
    held.set(targetId, session);
    return;
  }

  const app = appTarget();
  if (app.id === "codex") {
    conn.on("Runtime.executionContextsCleared", () => {
      session.panelReady = false;
      session.documentRevision = (session.documentRevision ?? 0) + 1;
    });
    await boundedSend(attachCodexPanel(conn, apiPort, mediaToken));
  }
  const panelScript = buildPanelScript(apiPort, mediaToken, config.startupClean !== false, {
    appName: app.appName,
    chatUi: app.supportsChatUi,
    hasUpdater: app.updaterUrlIncludes.length > 0,
  });
  await boundedSend(conn.send("Page.addScriptToEvaluateOnNewDocument", { source: forRenderer(panelScript) }), 8000);
  // Runtime.evaluate does NOT reject when the script itself throws — surface
  // exceptionDetails or a broken panel fails silently ("injected" in the log).
  const revision = session.documentRevision;
  const ready = await evaluateChecked(session, app.id === "codex" ? panelScript + "\n;" + codexPanelProbe : panelScript);
  if (app.id === "codex") session.panelReady = revision === session.documentRevision && ready === true;
  if (process.env.BEAUTIFY_TIMING === "1") {
    console.error(`serve: inject timing ${JSON.stringify({
      target: targetId,
      totalMs: Date.now() - injectAt,
      assetsMs,
      assetCache: assets ? "loaded" : "none",
      bootstrapBytes,
      panelChars: panelScript.length,
    })}`);
  }

  held.set(targetId, session);
}

/** Re-evaluates the theme bootstrap in every live session after a config change. */
/**
 * CDP sends have NO built-in timeout: an evaluate issued while the renderer is
 * mid-reload (its execution context destroyed) can answer NEVER, and every
 * later send on that connection queues behind it — panel/user pushes hang
 * forever and poll stops re-injecting. Every push/inject send is therefore
 * time-bounded; a timeout drops the session so the next poll re-holds it.
 */
async function pushConfigToSessions(config: BeautifyConfig): Promise<number> {
  return ordered(() => pushOrdered(config));
}

async function pushOrdered(config: BeautifyConfig): Promise<number> {
  if (shuttingDown || held.size === 0) return 0;
  const assets = await getAssets(config);
  const payload = buildPayload(lookConfigFor(config), assets, mediaToken);
  const snapshot = themeSnapshot(payload);
  let ok = 0;
  for (const [id, session] of held) {
    if (shuttingDown) break;
    try {
      await publishTheme(session, snapshot);
      // Audio belt-and-braces: apply the volume DIRECTLY as well. The page-side
      // assignment lives inside the bootstrap's fast path and proved flaky in
      // the wild (a stray null write); this idempotent pass guarantees the
      // <video> ends up at the configured volume whatever happened before.
      const vv = Math.max(0, Math.min(100, Math.round(payload.videoVolume ?? 0)));
      if (payload.videoSrc) await evaluateChecked(session,
        `(function(){var video=document.getElementById('zcode-beautify-video');if(video){video.muted=${JSON.stringify(vv === 0)};video.volume=${(vv / 100).toFixed(3)};}})()`);
      ok++;
    } catch {
      session.conn.close();
      held.delete(id);
    }
  }
  return ok;
}

export interface PollState {
  /** CDP endpoint answered (even with zero renderer windows). */
  reachable: boolean;
  /** Main renderer windows found this pass. */
  rendererTargets: number;
  /** Windows currently held (injected). */
  held: number;
  /** Every renderer window found is already held. */
  settled: boolean;
}

async function poll(config: BeautifyConfig, apiPort: number): Promise<PollState> {
  if (shuttingDown) return { reachable: false, rendererTargets: 0, held: held.size, settled: false };
  try {
    const targets = pickRendererTargets(await listTargets(config.port));
    const current = new Set(targets.map((t) => t.id));
    // Liveness check: a renderer reload can leave a half-open socket whose
    // sends "succeed" while nothing lands — the push counts a window that
    // never renders (zombie session). Ping each held session with a timeout
    // and drop the ones that do not answer.
    for (const [id, session] of [...held]) {
      const revision = session.documentRevision;
      const checkPanel = session.panelReady !== undefined;
      const alive = await Promise.race([
        session.conn.send("Runtime.evaluate", { expression: checkPanel ? forRenderer(codexPanelProbe) : "1" }).then(result => {
          if (checkPanel && revision === session.documentRevision) {
            session.panelReady = current.has(id) && !result?.exceptionDetails && result?.result?.value === true;
          }
          return true;
        }, () => false),
        new Promise<boolean>((r) => setTimeout(() => r(false), 1500)),
      ]);
      if (!alive) {
        session.conn.close();
        held.delete(id);
      }
    }
    for (const t of targets) {
      if (isUpdaterTarget(t)) {
        if (config.showOnUpdater === true) {
          // Wallpaper-only mode: bootstrap is injected, the panel never is.
          // Scrub panel artifacts every tick so nothing (including a stale
          // registration replaying after a reload) resurrects the FAB.
          if (!held.has(t.id)) {
            try {
              await holdSession(t, config, apiPort, { panel: false });
              console.log(`serve: update-status window (${t.id.slice(0, 8)}) beautified — wallpaper only, no panel`);
            } catch {
              /* retry next tick */
            }
          }
          try {
            await scrubPanelArtifacts(t);
          } catch {
            /* next tick retries */
          }
        } else {
          // Default: the update window stays completely stock. Drop any
          // session held while the option was on, and scrub what an earlier
          // injection left behind (every tick — cheap, and beats replays).
          if (held.has(t.id)) {
            held.get(t.id)!.conn.close();
            held.delete(t.id);
          }
          try {
            await scrubTarget(t);
            if (!scrubbedUpdaters.has(t.id)) {
              scrubbedUpdaters.add(t.id);
              console.log(`serve: update-status window (${t.id.slice(0, 8)}) left stock — wallpaper/panel scrubbed (opt back in via settings)`);
            }
          } catch {
            scrubbedUpdaters.delete(t.id);
          }
        }
        continue;
      }
      if (!held.has(t.id)) {
        try {
          await holdSession(t, config, apiPort);
          console.log(`serve: panel + theme injected into "${t.title}" (${t.id})`);
        } catch (err) {
          // A page target can exist before its renderer answers. Retry on the
          // next (fast) tick; keep one line for diagnosis instead of silence.
          if (process.env.BEAUTIFY_TIMING === "1") {
            console.error(`serve: inject retry "${t.title}" — ${(err as Error).message}`);
          }
        }
      }
    }
    for (const id of [...held.keys()]) {
      if (!current.has(id)) {
        held.get(id)!.conn.close();
        held.delete(id);
      }
    }
    return { reachable: true, rendererTargets: targets.length, held: held.size, settled: targets.length > 0 && held.size >= targets.length };
  } catch {
    /* CDP not reachable; keep polling */
    for (const session of held.values()) {
      if (session.panelReady) session.panelReady = false;
    }
    return { reachable: false, rendererTargets: 0, held: held.size, settled: false };
  }
}

// --- HTTP API ----------------------------------------------------------------

function sendJson(res: http.ServerResponse, code: number, body: unknown): void {
  // The client can vanish mid-request (panel closed, renderer reloaded); a
  // write to a dead socket must not escape as a rejection.
  try {
    res.writeHead(code, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end(JSON.stringify(body));
  } catch {
    /* response already finished or socket gone */
  }
}

/** True when another `serve` of this plugin already owns the port. */
export async function existingServePid(apiPort: number): Promise<number | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${apiPort}/api/health`, {
      signal: AbortSignal.timeout(1000),
    });
    const body = (await res.json()) as { service?: string; pid?: number; target?: string };
    return body?.service === (appTarget().id === "codex" ? "codex-beautify" : "zcode-beautify") && (body.target ?? "zcode") === appTarget().id ? body.pid : undefined;
  } catch {
    return undefined;
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const IMAGE_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
};

/** 运行中图标 files live in <dataDir>/spinner/ — deliberately OUTSIDE the
 *  wallpaper library's scan root (/api/library lists every image in the data
 *  dir root). 0.4.8 first wrote them there, so the icon showed up as a fake
 *  library wallpaper — and a wallpaper upload literally named "spinner.jpg"
 *  would have overwritten the icon file. */
const spinnerDir = (): string => path.join(dataDir(), "spinner");

const SPINNER_FILE_RE = /^spinner\.(gif|png|webp|jpe?g|bmp|svg)$/i;

/**
 * One-shot, idempotent migration at serve start: move any legacy root-level
 * spinner.<ext> into spinner/ and repoint config.taskSpinnerLook.image, so
 * existing installs lose the library pollution without a re-upload.
 */
function migrateLegacySpinnerFiles(): void {
  try {
    fs.mkdirSync(spinnerDir(), { recursive: true });
    let moved = false;
    for (const ext of [".gif", ".png", ".webp", ".jpg", ".jpeg", ".bmp", ".svg"]) {
      const legacy = path.join(dataDir(), "spinner" + ext);
      if (!fs.existsSync(legacy)) continue;
      const dest = path.join(spinnerDir(), "spinner" + ext);
      fs.rmSync(dest, { force: true });
      fs.renameSync(legacy, dest);
      moved = true;
      console.log(`serve: migrated spinner icon ${path.basename(legacy)} → spinner/`);
    }
    if (!moved) return;
    const stored = loadConfig();
    const img = stored.taskSpinnerLook?.image;
    if (typeof img === "string" && SPINNER_FILE_RE.test(path.basename(img)) &&
        path.dirname(path.resolve(img)).toLowerCase() === path.resolve(dataDir()).toLowerCase()) {
      stored.taskSpinnerLook = { ...stored.taskSpinnerLook, image: path.join(spinnerDir(), path.basename(img)) };
      saveConfig(stored);
    }
  } catch (err) {
    /* best effort — a failed migration degrades to re-uploading the icon */
    console.warn(`serve: spinner migration skipped — ${(err as Error).message}`);
  }
}

/** Does a CDP port expose at least one renderer window for our target? */
async function cdpPortHasRenderer(port: number): Promise<boolean> {
  try {
    return pickRendererTargets(await listTargets(port)).length > 0;
  } catch {
    return false;
  }
}

/**
 * The configured CDP port when it is live; otherwise the target's built-in
 * debug port. The fallback exists for unpackaged ZCode builds, whose main
 * process always opens 9229 (see packages/desktop/src/main/index.ts) even
 * when the shortcut carries no --remote-debugging-port. We only probe it for
 * the target's DEFAULT port: tests (and advanced users) passing a custom
 * --port must never silently attach to some other live client.
 */
async function resolveCdpPort(preferred: number): Promise<number> {
  if (await cdpPortHasRenderer(preferred)) return preferred;
  if (preferred !== appTarget().cdpPort) return preferred;
  for (const port of fallbackCdpPorts()) {
    if (port !== preferred && (await cdpPortHasRenderer(port))) return port;
  }
  return preferred;
}

export async function startServe(opts: ServeOptions): Promise<void> {
  shuttingDown = false;
  const codexId = appTarget().id === "codex" ? installationId() : undefined;
  const requestedCdpPort = opts.cdpPort;
  const apiPort = opts.apiPort;
  // Provisional port: the API/health endpoint must not wait for a slow or
  // absent CDP endpoint (a packaged client can take seconds to open the
  // window; a black-holed port used to add the full 3s probe timeout to
  // health). The built-in-port fallback is resolved in the BACKGROUND below.
  let cdpPort = requestedCdpPort;
  const startedAt = Date.now();
  const timing: Record<string, number> = {};
  const mark = (name: string): void => { timing[name] = Date.now() - startedAt; };

  // Do not even bind the API port while the host plugin manager says the
  // plugin is off. The runtime watchdog below covers a switch flipped after
  // startup; this covers a stale bootstrap racing the toggle.
  if (hostPluginDisabled()) {
    console.log(`serve: plugin disabled in ${appTarget().appName}'s plugin manager — nothing started`);
    return;
  }

  // Packaged clients need the launcher CDP flag; unpackaged ZCode builds
  // already expose 9229 without it. The fallback probe runs after listen
  // (see below) so a slow CDP endpoint never delays /api/health.
  const preferredCdpPort = requestedCdpPort;

  // Fresh random token every start; scripts on this machine (watchdog, CLI)
  // read it from <dataDir>/serve.token. The panel receives it in its injected
  // source and sends it as a header; media URLs carry it as ?t=.
  // The FILE is written only after the duplicate-service check below: several
  // MCP session processes may race to spawn serve, and a duplicate that writes
  // the token then exits would clobber the running service's token (CLI/MCP
  // disable then gets 401 while the already-injected panel still works).
  mediaToken = crypto.randomBytes(24).toString("hex");
  migrateLegacySpinnerFiles();

  // --- recently-used wallpaper history (F8) --------------------------------
  const historyFile = (): string => path.join(dataDir(), "history.json");
  function readHistory(): Array<{ at: number; label: string; kind: "image" | "video"; hash?: string; path?: string; thumbUrl?: string }> {
    try {
      return JSON.parse(fs.readFileSync(historyFile(), "utf8"));
    } catch {
      return [];
    }
  }
  function recordHistory(entry: { label: string; kind: "image" | "video"; hash?: string; path?: string; thumbUrl?: string }): void {
    try {
      const list = readHistory().filter((e) => e.hash !== entry.hash || e.path !== entry.path);
      list.unshift({ at: Date.now(), ...entry });
      fs.writeFileSync(historyFile(), JSON.stringify(list.slice(0, 20), null, 2));
    } catch {
      /* history is best effort */
    }
  }

  // `serve --port N` must win over the port stored in the config file: reading
  // the merged config alone silently dialed the stored port while still
  // printing the flag's value.
  const runtimeConfig = (): BeautifyConfig => ({ ...currentConfig(), apiPort, port: cdpPort });
  /** What actually goes to disk — the CLI's --port is not a persisted setting. */
  const persisted = (config: BeautifyConfig): BeautifyConfig => ({
    ...config,
    port: currentConfig().port,
    apiPort: currentConfig().apiPort,
  });

  /**
   * Applies a library wallpaper (scene loop by hash, or image by path).
   * Shared by the /api/apply-wallpaper endpoint and the schedule timer, so
   * a scheduled switch behaves exactly like clicking the item in the panel.
   */
  const applyRef = async (ref: { hash?: string; path?: string }): Promise<{ windows: number }> => {
    const config = runtimeConfig();
    if (typeof ref.hash === "string") {
      const loopPath = path.join(scenesCacheRoot(), ref.hash, "loop.mp4");
      if (!fs.existsSync(loopPath)) throw new Error("unknown scene hash");
      let label = ref.hash.slice(0, 8);
      try {
        label = (JSON.parse(fs.readFileSync(path.join(scenesCacheRoot(), ref.hash, "name.json"), "utf8")) as { name?: string }).name || label;
      } catch {
        /* unnamed */
      }
      const next: BeautifyConfig = {
        ...config,
        mediaType: "video",
        sceneHash: ref.hash,
        wallpaperPath: loopPath,
        apiPort,
        sceneVideoUrl: `http://127.0.0.1:${apiPort}/media/scene/${ref.hash}.mp4`,
      };
      saveConfig(persisted(next));
      recordHistory({ label, kind: "video", hash: ref.hash, thumbUrl: `http://127.0.0.1:${apiPort}/media/poster/${ref.hash}.jpg` });
      return { windows: await pushConfigToSessions(next).catch(() => 0) };
    }
    if (typeof ref.path === "string" && fs.existsSync(ref.path)) {
      const next: BeautifyConfig = {
        ...config,
        wallpaperPath: ref.path,
        mediaType: "image",
        sceneHash: undefined,
        sceneVideoUrl: undefined,
      };
      saveConfig(persisted(next));
      recordHistory({ label: path.basename(ref.path), kind: "image", path: ref.path, thumbUrl: `http://127.0.0.1:${apiPort}/media/lib/${encodeURIComponent(path.basename(ref.path))}` });
      return { windows: await pushConfigToSessions(next).catch(() => 0) };
    }
    throw new Error("provide hash or existing path");
  };

  const duplicateProbeAt = Date.now();
  const already = await existingServePid(apiPort);
  timing.duplicateCheckMs = Date.now() - duplicateProbeAt;
  if (already !== undefined) {
    throw new Error(
      `a beautify service is already running on http://127.0.0.1:${apiPort} (pid ${already}) — ` +
        `open its panel, or stop that process first`
    );
  }
  // We own the API port: persist the token only now, so a duplicate that
  // aborts above can never overwrite the running service's token.
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(path.join(dataDir(), "serve.token"), mediaToken, { encoding: "utf8" });
  } catch {
    /* best effort — auth degrades to tokenless only for /api/health */
  }

  // A request handler that rejects would otherwise take the whole process down
  // (unhandled rejection), killing every held injection session with it.
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      try {
        res.destroy();
      } catch {
        /* socket gone */
      }
    });
  });

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      if (req.method === "OPTIONS") {
        // Preflight carries no secrets; approving the header list lets the
        // injected panel (origin null) send its token header. Actual requests
        // still 401 without a valid token.
        try {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, X-Beautify-Token",
          });
          res.end();
        } catch {
          /* socket gone */
        }
        return;
      }

      // Auth: everything except the health probe requires the per-start token
      // (header for API calls, ?t= for <video>/<img> media URLs). Without it
      // any web page on this machine could drive this API and read media.
      if (url.pathname !== "/api/health") {
        const presented = String(req.headers["x-beautify-token"] ?? url.searchParams.get("t") ?? "");
        if (presented !== mediaToken) {
          sendJson(res, 401, { error: "unauthorized" });
          return;
        }
      }

      if (appTarget().id === "codex" && req.method === "POST" && url.pathname === "/api/refresh") {
        sendJson(res, 200, { windows: await pushConfigToSessions(runtimeConfig()) });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/config") {
        sendJson(res, 200, publicConfig(runtimeConfig()));
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/config") {
        const raw = JSON.parse(await readBody(req));
        const patch = sanitize(raw);
        const saved = updateConfig((stored) => {
          const next = { ...DEFAULT_CONFIG, ...stored, ...patch };
          if (patch.wallpaperRender) {
            next.wallpaperRender = mergeWallpaperRender(stored.wallpaperRender, raw?.wallpaperRender);
          }
          if (patch.wallpaperEffects) {
            next.wallpaperEffects = mergeWallpaperEffects(stored.wallpaperEffects, raw?.wallpaperEffects);
          }
          const schedule = next.dayNight;
          if (schedule?.enabled) {
            const day = isDayPeriod(schedule);
            if (patch.dim !== undefined) schedule[day ? "dayDim" : "nightDim"] = patch.dim;
            if (patch.blur !== undefined) schedule[day ? "dayBlur" : "nightBlur"] = patch.blur;
          }
          return next;
        });
        const config = { ...DEFAULT_CONFIG, ...saved, port: cdpPort, apiPort };
        const windows = await pushConfigToSessions(config).catch(() => 0);
        sendJson(res, 200, { ok: true, windows, ...publicConfig(config) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/wallpaper") {
        const body = JSON.parse(await readBody(req));
        const dataUri = typeof body?.dataUri === "string" ? body.dataUri : "";
        const m = /^data:(image\/(?:jpeg|png|webp|gif|bmp));base64,(.+)$/.exec(dataUri);
        if (!m) throw new Error("dataUri must be a base64 image data URI");
        const bytes = Buffer.from(m[2], "base64");
        if (bytes.length > MAX_WALLPAPER_BYTES) {
          throw new Error(`image too large (max ${MAX_WALLPAPER_BYTES / 1024 / 1024} MB)`);
        }
        const config = runtimeConfig();
        fs.mkdirSync(dataDir(), { recursive: true });
        // Save under the ORIGINAL filename (sanitized): the old fixed
        // "wallpaper.<ext>" destination silently overwrote the previous
        // upload, so the library never gained an entry and a new pick looked
        // like "nothing was added". Collisions get a numeric suffix.
        const ext = IMAGE_EXT[m[1]];
        const safeBase = (typeof body?.name === "string" ? path.basename(body.name) : "wallpaper")
          .replace(/[\\/:*?"<>|]/g, "_")
          .replace(new RegExp("\\" + ext + "$", "i"), "")
          .trim() || "wallpaper";
        let dest = path.join(dataDir(), safeBase + ext);
        for (let i = 2; fs.existsSync(dest); i++) {
          dest = path.join(dataDir(), `${safeBase}(${i})${ext}`);
        }
        fs.writeFileSync(dest, bytes);
        // Leaving the video fields set made buildPayload keep injecting the
        // OLD loop video: the upload "applied" while the wallpaper never
        // changed. An upload is always an image — clear the scene state.
        const nextCfg: BeautifyConfig = {
          ...config,
          wallpaperPath: dest,
          mediaType: "image",
          sceneHash: undefined,
          sceneVideoUrl: undefined,
        };
        await loadSourceAssets(dest, nextCfg);
        saveConfig(persisted(nextCfg));
        recordHistory({ label: safeBase + ext, kind: "image", path: dest, thumbUrl: `http://127.0.0.1:${apiPort}/media/lib/${encodeURIComponent(path.basename(dest))}` });
        const windows = await pushConfigToSessions(nextCfg).catch(() => 0);
        sendJson(res, 200, { ok: true, windows, ...publicConfig(nextCfg) });
        return;
      }

      // 运行中图标 upload: a small image/GIF data URI saved into the data dir
      // under a FIXED name (spinner<ext> — only one active icon, re-uploads
      // overwrite) and wired into config.taskSpinnerLook. spin/size fields the
      // client keeps sending via /api/config as usual. body.slot picks which
      // indicator slot the image is for: "running" (default, the streaming
      // spinner), "unread" (运行完成标志) or "error" (出错标志) — the
      // terminal slots live in the same config object but are independent of
      // the loading slot's mode.
      if (req.method === "POST" && url.pathname === "/api/spinner") {
        const body = JSON.parse(await readBody(req));
        const slot = body?.slot === "unread" || body?.slot === "error" || body?.slot === "loading" || body?.slot === "fab" ? body.slot : "running";
        const dataUri = typeof body?.dataUri === "string" ? body.dataUri : "";
        const m = /^data:(image\/(?:gif|png|webp|jpeg|bmp|svg\+xml));base64,(.+)$/.exec(dataUri);
        if (!m) throw new Error("dataUri must be a base64 image data URI (gif/png/webp/jpeg/bmp/svg)");
        const bytes = Buffer.from(m[2], "base64");
        if (bytes.length > 2 * 1024 * 1024) {
          throw new Error("image too large (max 2 MB) — a 16px icon wants a few KB");
        }
        const ext = m[1] === "image/svg+xml" ? ".svg" : IMAGE_EXT[m[1]];
        const base = slot === "running" ? "spinner" : slot === "fab" ? "fab" : "spinner-" + slot;
        // Written under spinner/, NOT the data dir root — the root is the
        // wallpaper library's namespace (/api/library scans it).
        const dest = path.join(spinnerDir(), base + ext);
        fs.mkdirSync(spinnerDir(), { recursive: true });
        // Overwrite every image variant of THIS slot so a stale .gif never
        // wins over a fresh .png (and no orphan file lingers in the dir).
        for (const old of [...Object.values(IMAGE_EXT), ".svg", ".jpeg"]) {
          if (old !== ext) fs.rmSync(path.join(spinnerDir(), base + old), { force: true });
        }
        // Belt and braces for pre-migration strays at the root.
        for (const old of [...Object.values(IMAGE_EXT), ".svg", ".jpeg"]) {
          fs.rmSync(path.join(dataDir(), base + old), { force: true });
        }
        fs.writeFileSync(dest, bytes);
        const config = runtimeConfig();
        if (slot === "fab") {
          // 设置按钮 (panel-opener FAB) lives in its own config object; the
          // FAB is styled panel-side from /api/config, so the theme push only
          // keeps the held sessions' payloads in sync (it early-returns).
          const look = normalizeFabLook(config.fabLook);
          const nextCfg: BeautifyConfig = {
            ...config,
            fabLook: { ...look, mode: "image" as const, image: dest },
          };
          saveConfig(persisted(nextCfg));
          const windows = await pushConfigToSessions(nextCfg).catch(() => 0);
          sendJson(res, 200, { ok: true, windows, ...publicConfig(nextCfg) });
          return;
        }
        if (slot === "loading") {
          // 会话底部加载图标 lives in its own config object.
          const look = normalizeChatLoadLook(config.chatLoadLook);
          const nextCfg: BeautifyConfig = {
            ...config,
            chatLoadLook: { ...look, mode: "image" as const, image: dest },
          };
          saveConfig(persisted(nextCfg));
          const windows = await pushConfigToSessions(nextCfg).catch(() => 0);
          sendJson(res, 200, { ok: true, windows, ...publicConfig(nextCfg) });
          return;
        }
        const look = normalizeTaskSpinnerLook(config.taskSpinnerLook);
        const nextCfg: BeautifyConfig = {
          ...config,
          taskSpinnerLook: {
            ...look,
            ...(slot === "running"
              ? { mode: "image" as const, image: dest }
              : slot === "unread"
                ? { unreadImage: dest }
                : { errorImage: dest }),
          },
        };
        saveConfig(persisted(nextCfg));
        const windows = await pushConfigToSessions(nextCfg).catch(() => 0);
        sendJson(res, 200, { ok: true, windows, ...publicConfig(nextCfg) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/reset") {
        const stored = loadConfig();
        // Back up the appearance so /api/restore can bring it back without
        // re-importing the image. A Prism-only look (no wallpaper) is just as
        // restorable as a wallpaper one, so the backup is not gated on the
        // wallpaper file existing.
        if ((stored.wallpaperPath && fs.existsSync(stored.wallpaperPath)) || stored.prism?.enabled === true) {
          fs.mkdirSync(dataDir(), { recursive: true });
          fs.writeFileSync(backupFile(), JSON.stringify(stored));
        }
        // Without this the next rotation tick re-applied a playlist wallpaper
        // seconds after the reset — "restore default appearance" read broken.
        // enabled is cleared too: a later library delete / cache purge /
        // config import routes through startRotation and would silently
        // resume playback over the restored-default look.
        stopRotationTimers();
        const storedRot = stored.rotation ? normalizeRotation(stored.rotation) : undefined;
        const cleared = storedRot ? { ...storedRot, enabled: false } : undefined;
        const resetCfg = {
          ...stored,
          wallpaperPath: undefined,
          mediaType: undefined,
          sceneHash: undefined,
          sceneVideoUrl: undefined,
          // Restore-default also leaves Prism: the fixed palette is part of the
          // look being cleared. The backup above keeps the options for
          // /api/restore.
          prism: { ...normalizePrism(stored.prism), enabled: false },
          ...(cleared ? { rotation: cleared } : {}),
        };
        saveConfig(resetCfg);
        await ordered(async () => {
          for (const [id, session] of held) {
            try {
              await clearTheme(session);
              await evaluateChecked(session, buildResetScript());
            } catch {
              session.conn.close();
              held.delete(id);
            }
          }
        });
        assetsCache.clear();
        sendJson(res, 200, { ok: true, hasBackup: true });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/restore") {
        let saved: Partial<BeautifyConfig>;
        try {
          saved = JSON.parse(fs.readFileSync(backupFile(), "utf8"));
        } catch {
          throw new Error("no wallpaper backup available");
        }
        const config: BeautifyConfig = { ...DEFAULT_CONFIG, ...saved };
        saveConfig(config);
        const windows = await pushConfigToSessions(config).catch(() => 0);
        sendJson(res, 200, { ok: true, windows, ...publicConfig(config) });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        // The panel 关于 page reads this; the MCP bootstrap health-check also
        // probes this route (it only needs service/pid, extras are additive).
        const exp = loadConfig().experimental;
        sendJson(res, 200, {
          ok: true,
          service: appTarget().id === "codex" ? "codex-beautify" : "zcode-beautify",
          // Which client this daemon serves — the MCP bootstrap and the CLI
          // must never attach to a daemon that beautifies the other app.
          target: appTarget().id,
          ...(codexId === undefined ? {} : {
            installationId: codexId,
            panelCount: shuttingDown ? 0 : [...held.values()].filter(session => session.panelReady && session.conn.isOpen).length,
          }),
          pid: process.pid,
          version: VERSION,
          uptimeMs: Date.now() - startedAt,
          cdpPort,
          apiPort,
          experimental: { enabled: exp?.enabled === true, migrated: exp?.migrated === true },
          timings: timing,
        });
        return;
      }

      // --- experimental opt-out (disable_experimental / panel) ---------------
      // Tears every held session down — injected nodes AND the renderer's
      // cached copy, or a restart would self-heal the look right back — then
      // exits so poll() cannot pick the renderers up again.
      //
      // The panel posts here directly, so this route must also persist the
      // gate and strip the launcher flag. The old split ("this daemon only
      // does the live teardown; the caller flips the gate") was false for the
      // panel: the gate stayed enabled, so the next app start's MCP bootstrap
      // spawned a fresh daemon and re-added the CDP flag — the button looked
      // like it did nothing after a restart.
      if (req.method === "POST" && url.pathname === "/api/experimental/disable") {
        // Stop the poll loop BEFORE any teardown work: it must never re-hold
        // a renderer between our reset and process exit.
        shuttingDown = true;
        // Gate first: a session starting during teardown must not respawn us.
        let gate: { port: number; apiPort: number };
        try {
          gate = markExperimentalDisabled();
        } catch (err) {
          // Config write failed: the daemon stays up (and must keep polling)
          // rather than exiting with the gate still enabled.
          shuttingDown = false;
          throw err;
        }
        const cleared = await teardownHeldSessions();
        const purged = await purgeLiveRenderers();
        let launchers: RepairReport | undefined;
        // Test hook: keep the real Desktop/Start Menu/registry untouched in
        // the serve smoke test. Production never sets this.
        if (process.env.ZCODE_BEAUTIFY_SKIP_LAUNCHERS !== "1") {
          try {
            launchers = await cleanupLaunchEntries(gate.port);
          } catch (err) {
            launchers = { supported: true, dryRun: false, fixes: [], error: (err as Error).message };
          }
        }
        sendJson(res, 200, { ok: true, cleared, purged, launchers });
        console.log(
          `serve: experimental disable — cleared ${cleared} held session(s), purged ${purged} live renderer(s); stopping`
        );
        // Leave a beat for the response to flush, then stop for good: the
        // bootstrap only respawns a daemon while the gate is enabled.
        setTimeout(() => process.exit(0), 200).unref();
        return;
      }

      if (appTarget().id === "codex" && ["/api/session-preview", "/api/goal-sessions", "/api/update-check"].includes(url.pathname)) {
        sendJson(res, 404, { error: "Unavailable for Codex" });
        return;
      }

      // --- update check (关于页「检查更新」) ---------------------------------
      // Served here rather than fetched from the panel: token handling stays
      // in one place and a short cache absorbs panel refreshes (GitHub's
      // unauthenticated API allows ~60 req/h per IP).
      if (req.method === "GET" && url.pathname === "/api/update-check") {
        if (updateCheckCache && Date.now() - updateCheckCache.at < 60_000) {
          sendJson(res, 200, updateCheckCache.body);
          return;
        }
        const body = await checkLatestRelease();
        updateCheckCache = { at: Date.now(), body };
        sendJson(res, 200, body);
        return;
      }

      // --- 会话概览悬停卡 data (sidebar session hover preview) ------------------
      // The injected hover card fetches this with the ?t= token (same auth as
      // media URLs). Reads ZCode's own session db read-only; see
      // core/sessionStore.ts for the format and the real-user filtering.
      if (req.method === "GET" && url.pathname === "/api/session-preview") {
        const session = String(url.searchParams.get("session") ?? "");
        const result = await readSessionPreview(session);
        if (result.ok) {
          sendJson(res, 200, { ok: true, ...result.data });
        } else if (result.reason === "not-found") {
          sendJson(res, 404, { ok: false, error: "session not found" });
        } else if (result.reason === "bad-id") {
          sendJson(res, 400, { ok: false, error: "bad session id" });
        } else {
          sendJson(res, 503, { ok: false, error: "session store unavailable" });
        }
        return;
      }

      // --- goal session map (标题 goal 标记) -------------------------------------
      // A session started with /goal gets a generated title that no longer
      // contains the command; the sidebar title engine asks this endpoint
      // which session ids are goal targets and puts the goal chip back.
      if (req.method === "GET" && url.pathname === "/api/goal-sessions") {
        const key = goalSessionsKey();
        if (!goalSessionsCache || goalSessionsCache.key !== key) {
          const result = await readGoalSessions();
          if (!result.ok) {
            sendJson(res, 503, { ok: false, error: "session store unavailable" });
            return;
          }
          goalSessionsCache = { key, body: { ok: true, sessions: result.sessions } };
        }
        sendJson(res, 200, goalSessionsCache.body);
        return;
      }

      // --- changelog (关于页「更新日志」) --------------------------------------
      // Serves the plugin's own CHANGES.md so the panel can render it in a
      // modal. Read at most once per process (the file is static for an
      // install); resolved from the PLUGIN ROOT — dist/cli.js's parent —
      // with the two-levels-up candidate covering tsx dev runs (src/core/),
      // and cwd as the last resort for exotic launch layouts.
      if (req.method === "GET" && url.pathname === "/api/changelog") {
        sendJson(res, 200, readChangelog());
        return;
      }

      // --- scene wallpaper import -------------------------------------------

      // Opens a native file dialog and returns the picked path. The panel is
      // a web page and cannot see absolute paths (browser security), but this
      // local serve process can — so the dialog lives here.
      if (req.method === "POST" && url.pathname === "/api/pick-scene") {
        const picked = await pickFileViaDialog();
        sendJson(res, 200, { ok: picked.length > 0, path: picked[0], paths: picked });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/import-scene") {
        const body = JSON.parse(await readBody(req));
        const scenePath = typeof body?.path === "string" ? body.path.trim() : "";
        // Import spec: "eco" records/encodes at 720p24 directly (no ⚡ pass
        // needed later); "std" (default) keeps the classic 1080p30.
        if (!scenePath) throw new Error("path is required");
        if (importJob.running) {
          sendJson(res, 409, { error: "another import is already running", stage: importJob.stage });
          return;
        }
        importJob = { running: true, stage: "starting" };
        // Import resolution: resolve BEFORE the job runs — "auto" reads the
        // wallpaper project's own general.properties size (WE scene default),
        // anything else is a fixed WxH from the settings.
        const resSetting = { ...(runtimeConfig().importRes ?? { mode: "auto" }), ...(typeof body?.importRes === "object" ? body.importRes : {}) };
        let resW: number | undefined, resH: number | undefined;
        try {
          const m = /^(\d+)x(\d+)$/.exec(String(resSetting.mode ?? "auto"));
          if (resSetting.mode === "custom" && resSetting.width && resSetting.height) {
            resW = resSetting.width; resH = resSetting.height;
          } else if (m) {
            resW = Number(m[1]); resH = Number(m[2]);
          } else {
            // auto: project.json general.properties.width/height
            const dir = (() => {
            try { return fs.statSync(scenePath).isDirectory() ? scenePath : path.dirname(scenePath); } catch { return scenePath; }
          })();
          const probe = JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8")) as any;
            const w = Number(probe?.general?.properties?.width);
            const h = Number(probe?.general?.properties?.height);
            if (w >= 256 && w <= 3840) resW = Math.round(w);
            if (h >= 144 && h <= 2160) resH = Math.round(h);
          }
        } catch { /* auto without a readable project falls back to defaults */ }
        const sceneOpts: { width?: number; height?: number } = {};
        if (resW && resH) { sceneOpts.width = resW; sceneOpts.height = resH; }
        // Fire-and-forget: the panel polls /api/import-status for progress;
        // /api/import-cancel aborts the controller (kills ffmpeg, cleans up).
        void importScene(scenePath, (stage, detail) => {
          importJob.stage = stage;
          importJob.detail = detail;
        }, sceneOpts)
          .then(async (result: SceneImportResult) => {
            importJob = {
              running: false,
              stage: "done",
              result: { loopPath: result.loopPath, posterPath: result.posterPath, hash: result.hash, fromCache: result.fromCache },
            };
            // Adopt the imported scene as the current wallpaper right away.
            const config = runtimeConfig();
            const next: BeautifyConfig = {
              ...config,
              mediaType: "video",
              sceneHash: result.hash,
              wallpaperPath: result.loopPath,
              apiPort,
              sceneVideoUrl: `http://127.0.0.1:${apiPort}/media/scene/${result.hash}.mp4`,
            };
            saveConfig(persisted(next));
            let label = result.hash.slice(0, 8);
            let named = false;
            try {
              label = (JSON.parse(fs.readFileSync(path.join(scenesCacheRoot(), result.hash, "name.json"), "utf8")) as { name?: string }).name || label;
              named = true; // existing sidecar wins (user rename / earlier import)
            } catch {
              /* unnamed */
            }
            if (!named) {
              // A fresh import deserves a real name: the WE project title
              // when it came from the local WE library, else the source file
              // name. Persisted as name.json so the library list, history and
              // the WE browser's 已导入 marks agree — without it the panel
              // renders "场景 <hash8>".
              const fallback =
                weTitleForPath(scenePath) ??
                (path.extname(scenePath) ? path.basename(scenePath).replace(/\.[^.]+$/, "") : undefined);
              if (fallback) {
                label = fallback;
                try {
                  fs.writeFileSync(path.join(scenesCacheRoot(), result.hash, "name.json"), JSON.stringify({ name: fallback }));
                } catch {
                  /* best effort */
                }
              }
            }
            recordHistory({ label, kind: "video", hash: result.hash, thumbUrl: `http://127.0.0.1:${apiPort}/media/poster/${result.hash}.jpg` });
            // Remember which local WE wallpaper this loop came from, so the
            // library browser can badge it as 已导入 (works for dir and
            // file-inside-dir inputs alike).
            try {
              const weDir = weDirForPath(scenePath);
              if (weDir) {
                const weMap = loadWeImports();
                weMap[weDir.toLowerCase()] = { hash: result.hash };
                saveWeImports(weMap);
              }
            } catch {
              /* advisory only */
            }
            await pushConfigToSessions(next).catch(() => 0);
          })
          .catch((err: Error) => {
            importJob = {
              running: false,
              stage: "error",
              error: err.message,
              guide: err instanceof MissingDependencyError ? getInstallGuide(err.missing) : undefined,
            };
          });
        sendJson(res, 200, { ok: true, started: true });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/import-status") {
        sendJson(res, 200, importJob);
        return;
      }

      // Apply an item from the library: image by path, scene by cache hash.
      if (req.method === "POST" && url.pathname === "/api/apply-wallpaper") {
        const body = JSON.parse(await readBody(req));
        const r = await applyRef({
          hash: typeof body?.hash === "string" ? body.hash : undefined,
          path: typeof body?.path === "string" ? body.path : undefined,
        });
        // A manual switch is an explicit user choice — stop the playlist so
        // it doesn't yank the wallpaper away on the next tick. Re-enabling
        // resumes each plan from its saved position.
        if (runtimeConfig().rotation?.enabled) {
          stopRotationTimers();
          const next = runtimeConfig();
          if (next.rotation) {
            next.rotation.enabled = false;
            saveConfig(persisted(next));
          }
          console.log('serve: rotation paused (manual wallpaper switch)');
        }
        sendJson(res, 200, { ok: true, windows: r.windows, ...publicConfig(runtimeConfig()) });
        return;
      }

      // Library listing for the panel: static images + cached scene loops.
      // ?sort=name orders by filename; default is newest first (mtime desc).
      // Favorites float to the top regardless of sort.
      if (req.method === "GET" && url.pathname === "/api/library") {
        let fav: { hashes: string[]; paths: string[] } = { hashes: [], paths: [] };
        try {
          fav = JSON.parse(fs.readFileSync(path.join(dataDir(), "favorites.json"), "utf8"));
        } catch {
          /* no favorites yet */
        }
        const images: Array<{ name: string; path: string; mtimeMs: number; favorite: boolean }> = [];
        for (const f of fs.readdirSync(dataDir())) {
          if (/\.(jpe?g|png|webp|bmp)$/i.test(f)) {
            try {
              const p = path.join(dataDir(), f);
              images.push({ name: f, path: p, mtimeMs: fs.statSync(p).mtimeMs, favorite: fav.paths.includes(path.resolve(p)) });
            } catch {
              /* vanished */
            }
          }
        }
        const byFav = (a: { favorite: boolean }, b: { favorite: boolean }): number => Number(b.favorite) - Number(a.favorite);
        if (url.searchParams.get("sort") === "name") {
          images.sort((a, b) => byFav(a, b) || a.name.localeCompare(b.name, "zh-Hans-CN"));
        } else {
          images.sort((a, b) => byFav(a, b) || b.mtimeMs - a.mtimeMs);
        }
        const scenes: Array<{ hash: string; name?: string; sizeBytes: number; mtimeMs: number; favorite: boolean }> = [];
        try {
          for (const d of fs.readdirSync(scenesCacheRoot())) {
            const loop = path.join(scenesCacheRoot(), d, "loop.mp4");
            try {
              const st = fs.statSync(loop);
              let name: string | undefined;
              try {
                name = (JSON.parse(fs.readFileSync(path.join(scenesCacheRoot(), d, "name.json"), "utf8")) as { name?: string }).name;
              } catch {
                /* unnamed entry */
              }
              scenes.push({ hash: d, name, sizeBytes: st.size, mtimeMs: st.mtimeMs, favorite: fav.hashes.includes(d) });
            } catch {
              /* incomplete entry */
            }
          }
        } catch {
          /* no scenes dir yet */
        }
        scenes.sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.mtimeMs - a.mtimeMs);
        sendJson(res, 200, { images, scenes });
        return;
      }

      // Rename / delete library entries. Scenes are content-addressed, so a
      // display name lives in a small sidecar (name.json) and never affects
      // cache identity; images are plain files inside dataDir.
      if (req.method === "POST" && url.pathname === "/api/library-rename") {
        const body = JSON.parse(await readBody(req));
        const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
        if (!name) throw new Error("name is required");
        if (name.includes("/") || name.includes("\\") || name.includes("..")) throw new Error("invalid name");

        if (body?.kind === "scene" && typeof body?.hash === "string" && /^[a-f0-9]{8,64}$/.test(body.hash)) {
          const dir = path.join(scenesCacheRoot(), body.hash);
          if (!fs.existsSync(dir)) throw new Error("unknown scene hash");
          fs.writeFileSync(path.join(dir, "name.json"), JSON.stringify({ name }));
          sendJson(res, 200, { ok: true });
          return;
        }
        if (body?.kind === "image" && typeof body?.path === "string") {
          const oldPath = path.resolve(body.path);
          const renamed = renameLibraryImage(oldPath, name);
          // Resolve both sides: a config stored with forward slashes must
          // still count as the same file (strict === once missed and the
          // config kept pointing at the no-longer-existing old name).
          const cfg = runtimeConfig();
          if (cfg.wallpaperPath && path.resolve(cfg.wallpaperPath) === oldPath) {
            saveConfig(persisted({ ...cfg, wallpaperPath: renamed }));
          }
          sendJson(res, 200, { ok: true, path: renamed });
          return;
        }
        throw new Error("kind must be scene (with hash) or image (with path)");
      }

      if (req.method === "POST" && url.pathname === "/api/library-delete") {
        const body = JSON.parse(await readBody(req));
        const config = runtimeConfig();
        /** Also drops the deleted wallpaper from every rotation plan so the
         *  playlist does not error on a dead reference until the next save.
         *  The running timers keep the OLD entry list — restart so playback
         *  continues on the cleaned plans instead of erroring every tick. */
        const dropFromPlans = (match: (e: RotationEntry) => boolean): void => {
          const rot = normalizeRotation(runtimeConfig().rotation);
          let touched = false;
          for (const plan of rot.plans) {
            const kept = plan.entries.filter((e) => !match(e));
            if (kept.length !== plan.entries.length) {
              plan.entries = kept;
              touched = true;
            }
          }
          if (touched) {
            saveConfig(persisted({ ...runtimeConfig(), rotation: rot }));
            if (rot.enabled) startRotation(true);
          }
        };
        if (body?.kind === "scene" && typeof body?.hash === "string" && /^[a-f0-9]{8,64}$/.test(body.hash)) {
          if (config.sceneHash === body.hash) {
            throw new Error("该壁纸正在使用中 — 先切换到其他壁纸再删除");
          }
          const dir = path.join(scenesCacheRoot(), body.hash);
          if (!fs.existsSync(dir)) throw new Error("unknown scene hash");
          fs.rmSync(dir, { recursive: true, force: true });
          dropFromPlans((e) => e.hash === body.hash);
          sendJson(res, 200, { ok: true });
          return;
        }
        if (body?.kind === "image" && typeof body?.path === "string") {
          const target = path.resolve(body.path);
          // Normalize both sides: a config applied with forward slashes must
          // still count as "in use" (this guard once missed and an active
          // wallpaper got deleted).
          if (config.wallpaperPath && path.resolve(config.wallpaperPath) === target) {
            throw new Error("该壁纸正在使用中 — 先切换到其他壁纸再删除");
          }
          if (!isInsideDataDir(target) || !/\.(jpe?g|png|webp|bmp)$/i.test(target)) {
            throw new Error("only plugin-managed wallpapers can be deleted here");
          }
          fs.rmSync(target, { force: true });
          const thumb = path.join(thumbDir(), path.basename(target) + ".jpg");
          if (isInsideDataDir(thumb)) fs.rmSync(thumb, { force: true });
          dropFromPlans((e) => Boolean(e.path && path.resolve(e.path) === target));
          sendJson(res, 200, { ok: true });
          return;
        }
        throw new Error("kind must be scene (with hash) or image (with path)");
      }

      // --- wallpaper rotation (定时播放: duration-based playlist) -------------

      if (req.method === "GET" && url.pathname === "/api/rotation") {
        // Legacy mode+entries configs normalize into a single 默认方案.
        sendJson(res, 200, { rotation: normalizeRotation(runtimeConfig().rotation) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/rotation") {
        const body = JSON.parse(await readBody(req));
        const next = sanitizeRotation(body?.rotation);
        const stored = persisted({ ...runtimeConfig(), rotation: next });
        // Drop the legacy clock-time `schedule` field from the first version.
        delete (stored as unknown as Record<string, unknown>).schedule;
        delete (stored as unknown as Record<string, unknown>).transition;
        saveConfig(stored);
        // resume=true (the enable checkbox) continues from each plan's saved
        // position; an explicit 播放 keeps its restart-from-zero semantics.
        startRotation(body?.resume === true);
        sendJson(res, 200, { ok: true, rotation: next });
        return;
      }

      // 立即切换: skip ahead to the next playlist entry right now.
      if (req.method === "POST" && url.pathname === "/api/rotation-next") {
        sendJson(res, 200, skipRotation());
        return;
      }

      // Focus tracking (idle GPU): the injected page reports its visibility;
      // hidden freezes the playlist timer (remaining delay preserved).
      if (req.method === "POST" && url.pathname === "/api/rotation-visibility") {
        const body = JSON.parse(await readBody(req));
        const visible = body?.visible === true;
        if (visible === !rotationHidden) {
          sendJson(res, 200, { ok: true, unchanged: true });
          return;
        }
        rotationHidden = !visible;
        if (rotationHidden) {
          if (rotationTimer) {
            rotationRemainMs = Math.max(0, rotationDeadline - Date.now());
            clearTimeout(rotationTimer);
            rotationTimer = undefined;
          }
          console.log("serve: rotation frozen (page hidden)");
        } else if (rotationRemainMs > 0 && !rotationTimer) {
          scheduleRotationNext(rotationRemainMs);
          console.log("serve: rotation resumed (page visible)");
        }
        sendJson(res, 200, { ok: true, hidden: rotationHidden });
        return;
      }

      // Playlist status line for the panel (第 N/M 张 · 剩余 Xs).
      if (req.method === "GET" && url.pathname === "/api/rotation-state") {
        const s = rotationNow();
        if (!s.on || !s.plan) {
          sendJson(res, 200, { on: false });
          return;
        }
        sendJson(res, 200, {
          on: true,
          planName: s.plan.name,
          mode: s.plan.mode,
          index: rotationIndex,
          total: s.plan.entries.length,
          remainMs: rotationHidden ? rotationRemainMs : Math.max(0, rotationDeadline - Date.now()),
          frozen: rotationHidden,
        });
        return;
      }

      // --- storage stats + scene cache purge (F2) ---------------------------
      if (req.method === "GET" && url.pathname === "/api/storage") {
        let scenesBytes = 0;
        const entries: Array<{ hash: string; name?: string; sizeBytes: number }> = [];
        try {
          for (const d of fs.readdirSync(scenesCacheRoot())) {
            try {
              let size = 0;
              const walk = (dir: string): void => {
                for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
                  const p = path.join(dir, f.name);
                  if (f.isDirectory()) walk(p);
                  else { try { size += fs.statSync(p).size; } catch { /* gone */ } }
                }
              };
              walk(path.join(scenesCacheRoot(), d));
              let name: string | undefined;
              try {
                name = (JSON.parse(fs.readFileSync(path.join(scenesCacheRoot(), d, "name.json"), "utf8")) as { name?: string }).name;
              } catch {
                /* unnamed */
              }
              entries.push({ hash: d, name, sizeBytes: size });
              scenesBytes += size;
            } catch {
              /* partial entry */
            }
          }
        } catch {
          /* no scenes dir */
        }
        let thumbsBytes = 0;
        try {
          for (const f of fs.readdirSync(thumbDir())) {
            try { thumbsBytes += fs.statSync(path.join(thumbDir(), f)).size; } catch { /* gone */ }
          }
        } catch {
          /* no thumbs dir */
        }
        sendJson(res, 200, { scenesBytes, thumbsBytes, entries: entries.sort((a, b) => b.sizeBytes - a.sizeBytes) });
        return;
      }

      // Power-saver re-encode (GPU): loops are recorded at 1080p30/60 —
      // 720p24 crf26 cuts decode load ~60% and size ~70%. The scene in use
      // is skipped (its decoder holds the file open), replace only on shrink.
      if (req.method === "POST" && url.pathname === "/api/scenes-recompress") {
        const ff = await ffmpegPath();
        if (!ff) throw new Error("ffmpeg not found");
        const config = runtimeConfig();
        let done = 0;
        let skipped = 0;
        let savedBytes = 0;
        try {
          for (const d of fs.readdirSync(scenesCacheRoot())) {
            const loop = path.join(scenesCacheRoot(), d, "loop.mp4");
            try {
              if (!fs.statSync(loop).isFile()) continue;
              if (config.sceneHash === d) { skipped++; continue; }
              const before = fs.statSync(loop).size;
              const tmp = `${loop}.cmp-${process.pid}.mp4`;
              await execFileP(ff, [
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", loop,
                "-vf", "scale=-2:720", "-r", "24",
                "-c:v", "libx264", "-crf", "26", "-preset", "veryfast",
                "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an",
                tmp,
              ], { timeout: 300_000 });
              const after = fs.statSync(tmp).size;
              if (after > 0 && after < before) {
                fs.renameSync(tmp, loop);
                done++;
                savedBytes += before - after;
              } else {
                fs.rmSync(tmp, { force: true });
              }
            } catch {
              /* leave this entry as-is */
            }
          }
        } catch {
          /* no scenes dir */
        }
        sendJson(res, 200, { ok: true, done, skipped, savedBytes });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/scenes-purge") {
        const config = runtimeConfig();
        let removed = 0;
        try {
          for (const d of fs.readdirSync(scenesCacheRoot())) {
            if (config.sceneHash === d) continue; // the playing loop must survive
            try {
              fs.rmSync(path.join(scenesCacheRoot(), d), { recursive: true, force: true });
              removed++;
            } catch {
              /* locked */
            }
          }
        } catch {
          /* no scenes dir */
        }
        if (removed) {
          // Plans referencing purged scenes must not keep dead entries.
          const rot = normalizeRotation(runtimeConfig().rotation);
          for (const plan of rot.plans) plan.entries = plan.entries.filter((e) => !e.hash || fs.existsSync(path.join(scenesCacheRoot(), e.hash, "loop.mp4")));
          saveConfig(persisted({ ...runtimeConfig(), rotation: rot }));
          if (rot.enabled) startRotation(true);
        }
        sendJson(res, 200, { ok: true, removed });
        return;
      }

      // --- config export / import (F3) --------------------------------------
      if (req.method === "GET" && url.pathname === "/api/export") {
        const stored = runtimeConfig();
        sendJson(res, 200, {
          kind: "zcode-beautify-config",
          version: 1,
          exportedAt: new Date().toISOString(),
          config: {
            blur: stored.blur,
            dim: stored.dim,
            monet: stored.monet,
            wallpaperVisible: stored.wallpaperVisible,
            kenBurns: stored.kenBurns ?? false,
            fit: stored.fit,
            wallpaperPath: stored.wallpaperPath,
            mediaType: stored.mediaType,
            sceneHash: stored.sceneHash,
            rotation: normalizeRotation(stored.rotation),
            // 动态壁纸渲染器设置随配置导出/导入往返（导入走 sanitize + merge）。
            wallpaperRender: normalizeWallpaperRender(stored.wallpaperRender),
            wallpaperEffects: normalizeWallpaperEffects(stored.wallpaperEffects),
            hybridRender: stored.hybridRender !== false,
            // Prism 主题 rides the same export/import contract as the rest of
            // the appearance (sanitize() validates on import).
            prism: normalizePrism(stored.prism),
          },
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/import-config") {
        const body = JSON.parse(await readBody(req));
        if (body?.kind !== "zcode-beautify-config" || !body?.config) {
          throw new Error("not a zcode-beautify config export");
        }
        const incoming = body.config as Record<string, unknown>;
        const patch = sanitize(incoming); // blur/dim/monet/visible/kenBurns/fit
        const storedCfg = runtimeConfig();
        const withWp: BeautifyConfig = { ...storedCfg, ...patch };
        if (patch.wallpaperRender) {
          withWp.wallpaperRender = mergeWallpaperRender(
            storedCfg.wallpaperRender,
            incoming.wallpaperRender as Parameters<typeof mergeWallpaperRender>[1],
          );
        }
        if (patch.wallpaperEffects) {
          withWp.wallpaperEffects = mergeWallpaperEffects(storedCfg.wallpaperEffects, incoming.wallpaperEffects);
        }
        if (typeof incoming.wallpaperPath === "string" && fs.existsSync(incoming.wallpaperPath)) {
          withWp.wallpaperPath = incoming.wallpaperPath;
          withWp.mediaType = incoming.mediaType === "video" ? "video" : "image";
          withWp.sceneHash = typeof incoming.sceneHash === "string" ? incoming.sceneHash : undefined;
          // A foreign/hand-edited export may carry a bogus scene hash: gate it
          // like every other hash path or the wallpaper 404s to black.
          if (withWp.sceneHash && (!/^[a-f0-9]{8,64}$/.test(withWp.sceneHash) || !fs.existsSync(path.join(scenesCacheRoot(), withWp.sceneHash, "loop.mp4")))) {
            withWp.sceneHash = undefined;
            withWp.mediaType = "image";
          }
          withWp.sceneVideoUrl = withWp.mediaType === "video" && withWp.sceneHash
            ? `http://127.0.0.1:${apiPort}/media/scene/${withWp.sceneHash}.mp4`
            : undefined;
        }
        if (incoming.rotation) withWp.rotation = sanitizeRotation(incoming.rotation);
        saveConfig(persisted(withWp));
        const windows = await pushConfigToSessions(withWp).catch(() => 0);
        startRotation(true);
        sendJson(res, 200, { ok: true, windows });
        return;
      }

      // --- open library folders in the file manager (F6) ---------------------
      if (req.method === "POST" && url.pathname === "/api/open-folder") {
        const body = JSON.parse(await readBody(req));
        const target =
          body?.target === "scenes" ? scenesCacheRoot()
          : body?.target === "thumbs" ? thumbDir()
          : dataDir();
        fs.mkdirSync(target, { recursive: true });
        const opener = spawn(...openFolderCommand(target), { detached: true, stdio: "ignore" });
        // A missing opener emits 'error' asynchronously — unlistened (the old
        // bare `explorer` off Windows), that exception takes serve down.
        opener.on("error", () => undefined);
        opener.unref();
        sendJson(res, 200, { ok: true, path: target });
        return;
      }

      // --- recently-used wallpapers (F8) -------------------------------------
      if (req.method === "GET" && url.pathname === "/api/history") {
        sendJson(res, 200, { items: readHistory() });
        return;
      }

      // Usage-time ranking derived from the history log: the gap between one
      // application and the next approximates how long it stayed on screen.
      if (req.method === "GET" && url.pathname === "/api/stats") {
        const items = readHistory();
        const acc = new Map<string, { label: string; thumbUrl?: string; seconds: number }>();
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          const key = it.hash ?? it.path ?? String(i);
          const end = i > 0 ? items[i - 1].at : Date.now(); // newest first
          const dur = Math.max(0, Math.min(end - it.at, 24 * 3600 * 1000));
          const row = acc.get(key) ?? { label: it.label, thumbUrl: it.thumbUrl, seconds: 0 };
          row.seconds += Math.round(dur / 1000);
          acc.set(key, row);
        }
        const top = [...acc.entries()]
          .map(([key, v]) => ({ key, ...v }))
          .sort((a, b) => b.seconds - a.seconds)
          .slice(0, 8);
        sendJson(res, 200, { items: top });
        return;
      }

      // --- favorites (library pinning) --------------------------------------
      const favoritesFile = (): string => path.join(dataDir(), "favorites.json");
      const readFavorites = (): { hashes: string[]; paths: string[] } => {
        try {
          return JSON.parse(fs.readFileSync(favoritesFile(), "utf8"));
        } catch {
          return { hashes: [], paths: [] };
        }
      };
      if (req.method === "POST" && url.pathname === "/api/favorite") {
        const body = JSON.parse(await readBody(req));
        const fav = readFavorites();
        const toggle = (arr: string[], v: string, on: boolean): void => {
          const i = arr.indexOf(v);
          if (on && i < 0) arr.push(v);
          if (!on && i >= 0) arr.splice(i, 1);
        };
        if (typeof body?.hash === "string" && /^[a-f0-9]{8,64}$/.test(body.hash)) {
          toggle(fav.hashes, body.hash, body.on === true);
        } else if (typeof body?.path === "string") {
          toggle(fav.paths, path.resolve(body.path), body.on === true);
        } else {
          throw new Error("hash or path required");
        }
        fs.writeFileSync(favoritesFile(), JSON.stringify(fav, null, 2));
        sendJson(res, 200, { ok: true });
        return;
      }

      // Dominant-color swatches from the current wallpaper (theme pinning).
      if (req.method === "GET" && url.pathname === "/api/palette") {
        const config = runtimeConfig();
        const sourcePath =
          config.mediaType === "video" && config.sceneHash
            ? path.join(scenesCacheRoot(), config.sceneHash, "poster.jpg")
            : config.wallpaperPath
              ? await themeThumbFor(config.wallpaperPath)
              : undefined;
        let colors: string[] = [];
        if (sourcePath && fs.existsSync(sourcePath)) {
          try {
            colors = await extractPalette(sourcePath);
          } catch {
            /* fall through with empty palette */
          }
        }
        sendJson(res, 200, { colors, pinned: config.themeColor ?? null });
        return;
      }

      // Local Wallpaper Engine library browser (创意工坊 + myprojects): the
      // panel lists these and imports picked ones through the normal
      // /api/import-scene pipeline (wallpaper dirs are valid scene inputs).
      if (req.method === "GET" && url.pathname === "/api/we-library") {
        const items = listWeWallpapers();
        // "已导入" marks: dir(lower) -> { hash }. Recorded at import
        // completion; additionally seeded here by matching cached scene
        // names (user-renamed, e.g. 斯卡哈) against WE titles. Exact match
        // on the DECORATION-STRIPPED title (brackets/parens removed) wins;
        // otherwise a substring match counts only when that scene name
        // appears in exactly ONE workshop title — ambiguous names stay
        // unmarked instead of guessing wrong (伊什塔尔 alone would
        // otherwise badge seven different wallpapers).
        const map = loadWeImports();
        const sceneNames = cachedSceneNames();
        const cleanTitle = (t: string): string =>
          t.replace(/\[.*?\]/g, " ").replace(/（.*?）/g, " ").replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
        let dirty = false;
        for (const it of items) {
          const key = it.dir.toLowerCase();
          if (map[key]) continue;
          const exact = [...sceneNames.entries()].filter(([n]) => n === cleanTitle(it.title));
          // An exact name match only counts when that scene name is carried
          // by EXACTLY ONE workshop title: reposts share names (eight
          // projects titled 阿比 all exact-matched one cache entry and every
          // one previewed as 'imported' with the same loop).
          if (exact.length === 1 && exact[0][1].length === 1
            && items.filter((x) => cleanTitle(x.title) === exact[0][0]).length === 1) {
            map[key] = { hash: exact[0][1][0], seed: true };
            dirty = true;
            continue;
          }
          const contains = [...sceneNames.entries()].filter(([n]) => it.title.includes(n));
          if (contains.length === 1 && contains[0][1].length === 1
            && items.filter((x) => x.title.includes(contains[0][0])).length === 1) {
            map[key] = { hash: contains[0][1][0], seed: true };
            dirty = true;
          }
        }
        if (dirty) saveWeImports(map);
        sendJson(res, 200, {
          count: items.length,
          items: items.map((it) => ({
            id: it.id,
            title: it.title,
            type: it.type,
            dir: it.dir,
            importable: it.importable,
            imported: Boolean(it.imported || (map[it.dir.toLowerCase()] && fs.existsSync(path.join(scenesCacheRoot(), map[it.dir.toLowerCase()].hash, "loop.mp4")))),
            source: it.source,
            folder: it.folder ?? null,
            videoUrl: it.videoFile
              ? appTarget().id === "codex" ? codexFileUrl(path.join(it.dir, path.basename(it.videoFile))) : `/media/we-video?s=${it.source}&id=${encodeURIComponent(it.id)}&f=${encodeURIComponent(path.basename(it.videoFile))}`
              : null,
            previewUrl: it.previewName
              ? appTarget().id === "codex" ? codexFileUrl(path.join(it.dir, path.basename(it.previewName))) : `/media/we-preview?s=${it.source}&id=${encodeURIComponent(it.id)}&f=${encodeURIComponent(it.previewName)}`
              : null,
          })),
        });
        return;
      }

      // WE source videos: hover previews play the REAL wallpaper footage
      // straight from the workshop directory (video-type wallpapers).
      if (req.method === 'GET' && url.pathname === '/media/we-video') {
        const vf = resolveWePreview(
          String(url.searchParams.get('s') ?? ''),
          String(url.searchParams.get('id') ?? ''),
          String(url.searchParams.get('f') ?? ''),
          /^[^/:*?"<>|]+.(mp4|webm)$/i
        );
        if (!vf || !sendMediaFile(req, res, vf)) {
          sendJson(res, 404, { error: 'we video not found' });
        }
        return;
      }

      // WE preview thumbnails: s/id/f are resolved against the live
      // workshop/myprojects roots — no arbitrary path parameter anywhere.
      if (req.method === "GET" && url.pathname === "/media/we-preview") {
        const file = resolveWePreview(
          String(url.searchParams.get("s") ?? ""),
          String(url.searchParams.get("id") ?? ""),
          String(url.searchParams.get("f") ?? "")
        );
        if (!file || !sendMediaFile(req, res, file)) {
          sendJson(res, 404, { error: "we preview not found" });
        }
        return;
      }

      // Loop video streaming for the injected <video> layer (Range-capable).
      if (req.method === "GET" && url.pathname.startsWith("/media/scene/")) {
        const hash = /^\/media\/scene\/([a-f0-9]{8,64})\.mp4$/.exec(url.pathname)?.[1];
        if (!hash) {
          sendJson(res, 400, { error: "bad scene media path" });
          return;
        }
        const file = path.join(scenesCacheRoot(), hash, "loop.mp4");
        if (!sendMediaFile(req, res, file)) {
          sendJson(res, 404, { error: "scene media not found" });
        }
        return;
      }

      // Poster thumbnails (panel wallpaper previews).
      if (req.method === "GET" && url.pathname.startsWith("/media/poster/")) {
        const hash = /^\/media\/poster\/([a-f0-9]{8,64})\.jpg$/.exec(url.pathname)?.[1];
        if (!hash) {
          sendJson(res, 400, { error: "bad poster path" });
          return;
        }
        const file = path.join(scenesCacheRoot(), hash, "poster.jpg");
        if (!sendMediaFile(req, res, file)) {
          sendJson(res, 404, { error: "poster not found" });
        }
        return;
      }

      // Rust/WASM particle kernels (trusted packaged assets only).
      if (req.method === "GET" && url.pathname.startsWith("/media/wasm/")) {
        const name = decodeURIComponent(url.pathname.slice("/media/wasm/".length));
        if (name !== "particles-simd.wasm" && name !== "particles-scalar.wasm") {
          sendJson(res, 400, { error: "bad wasm asset" });
          return;
        }
        const dir = wasmAssetDir();
        if (!dir || !sendMediaFile(req, res, path.join(dir, name))) {
          sendJson(res, 404, { error: "wasm asset not built (npm run build:wasm)" });
        }
        return;
      }

      // Library image thumbnails: only plain image files inside the data dir.
      if (req.method === "GET" && url.pathname.startsWith("/media/lib/")) {
        const name = decodeURIComponent(url.pathname.slice("/media/lib/".length));
        // Allow any single filename component (incl. CJK); block traversal.
        // gif + svg serve the sidebar 运行中图标; svg is background-image only
        // in the renderer (scripts never run in that paint context).
        if (name.includes("..") || name.includes("/") || name.includes("\\") || !/^[^:"<>|*?]+\.(jpe?g|png|webp|bmp|gif|svg)$/i.test(name)) {
          sendJson(res, 400, { error: "bad library media path" });
          return;
        }
        const file = path.join(dataDir(), name);
        if (!isInsideDataDir(file) || !sendMediaFile(req, res, file)) {
          sendJson(res, 404, { error: "library media not found" });
        }
        return;
      }

      // 运行中图标 media: same guards as /media/lib, rooted at spinner/.
      if (req.method === "GET" && url.pathname.startsWith("/media/spinner/")) {
        const name = decodeURIComponent(url.pathname.slice("/media/spinner/".length));
        if (name.includes("..") || name.includes("/") || name.includes("\\") || !/^[^:"<>|*?]+\.(jpe?g|png|webp|bmp|gif|svg)$/i.test(name)) {
          sendJson(res, 400, { error: "bad spinner media path" });
          return;
        }
        const file = path.join(spinnerDir(), name);
        if (!isInsideDataDir(file) || !sendMediaFile(req, res, file)) {
          sendJson(res, 404, { error: "spinner media not found" });
        }
        return;
      }

      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(apiPort, "127.0.0.1", resolve);
  });
  mark("listenMs");

  // The listen-time listener above is one-shot; without a permanent one, any
  // later server error would be an unhandled 'error' event and crash serve.
  server.on("error", (err) => {
    console.error(`serve: http server error — ${(err as Error).message}`);
  });

  console.log(`serve: control API on http://127.0.0.1:${apiPort} — Ctrl+C to stop`);
  console.log(`serve: injecting into ${appTarget().appName} renderers on CDP port ${cdpPort}`);

  // Built-in-port fallback (unpackaged ZCode opens 9229 without the shortcut
  // flag) is resolved in the background: /api/health is already answering, and
  // the first poll below uses the provisional port meanwhile. A wrong
  // provisional port simply fails the first poll; the fast retry picks the
  // resolved one up.
  const startCdpResolution = (): void => {
    void resolveCdpPort(preferredCdpPort)
      .then((next) => {
        if (next !== cdpPort) {
          cdpPort = next;
          console.log(
            `serve: CDP port ${preferredCdpPort} unavailable — using ${appTarget().appName}'s built-in debugging port ${cdpPort}`
          );
        }
        timing.cdpResolveMs = Date.now() - startedAt;
        return next;
      })
      .catch(() => preferredCdpPort);
  };
  startCdpResolution();

  // --- wallpaper rotation (定时播放) ------------------------------------------
  // Three modes: "sequence" plays every entry for its duration in order and
  // loops; "random" does the same but never plays the same entry twice in a
  // row; "schedule" switches at daily HH:MM clock times and leaves the
  // wallpaper alone in between. A plan may also declare a daily time window
  // (F5): while "now" falls inside it, that plan plays regardless of
  // activePlanId. Re-enabling after a pause resumes each plan's saved
  // position (F1) instead of always restarting at entry 0.
  let rotationTimer: NodeJS.Timeout | undefined;
  let rotationTick: NodeJS.Timeout | undefined;
  let lastScheduleFire = "";
  let randomAvoid = -1;
  let rotationIndex = 0;
  /** Generation guard: a restart while an applyRef is in flight must leave
   *  the OLD timer chain dead — without it two chains both schedule switches. */
  let rotationGen = 0;
  /** Where each plan left off (F1), keyed by plan id. */
  const resumeIndex = new Map<string, number>();
  /** The plan id the window watcher currently has active (F5). */
  let windowPlanId: string | undefined;
  // Focus-pause bookkeeping (idle GPU): while the renderer page is hidden
  // (minimized / fully covered) the playlist freezes instead of decoding a
  // new wallpaper nobody sees; the remaining delay survives the pause.
  let rotationHidden = false;
  let rotationRemainMs = 0;
  let rotationDeadline = 0;

  /** Schedules the next entry switch; freezing instead when hidden. */
  function scheduleRotationNext(delayMs: number): void {
    if (rotationTimer) {
      clearTimeout(rotationTimer);
      rotationTimer = undefined;
    }
    rotationDeadline = Date.now() + delayMs;
    rotationRemainMs = delayMs;
    if (rotationHidden) return;
    rotationTimer = setTimeout(rotationFire, delayMs);
    rotationTimer.unref?.();
  }

  function rotationFire(): void {
    rotationTimer = undefined;
    const s = rotationNow();
    if (!s.on || !s.plan || s.plan.mode === "schedule" || !s.plan.entries.length) return;
    const total = s.plan.entries.length;
    let next: number;
    if (s.plan.id !== planIdAtSchedule) {
      next = (resumeIndex.get(s.plan.id) ?? -1) + 1;
    } else if (s.plan.mode === "random" && total > 1) {
      do {
        next = Math.floor(Math.random() * total);
      } while (next === randomAvoid);
    } else {
      next = (rotationIndex + 1) % total;
    }
    void playRotationEntry(next);
  }

  /** Which plan scheduled the pending timer (cross-plan handoff seed). */
  let planIdAtSchedule: string | undefined;

  const hhmmNow = (): string =>
    `${String(new Date().getHours()).padStart(2, "0")}:${String(new Date().getMinutes()).padStart(2, "0")}`;

  /** Daily-window containment; start > end means an overnight span. */
  function inWindow(win: { start: string; end: string } | undefined, hhmm: string): boolean {
    if (!win) return false;
    return win.start <= win.end
      ? hhmm >= win.start && hhmm <= win.end
      : hhmm >= win.start || hhmm <= win.end;
  }

  /** The rotation as it should play right now (normalized + active plan). */
  function rotationNow(): { on: boolean; plan?: RotationPlan } {
    const norm = normalizeRotation(runtimeConfig().rotation);
    if (!norm.enabled || !norm.plans.length) return { on: false };
    const hhmm = hhmmNow();
    const windowed = norm.plans.find((p) => inWindow(p.window, hhmm) && p.entries.length);
    const plan = windowed ?? norm.plans.find((p) => p.id === norm.activePlanId) ?? norm.plans[0];
    if (!plan || !plan.entries.length) return { on: false };
    return { on: true, plan };
  }

  function stopRotationTimers(): void {
    rotationGen++;
    if (rotationTimer) {
      clearTimeout(rotationTimer);
      rotationTimer = undefined;
    }
    if (rotationTick) {
      clearInterval(rotationTick);
      rotationTick = undefined;
    }
  }

  /**
   * Removes every injected artifact we own and closes the held CDP sockets.
   * Shared by the opt-out route and the host-plugin-off watchdog; rotation
   * timers stop first-class too, or a playlist tick would repaint a wallpaper
   * into a window that is still alive between teardown and process exit.
   */
  async function teardownHeldSessions(): Promise<number> {
    await sessionQueue;
    let cleared = 0;
    for (const [id, session] of held) {
      try {
        await clearTheme(session).catch(() => {});
        await boundedSend(
          session.conn.send("Runtime.evaluate", {
            expression: buildResetScript("zcode-beautify", { disable: true }),
          }),
          5000
        );
        cleared++;
      } catch {
        /* session already dead */
      }
      session.conn.close();
      held.delete(id);
    }
    stopRotationTimers();
    return cleared;
  }

  /**
   * Opens a FRESH CDP connection to every live renderer and runs the disable
   * teardown. Held sessions go stale (page reload changed the target, or an
   * earlier serve owned the page); relying on them alone is how a stopped
   * service used to leave the wallpaper/panel painted. The purge also sets the
   * persistent disabled marker so stale addScript registrations skip on reload.
   */
  async function purgeLiveRenderers(): Promise<number> {
    let purged = 0;
    try {
      const targets = pickRendererTargets(await listTargets(cdpPort));
      for (const target of targets) {
        if (!target.webSocketDebuggerUrl) continue;
        let conn: CdpConnection | undefined;
        try {
          conn = await CdpConnection.connect(target.webSocketDebuggerUrl);
          await boundedSend(
            conn.send("Runtime.evaluate", {
              expression: buildResetScript("zcode-beautify", { disable: true }),
            }),
            5000
          );
          purged++;
        } catch {
          /* target vanished/reloaded concurrently — next disable retries */
        } finally {
          try { conn?.close(); } catch { /* already closed */ }
        }
      }
    } catch {
      /* CDP unreachable: the held-session pass above is the only teardown */
    }
    return purged;
  }

  async function playRotationEntry(index: number): Promise<void> {
    const gen = rotationGen;
    const s = rotationNow();
    if (!s.on || !s.plan || s.plan.mode === "schedule") return;
    const rot = s.plan;
    const n = rot.entries.length;
    const i = ((index % n) + n) % n;
    const entry = rot.entries[i];
    randomAvoid = i;
    rotationIndex = i;
    resumeIndex.set(rot.id, i);
    try {
      const r = await applyRef(entry);
      console.log(`serve: rotation [${rot.name}/${rot.mode}] ${i + 1}/${n} -> ${entry.hash ?? entry.path} for ${entry.seconds}s (${r.windows} window(s))`);
    } catch (err) {
      console.error(`serve: rotation apply failed — ${(err as Error).message}`);
    }
    // A restart raced this apply: its chain owns the future; drop out here so
    // this stale chain can never schedule a second, competing timer.
    if (gen !== rotationGen) return;
    planIdAtSchedule = rot.id;
    scheduleRotationNext(Math.max(10, entry.seconds ?? 60) * 1000);
  }

  /** Schedule-mode minute check; the "date + HH:MM" key fires each entry at
   *  most once per day even though several ticks land inside its minute. */
  function checkRotationSchedule(): void {
    const s = rotationNow();
    if (!s.on || !s.plan || s.plan.mode !== "schedule") return;
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const fireKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()} ${hhmm}`;
    if (fireKey === lastScheduleFire) return;
    const due = s.plan.entries.filter((e) => e.time === hhmm);
    if (!due.length) return;
    lastScheduleFire = fireKey;
    const entry = due[due.length - 1];
    void applyRef(entry)
      .then((r) => console.log(`serve: rotation [${s.plan!.name}/schedule] ${hhmm} -> ${entry.hash ?? entry.path} (${r.windows} window(s))`))
      .catch((err: Error) => console.error(`serve: rotation schedule fire failed — ${err.message}`));
  }

  /** 20s day/night watcher: on a period flip re-inject the new look
   *  (in-memory push only — the stored config keeps both presets). */
  let dayNightWas: number | undefined;
  function dayNightTick(): void {
    const config = runtimeConfig();
    const dn = config.dayNight;
    if (!dn?.enabled) { dayNightWas = undefined; return; }
    const isDay = isDayPeriod(dn) ? 1 : 0;
    if (dayNightWas === undefined) { dayNightWas = isDay; return; }
    if (isDay !== dayNightWas) {
      dayNightWas = isDay;
      console.log(`serve: day/night flip -> ${isDay ? "day" : "night"} look`);
      void pushConfigToSessions(config).catch(() => 0);
    }
  }

  /** 20s watchdog for duration plans: switches to a plan whose window just
   *  opened (F5). Fires only on CHANGES — entry timing stays with the timers.
   *  When no window is active, windowPlanId must be re-anchored to the
   *  fallback plan or the next day's window-open would look like "no change"
   *  and never fire again. */
  function rotationWatch(): void {
    const norm = normalizeRotation(runtimeConfig().rotation);
    if (!norm.enabled) return;
    const hhmm = hhmmNow();
    const windowed = norm.plans.find((p) => inWindow(p.window, hhmm) && p.entries.length);
    if (windowed) {
      if (windowed.id !== windowPlanId) {
        console.log(`serve: rotation window -> plan "${windowed.name}" (${hhmm})`);
        startRotation(true);
      }
      return;
    }
    const fallback = norm.plans.find((p) => p.id === norm.activePlanId) ?? norm.plans[0];
    if (fallback && fallback.id !== windowPlanId) {
      // A window just CLOSED: fall back to the active plan (rotationNow
      // already picks it; the next timer tick or this restart makes it so).
      console.log(`serve: rotation window closed -> plan "${fallback.name}" (${hhmm})`);
      startRotation(true);
    }
  }

  /**
   * 立即切换: skip the rest of the current entry's duration and jump to the
   * next wallpaper right now (same next-pick logic as the timer callback).
   */
  function skipRotation(): { ok: boolean; error?: string } {
    const s = rotationNow();
    if (!s.on || !s.plan) return { ok: false, error: "定时播放未启用或方案为空" };
    if (s.plan.mode === "schedule") return { ok: false, error: "定时切换模式按时间点播放,无下一张" };
    if (rotationTimer) clearTimeout(rotationTimer);
    const total = s.plan.entries.length;
    let next: number;
    if (s.plan.mode === "random" && total > 1) {
      do {
        next = Math.floor(Math.random() * total);
      } while (next === rotationIndex);
    } else {
      next = rotationIndex + 1;
    }
    void playRotationEntry(next);
    return { ok: true };
  }

  /** (Re)starts or stops the playlist per the current stored rotation.
   *  resume=true continues each plan from its saved position (F1). */
  function startRotation(resume = false): void {
    stopRotationTimers();
    lastScheduleFire = "";
    randomAvoid = -1;
    const norm = normalizeRotation(runtimeConfig().rotation);
    const hhmm = hhmmNow();
    windowPlanId = (
      norm.plans.find((p) => inWindow(p.window, hhmm) && p.entries.length) ??
      norm.plans.find((p) => p.id === norm.activePlanId) ??
      norm.plans[0]
    )?.id;
    const s = rotationNow();
    if (!s.on || !s.plan) return;
    if (s.plan.mode === "schedule") {
      rotationTick = setInterval(checkRotationSchedule, 20_000);
      rotationTick.unref?.();
      checkRotationSchedule();
    } else {
      rotationTick = setInterval(rotationWatch, 20_000);
      rotationTick.unref?.();
      void playRotationEntry(resume ? (resumeIndex.get(s.plan.id) ?? 0) : 0);
    }
  }

  // Day/night look flips on its own 20s cadence — rotation running or not.
  const dayNightTimer = setInterval(dayNightTick, 20_000);
  dayNightTimer.unref?.();

  // The host plugin manager can switch the plugin off while this detached
  // daemon is running (it outlives the MCP process that spawned it). That
  // switch never reaches us as a signal — the host config is the only trace —
  // so without this watchdog the old theme kept being repainted after every
  // app restart even though the plugin manager showed "disabled".
  const stopIfHostDisabled = async (): Promise<boolean> => {
    if (!hostPluginDisabled()) return false;
    shuttingDown = true;
    const cleared = await teardownHeldSessions();
    const graceLabel = HOST_DISABLE_GRACE_MS >= 60_000
      ? `${Math.round(HOST_DISABLE_GRACE_MS / 60_000)} min`
      : `${Math.round(HOST_DISABLE_GRACE_MS / 1000)}s`;
    console.log(
      `serve: plugin disabled in ${appTarget().appName}'s plugin manager — removed ${cleared} injected window(s); waiting up to ${graceLabel} for re-enable`
    );
    // ZCode does not relaunch the MCP process of an existing session when the
    // plugin manager is switched back on. Stay dormant (API up, no injection)
    // for a short grace so a quick off→on toggle resumes this same daemon;
    // after that, exit and let the MCP-side watchdog / next app start recover.
    const deadline = Date.now() + HOST_DISABLE_GRACE_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      if (!hostPluginDisabled()) {
        console.log("serve: plugin re-enabled — resuming injection");
        shuttingDown = false;
        startRotation();
        return false;
      }
    }
    console.log("serve: plugin still disabled — stopping");
    process.exit(0);
    return true;
  };

  // Initial pass, then keep polling so restarts of the app get re-injected.
  if (await stopIfHostDisabled()) return;
  let pollState = await poll(runtimeConfig(), apiPort);
  mark("firstPollMs");
  // Resume an enabled rotation playlist (re-applies entry 0).
  startRotation();
  if (process.env.BEAUTIFY_TIMING === "1") {
    console.error(`serve timing ${JSON.stringify(timing)}`);
  }
  // Adaptive cadence: 150 ms while the app is starting / a renderer is still
  // waiting for its injection, 1.5 s once every window is held. The old fixed
  // 1.5 s sleep put up to 1.5 s between "window exists" and "wallpaper
  // visible" on every start.
  let fastUntil = Date.now() + POLL_BURST_MS;
  let lastTargets = pollState.rendererTargets;
  let lastResolveAt = Date.now();
  let delay = pollState.settled ? POLL_MS : POLL_FAST_MS;
  for (;;) {
    await new Promise((r) => setTimeout(r, delay));
    if (await stopIfHostDisabled()) return;
    pollState = await poll(runtimeConfig(), apiPort);
    if (!pollState.reachable) {
      // The app restarted (possibly switching between the launcher flag port
      // and the built-in dev port) — re-resolve (throttled) and keep the fast
      // cadence so a starting window is caught immediately.
      fastUntil = Date.now() + POLL_BURST_MS;
      lastTargets = 0;
      if (Date.now() - lastResolveAt > 5000) {
        lastResolveAt = Date.now();
        startCdpResolution();
      }
    } else if (pollState.rendererTargets !== lastTargets) {
      lastTargets = pollState.rendererTargets;
      fastUntil = Date.now() + POLL_BURST_MS;
    }
    delay = pollState.settled ? POLL_MS : (Date.now() < fastUntil ? POLL_FAST_MS : POLL_MS);
  }
}

/** Entries valid for the given mode; invalid ones are dropped silently. */
function validPlanEntries(mode: RotationMode, raw: unknown): RotationEntry[] {
  const out: RotationEntry[] = [];
  if (!Array.isArray(raw)) return out;
  const seenTimes = new Set<string>();
  for (const e of raw.slice(0, 20)) {
    if (!e || typeof e !== "object") continue;
    const { seconds, time, hash, path: imgPath } = e as { seconds?: unknown; time?: unknown; hash?: unknown; path?: unknown };
    const ref =
      typeof hash === "string" && /^[a-f0-9]{8,64}$/.test(hash) && fs.existsSync(path.join(scenesCacheRoot(), hash, "loop.mp4"))
        ? { hash }
        : typeof imgPath === "string" && fs.existsSync(imgPath)
          ? { path: imgPath }
          : undefined;
    if (!ref) continue;
    if (mode === "schedule") {
      if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) continue;
      if (seenTimes.has(time)) continue;
      seenTimes.add(time);
      out.push({ time, ...ref });
    } else {
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 10 || seconds > 86400) continue;
      out.push({ seconds: Math.round(seconds), ...ref });
    }
  }
  return out;
}

/**
 * Normalizes whatever is stored (pre-plans legacy shape or current shape)
 * into the plans form; a legacy playlist becomes the single 默认方案.
 */
function normalizeRotation(stored: unknown): RotationConfig {
  const legacy = stored as { enabled?: unknown; mode?: unknown; entries?: unknown } | undefined;
  const plansShape = stored as { plans?: unknown } | undefined;
  if (Array.isArray(plansShape?.plans) && (plansShape!.plans as unknown[]).length) {
    return sanitizeRotation(stored);
  }
  const mode: RotationMode = legacy?.mode === "random" || legacy?.mode === "schedule" ? legacy.mode : "sequence";
  return {
    enabled: typeof legacy?.enabled === "boolean" ? legacy.enabled : false,
    activePlanId: "default",
    plans: [{ id: "default", name: "默认方案", mode, entries: validPlanEntries(mode, legacy?.entries) }],
  };
}

/**
 * Validates a rotation config posted by the panel. Accepts both the current
 * {enabled, activePlanId, plans[]} shape and the legacy flat playlist. Plans
 * keep their identity (id) when it looks sane; names default to 方案 N; a
 * plan with no valid entries is dropped; at least one plan always remains.
 */
function sanitizeRotation(raw: unknown): RotationConfig {
  const r = (raw ?? {}) as { enabled?: unknown; activePlanId?: unknown; plans?: unknown; mode?: unknown; entries?: unknown };
  const plansRaw: unknown[] = Array.isArray(r.plans) && r.plans.length
    ? r.plans.slice(0, 10)
    : [{ mode: r.mode, entries: r.entries }];
  const plans: RotationPlan[] = [];
  const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  plansRaw.forEach((p, i) => {
    if (!p || typeof p !== "object") return;
    const q = p as { id?: unknown; name?: unknown; mode?: unknown; transition?: unknown; window?: unknown; entries?: unknown };
    const mode: RotationMode = q.mode === "random" || q.mode === "schedule" ? q.mode : "sequence";
    // Plans without (valid) entries are kept: a freshly created plan in the
    // panel starts empty, and dropping it here would make it vanish on save.
    const entries = validPlanEntries(mode, q.entries);
    const transition =
      q.transition === "fade" || q.transition === "none" || q.transition === "slide" || q.transition === "zoom" || q.transition === "blur"
        ? q.transition
        : undefined;
    const id = typeof q.id === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(q.id) ? q.id : `p${Date.now().toString(36)}${i}`;
    const name = typeof q.name === "string" && q.name.trim() ? q.name.trim().slice(0, 20) : `方案 ${i + 1}`;
    const plan: RotationPlan = { id, name, mode, entries };
    if (transition) plan.transition = transition;
    // Optional daily activation window (F5): "HH:MM"-"HH:MM", overnight spans
    // (start > end) allowed. Only stored when both ends parse.
    const w = q.window as { start?: unknown; end?: unknown } | undefined;
    if (w && typeof w.start === "string" && typeof w.end === "string" && HHMM_RE.test(w.start) && HHMM_RE.test(w.end) && w.start !== w.end) {
      plan.window = { start: w.start, end: w.end };
    }
    plans.push(plan);
  });
  if (!plans.length) {
    plans.push({ id: "default", name: "方案 1", mode: "sequence", entries: [] });
  }
  const activePlanId =
    typeof r.activePlanId === "string" && plans.some((p) => p.id === r.activePlanId) ? r.activePlanId : plans[0].id;
  return { enabled: r.enabled === true, activePlanId, plans };
}

/**
 * Native wallpaper file picker, shown from the serve process via PowerShell
 * WinForms (STA + a topmost owner form so it surfaces above ZCode). The
 * panel is a web page and cannot read absolute paths from <input type=file>,
 * so the dialog has to live in this local process. Resolves "" on cancel.
 */
async function pickFileViaDialog(): Promise<string[]> {
  const script = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$d = New-Object System.Windows.Forms.OpenFileDialog
$d.Title = '选择动态壁纸 (可多选:场景 .pkg / 视频 .mp4 .mov .m4v,或壁纸目录内任意文件)'
$d.Filter = '动态壁纸 (*.pkg;*.json;*.gif;*.jpg;*.png;*.mp4;*.webm;*.mov;*.m4v)|*.pkg;*.json;*.gif;*.jpg;*.png;*.mp4;*.webm;*.mov;*.m4v|所有文件 (*.*)|*.*'
$d.Multiselect = $true
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $d.FileNames | ForEach-Object { Write-Output $_ } }`;
  try {
    const { stdout } = await promisify(execFile)("powershell", ["-STA", "-NoProfile", "-Command", script], { timeout: 300_000, windowsHide: true });
    return stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** Renames a plugin-managed wallpaper image, keeping its extension.
 *  Collisions get a numeric suffix — a bare rename would SILENTLY OVERWRITE
 *  the existing file (Windows MoveFileEx semantics). */
function renameLibraryImage(oldPath: string, name: string): string {
  if (!isInsideDataDir(oldPath) || !/\.(jpe?g|png|webp|bmp)$/i.test(oldPath)) {
    throw new Error("only plugin-managed wallpapers can be renamed here");
  }
  const ext = path.extname(oldPath);
  const safe = name.replace(/[\/:*?"<>|]/g, "").trim() || "wallpaper";
  let newPath = path.join(path.dirname(oldPath), safe + ext);
  // Case-insensitive comparison catches plain renames AND case-only renames
  // (Windows permits the latter — the rename must still happen, so "same
  // file" skips only when the path is byte-identical).
  if (path.resolve(newPath) !== path.resolve(oldPath)) {
    if (newPath.toLowerCase() !== path.resolve(oldPath).toLowerCase()) {
      for (let i = 2; fs.existsSync(newPath); i++) {
        newPath = path.join(path.dirname(oldPath), `${safe}(${i})${ext}`);
      }
    }
    fs.renameSync(oldPath, newPath);
  }
  // Keep the palette thumb beside it (keyed by basename); the old one would
  // orphan and slowly pile up in thumbs/.
  const oldThumb = path.join(thumbDir(), path.basename(oldPath) + ".jpg");
  if (fs.existsSync(oldThumb)) {
    try {
      fs.renameSync(oldThumb, path.join(thumbDir(), path.basename(newPath) + ".jpg"));
    } catch {
      /* cosmetic only */
    }
  }
  return newPath;
}

function isInsideDataDir(target: string): boolean {
  const rel = path.relative(path.resolve(dataDir()), path.resolve(target));
  return rel !== "" && !rel.startsWith("..");
}
