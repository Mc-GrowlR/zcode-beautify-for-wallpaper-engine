/**
 * T41 WALLPAPER VIDEO PLAYBACK verification: the injected bootstrap's playback
 * controller — the contract behind "wallpaper video stops when the window is
 * hidden, resumes exactly one instance on return, reuses the element for
 * appearance-only pushes, and leaves no decoder/timer behind on teardown".
 *
 * Runs the REAL production bootstrap (buildBootstrapScript) inside jsdom with
 * a stubbed HTMLMediaElement: jsdom has no media pipeline, so play/pause/load
 * and currentTime are instrumented and the watchdog interval is driven by
 * hand. No live ZCode needed.
 *
 * Run: npx tsx test/t41-playback-lifecycle.ts   (also part of: npm test)
 */
import { JSDOM, VirtualConsole } from "jsdom";
import { buildBootstrapScript, buildResetScript } from "../src/core/cdp.js";
import { buildPayload, DEFAULT_CONFIG } from "../src/core/inject.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- part A: emitted CSS no longer builds a filter layer at blur 0 -----------
{
  const css0 = buildPayload({ ...DEFAULT_CONFIG, port: 9222, blur: 0 }).css;
  const block = css0.match(/#zcode-beautify-wallpaper \{([\s\S]*?)\}/)?.[1] ?? "";
  check("blur 0 emits filter: none (no offscreen filter pass)", /filter:\s*none/.test(block), block.replace(/\s+/g, " ").slice(0, 80));
  check("blur 0 never emits blur(0px)", !css0.includes("blur(0px)"));
  check("blur 0 emits transform: none", /transform:\s*none/.test(block));

  const css8 = buildPayload({ ...DEFAULT_CONFIG, port: 9222, blur: 8 }).css;
  check("blur 8 keeps the real filter", css8.includes("filter: blur(8px)"));
  check("blur 8 keeps the 1.04 upscale", css8.includes("transform: scale(1.04)"));

  // A live video repaints the layer on every decoded frame, so a layer filter
  // re-runs a full-screen offscreen blur per frame (measured 45 → 13-16 fps on
  // an iGPU): video wallpapers ignore `blur` and keep only the dim scrim.
  const vidCfg = { ...DEFAULT_CONFIG, port: 9222, blur: 8, sceneVideoUrl: "http://127.0.0.1:9223/media/scene/loop.mp4" };
  const vidCss = buildPayload(vidCfg).css;
  const vidBlock = vidCss.match(/#zcode-beautify-wallpaper \{([\s\S]*?)\}/)?.[1] ?? "";
  check("video wallpaper ignores blur (no per-frame filter pass)", /filter:\s*none/.test(vidBlock), vidBlock.replace(/\s+/g, " ").slice(0, 80));
  check("video wallpaper emits no blur() at all", !vidBlock.includes("blur("));
  check("video wallpaper keeps the dim scrim", vidCss.includes("#zcode-beautify-wallpaper::after"));
  // A hidden video paints nothing, so the stored blur must come back as soon as
  // the wallpaper is switched off.
  const vidHidden = buildPayload({ ...vidCfg, wallpaperVisible: false }).css;
  check("blur returns when the video wallpaper is hidden", vidHidden.includes("filter: blur(8px)"));
}

// --- part B: lifecycle behaviour in jsdom ------------------------------------
const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
  url: "http://zb.test/",
  pretendToBeVisual: true,
  runScripts: "outside-only", // window.eval must run inside the jsdom realm
  virtualConsole: new VirtualConsole(),
});
const w = dom.window as unknown as {
  eval: (s: string) => unknown;
  document: Document;
  Event: typeof Event;
  HTMLMediaElement: { prototype: Record<string, unknown> };
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
  __zcodeBeautify?: Record<string, unknown>;
} & typeof dom.window;
const doc = w.document;

// HTMLMediaElement: instrument the four calls the controller uses.
const mediaProto = w.HTMLMediaElement.prototype as Record<string, unknown>;
Object.defineProperty(mediaProto, "paused", {
  configurable: true,
  get(this: { __paused?: boolean }) { return this.__paused !== false; },
});
Object.defineProperty(mediaProto, "ended", { configurable: true, get() { return false; } });
Object.defineProperty(mediaProto, "readyState", { configurable: true, get() { return 4; } });
Object.defineProperty(mediaProto, "currentTime", {
  configurable: true,
  get(this: { __ct?: number }) { return this.__ct ?? 0; },
  set(this: { __ct?: number }, v: number) { this.__ct = v; },
});
mediaProto.play = function (this: Record<string, unknown>) {
  (this as { __paused?: boolean }).__paused = false;
  this.__playCount = ((this.__playCount as number) || 0) + 1;
  return Promise.resolve();
};
mediaProto.pause = function (this: { __paused?: boolean }) { this.__paused = true; };
mediaProto.load = function (this: Record<string, unknown>) {
  this.__loadCount = ((this.__loadCount as number) || 0) + 1;
};

// Visibility: jsdom's document.hidden is read-only; back it with a switch so
// the test can drive real visibilitychange events.
let hidden = false;
Object.defineProperty(doc, "hidden", { configurable: true, get: () => hidden });
Object.defineProperty(doc, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
const setHidden = (v: boolean) => {
  hidden = v;
  doc.dispatchEvent(new w.Event("visibilitychange"));
};

// Watchdog interval: capture it instead of waiting 2s per tick.
const intervals = new Map<number, { fn: () => void; ms: number }>();
let nextTimer = 1;
w.setInterval = ((fn: () => void, ms: number) => {
  const id = nextTimer++;
  intervals.set(id, { fn, ms });
  return id;
}) as typeof w.setInterval;
w.clearInterval = ((id: number) => { intervals.delete(id); }) as typeof w.clearInterval;
const tick = () => { for (const it of [...intervals.values()]) it.fn(); };

type FakeVideo = HTMLElement & {
  paused: boolean; currentTime: number; readyState: number;
  __paused?: boolean; __ct?: number; __playCount?: number; __loadCount?: number;
  dataset: DOMStringMap; getAttribute(n: string): string | null; setAttribute(n: string, v: string): void;
};
const vid = (id = "zcode-beautify-video") => doc.getElementById(id) as FakeVideo | null;

const SRC_A = "http://127.0.0.1:9223/media/scene/aaaa.mp4?t=1";
const SRC_B = "http://127.0.0.1:9223/media/scene/bbbb.mp4?t=1";
const IMG = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const CSS_A = "/*wallpaper css A*/#zcode-beautify-wallpaper{filter:none}";
const CSS_B = "/*wallpaper css B (appearance push)*/#zcode-beautify-wallpaper{filter:none}";
const bootOf = (over: Record<string, unknown>) => buildBootstrapScript({
  css: CSS_A,
  videoSrc: SRC_A,
  transition: "none",
  kenBurns: false,
  videoVolume: 0,
  startupClean: false,
  chatUi: false,
  ...over,
});

// First mount: live video + playing + watchdog armed.
w.eval(bootOf({}));
const v1 = vid()!;
check("first apply creates the live video", !!v1 && v1.getAttribute("src") === SRC_A);
check("first apply starts playback", v1.__paused === false, `paused=${v1.paused}`);
check("watchdog armed while visible", intervals.size === 1 && (w.__zcodeBeautify as any).watchdog);
check("PLAY_VER stamped", (w.__zcodeBeautify as any).playVer === "2");

// Appearance-only push: same src, different CSS. The element must survive.
v1.currentTime = 5.3;
const playCountBefore = v1.__playCount ?? 0;
const loadCountBefore = v1.__loadCount ?? 0;
w.eval(bootOf({ css: CSS_B }));
const v2 = vid()!;
check("appearance push reuses the SAME video element", v2 === v1);
check("appearance push keeps playback progress", v2.currentTime === 5.3, String(v2.currentTime));
check("appearance push does not restart playback", (v2.__playCount ?? 0) === playCountBefore);
check("appearance push does not reload the media", (v2.__loadCount ?? 0) === loadCountBefore);
check("appearance push swaps the stylesheet", (doc.getElementById("zcode-beautify-style")?.textContent ?? "") === CSS_B);

// Hidden: pause + watchdog stops. Focus loss alone must NOT pause.
hidden = true;
doc.dispatchEvent(new w.Event("visibilitychange"));
check("hidden pauses the live video", v2.paused === true);
check("hidden disarms the watchdog", intervals.size === 0 && !(w.__zcodeBeautify as any).watchdog);
w.dispatchEvent(new w.Event("focus")); // focus while hidden must not wake it
check("focus while hidden keeps it parked", v2.paused === true);

// A stray, non-live video must never be resumed.
const stray = doc.createElement("video") as FakeVideo;
stray.setAttribute("src", "http://127.0.0.1:9223/media/scene/stray.mp4");
stray.__paused = true;
doc.getElementById("zcode-beautify-wallpaper")!.appendChild(stray);
setHidden(false);
check("visible resumes the live video", v2.paused === false);
check("visible resume touches only the live instance", stray.paused === true, `stray plays=${stray.__playCount ?? 0}`);
check("visible re-arms the watchdog", intervals.size === 1);

// Watchdog: frozen clock loads at most once per 30s (was every 4s).
const loadBeforeFreeze = v2.__loadCount ?? 0;
v2.currentTime = 7;
tick(); // prime lastClock
v2.currentTime = 7;
tick(); // stall 1
tick(); // stall 2 -> one load
check("frozen clock triggers one recovery load", (v2.__loadCount ?? 0) === loadBeforeFreeze + 1, `${v2.__loadCount}`);
tick();
tick();
tick();
check("recovery load is rate-limited (no 4s loop)", (v2.__loadCount ?? 0) === loadBeforeFreeze + 1);

// Swapping to a DIFFERENT loop retires the old decoder and starts the new one.
w.eval(bootOf({ videoSrc: SRC_B, css: CSS_A }));
const v3 = vid()!;
check("new src builds a fresh element", v3 !== v2 && v3.getAttribute("src") === SRC_B);
check("new src plays the new element once", (v3.__playCount ?? 0) === 1);
check("outgoing element is retired and unloaded", v2.getAttribute("src") === null && v2.dataset.zbRetired === "1" && v2.paused === true);

// Back to a static wallpaper: the layer, source, watchdog and timers all go.
const liveBeforeTeardown = v3;
w.eval(bootOf({ videoSrc: undefined, css: CSS_A }));
check("static switch removes the wallpaper layer", !doc.getElementById("zcode-beautify-wallpaper"));
check("static switch unloads the decoder", liveBeforeTeardown.getAttribute("src") === null && liveBeforeTeardown.paused === true);
check("static switch leaves no live video", !vid());
check("static switch disarms the watchdog", intervals.size === 0 && !(w.__zcodeBeautify as any).watchdog);
check("static switch stores an empty videoSrc", (w.__zcodeBeautify as any).videoSrc === "");

// Image -> video transition: the old image stays composited while the new
// decoder warms up (a premature background clear would flash the desktop
// through), and promote lands on exactly one playing video.
w.eval(bootOf({ videoSrc: undefined, wallpaperDataUri: IMG, transition: "fade" }));
const wpEl = doc.getElementById("zcode-beautify-wallpaper")!;
check("image wallpaper paints the layer", (wpEl.style.backgroundImage || "").includes("data:image"));
w.eval(bootOf({ transition: "fade" }));
check("image stays behind a warming video", (wpEl.style.backgroundImage || "").includes("data:image"), (wpEl.style.backgroundImage || "").slice(0, 32));
await sleep(950);
check("promote clears the image once the video is live", (wpEl.style.backgroundImage || "none") === "none");
const tv = vid()!;
check("transition lands on one live playing video", !!tv && tv.__paused === false && doc.querySelectorAll("#zcode-beautify-wallpaper video").length === 1);

// Reset (还原外观) after a video is live: same guarantees.
w.eval(bootOf({}));
const live2 = vid()!;
check("video restored for the reset check", !!live2 && live2.paused === false);
w.eval(buildResetScript());
check("reset removes the wallpaper", !doc.getElementById("zcode-beautify-wallpaper"));
check("reset unloads the decoder", live2.getAttribute("src") === null && live2.paused === true);
check("reset clears the watchdog", intervals.size === 0 && !(w.__zcodeBeautify as any).watchdog);
check("reset clears the playback generation", (w.__zcodeBeautify as any).playVer === null);
check("reset drops the stylesheet", !doc.getElementById("zcode-beautify-style"));

dom.window.close();

console.log(failed ? `\nT41: ${failed} check(s) FAILED` : "\nT41: all checks passed");
process.exit(failed ? 1 : 0);
