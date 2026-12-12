/**
 * T44 RENDER FALLBACK verification: every failure path must restore the
 * native video FIRST, release the GL resources afterwards, record ONE reason
 * code and lock the window until an explicit retry (or the next page load).
 *
 * Faults are injected with the shared jsdom/WebGL mock: missing rVFC, shader
 * compile failure, texture upload exception, budget overflow, a frozen output
 * while the media clock advances, and WEBGL_lose_context-style context loss.
 *
 * Run: npx tsx test/t44-render-fallback.ts   (also part of: npm test)
 */
import { buildBootstrapScript } from "../src/core/cdp.js";
import { createWallpaperDom, type FakeDomOptions } from "./helpers/fakeDom.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}

const SRC = "http://127.0.0.1:9223/media/scene/cccc.mp4?t=1";
const POSTER = "http://127.0.0.1:9223/media/poster/deadbeef.jpg?t=1";
const CSS = "/*fallback css*/#zcode-beautify-wallpaper{filter:blur(12px)}";

const renderCfg = (over: Record<string, unknown> = {}) => ({
  engine: "webgl2",
  preset: "balanced",
  scale: 0.75,
  maxFps: 0,
  allow: true,
  blurPx: 12,
  code: "",
  ...over,
});
const boot = (over: Record<string, unknown> = {}) =>
  buildBootstrapScript({
    css: CSS,
    videoSrc: SRC,
    posterSrc: POSTER,
    transition: "none",
    kenBurns: false,
    videoVolume: 0,
    startupClean: false,
    chatUi: false,
    wallpaperRender: renderCfg(),
    ...over,
  } as Parameters<typeof buildBootstrapScript>[0]);

function scenario(opts: FakeDomOptions) {
  const dom = createWallpaperDom(opts);
  const { w, doc } = dom;
  const video = () => doc.getElementById("zcode-beautify-video") as any;
  const canvas = () => doc.getElementById("zcode-beautify-gl") as HTMLCanvasElement | null;
  const R = () => w.__zcodeBeautify.wallpaperRender as any;
  const state = () => R() && R().state();
  return { dom, w, doc, video, canvas, R, state };
}

// --- 1. missing requestVideoFrameCallback -----------------------------------
{
  const s = scenario({ rvfc: false });
  s.w.eval(boot());
  check("no-rvfc: engine falls back", s.state()?.failure === "no-rvfc", JSON.stringify(s.state()));
  check("no-rvfc: canvas released", !s.canvas());
  check("no-rvfc: native video keeps playing", s.video().__paused === false && s.video().getAttribute("src") === SRC);
  check("no-rvfc: layer CSS blur restored (no gl class)", !s.doc.getElementById("zcode-beautify-wallpaper")!.classList.contains("zcode-beautify-gl-on"));
  // Failure lock: three more pushes must not retry.
  for (let i = 0; i < 3; i++) s.w.eval(boot({ css: `${CSS}/*${i}*/` }));
  check("no-rvfc: failure lock survives re-injection", !s.canvas() && s.state()?.failure === "no-rvfc");
  // Manual retry with the interface now available starts the engine again.
  s.dom.setRvfcEnabled(true);
  s.R().retry();
  check("no-rvfc: retry engages once the interface exists", s.state()?.active === true && !!s.canvas(), JSON.stringify(s.state()));
  s.dom.close();
}

// --- 2. shader / program compile failure -----------------------------------
{
  const s = scenario({ compileOk: false });
  s.w.eval(boot());
  check("shader failure: falls back with shader-failed", s.state()?.failure === "shader-failed", JSON.stringify(s.state()));
  check("shader failure: canvas released, video live", !s.canvas() && s.video().__paused === false);
  check("shader failure: gl class removed", !s.doc.getElementById("zcode-beautify-wallpaper")!.classList.contains("zcode-beautify-gl-on"));
  s.dom.close();
}

// --- 3. upload exception (CORS / tainted pixels) ---------------------------
{
  const s = scenario({ texThrows: true });
  s.w.eval(boot());
  check("upload exception: falls back with upload-failed", s.state()?.failure === "upload-failed", JSON.stringify(s.state()));
  check("upload exception: native picture preserved", !s.canvas() && s.video().__paused === false);
  s.dom.close();
}

// --- 4. resource budget overflow (64 MiB first-round cap) ------------------
{
  const s = scenario({ videoWidth: 8192, videoHeight: 8192 });
  s.w.eval(boot());
  check("over budget: falls back with over-budget", s.state()?.failure === "over-budget", JSON.stringify(s.state()));
  check("over budget: no canvas left behind", !s.canvas());
  s.dom.close();
}

// --- 5. 2s output timeout while the media clock advances -------------------
{
  const s = scenario({});
  let vnow = 1000;
  Object.defineProperty(s.w.performance, "now", { configurable: true, value: () => vnow });
  s.w.eval(boot());
  check("timeout: engine active before the stall", s.state()?.active === true, JSON.stringify(s.state()));
  // A frame was drawn, then output stops while currentTime still advances.
  s.video().currentTime = 5;
  vnow += 2600;
  s.dom.tickTimers(1);
  check("timeout: 2s with an advancing clock triggers frame-timeout", s.state()?.failure === "frame-timeout", JSON.stringify(s.state()));
  check("timeout: native picture restored", !s.canvas() && s.video().__paused === false);
  // Retry (manual) recovers.
  s.R().retry();
  check("timeout: manual retry recovers", s.state()?.active === true && !!s.canvas(), JSON.stringify(s.state()));
  s.dom.close();
}

// --- 6. context loss (WEBGL_lose_context) ---------------------------------
{
  const s = scenario({});
  s.w.eval(boot());
  const c = s.canvas()!;
  const layer = s.doc.getElementById("zcode-beautify-wallpaper")!;
  let classAtRemove: boolean | null = null;
  const origRemove = c.remove.bind(c);
  c.remove = () => {
    classAtRemove = layer.classList.contains("zcode-beautify-gl-on");
    origRemove();
  };
  // WEBGL_lose_context.loseContext() ends in this event; jsdom gets the event.
  c.dispatchEvent(new s.w.Event("webglcontextlost", { cancelable: true }) as Event);
  check("context loss: falls back with context-lost", s.state()?.failure === "context-lost", JSON.stringify(s.state()));
  check("context loss: native styles restored BEFORE GL release", classAtRemove === false, String(classAtRemove));
  check("context loss: canvas removed, video still live", !s.canvas() && s.video().__paused === false);
  s.dom.close();
}

// --- 6b. source failure: cached poster stays as the picture ----------------
{
  const s = scenario({});
  // Native path first: no GL canvas ever covers the poster.
  s.w.eval(boot({ wallpaperRender: renderCfg({ allow: false, engine: "native", code: "engine-native" }) }));
  const v = s.video();
  v.dispatchEvent(new s.w.Event("error"));
  const bg = s.doc.getElementById("zcode-beautify-wallpaper")!.style.backgroundImage;
  check("video error paints the cached poster", String(bg).includes("/media/poster/deadbeef.jpg"), String(bg).slice(0, 80));
  check("video error keeps the native element (no blank layer)", !!s.video());
  s.dom.close();
}

// --- 7. destroy is idempotent ---------------------------------------------
{
  const s = scenario({});
  s.w.eval(boot());
  const R = s.R();
  let threw = false;
  try {
    R.destroy();
    R.destroy();
    R.retry(); // after destroy must be a no-op, never resurrect a canvas
  } catch (e) {
    threw = true;
  }
  check("destroy twice never throws", !threw);
  check("destroy leaves no canvas", !s.canvas());
  s.dom.close();
}

console.log(failed ? `\nT44: ${failed} check(s) FAILED` : "\nT44: all checks passed");
process.exit(failed ? 1 : 0);
