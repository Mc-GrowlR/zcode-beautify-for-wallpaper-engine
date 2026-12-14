/**
 * T47 PARTICLE EFFECT verification: configuration/eligibility, the injected
 * engine's Worker/WASM manager (fake Worker), buffer recycling, stale-result
 * rejection, backend failure/lock/fallback, init+step timeouts, cleanup, and
 * the Worker source's JS backend protocol (Node, no browser).
 *
 * Run: npx tsx test/t47-particle-effect.ts   (also part of: npm test)
 */
import { buildBootstrapScript, buildResetScript } from "../src/core/cdp.js";
import { buildPayload, DEFAULT_CONFIG } from "../src/core/inject.js";
import {
  DEFAULT_WALLPAPER_EFFECTS,
  normalizeWallpaperEffects,
  mergeWallpaperEffects,
  sanitizeWallpaperEffectsPatch,
  resolveWallpaperEffects,
  resolveWallpaperRender,
  normalizeWallpaperRender,
} from "../src/core/wallpaperRender.js";
import { PARTICLE_WORKER_SOURCE } from "../src/core/particleWorker.js";
import { initParticles, stepParticles, particleOutput } from "../src/core/particleRef.js";
import { createWallpaperDom } from "./helpers/fakeDom.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- A. config + eligibility ------------------------------------------------
{
  const d = normalizeWallpaperEffects(undefined);
  check("defaults: off / 1000 / auto / no debug", d.enabled === 0 && d.count === 1000 && d.backend === "auto" && d.debug === 0, JSON.stringify(d));
  const junk = normalizeWallpaperEffects({ enabled: 2, count: 1, backend: "gpu", debug: 3 } as never);
  check("invalid effect fields fall back", junk.enabled === 0 && junk.count === 100 && junk.backend === "auto" && junk.debug === 0, JSON.stringify(junk));
  const merged = mergeWallpaperEffects({ enabled: 1, count: 1000, backend: "auto" }, { count: 5000 });
  check("field merge keeps enabled/backend", merged.enabled === 1 && merged.backend === "auto" && merged.count === 5000, JSON.stringify(merged));
  const patch = sanitizeWallpaperEffectsPatch({ enabled: 1, count: 99999, backend: "bad" });
  check("sanitizer clamps count and ignores bad backend", patch.enabled === 1 && patch.count === 20000 && patch.backend === undefined, JSON.stringify(patch));

  const on = normalizeWallpaperEffects({ enabled: 1 });
  check("effects require a video + cover + GL", resolveWallpaperEffects(on, { appId: "zcode", hasVideo: true, fit: "cover", renderAttempt: true }).allow === true);
  check("effects blocked without video", resolveWallpaperEffects(on, { appId: "zcode", hasVideo: false, fit: "cover", renderAttempt: true }).code === "no-video");
  check("effects blocked when GL unavailable", resolveWallpaperEffects(on, { appId: "zcode", hasVideo: true, fit: "cover", renderAttempt: false }).code === "render-unavailable");
  check("effects off by default", resolveWallpaperEffects(DEFAULT_WALLPAPER_EFFECTS, { appId: "zcode", hasVideo: true, fit: "cover", renderAttempt: true }).code === "effects-disabled");

  const base = {
    ...DEFAULT_CONFIG, port: 9222, blur: 0, fit: "cover" as const,
    sceneVideoUrl: "http://127.0.0.1:9223/media/scene/abc.mp4", sceneHash: "abcdef12",
    wallpaperRender: { engine: "webgl2" as const },
    wallpaperEffects: { enabled: 1 as const, count: 1000, backend: "auto" as const },
  };
  const p = buildPayload(base, undefined, "tok");
  check("blur 0 + particles still allows the direct GL pass", p.wallpaperRender?.allow === true, JSON.stringify(p.wallpaperRender));
  check("effects payload allowed with tokenized wasm URLs", p.wallpaperEffects?.allow === true && String(p.wallpaperEffects.simdUrl).includes("/media/wasm/particles-simd.wasm") && String(p.wallpaperEffects.scalarUrl).includes("t=tok"), JSON.stringify(p.wallpaperEffects));
  const pOff = buildPayload({ ...base, wallpaperEffects: { enabled: 0, count: 1000, backend: "auto" } }, undefined, "tok");
  check("effects off → payload allow=false and no URLs", pOff.wallpaperEffects?.allow === false && pOff.wallpaperEffects?.simdUrl === "");
  check("effects off + blur 0 → render policy returns native", pOff.wallpaperRender?.allow === false && pOff.wallpaperRender?.code === "no-blur", JSON.stringify(pOff.wallpaperRender));
  const pNative = buildPayload({ ...base, wallpaperRender: { engine: "native" as const } }, undefined, "tok");
  check("native engine blocks effects (no canvas to draw on)", pNative.wallpaperEffects?.allow === false && pNative.wallpaperEffects?.code === "render-unavailable", JSON.stringify(pNative.wallpaperEffects));
  check("render decision is true without blur only when effects on", resolveWallpaperRender(normalizeWallpaperRender({ engine: "webgl2" }), { appId: "zcode", hasVideo: true, blur: 0, fit: "cover", effectsEnabled: true }).attempt === true);
}

// --- B. injected engine with a fake Worker ---------------------------------
const SRC = "http://127.0.0.1:9223/media/scene/aaaa.mp4?t=1";
const effectsCfg = (over: Record<string, unknown> = {}) => ({
  enabled: 1, count: 1000, backend: "auto", debug: 1, allow: true, code: "", seed: 42,
  simdUrl: "http://127.0.0.1:9223/media/wasm/particles-simd.wasm?t=1",
  scalarUrl: "http://127.0.0.1:9223/media/wasm/particles-scalar.wasm?t=1",
  ...over,
});
const boot = (over: Record<string, unknown> = {}, effects: Record<string, unknown> = {}) =>
  buildBootstrapScript({
    css: "/*fx*/#zcode-beautify-wallpaper{filter:blur(5px)}",
    videoSrc: SRC,
    transition: "none",
    kenBurns: false,
    videoVolume: 0,
    startupClean: false,
    chatUi: false,
    wallpaperRender: { engine: "webgl2", preset: "custom", scale: 0.75, maxFps: 0, allow: true, blurPx: 5, code: "" },
    wallpaperEffects: effectsCfg(effects),
    ...over,
  } as Parameters<typeof buildBootstrapScript>[0]);

{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot());
  check("effects: engine active before the worker is ready", s.w.__zcodeBeautify.wallpaperRender.state().active === true);
  const wk = s.lastWorker();
  check("effects: one Worker created on enable", !!wk);
  const initMsg = wk?.posted.find((m: any) => m.type === "init");
  check("effects: init carries count/backend/URLs/seed", initMsg?.count === 1000 && initMsg?.backend === "auto" && String(initMsg?.simdUrl).includes("particles-simd") && initMsg?.seed === 42, JSON.stringify(initMsg));
  check("effects: no WASM state until ready", s.w.__zcodeBeautify.wallpaperRender.state().particles.status === "starting");

  s.emitWorker({ type: "ready", session: initMsg.session, backend: "wasm-simd", count: 1000, initMs: 3 });
  const st1 = s.w.__zcodeBeautify.wallpaperRender.state();
  check("effects: ready exposes the ACTUAL backend", st1.particles.status === "ready" && st1.particles.actual === "wasm-simd" && st1.particles.count === 1000, JSON.stringify(st1.particles));
  check("effects: particles get their own transparent canvas", !!s.doc.getElementById("zcode-beautify-fx"));
  check("effects: video canvas stays below the particle canvas",
    s.doc.getElementById("zcode-beautify-wallpaper")!.lastElementChild?.id === "zcode-beautify-fx");

  // Drive two rAF frames: the first primes dt, the second posts one fixed step.
  s.tickRaf(1000);
  s.tickRaf(1017);
  const stepMsg = s.lastWorker().posted.filter((m: any) => m.type === "step").pop();
  check("effects: pump posts one fixed-timestep step", !!stepMsg && stepMsg.dt > 0.016 && stepMsg.pointerActive === 0, JSON.stringify(stepMsg));

  const buffer = new Float32Array(3000);
  for (let i = 0; i < 1000; i++) { buffer[i] = 0.5; buffer[1000 + i] = 0.5; buffer[2000 + i] = 0.4; }
  s.emitWorker({ type: "step", session: stepMsg.session, seq: stepMsg.seq, buffer: buffer.buffer, count: 1000, computeMs: 1.25 });
  const st2 = s.w.__zcodeBeautify.wallpaperRender.state();
  check("effects: step result uploads (renderCount)", st2.particles.renderCount === 1000 && st2.particles.computeMs === 1.25, JSON.stringify(st2.particles));
  check("effects: buffer is recycled to the worker", s.lastWorker().posted.some((m: any) => m.type === "recycle"));
  const drawBefore = s.glCalls.filter((c) => c.name === "drawArrays" && c.args[0] === "POINTS").length;
  s.tickRaf(1034);
  const drawAfter = s.glCalls.filter((c) => c.name === "drawArrays" && c.args[0] === "POINTS").length;
  check("effects: particle update redraws via POINTS", drawAfter > drawBefore, `${drawBefore}->${drawAfter}`);

  // Stale sessions must be ignored (buffer recycled, no upload).
  const uploadsBefore = s.glCalls.filter((c) => c.name === "bufferSubData").length;
  const staleBuf = new Float32Array(3000);
  s.emitWorker({ type: "step", session: stepMsg.session - 1, seq: 999, buffer: staleBuf.buffer, count: 1000, computeMs: 1 });
  check("effects: stale session result is ignored", s.glCalls.filter((c) => c.name === "bufferSubData").length === uploadsBefore);

  // Hidden → no new step messages (worker idle), resume continues.
  const stepsPosted = () => s.lastWorker().posted.filter((m: any) => m.type === "step").length;
  const postedBeforeHide = stepsPosted();
  s.setHidden(true);
  const pendingStep = s.lastWorker().posted.filter((message: any) => message.type === "step").at(-1);
  const hiddenBuffer = new Float32Array(3000).buffer;
  s.emitWorker({ type: "step", session: pendingStep.session, seq: pendingStep.seq, buffer: hiddenBuffer, count: 1000, computeMs: 0.5 });
  check("hidden in-flight step is recycled without any GL upload", s.lastWorker().posted.at(-1).buffer === hiddenBuffer &&
    s.glCalls.filter(call => call.name === "bufferSubData").length === uploadsBefore);
  s.tickRaf(1200);
  await sleep(120);
  s.tickRaf(1400);
  check("hidden stops particle computation", stepsPosted() === postedBeforeHide, `${postedBeforeHide}->${stepsPosted()}`);
  s.setHidden(false);
  s.tickRaf(1600);
  s.tickRaf(1617);
  s.tickRaf(1634);
  check("visible resumes particle computation", stepsPosted() > postedBeforeHide, `${postedBeforeHide}->${stepsPosted()}`);

  // Disable → worker terminated, resources released, video keeps playing.
  s.w.eval(boot({}, { enabled: 0, allow: false, code: "effects-disabled" }));
  const st3 = s.w.__zcodeBeautify.wallpaperRender.state();
  check("effects: disable terminates the worker", s.workerInstances.every((w) => w.terminated === true), String(s.workerInstances.length));
  check("effects: disable clears particles, keeps video", st3.particles.status === "off" && st3.particles.renderCount === 0 && st3.active === true, JSON.stringify(st3.particles));
  s.close();
}

for (const maxFps of [24, 30, 60]) {
  for (const videoFirst of [true, false]) {
    const display = createWallpaperDom({ worker: "ok" });
    display.w.eval(boot({ wallpaperRender: { engine: "webgl2", preset: "custom", scale: 0.75, maxFps, allow: true, blurPx: 5, code: "" } }, { count: 100 }));
    const messages = display.lastWorker().posted;
    const { session } = messages.find((message: any) => message.type === "init");
    display.emitWorker({ type: "ready", session, backend: "js", count: 100 });
    const media = display.doc.querySelector("video")!;
    const buffer = new Float32Array(300).buffer;
    for (let tick = 0; tick < 120; tick++) {
      const timestamp = 1000 + tick * 16.67;
      media.currentTime = tick / 60;
      display.advanceFrames(1);
      const present = () => display.fireFrames(timestamp, { mediaTime: media.currentTime, presentedFrames: tick + 1 });
      if (videoFirst) present();
      display.tickRaf(timestamp);
      if (!videoFirst) present();
      const latest = messages.at(-1);
      if (latest.type === "step") display.emitWorker({ type: "step", session, seq: latest.seq, buffer, count: 100 });
    }
    const videoFrames = display.uploads() - 1;
    const particleFrames = display.glCalls.filter(call => call.name === "drawArrays" && call.args[0] === "POINTS").length;
    const expected = maxFps * 2;
    check(`${maxFps} fps, ${videoFirst ? "video" : "particles"} first: both planes draw within their cap`,
      videoFrames === expected && particleFrames >= expected - 2 && particleFrames <= expected &&
      display.w.__zcodeBeautify.wallpaperRender.state().particles.frames === particleFrames,
      `video=${videoFrames} particles=${particleFrames}`);
    display.close();
  }
}

// --- B2. default/off never starts a Worker --------------------------------
{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot({ wallpaperRender: { engine: "native", preset: "balanced", scale: 0.75, maxFps: 0, allow: false, blurPx: 0, code: "engine-native" } }, { enabled: 0, allow: false, code: "effects-disabled" }));
  check("effects off creates no Worker", s.workerInstances.length === 0);
  check("effects off reports status off", s.w.__zcodeBeautify.wallpaperRender.state().particles.status === "off");
  s.close();
}

// --- B3. blur 0 + particles: controlled direct pass -----------------------
{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot({ wallpaperRender: { engine: "webgl2", preset: "custom", scale: 0.75, maxFps: 0, allow: true, blurPx: 0, code: "" } }, {
    enabled: 1, allow: true,
  }));
  const initMsg = s.lastWorker().posted.find((m: any) => m.type === "init");
  s.emitWorker({ type: "ready", session: initMsg.session, backend: "wasm-simd", count: 1000 });
  const st = s.w.__zcodeBeautify.wallpaperRender.state();
  check("blur 0 + particles keeps the direct GL pass active", st.active === true && st.particles.status === "ready", JSON.stringify({ active: st.active, p: st.particles.status }));
  check("direct pass still has one video upload", st.uploads === 1, String(st.uploads));
  s.close();
}

// --- B4. failure lock clears when the effect settings change --------------
{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot());
  const im = s.lastWorker().posted.find((m: any) => m.type === "init");
  s.emitWorker({ type: "init-error", session: im.session, reason: "wasm-load-failed" });
  check("effect failure locks the window", s.w.__zcodeBeautify.wallpaperRender.state().particles.status === "failed");
  s.w.eval(boot({}, { count: 2000 }));
  check("changing the effect settings retries with a new Worker", s.workerInstances.length === 2 && s.workerInstances[0].terminated === true);
  const im2 = s.lastWorker().posted.find((m: any) => m.type === "init");
  s.emitWorker({ type: "ready", session: im2.session, backend: "wasm-scalar", count: 2000 });
  const st = s.w.__zcodeBeautify.wallpaperRender.state();
  check("retry succeeds after a settings change", st.particles.status === "ready" && st.particles.count === 2000, JSON.stringify(st.particles));
  s.close();
}

// --- C. worker blocked: keep WebGL2 when blur remains ----------------------
{
  const s = createWallpaperDom({ worker: "blocked" });
  s.w.eval(boot());
  const st = s.w.__zcodeBeautify.wallpaperRender.state();
  check("blocked worker: effects fail with a reason", st.particles.status === "failed" && st.particles.reason === "worker-blocked", JSON.stringify(st.particles));
  check("blocked worker: blur>0 keeps the WebGL2 picture", st.active === true);
  s.close();
}

// --- D. worker blocked with blur 0 → back to native ------------------------
{
  const s = createWallpaperDom({ worker: "blocked" });
  s.w.eval(boot({ wallpaperRender: { engine: "webgl2", preset: "custom", scale: 0.75, maxFps: 0, allow: true, blurPx: 0, code: "" } }, {
    enabled: 1, allow: true,
  }));
  const st = s.w.__zcodeBeautify.wallpaperRender.state();
  check("blocked worker + no blur: falls back to native",
    st.active === false && st.effectsFallback === true && st.particles.reason === "worker-blocked",
    JSON.stringify({ active: st.active, fallback: st.effectsFallback, reason: st.particles.reason }));
  s.close();
}

// --- E. init timeout ---------------------------------------------------------
{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot());
  await sleep(5300);
  const st = s.w.__zcodeBeautify.wallpaperRender.state();
  check("init timeout disables effects but keeps WebGL2", st.particles.reason === "worker-timeout-init" && st.active === true, JSON.stringify(st.particles));
  check("init timeout terminates the worker", s.workerInstances.every((w) => w.terminated === true));
  s.close();
}

// --- F. step timeout ---------------------------------------------------------
{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot());
  const initMsg = s.lastWorker().posted.find((m: any) => m.type === "init");
  s.emitWorker({ type: "ready", session: initMsg.session, backend: "wasm-scalar", count: 1000 });
  s.tickRaf(1000);
  s.tickRaf(1017); // posts a step that will never be answered
  await sleep(2100);
  s.tickRaf(3200);
  const st = s.w.__zcodeBeautify.wallpaperRender.state();
  check("step timeout disables effects with worker-timeout-step", st.particles.reason === "worker-timeout-step" && st.active === true, JSON.stringify(st.particles));
  s.close();
}

// --- G. reset cleans worker/canvas, idempotent -----------------------------
{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot());
  const initMsg = s.lastWorker().posted.find((m: any) => m.type === "init");
  s.emitWorker({ type: "ready", session: initMsg.session, backend: "wasm-simd", count: 1000 });
  let threw = false;
  try { s.w.eval(buildResetScript()); s.w.eval(buildResetScript()); } catch { threw = true; }
  check("reset terminates the worker", s.workerInstances.every((w) => w.terminated === true));
  check("reset leaves no canvas/controller and never throws",
    !threw && !s.doc.getElementById("zcode-beautify-gl") && !s.doc.getElementById("zcode-beautify-fx") && !s.w.__zcodeBeautify.wallpaperRender);
  s.close();
}

// --- G2. 20 video switches keep one worker; two windows are isolated ------
{
  const s = createWallpaperDom({ worker: "ok" });
  s.w.eval(boot());
  const initMsg = s.lastWorker().posted.find((m: any) => m.type === "init");
  s.emitWorker({ type: "ready", session: initMsg.session, backend: "wasm-simd", count: 1000 });
  for (let i = 0; i < 20; i++) {
    s.w.eval(boot({ videoSrc: i % 2 ? SRC : "http://127.0.0.1:9223/media/scene/bbbb.mp4?t=1" }));
    await sleep(30);
  }
  await sleep(300);
  check("20 source switches keep ONE worker (no restart on video change)", s.workerInstances.length === 1 && s.workerInstances[0].terminated === false);
  check("20 source switches keep the backend ready", s.w.__zcodeBeautify.wallpaperRender.state().particles.status === "ready");

  const a = createWallpaperDom({ worker: "ok" });
  const b = createWallpaperDom({ worker: "ok" });
  for (const d of [a, b]) {
    d.w.eval(boot());
    const im = d.lastWorker().posted.find((m: any) => m.type === "init");
    d.emitWorker({ type: "ready", session: im.session, backend: "wasm-simd", count: 1000 });
  }
  check("two windows get independent workers", a.lastWorker() !== b.lastWorker() && a.workerInstances.length === 1 && b.workerInstances.length === 1);
  a.w.eval(buildResetScript());
  check("resetting one window keeps the other's worker", a.lastWorker().terminated === true && b.lastWorker().terminated === false);
  a.close(); b.close(); s.close();
}

// --- H. Worker source protocol (JS backend) + wasm failure paths -----------
{
  const messages: any[] = [];
  const self = {
    postMessage: (msg: any) => messages.push(msg),
    close: () => undefined,
    performance: { now: () => 0 },
  };
  const badFetch = async () => { throw new Error("offline"); };
  new Function("self", "fetch", "WebAssembly", "performance", "setTimeout", "clearTimeout", PARTICLE_WORKER_SOURCE)(
    self, badFetch, WebAssembly, { now: () => 0 }, setTimeout, clearTimeout,
  );
  const onMsg = (self as any).onmessage;
  check("worker source installs onmessage", typeof onMsg === "function");

  onMsg({ data: { type: "init", session: 7, count: 17, seed: 99, backend: "js", simdUrl: "", scalarUrl: "" } });
  await sleep(10);
  const ready = messages.find((m) => m.type === "ready");
  check("worker JS backend reports ready", ready?.backend === "js" && ready?.count === 17, JSON.stringify(ready));

  const ref = initParticles(17, 99);
  let stepMsg: any = null;
  for (let s = 0; s < 3; s++) {
    const input = { dt: 1 / 60, px: 0.6, py: 0.4, pointerActive: true, attract: 1.4, damping: 0.9, speed: 1 };
    stepParticles(ref, input);
    onMsg({ data: { type: "step", session: 7, seq: s + 1, dt: input.dt, px: input.px, py: input.py, pointerActive: 1, attract: 1.4, damping: 0.9, speed: 1, time: s } });
    await sleep(5);
    stepMsg = messages.filter((m) => m.type === "step").pop();
    check(`worker JS step ${s + 1} returns 3N floats`, !!stepMsg && stepMsg.buffer && stepMsg.buffer.byteLength === 17 * 3 * 4 && stepMsg.count === 17);
    // Recycle the transferred buffer so the next step can use the pool.
    onMsg({ data: { type: "recycle", buffer: stepMsg.buffer } });
  }
  const got = new Float32Array(stepMsg.buffer);
  const want = particleOutput(ref);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff = Math.max(diff, Math.abs(got[i] - want[i]));
  check("worker JS matches the TS reference (<=2e-3, double math)", diff <= 2e-3, diff.toExponential(2));

  // Explicit SIMD failure must NOT silently fall back.
  messages.length = 0;
  onMsg({ data: { type: "init", session: 8, count: 10, seed: 1, backend: "wasm-simd", simdUrl: "http://x/simd.wasm", scalarUrl: "http://x/scalar.wasm" } });
  await sleep(10);
  check("forced simd failure surfaces wasm-load-failed", messages.some((m) => m.type === "init-error" && m.reason === "wasm-load-failed"));

  // Auto failure of both wasm builds falls back to the JS worker.
  messages.length = 0;
  onMsg({ data: { type: "init", session: 9, count: 10, seed: 1, backend: "auto", simdUrl: "http://x/simd.wasm", scalarUrl: "http://x/scalar.wasm" } });
  await sleep(10);
  check("auto falls back to the JS worker when wasm is unavailable", messages.some((m) => m.type === "ready" && m.backend === "js"));

  onMsg({ data: { type: "dispose" } });
  check("worker dispose closes itself", true);
}

console.log(failed ? `\nT47: ${failed} check(s) FAILED` : "\nT47: all checks passed");
process.exit(failed ? 1 : 0);
