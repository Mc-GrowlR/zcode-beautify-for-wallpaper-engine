/**
 * T43 RENDER LIFECYCLE verification: the injected WebGL2 engine must attach at
 * most one canvas and one requestVideoFrameCallback to the ONE live wallpaper
 * video; repeated injections (20×), appearance-only pushes, source switches,
 * hide/resume and reset must not leak elements, callbacks or decoders.
 *
 * Runs the REAL production bootstrap (buildBootstrapScript) in jsdom with the
 * shared media/WebGL mock. No live ZCode and no GPU needed.
 *
 * Run: npx tsx test/t43-render-lifecycle.ts   (also part of: npm test)
 */
import { buildBootstrapScript, buildResetScript } from "../src/core/cdp.js";
import { createWallpaperDom } from "./helpers/fakeDom.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}

const SRC_A = "http://127.0.0.1:9223/media/scene/aaaa.mp4?t=1";
const SRC_B = "http://127.0.0.1:9223/media/scene/bbbb.mp4?t=1";
const CSS_A = "/*css A*/#zcode-beautify-wallpaper{filter:blur(12px)}";
const CSS_B = "/*css B*/#zcode-beautify-wallpaper{filter:blur(12px);--x:1}";

const dom = createWallpaperDom();
const { w, doc } = dom;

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
    css: CSS_A,
    videoSrc: SRC_A,
    transition: "none",
    kenBurns: false,
    videoVolume: 0,
    startupClean: false,
    chatUi: false,
    wallpaperRender: renderCfg(),
    ...over,
  } as Parameters<typeof buildBootstrapScript>[0]);

const video = () => doc.getElementById("zcode-beautify-video") as any;
const canvas = () => doc.getElementById("zcode-beautify-gl") as HTMLCanvasElement | null;
const glState = () => (w.__zcodeBeautify.wallpaperRender as any).state();

w.eval(boot());
check("video created", !!video());
check("crossOrigin set on the new video (before src)", video().getAttribute("crossorigin") === "anonymous");
check("exactly one canvas", doc.querySelectorAll("canvas#zcode-beautify-gl").length === 1);
check("engine active after first draw", glState().active === true && dom.draws() >= 1, JSON.stringify(glState()));
check("first frame uploaded + drawn exactly once", glState().uploads === 1 && glState().frames === 1, JSON.stringify({ uploads: glState().uploads, frames: glState().frames }));
check("canvas shown and layer class on", canvas()!.style.display === "block" && doc.getElementById("zcode-beautify-wallpaper")!.classList.contains("zcode-beautify-gl-on"));
check("one frame callback armed", dom.frameCbCount() === 1, String(dom.frameCbCount()));
check("one draw is on top of the video in the layer", doc.getElementById("zcode-beautify-wallpaper")!.lastElementChild === canvas());

// rVFC starvation (fully covered video surface): the rAF pump must take over
// and keep the canvas live while uploading each media frame at most once.
{
  // Learn the media period from two presented frames (60 fps).
  video().currentTime = 0;
  video().__frames = 1;
  dom.fireFrames(1000, { mediaTime: 0 });
  video().currentTime = 0.02;
  video().__frames = 2;
  dom.fireFrames(1016, { mediaTime: 1 / 60 });
  const f0 = glState().frames;
  const u0 = glState().uploads;
  // Start the 1s starvation sample, then deliver 60 decoded frames with ZERO
  // callbacks — the detector must switch this window to the rAF pump.
  dom.tickRaf(1100);
  dom.advanceFrames(60);
  dom.tickRaf(2100);
  video().currentTime = 0.1;
  dom.tickRaf(2116);
  check("rAF pump takes over when rVFC is starved", glState().pumpMode === true && glState().frames === f0 + 1, JSON.stringify(glState()));
  const u1 = glState().uploads;
  check("pump uploads the new media frame once", u1 === u0 + 1, `${u1} vs ${u0}`);
  dom.tickRaf(2132);
  check("pump never uploads the same media frame twice", glState().uploads === u1 && glState().frames === f0 + 1, JSON.stringify(glState()));
  // A seek/loop wrap must resume drawing (index moves backwards).
  video().currentTime = 0.02;
  dom.tickRaf(2148);
  check("pump resumes after a seek/loop wrap", glState().frames === f0 + 2, JSON.stringify(glState()));
  // Put the engine back in a normal playing state for the following checks.
  video().currentTime = 0.3;
  dom.tickRaf(2164);
}

// --- 20 further injections (each with a different stylesheet) ---------------
const firstVideo = video();
const firstCanvas = canvas();
const drawsBeforeReplay = dom.draws();
for (let i = 0; i < 20; i++) w.eval(boot({ css: `${CSS_A}/*${i}*/` }));
check("unrelated style pushes do not redraw the video", dom.draws() === drawsBeforeReplay);
check("20 injections keep ONE live video element", video() === firstVideo && doc.querySelectorAll("#zcode-beautify-wallpaper video:not([data-zb-retired])").length === 1);
check("20 injections keep ONE canvas", canvas() === firstCanvas && doc.querySelectorAll("canvas#zcode-beautify-gl").length === 1);
check("20 injections keep ONE frame callback", dom.frameCbCount() === 1, String(dom.frameCbCount()));
check("20 injections keep the engine active", glState().active === true);
check("20 injections never reload the media", (firstVideo.__loadCount ?? 0) === 1, String(firstVideo.__loadCount));

// --- appearance/config-only push: no reload, config lands synchronously -----
const playBefore = firstVideo.__playCount ?? 0;
const loadBefore = firstVideo.__loadCount ?? 0;
const uploadsBefore = dom.uploads();
w.eval(boot({ css: CSS_B, wallpaperRender: renderCfg({ scale: 0.5, blurPx: 8, maxFps: 30 }) }));
check("appearance push reuses the SAME video", video() === firstVideo);
check("appearance push does not restart playback", (firstVideo.__playCount ?? 0) === playBefore);
check("appearance push does not reload the media", (firstVideo.__loadCount ?? 0) === loadBefore);
check("render config updates synchronously (no new upload)", glState().requestedScale === 0.5 && glState().maxFps === 30 && glState().blurPx === 8 && dom.uploads() === uploadsBefore, JSON.stringify(glState()));
check("precision change kept a single canvas", canvas() === firstCanvas);

// --- fps cap: callbacks are skipped, never queued or replayed ---------------
for (let i = 0; i < 6; i++) {
  video().currentTime += 0.02; // a new media frame each time
  dom.fireFrames(1000 + i * 5); // callbacks 5ms apart < 33ms cap period
}
check("fps cap skips frames without queueing draws", glState().skipped >= 4, String(glState().skipped));
check("one callback remains armed after skips", dom.frameCbCount() === 1);

// --- hide: callbacks canceled; focus loss alone must not suspend ------------
dom.setHidden(true);
check("hidden cancels the frame callback", dom.frameCbCount() === 0);
check("hidden pauses the video", video().paused === true);
check("hidden keeps the engine object", !!w.__zcodeBeautify.wallpaperRender);
const beforeHide = glState();
const hiddenConfig = boot({ css: CSS_B, wallpaperRender: renderCfg({ scale: 1, blurPx: 9, maxFps: 30 }) });
w.eval(hiddenConfig);
w.eval(hiddenConfig);
Object.defineProperty(w, "devicePixelRatio", { configurable: true, value: 1.25 });
dom.tickTimers();
check("hidden configuration and DPR updates defer all rendering", glState().frames === beforeHide.frames && dom.uploads() === beforeHide.uploads);
dom.setHidden(false);
check("resume re-arms exactly one callback", dom.frameCbCount() === 1);
check("resume plays the same instance", video() === firstVideo && video().paused === false);
check("resume applies deferred settings once with the cached video", glState().frames === beforeHide.frames + 1 && glState().width === 1600 && glState().dpr === 1.25 && dom.uploads() === beforeHide.uploads);
w.eval(hiddenConfig);
check("identical visible configuration skips all passes", glState().frames === beforeHide.frames + 1);

// --- source switch: old decoder retired, callback lives on the new element --
const oldVideo = video();
w.eval(boot({ videoSrc: SRC_B, css: CSS_A, wallpaperRender: renderCfg() }));
const newVideo = video();
check("switch builds a fresh element", !!newVideo && newVideo !== oldVideo && newVideo.getAttribute("src") === SRC_B);
check("switch retires/unloads the old element", oldVideo.getAttribute("src") === null && oldVideo.dataset.zbRetired === "1" && oldVideo.paused === true);
check("switch keeps ONE canvas", doc.querySelectorAll("canvas#zcode-beautify-gl").length === 1);
check("switch keeps ONE callback (old one cancelled)", dom.frameCbCount() === 1, String(dom.frameCbCount()));
check("switch keeps the engine active on the new video", glState().active === true);
check("canvas is last again after promote (paints above the new video)",
  doc.getElementById("zcode-beautify-wallpaper")!.lastElementChild === canvas());

// --- static wallpaper: release GL + canvas, keep native teardown intact -----
w.eval(boot({ videoSrc: undefined, css: CSS_A }));
check("static switch releases the canvas", !canvas());
check("static switch releases the frame callback", dom.frameCbCount() === 0);
check("static switch removes the layer class", !doc.getElementById("zcode-beautify-wallpaper")?.classList.contains("zcode-beautify-gl-on"));
check("static switch unloads the video", newVideo.getAttribute("src") === null && newVideo.paused === true);

// --- reset: full teardown, idempotent --------------------------------------
w.eval(boot({}));
check("video restored for the reset check", !!video() && glState().active === true);
const live = video();
let threw = false;
try {
  w.eval(buildResetScript());
  w.eval(buildResetScript());
  w.eval(buildResetScript("zcode-beautify", { disable: true }));
} catch (e) {
  threw = true;
}
check("repeated reset never throws", !threw);
check("reset removes the canvas + its stylesheet", !canvas() && !doc.getElementById("zcode-beautify-gl-style"));
check("reset removes the wallpaper + decoder", !doc.getElementById("zcode-beautify-wallpaper") && live.getAttribute("src") === null && live.paused === true);
check("reset drops the frame callback", dom.frameCbCount() === 0);
check("reset releases the render controller", !w.__zcodeBeautify.wallpaperRender);

dom.close();

{
  const display = createWallpaperDom();
  display.w.eval(boot());
  const media = display.doc.querySelector("video")!;
  const readQuality = media.getVideoPlaybackQuality.bind(media);
  let qualityReads = 0;
  media.getVideoPlaybackQuality = () => { qualityReads++; return readQuality(); };
  let presentedFrames = 0;
  for (let tick = 0; tick < 1440; tick++) {
    const timestamp = 1000 + tick * 1000 / 144;
    const frame = Math.floor(tick * 30 / 144) + 1;
    if (frame > presentedFrames) {
      presentedFrames = frame;
      display.advanceFrames(1);
      media.currentTime = (frame - 1) / 30;
      display.fireFrames(timestamp, { mediaTime: media.currentTime, presentedFrames });
    }
    display.tickRaf(timestamp);
  }
  check("144 Hz samples playback quality once per second", qualityReads === 10, String(qualityReads));
  check("30 fps source still uploads every frame plus the initial frame", display.uploads() === 301 && display.frameCbCount() === 1, String(display.uploads()));
  const controller = display.w.__zcodeBeautify.wallpaperRender;
  const beforeResize = controller.state();
  display.setHidden(true);
  Object.defineProperty(media, "videoWidth", { configurable: true, value: 1280 });
  Object.defineProperty(media, "videoHeight", { configurable: true, value: 720 });
  controller.configure(renderCfg({ blurPx: 6 }));
  display.setHidden(false);
  const afterResize = controller.state();
  check("changed source size is uploaded before drawing a resized texture", afterResize.srcWidth === 1280 && afterResize.srcHeight === 720 &&
    afterResize.uploads === beforeResize.uploads + 1 && afterResize.frames === beforeResize.frames + 1);
  display.close();
}

// --- transition stress: 10 rapid switches, hide mid-way, DPR change, reset --
{
  const s = createWallpaperDom();
  const bootT = (src: string, transition: string, css: string, over: Record<string, unknown> = {}) =>
    buildBootstrapScript({
      css,
      videoSrc: src,
      transition,
      kenBurns: false,
      videoVolume: 0,
      startupClean: false,
      chatUi: false,
      wallpaperRender: renderCfg(),
      ...over,
    } as Parameters<typeof buildBootstrapScript>[0]);
  const liveVideos = () => s.doc.querySelectorAll("#zcode-beautify-wallpaper video:not([data-zb-retired])").length;
  const glState2 = () => (s.w.__zcodeBeautify.wallpaperRender as any).state();

  s.w.eval(bootT(SRC_A, "fade", CSS_A));
  await sleep(950);
  // Video -> video switch: the native picture comes back BEFORE the warm-up;
  // only the promoted element re-engages the engine.
  s.w.eval(bootT(SRC_B, "fade", CSS_A));
  check("switch restores native first (canvas held back)", glState2().active === false && glState2().switchHold === true, JSON.stringify(glState2()));
  await sleep(1000);
  check("promote re-engages the engine on the new video", glState2().active === true && glState2().switchHold === false, JSON.stringify(glState2()));
  const transitions = ["fade", "slide", "zoom", "blur", "none"];
  for (let i = 0; i < 10; i++) {
    if (i === 5) s.setHidden(true);
    s.w.eval(bootT(i % 2 ? SRC_A : SRC_B, transitions[i % transitions.length], `${CSS_A}/*${i}*/`));
    await sleep(200);
  }
  s.setHidden(false);
  await sleep(1000);
  check("stress: 10 rapid switches keep one live video", liveVideos() === 1, String(liveVideos()));
  check("stress: 10 rapid switches keep one canvas", s.doc.querySelectorAll("canvas#zcode-beautify-gl").length === 1);
  check("stress: 10 rapid switches keep one frame callback", s.frameCbCount() === 1, String(s.frameCbCount()));
  check("stress: engine active after hide/resume", glState2().active === true, JSON.stringify(glState2()));

  // Cross-screen DPR change: the watchdog reallocates the work textures.
  const before = glState2();
  Object.defineProperty(s.w, "devicePixelRatio", { configurable: true, value: 2 });
  s.tickTimers(1);
  const after = glState2();
  check("dpr change reallocates the work size", after.dpr === 2 && after.width >= before.width * 2 - 4, `${JSON.stringify({ before: before.width, after: after.width, dpr: after.dpr })}`);
  check("dpr change keeps one canvas + one callback", s.doc.querySelectorAll("canvas#zcode-beautify-gl").length === 1 && s.frameCbCount() === 1);

  // Image <-> video alternation with mixed transitions.
  for (let i = 0; i < 10; i++) {
    const asImage = i % 2 === 0;
    s.w.eval(asImage
      ? bootT(undefined as unknown as string, "fade", `${CSS_A}/*img${i}*/`, { wallpaperDataUri: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" })
      : bootT(SRC_A, "none", `${CSS_A}/*vid${i}*/`));
    await sleep(160);
  }
  await sleep(1100);
  check("image<->video alternation ends on one video + one canvas", liveVideos() === 1 && s.doc.querySelectorAll("canvas#zcode-beautify-gl").length === 1 && glState2().active === true, JSON.stringify(glState2()));

  // 10 hide/show cycles during the same session.
  for (let i = 0; i < 10; i++) { s.setHidden(true); s.setHidden(false); }
  await sleep(100);
  check("10 hide/show cycles keep one callback + active engine", s.frameCbCount() === 1 && glState2().active === true, `${s.frameCbCount()}/${JSON.stringify(glState2())}`);

  // Reset with a transition still pending must not resurrect anything.
  s.w.eval(bootT(SRC_A, "fade", CSS_A));
  await sleep(120);
  s.w.eval(buildResetScript());
  await sleep(1000);
  check("stress: reset during a transition leaves no layer/canvas/callback",
    !s.doc.getElementById("zcode-beautify-wallpaper") && !s.doc.getElementById("zcode-beautify-gl") && s.frameCbCount() === 0);
  s.close();
}

dom.close();
// --- disable marker: an old registration replaying after reload must not paint
{
  const s = createWallpaperDom();
  s.w.eval(buildBootstrapScript({
    css: CSS_A, videoSrc: SRC_A, transition: "none", kenBurns: false, videoVolume: 0,
    startupClean: false, chatUi: false, wallpaperRender: renderCfg(),
  } as Parameters<typeof buildBootstrapScript>[0]));
  s.w.eval(buildResetScript("zcode-beautify", { disable: true }));
  s.w.eval(buildBootstrapScript({
    css: CSS_A, videoSrc: SRC_A, transition: "none", kenBurns: false, videoVolume: 0,
    startupClean: false, chatUi: false, wallpaperRender: renderCfg(),
  } as Parameters<typeof buildBootstrapScript>[0]));
  check("disabled marker blocks a replayed old bootstrap", !s.doc.getElementById("zcode-beautify-wallpaper") && !s.doc.getElementById("zcode-beautify-video") && !s.doc.getElementById("zcode-beautify-gl"), "leak");
  s.close();
}

// --- multi-window isolation ------------------------------------------------
{
  const a = createWallpaperDom();
  const b = createWallpaperDom();
  const bootW = () => buildBootstrapScript({
    css: CSS_A, videoSrc: SRC_A, transition: "none", kenBurns: false, videoVolume: 0,
    startupClean: false, chatUi: false, wallpaperRender: renderCfg(),
  } as Parameters<typeof buildBootstrapScript>[0]);
  a.w.eval(bootW());
  b.w.eval(bootW());
  const stateA = () => (a.w.__zcodeBeautify.wallpaperRender as any).state();
  const stateB = () => (b.w.__zcodeBeautify.wallpaperRender as any).state();
  check("two windows get independent controllers", a.w.__zcodeBeautify.wallpaperRender !== b.w.__zcodeBeautify.wallpaperRender);
  check("two windows both render", stateA().active === true && stateB().active === true);
  a.w.eval(buildResetScript());
  check("resetting one window leaves the other untouched",
    !a.doc.getElementById("zcode-beautify-gl") && !!b.doc.getElementById("zcode-beautify-gl") && stateB().active === true);
  a.close();
  b.close();
}

console.log(failed ? `\nT43: ${failed} check(s) FAILED` : "\nT43: all checks passed");
process.exit(failed ? 1 : 0);
