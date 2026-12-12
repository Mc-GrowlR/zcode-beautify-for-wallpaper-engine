/**
 * T42 RENDER CONFIG verification: normalization/preset/merge rules, the
 * serve-side sanitize + publicConfig + export/import round-trip (REAL serve in
 * a sandboxed data dir), and payload identity across first injection,
 * reconnect and live pushes.
 *
 * Run: npx tsx test/t42-render-config.ts   (also part of: npm test)
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_WALLPAPER_RENDER,
  normalizeWallpaperRender,
  mergeWallpaperRender,
  sanitizeWallpaperRenderPatch,
  resolveWallpaperRender,
  presetForValues,
} from "../src/core/wallpaperRender.js";
import { buildPayload, DEFAULT_CONFIG } from "../src/core/inject.js";
import { baseConfig } from "../src/core/session.js";
import { buildBootstrapScript } from "../src/core/cdp.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}

// --- part A: pure config rules ----------------------------------------------
{
  const d = normalizeWallpaperRender(undefined);
  check("defaults: native / balanced / 75% / unlimited", d.engine === "native" && d.preset === "balanced" && d.scale === 0.75 && d.maxFps === 0, JSON.stringify(d));
  check("defaults constant matches", JSON.stringify(d) === JSON.stringify(DEFAULT_WALLPAPER_RENDER));

  const junk = normalizeWallpaperRender({ engine: "vulkan", preset: "cinema", scale: 0.33, maxFps: 144 } as never);
  check("invalid fields fall back independently", junk.engine === "native" && junk.preset === "balanced" && junk.scale === 0.75 && junk.maxFps === 0, JSON.stringify(junk));

  const eco = normalizeWallpaperRender({ preset: "eco", scale: 1, maxFps: 0 });
  check("a preset is authoritative for scale/maxFps", eco.preset === "eco" && eco.scale === 0.5 && eco.maxFps === 30, JSON.stringify(eco));
  const quality = normalizeWallpaperRender({ preset: "quality" });
  check("quality preset = 100% unlimited", quality.scale === 1 && quality.maxFps === 0);
  const custom = normalizeWallpaperRender({ preset: "custom", scale: 0.5, maxFps: 60 });
  check("custom keeps manual values", custom.preset === "custom" && custom.scale === 0.5 && custom.maxFps === 60, JSON.stringify(custom));

  check("preset inference: .75/0 = balanced", presetForValues(0.75, 0) === "balanced");
  check("preset inference: .5/30 = eco", presetForValues(0.5, 30) === "eco");
  check("preset inference: .5/60 = custom", presetForValues(0.5, 60) === "custom");

  const stored = normalizeWallpaperRender({ engine: "webgl2", preset: "balanced" });
  const oneField = mergeWallpaperRender(stored, { maxFps: 30 });
  check("single-field patch keeps engine", oneField.engine === "webgl2");
  check("single-field manual value flips to custom", oneField.preset === "custom" && oneField.maxFps === 30 && oneField.scale === 0.75, JSON.stringify(oneField));
  const oneEngine = mergeWallpaperRender(stored, { engine: "native" });
  check("engine-only patch keeps preset/scale/fps", oneEngine.engine === "native" && oneEngine.preset === "balanced" && oneEngine.scale === 0.75, JSON.stringify(oneEngine));
  const ecoPatch = mergeWallpaperRender(stored, { preset: "eco" });
  check("explicit preset patch wins over carried values", ecoPatch.scale === 0.5 && ecoPatch.maxFps === 30);

  const partial = sanitizeWallpaperRenderPatch({ engine: "webgl2", scale: 2, preset: "x" });
  check("sanitizer keeps valid fields and ignores invalid ones", partial.engine === "webgl2" && partial.scale === undefined && partial.preset === undefined, JSON.stringify(partial));
}

// --- part A2: eligibility decisions & payload plumbing ----------------------
{
  const ctx = { appId: "zcode", hasVideo: true, blur: 12, fit: "cover" as const };
  const webgl = normalizeWallpaperRender({ engine: "webgl2" });
  check("webgl2 + video + blur + cover is allowed", resolveWallpaperRender(webgl, ctx).attempt === true);
  check("native is never allowed", resolveWallpaperRender(normalizeWallpaperRender({ engine: "native" }), ctx).code === "engine-native");
  check("auto stays native until the benchmark gate passes", resolveWallpaperRender(normalizeWallpaperRender({ engine: "auto" }), ctx).code === "auto-unverified");
  check("no video blocks", resolveWallpaperRender(webgl, { ...ctx, hasVideo: false }).code === "no-video");
  check("blur 0 blocks", resolveWallpaperRender(webgl, { ...ctx, blur: 0 }).code === "no-blur");
  check("contain blocks", resolveWallpaperRender(webgl, { ...ctx, fit: "contain" }).code === "fit-not-cover");
  check("workbuddy blocks", resolveWallpaperRender(webgl, { ...ctx, appId: "workbuddy" }).code === "target-not-zcode");

  const videoCfg = {
    ...DEFAULT_CONFIG,
    port: 9222,
    blur: 12,
    fit: "cover" as const,
    sceneVideoUrl: "http://127.0.0.1:9223/media/scene/abc.mp4",
    wallpaperRender: { engine: "webgl2" as const },
  };
  const p1 = buildPayload({ ...videoCfg, sceneHash: "abcdef12" }, undefined, "tok");
  check("payload carries the cached poster for source-failure fallback", String(p1.posterSrc).includes("/media/poster/abcdef12.jpg"), String(p1.posterSrc));
  check("posterSrc is absent without a scene hash", !buildPayload(videoCfg, undefined, "tok").posterSrc);
  check("buildPayload resolves allow + carries blurPx", p1.wallpaperRender?.allow === true && p1.wallpaperRender?.blurPx === 12 && p1.wallpaperRender?.engine === "webgl2", JSON.stringify(p1.wallpaperRender));
  const pContain = buildPayload({ ...videoCfg, fit: "contain" as const }, undefined, "tok");
  check("payload with contain keeps allow=false", pContain.wallpaperRender?.allow === false && pContain.wallpaperRender?.code === "fit-not-cover");
  const pNoVideo = buildPayload({ ...videoCfg, sceneVideoUrl: undefined }, undefined, "tok");
  check("payload without a video keeps allow=false", pNoVideo.wallpaperRender?.allow === false && pNoVideo.wallpaperRender?.code === "no-video");
  const pMasterOff = buildPayload({ ...videoCfg, hybridRender: false, wallpaperEffects: { enabled: 1 } }, undefined, "tok");
  check("master OFF forces native render", pMasterOff.wallpaperRender?.allow === false && pMasterOff.wallpaperRender?.code === "master-off", JSON.stringify(pMasterOff.wallpaperRender));
  check("master OFF blocks effects + WASM URLs", pMasterOff.wallpaperEffects?.allow === false && pMasterOff.wallpaperEffects?.code === "master-off" && pMasterOff.wallpaperEffects?.simdUrl === "", JSON.stringify(pMasterOff.wallpaperEffects));
  const pMasterOn = buildPayload({ ...videoCfg, hybridRender: true, wallpaperEffects: { enabled: 1 } }, undefined, "tok");
  check("master ON preserves the configured behavior", pMasterOn.wallpaperRender?.allow === true && pMasterOn.wallpaperEffects?.allow === true, JSON.stringify({ r: pMasterOn.wallpaperRender, e: pMasterOn.wallpaperEffects?.allow }));

  const pAuto = buildPayload({ ...videoCfg, wallpaperRender: { engine: "auto" } }, undefined, "tok");
  check("auto payload is native until verified", pAuto.wallpaperRender?.allow === false && pAuto.wallpaperRender?.code === "auto-unverified");

  // First injection / reconnect / live push all rebuild the same bootstrap.
  const b1 = buildBootstrapScript(p1);
  const p2 = buildPayload({ ...videoCfg, sceneHash: "abcdef12" }, undefined, "tok");
  const b2 = buildBootstrapScript(p2);
  check("first inject vs reconnect bootstrap is byte-identical", b1 === b2);
  check("bootstrap carries the renderer config", b1.includes("RENDER_CFG") && b1.includes('\\"allow\\":true'), b1.slice(b1.indexOf("RENDER_JSON"), b1.indexOf("RENDER_JSON") + 120));

  // Direct apply (CLI/MCP) merges partial patches exactly like the API.
  const direct = baseConfig({ wallpaperRender: { scale: 0.5 } }, { wallpaperRender: { engine: "webgl2", preset: "balanced" } });
  check("direct apply merges a partial render patch", direct.wallpaperRender?.engine === "webgl2" && direct.wallpaperRender?.scale === 0.5 && direct.wallpaperRender?.preset === "custom", JSON.stringify(direct.wallpaperRender));

  // Export → import → normalize is a fixed point.
  const exported = normalizeWallpaperRender({ engine: "webgl2", preset: "custom", scale: 0.5, maxFps: 24 });
  const imported = normalizeWallpaperRender(JSON.parse(JSON.stringify(exported)));
  check("export/import round-trip is stable", JSON.stringify(exported) === JSON.stringify(imported), JSON.stringify(imported));
}

// --- part B: real serve sandbox (API sanitize + export/import) ---------------
const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zb-t42-"));

function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

const cdpPort = await freePort();
const apiPort = await freePort();
const base = `http://127.0.0.1:${apiPort}`;
const hostConfig = path.join(tmp, "host-plugins.json");
fs.writeFileSync(hostConfig, JSON.stringify({ plugins: { enabledPlugins: { "zcode-beautify@test": true } } }));

const child = spawn(
  process.execPath,
  [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "src/cli.ts", "serve", "--port", String(cdpPort), "--api-port", String(apiPort)],
  {
    cwd: root,
    env: {
      ...process.env,
      ZCODE_BEAUTIFY_DATA_DIR: tmp,
      ZCODE_BEAUTIFY_HOST_CONFIG: hostConfig,
      ZCODE_BEAUTIFY_SKIP_LAUNCHERS: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  },
);
let bootLog = "";
child.stdout!.on("data", (d: Buffer) => { bootLog += d.toString(); });
child.stderr!.on("data", (d: Buffer) => { bootLog += d.toString(); });

async function waitForHealth(ms = 30_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

const booted = await waitForHealth();
check("sandboxed serve boots", booted, booted ? "" : `exit=${child.exitCode} log=${bootLog.slice(-200)}`);

if (booted) {
  const token = fs.readFileSync(path.join(tmp, "serve.token"), "utf8").trim();
  const H = { "X-Beautify-Token": token, "Content-Type": "application/json" };
  const getCfg = async () => (await (await fetch(`${base}/api/config`, { headers: H })).json()) as any;
  const postCfg = async (body: unknown) =>
    (await (await fetch(`${base}/api/config`, { method: "POST", headers: H, body: JSON.stringify(body) })).json()) as any;

  const initial = await getCfg();
  check("fresh config exposes the native default",
    initial.wallpaperRender?.engine === "native" && initial.wallpaperRender?.preset === "balanced" &&
    initial.wallpaperRender?.scale === 0.75 && initial.wallpaperRender?.maxFps === 0,
    JSON.stringify(initial.wallpaperRender));
  check("fresh config exposes effects OFF", initial.wallpaperEffects?.enabled === 0 && initial.wallpaperEffects?.count === 1000 && initial.wallpaperEffects?.backend === "auto", JSON.stringify(initial.wallpaperEffects));
  check("fresh config exposes hybrid master ON", initial.hybridRender === true, String(initial.hybridRender));

  const r1 = await postCfg({ wallpaperRender: { engine: "webgl2" } });
  check("engine-only POST keeps preset/scale/fps", r1.wallpaperRender?.engine === "webgl2" && r1.wallpaperRender?.scale === 0.75 && r1.wallpaperRender?.preset === "balanced", JSON.stringify(r1.wallpaperRender));
  check("engine-only POST is persisted", (await getCfg()).wallpaperRender.engine === "webgl2");

  const r2 = await postCfg({ wallpaperRender: { maxFps: 30 } });
  check("maxFps-only POST keeps the engine and becomes custom",
    r2.wallpaperRender?.engine === "webgl2" && r2.wallpaperRender?.maxFps === 30 && r2.wallpaperRender?.preset === "custom",
    JSON.stringify(r2.wallpaperRender));

  const r3 = await postCfg({ wallpaperRender: { engine: "vulkan", scale: 0.33, maxFps: 12 } });
  check("invalid POST values are ignored (state preserved)",
    r3.wallpaperRender?.engine === "webgl2" && r3.wallpaperRender?.scale === 0.75 && r3.wallpaperRender?.maxFps === 30,
    JSON.stringify(r3.wallpaperRender));

  const r4 = await postCfg({ wallpaperRender: { preset: "eco" } });
  check("preset POST pins 50% / 30fps", r4.wallpaperRender?.preset === "eco" && r4.wallpaperRender?.scale === 0.5 && r4.wallpaperRender?.maxFps === 30, JSON.stringify(r4.wallpaperRender));

  const e1 = await postCfg({ wallpaperEffects: { enabled: 1 } });
  check("effects enable keeps count/backend", e1.wallpaperEffects?.enabled === 1 && e1.wallpaperEffects?.count === 1000 && e1.wallpaperEffects?.backend === "auto", JSON.stringify(e1.wallpaperEffects));
  const e2 = await postCfg({ wallpaperEffects: { count: 5000, backend: "wasm" } });
  check("effects field merge keeps enabled", e2.wallpaperEffects?.enabled === 1 && e2.wallpaperEffects?.count === 5000 && e2.wallpaperEffects?.backend === "wasm", JSON.stringify(e2.wallpaperEffects));
  const e3 = await postCfg({ wallpaperEffects: { count: 999999, backend: "gpu", debug: true } });
  check("invalid effects values clamp/ignore", e3.wallpaperEffects?.count === 20000 && e3.wallpaperEffects?.backend === "wasm" && e3.wallpaperEffects?.debug === 1, JSON.stringify(e3.wallpaperEffects));

  const h1 = await postCfg({ hybridRender: false });
  check("hybrid master POST false persists", h1.hybridRender === false && (await getCfg()).hybridRender === false, String(h1.hybridRender));

  const r5 = await postCfg({ wallpaperRender: { preset: "quality", scale: 0.5, maxFps: 24 } });
  check("quality preset outranks manual numbers", r5.wallpaperRender?.preset === "quality" && r5.wallpaperRender?.scale === 1 && r5.wallpaperRender?.maxFps === 0, JSON.stringify(r5.wallpaperRender));

  const exported = (await (await fetch(`${base}/api/export`, { headers: H })).json()) as any;
  check("export carries the render config", exported.config?.wallpaperRender?.preset === "quality" && exported.config?.wallpaperRender?.scale === 1, JSON.stringify(exported.config?.wallpaperRender));
  check("export carries the particle effects", exported.config?.wallpaperEffects?.enabled === 1 && exported.config?.wallpaperEffects?.count === 20000, JSON.stringify(exported.config?.wallpaperEffects));
  check("export carries the hybrid master", exported.config?.hybridRender === false, String(exported.config?.hybridRender));

  const imp = await fetch(`${base}/api/import-config`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      kind: "zcode-beautify-config",
      config: { ...exported.config, wallpaperRender: { preset: "custom", scale: 0.5, maxFps: 60 }, wallpaperEffects: { enabled: 0, count: 4000, backend: "js" }, hybridRender: true },
    }),
  });
  check("config import accepted", imp.ok, String(imp.status));
  const afterImport = await getCfg();
  check("imported render config round-trips", afterImport.wallpaperRender?.preset === "custom" && afterImport.wallpaperRender?.scale === 0.5 && afterImport.wallpaperRender?.maxFps === 60, JSON.stringify(afterImport.wallpaperRender));
  check("imported particle effects round-trip", afterImport.wallpaperEffects?.enabled === 0 && afterImport.wallpaperEffects?.count === 4000 && afterImport.wallpaperEffects?.backend === "js", JSON.stringify(afterImport.wallpaperEffects));
  check("imported hybrid master round-trips", afterImport.hybridRender === true, String(afterImport.hybridRender));

  const bad = await fetch(`${base}/api/config`, { headers: { "X-Beautify-Token": "wrong", "Content-Type": "application/json" }, method: "POST", body: "{}" });
  check("invalid token stays 401", bad.status === 401, String(bad.status));
}

// --- teardown -----------------------------------------------------------------
try {
  if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else process.kill(-child.pid!, "SIGKILL");
} catch { /* already gone */ }
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }

console.log(failed ? `\nT42: ${failed} check(s) FAILED` : "\nT42: all checks passed");
process.exit(failed ? 1 : 0);
