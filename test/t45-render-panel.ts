/**
 * T45 RENDER PANEL verification: the 动态壁纸渲染 section in BOTH panel skins —
 * engine/preset/precision/fps controls, actual-mode + fallback line, the
 * in-window 恢复原生 button, live blur preview without double blur, day/night
 * blur refresh, out-of-order push responses and the offline path.
 *
 * Runs buildPanelScript inside jsdom against a mocked serve API and a stub
 * render controller (the same contract the injected engine exposes).
 *
 * Run: npx tsx test/t45-render-panel.ts   (also part of: npm test)
 */
import { JSDOM, VirtualConsole } from "jsdom";
import { buildPanelScript } from "../src/panel/panelScript.js";
import { mergeWallpaperRender, mergeWallpaperEffects } from "../src/core/wallpaperRender.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SCRIPT = buildPanelScript(9223, "t45-token", false, { appName: "ZCode", chatUi: true, hasUpdater: true });

// --- static contract: the section ships in the one shared markup ------------
for (const id of ["zb-render-card", "zb-render-engine", "zb-render-preset", "zb-render-scale", "zb-render-fps", "zb-render-state", "zb-render-native"]) {
  check(`markup ships #${id}`, SCRIPT.includes(`id="${id}"`));
}
for (const opt of ['value="native"', 'value="auto"', 'value="webgl2"', 'value="quality"', 'value="balanced"', 'value="eco"', 'value="custom"']) {
  check(`engine/preset option ${opt}`, SCRIPT.includes(opt));
}
check("frame cap is labeled as draw-only", SCRIPT.includes("只限制绘制频率，不降低视频解码帧率"));

// --- behavioral -------------------------------------------------------------
const fixture: any = {
  blur: 7, dim: 25, monet: true, wallpaperVisible: true, kenBurns: false,
  videoVolume: 0, themeColor: null, dayNight: null,
  chatLook: { chatDim: 0, maskTop: 0, maskBottom: 0, frost: 0, widthCapRem: 0, widthInsetRem: 0 },
  bubbleLook: {}, taskSpinnerLook: {}, chatLoadLook: {}, listPaging: {}, fabLook: {}, componentLook: {},
  prism: {}, startupClean: true, showOnUpdater: false, importRes: { mode: "auto" },
  fit: "cover", wallpaperSet: true, hasBackup: false, mediaType: "video", sceneHash: "abcd1234",
  wallpaperRender: { engine: "native", preset: "balanced", scale: 0.75, maxFps: 0 },
  wallpaperEffects: { enabled: 0, count: 1000, backend: "auto", debug: 0 },
  hybridRender: true,
};

const calls: { method: string; path: string; body?: any }[] = [];
let apiMode: "ok" | "down" = "ok";
let manualPosts = false;
const pendingPosts: { body: any; resolve: (d: any) => void }[] = [];

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://zb.test/",
  pretendToBeVisual: true,
  runScripts: "outside-only",
  virtualConsole: new VirtualConsole(),
});
const w = dom.window as any;
(dom.window as any).Element.prototype.scrollIntoView = () => {};

// Stub render controller: same public surface as the injected engine.
const cfgCalls: any[] = [];
let restoredReason: string | null = null;
const glState: any = { active: true, manualNative: false, failure: "", reason: "", scale: 0.75, maxFps: 0, frames: 12, requestedEngine: "webgl2",
  particles: { status: "ready", actual: "wasm-simd", reason: "", count: 1000, renderCount: 1000, computeMs: 0.2, rttMs: 1, steps: 10, drops: 0, debug: false } };
w.__zcodeBeautify = {
  wallpaperRender: {
    version: "test",
    state: () => ({ ...glState }),
    configure: (cfg: any) => {
      cfgCalls.push(cfg);
      if (!cfg.allow) { glState.active = false; return; }
      glState.active = true;
      glState.scale = cfg.scale ?? glState.scale;
      glState.maxFps = cfg.maxFps ?? glState.maxFps;
    },
    restoreNative: (reason: string) => { restoredReason = reason; glState.active = false; glState.manualNative = true; },
    retry: () => undefined,
    sync: () => undefined,
    suspend: () => undefined,
    resume: () => undefined,
    destroy: () => undefined,
  },
};

function routeGet(path: string): any {
  if (path.startsWith("/api/config")) return fixture;
  if (path.startsWith("/api/history")) return { items: [] };
  if (path.startsWith("/api/library")) return { scenes: [], images: [] };
  if (path.startsWith("/api/rotation")) return { rotation: { plans: [], activePlanId: null, enabled: false } };
  if (path.startsWith("/api/rotation-state")) return { on: false };
  if (path.startsWith("/api/storage")) return { scenesBytes: 0, thumbsBytes: 0 };
  if (path.startsWith("/api/palette")) return { colors: [], pinned: false };
  if (path.startsWith("/api/health")) return { ok: true, service: "zcode-beautify", pid: 1, version: "test", uptimeMs: 1, cdpPort: 9222 };
  return {};
}

w.fetch = (input: unknown, init?: { method?: string; body?: string }) => {
  const path = String(input).replace(/^https?:\/\/[^/]+/, "");
  const method = init?.method || "GET";
  const body = init?.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, path, body });
  if (apiMode === "down") return Promise.reject(new Error("service down"));
  if (method === "POST" && path.startsWith("/api/config") && body?.wallpaperRender) {
    fixture.wallpaperRender = mergeWallpaperRender(fixture.wallpaperRender, body.wallpaperRender);
    if (manualPosts) {
      return new Promise((res) => {
        pendingPosts.push({
          body,
          resolve: (data) => res({ ok: true, json: async () => data }),
        });
      });
    }
    return Promise.resolve({ ok: true, json: async () => ({ ok: true, windows: 1, ...fixture }) });
  }
  if (method === "POST" && path.startsWith("/api/config") && typeof body?.hybridRender === "boolean") {
    fixture.hybridRender = body.hybridRender;
    return Promise.resolve({ ok: true, json: async () => ({ ok: true, windows: 1, ...fixture }) });
  }
  if (method === "POST" && path.startsWith("/api/config") && body?.wallpaperEffects) {
    fixture.wallpaperEffects = mergeWallpaperEffects(fixture.wallpaperEffects, body.wallpaperEffects);
    return Promise.resolve({ ok: true, json: async () => ({ ok: true, windows: 1, ...fixture }) });
  }
  const data = method === "POST" && path.startsWith("/api/config")
    ? { ok: true, windows: 1 }
    : routeGet(path);
  return Promise.resolve({ ok: true, json: async () => data });
};

w.eval(SCRIPT);
await sleep(200);

const doc = w.document;
const $ = (id: string) => doc.getElementById(id)!;
const sel = (id: string) => $(id) as HTMLSelectElement;
const input = (id: string) => $(id) as HTMLInputElement;
const fire = (el: Element, type: string) => el.dispatchEvent(new w.Event(type, { bubbles: true }));
const layer = doc.createElement("div");
layer.id = "zcode-beautify-wallpaper";
doc.documentElement.appendChild(layer);

$("zb-fab").click();
await sleep(120);
check("panel opens", !$("zb-panel").hidden);

// --- defaults mirror the server --------------------------------------------
check("engine select = native", sel("zb-render-engine").value === "native");
check("preset = balanced, scale 75%, unlimited", sel("zb-render-preset").value === "balanced" && sel("zb-render-scale").value === "0.75" && sel("zb-render-fps").value === "0");
check("native disables preset/scale/fps", sel("zb-render-preset").disabled && sel("zb-render-scale").disabled && sel("zb-render-fps").disabled);
check("actual state line reads from the renderer", $("zb-render-state").textContent!.includes("WebGL2"), $("zb-render-state").textContent!);

// --- engine switch → full object push, controls enable ---------------------
sel("zb-render-engine").value = "webgl2";
fire(sel("zb-render-engine"), "change");
await sleep(320);
const push1 = calls.filter((c) => c.method === "POST" && c.body?.wallpaperRender).pop();
check("engine switch posts wallpaperRender", push1?.body?.wallpaperRender?.engine === "webgl2", JSON.stringify(push1?.body));
check("engine switch keeps preset/scale/fps in the body", push1?.body?.wallpaperRender?.preset === "balanced" && push1?.body?.wallpaperRender?.scale === 0.75 && push1?.body?.wallpaperRender?.maxFps === 0, JSON.stringify(push1?.body?.wallpaperRender));
check("webgl2 enables preset/scale/fps", !sel("zb-render-preset").disabled && !sel("zb-render-scale").disabled && !sel("zb-render-fps").disabled);
check("post response reflected", sel("zb-render-engine").value === "webgl2");

// --- presets -----------------------------------------------------------------
sel("zb-render-preset").value = "quality";
fire(sel("zb-render-preset"), "change");
await sleep(320);
check("quality: 100% unlimited", sel("zb-render-scale").value === "1" && sel("zb-render-fps").value === "0");
sel("zb-render-preset").value = "eco";
fire(sel("zb-render-preset"), "change");
await sleep(320);
check("eco: 50% / 30fps", sel("zb-render-scale").value === "0.5" && sel("zb-render-fps").value === "30");

// --- manual number → custom --------------------------------------------------
sel("zb-render-scale").value = "0.75";
fire(sel("zb-render-scale"), "change");
await sleep(320);
check("manual precision flips preset to custom", sel("zb-render-preset").value === "custom");
const lastPush = calls.filter((c) => c.method === "POST" && c.body?.wallpaperRender).pop();
check("custom push carries preset=custom", lastPush?.body?.wallpaperRender?.preset === "custom", JSON.stringify(lastPush?.body?.wallpaperRender));

// --- live blur preview must not double-blur --------------------------------
glState.active = false;
input("zb-blur").value = "12";
fire(input("zb-blur"), "input");
check("static preview applies the CSS blur and upscale", layer.style.filter === "blur(12px)" && layer.style.transform === "scale(1.04)");
const video = doc.createElement("video");
video.id = "zcode-beautify-video";
layer.appendChild(video);
input("zb-blur").value = "18";
fire(input("zb-blur"), "input");
check("native video preview clears the CSS blur and upscale", layer.style.filter === "none" && layer.style.transform === "none");
await sleep(350);
check("native video still saves the chosen radius", calls.some(call => call.method === "POST" && call.body?.blur === 18));

glState.active = true;
glState.manualNative = false;
input("zb-blur").value = "24";
fire(input("zb-blur"), "input");
check("GL preview clears the layer filter (no double blur)", layer.style.filter === "", `filter=${layer.style.filter}`);
const lastCfg = cfgCalls[cfgCalls.length - 1];
check("GL preview pulls the new radius into the shader", lastCfg?.blurPx === 24 && lastCfg?.allow === true, JSON.stringify(lastCfg));
input("zb-blur").value = "0";
fire(input("zb-blur"), "input");
check("blur 0 hands the picture back to native", cfgCalls[cfgCalls.length - 1]?.allow === false);
// The server push that follows re-enables the engine (the real bootstrap
// reconfigures and redraws); model that before the next preview.
glState.active = true;
input("zb-blur").value = "24";
fire(input("zb-blur"), "input");

// --- day/night: the server's EFFECTIVE blur lands in the slider ------------
fixture.blur = 20;
await sleep(4300); // one 4s panel beat
check("day/night blur refresh reaches the slider", input("zb-blur").value === "20", input("zb-blur").value);
fire(input("zb-blur"), "input");
check("day/night radius previews through the shader (still no filter)", cfgCalls[cfgCalls.length - 1]?.blurPx === 20 && layer.style.filter === "", JSON.stringify(cfgCalls[cfgCalls.length - 1]) + "|" + layer.style.filter);

// --- out-of-order push responses ------------------------------------------
manualPosts = true;
sel("zb-render-engine").value = "webgl2";
fire(sel("zb-render-engine"), "change");
await sleep(320); // push A in flight, held
sel("zb-render-preset").value = "eco";
fire(sel("zb-render-preset"), "change");
await sleep(320); // push B in flight, held
check("two pushes are waiting on the test", pendingPosts.length === 2, String(pendingPosts.length));
// B answers first, then the stale A answers — the UI must keep B's values.
pendingPosts[1].resolve({ ok: true, windows: 1, ...fixture, wallpaperRender: { engine: "webgl2", preset: "eco", scale: 0.5, maxFps: 30 } });
await sleep(60);
pendingPosts[0].resolve({ ok: true, windows: 1, ...fixture, wallpaperRender: { engine: "webgl2", preset: "balanced", scale: 0.75, maxFps: 0 } });
await sleep(120);
check("stale response does not override the newer edit", sel("zb-render-preset").value === "eco" && sel("zb-render-scale").value === "0.5", `${sel("zb-render-preset").value}/${sel("zb-render-scale").value}`);
manualPosts = false;
await sleep(4300); // one more beat so lastConfig matches the answered push

// --- offline: restore in-window native still works ------------------------
const beforeOffline = { engine: sel("zb-render-engine").value, preset: sel("zb-render-preset").value, scale: sel("zb-render-scale").value, fps: sel("zb-render-fps").value };
apiMode = "down";
sel("zb-render-engine").value = "native";
fire(sel("zb-render-engine"), "change");
await sleep(320);
check("offline push restores the last server-known UI",
  sel("zb-render-engine").value === beforeOffline.engine && sel("zb-render-preset").value === beforeOffline.preset &&
  sel("zb-render-scale").value === beforeOffline.scale && sel("zb-render-fps").value === beforeOffline.fps,
  `${sel("zb-render-engine").value}/${sel("zb-render-preset").value}/${sel("zb-render-scale").value}/${sel("zb-render-fps").value} vs ${JSON.stringify(beforeOffline)}`);
restoredReason = null;
$("zb-render-native").click();
check("恢复原生 works offline (window-local)", restoredReason === "manual");
check("恢复原生 selects native", sel("zb-render-engine").value === "native");
apiMode = "ok";
await sleep(320);

// --- 通用页：WASM 混合渲染总闸 ---------------------------------------------
check("hybrid master switch defaults ON", input("zb-hybrid-render").checked === true);
input("zb-hybrid-render").checked = false;
fire(input("zb-hybrid-render"), "change");
await sleep(120);
check("master OFF posts hybridRender=false", calls.some((c) => c.method === "POST" && c.body?.hybridRender === false));
check("master OFF disables engine + particle controls",
  sel("zb-render-engine").disabled && sel("zb-render-preset").disabled && input("zb-fx-on").disabled,
  JSON.stringify({ engine: sel("zb-render-engine").disabled, preset: sel("zb-render-preset").disabled, fx: input("zb-fx-on").disabled }));
check("master OFF status is visible", $("zb-render-state").textContent!.includes("混合渲染已关闭"), $("zb-render-state").textContent!);
input("zb-hybrid-render").checked = true;
fire(input("zb-hybrid-render"), "change");
await sleep(120);
check("master ON re-enables engine control", !sel("zb-render-engine").disabled);
check("master ON posts hybridRender=true", calls.some((c) => c.method === "POST" && c.body?.hybridRender === true));

// --- 互动粒子 controls ------------------------------------------------------
check("particle toggle starts off", !input("zb-fx-on").checked && $("zb-fx-body").hidden === true);
check("particle state line says no Worker/WASM", $("zb-fx-state").textContent!.includes("未启用"), $("zb-fx-state").textContent!);
input("zb-fx-on").checked = true;
fire(input("zb-fx-on"), "change");
await sleep(320);
const fxPush = calls.filter((c) => c.method === "POST" && c.body?.wallpaperEffects).pop();
check("particle enable posts the full effects object", fxPush?.body?.wallpaperEffects?.enabled === 1 && fxPush?.body?.wallpaperEffects?.count === 1000 && fxPush?.body?.wallpaperEffects?.backend === "auto", JSON.stringify(fxPush?.body?.wallpaperEffects));
check("particle body expands when enabled", $("zb-fx-body").hidden === false);
check("actual backend shown", $("zb-fx-state").textContent!.includes("WASM SIMD"), $("zb-fx-state").textContent!);
input("zb-fx-count").value = "5000";
fire(input("zb-fx-count"), "change");
await sleep(320);
check("particle count change posts 5000", calls.filter((c) => c.method === "POST" && c.body?.wallpaperEffects?.count === 5000).length > 0);
sel("zb-fx-backend").value = "js";
fire(sel("zb-fx-backend"), "change");
await sleep(320);
check("particle backend change posts js", calls.filter((c) => c.method === "POST" && c.body?.wallpaperEffects?.backend === "js").length > 0);
input("zb-fx-debug").checked = true;
fire(input("zb-fx-debug"), "change");
await sleep(320);
check("debug on shows compute/rtt diagnostics", $("zb-fx-state").textContent!.includes("计算") && $("zb-fx-state").textContent!.includes("往返"), $("zb-fx-state").textContent!);

// --- classic skin: same controls, still functional ------------------------
const tabBtn = Array.from(doc.querySelectorAll<HTMLElement>(".zb-tab")).find((b) => (b.textContent || "").includes("通用"))!;
tabBtn.click();
await sleep(60);
const styleBtn = doc.querySelector<HTMLButtonElement>('#zb-panel-style-seg [data-panel-style="classic"]')!;
styleBtn.click();
check("classic skin active", doc.getElementById("zcode-beautify-panel-style-classic")!.getAttribute("media") === "all");
check("render section exists in classic skin", !!$("zb-render-engine") && !!$("zb-render-native"));
sel("zb-render-engine").value = "webgl2";
fire(sel("zb-render-engine"), "change");
await sleep(320);
check("classic skin still pushes the engine", sel("zb-render-engine").value === "webgl2");

dom.window.close();
console.log(failed ? `\nT45: ${failed} check(s) FAILED` : "\nT45: all checks passed");
process.exit(failed ? 1 : 0);
