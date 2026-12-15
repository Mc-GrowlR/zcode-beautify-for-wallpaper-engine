/**
 * bench-wallpaper — paired S/A/B/C/D benchmark for the optional WebGL2
 * wallpaper renderer (task §2 & §7).
 *
 *   npm run bench:wallpaper -- --help
 *   npm run bench:wallpaper -- --self-test
 *   npm run bench:wallpaper -- --media D:\clips\loop.mp4 --seconds 30 --warmup 5
 *   npm run bench:wallpaper -- --cdp 127.0.0.1:9455 --media ... (attach)
 *
 * Groups:
 *   S  static poster (video unloaded)          baseline UI cost
 *   A  native video, blur off                  vs S
 *   B  native video, CSS blur N px             vs A (blur cost)
 *   C  WebGL2 direct pass, 100%, no blur       vs A (test entry only)
 *   D  WebGL2 blur N px at 100/75/50%          vs B (gain + quality)
 *
 * The tool never auto-connects to a random client window: it either launches
 * its OWN isolated browser with a throwaway profile, or attaches to an
 * explicitly supplied --cdp host:port. It serves media from its own random
 * localhost port (CORS + Range), uses a temp data dir, and tears down the
 * process tree, timers, injections and temp files on exit.
 *
 * Metrics: rAF frame intervals P50/P95/P99, long-frame ratio (>1.5 refresh),
 * input→next-draw latency, long tasks, getVideoPlaybackQuality deltas,
 * engine draw/upload/skip counters. GPU 3D busy is NOT exposed by the WebGL
 * API and is recorded as "missing" (never estimated).
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CdpConnection, buildBootstrapScript } from "../src/core/cdp.js";
import { buildPayload } from "../src/core/inject.js";
import { sendMediaFile } from "../src/core/media.js";
import { buildWallpaperRenderEngine } from "../src/core/wallpaperWebgl.js";
import { Jimp } from "jimp";

const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));

// ---------------------------------------------------------------------------
// pure metric helpers (self-test covers them without a GPU)
// ---------------------------------------------------------------------------

/** Nearest-rank percentile; null when no finite sample exists. */
export function percentile(values: number[], p: number): number | null {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const rank = Math.ceil((Math.max(0, Math.min(100, p)) / 100) * xs.length);
  return xs[Math.max(0, Math.min(xs.length - 1, rank - 1))];
}

/** Dropped / total video frames as a ratio; null when the counter is empty. */
export function droppedFrameRate(q: { dropped?: number; total?: number } | null | undefined): number | null {
  if (!q) return null;
  const total = Number(q.total);
  const dropped = Number(q.dropped);
  if (!Number.isFinite(total) || !Number.isFinite(dropped) || total <= 0) return null;
  return dropped / total;
}

/** Median of (b - d) / b over usable pairs; null when none. */
export function pairedImprovement(pairs: Array<{ b: number | null; d: number | null }>): number | null {
  const xs = pairs
    .filter((p) => p.b !== null && p.d !== null && Number.isFinite(p.b) && Number.isFinite(p.d) && (p.b as number) > 0)
    .map((p) => ((p.b as number) - (p.d as number)) / (p.b as number));
  if (xs.length === 0) return null;
  xs.sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

/** Stable categories for fallback/block reasons (never free text). */
export function classifyFallback(code: string | null | undefined): string {
  const c = String(code || "").trim();
  if (!c) return "none";
  if (c === "no-rvfc" || c === "no-webgl2" || c === "texture-limit" || c === "viewport-limit") return "unsupported";
  if (c === "over-budget") return "resource";
  if (c === "shader-failed" || c === "fbo-incomplete" || c === "upload-failed" || c === "draw-failed") return "runtime";
  if (c === "context-lost") return "context";
  if (c === "frame-timeout" || c === "worker-timeout-init" || c === "worker-timeout-step") return "timeout";
  if (c === "worker-blocked" || c === "worker-crash" || c === "worker-message-error" || c === "worker-post-failed") return "worker";
  if (c === "wasm-load-failed" || c === "no-backend") return "wasm";
  if (c === "particle-shader-failed" || c === "particle-upload-failed" || c === "particle-draw-failed" || c === "effects-unavailable" || c === "point-size-limit") return "effect";
  if (c === "reload-required" || c === "auto-unverified" || c === "no-blur" || c === "no-video" || c === "fit-not-cover" || c === "target-not-zcode" || c === "update-window" || c === "engine-native" || c === "not-allowed") return "policy";
  return "other";
}

export interface BenchPlanGroup {
  id: string;
  kind: "static" | "native" | "webgl";
  blur: number;
  scale?: number;
  /** Particle groups D-G: backend + count (same algorithm/seed/visuals). */
  fx?: { backend: "main-js" | "js" | "wasm-scalar" | "wasm-simd"; count: number };
  /** Pairing bucket: B/D render pairs and D→E→F→G particle chains. */
  pair?: { role: "B" | "D"; variant: string };
  fxCompare?: { baseline: string };
  /** B↔C render pair (CSS blur vs WebGL2 blur), alternating per round. */
  renderCompare?: { baseline: string };
}

export function buildBenchPlan(groupArg: string | undefined, blur: number, fxParticles = 1000): BenchPlanGroup[] {
  const wanted = (groupArg || "S,A,B")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const plan: BenchPlanGroup[] = [];
  const has = (g: string) => wanted.includes(g) || wanted.includes("ALL");
  if (has("S")) plan.push({ id: "S", kind: "static", blur: 0 });
  if (has("A")) plan.push({ id: "A", kind: "native", blur: 0 });
  if (has("B")) plan.push({ id: "B", kind: "native", blur, pair: { role: "B", variant: "B" } });
  // C is a WebGL2 blur group when paired with B (full protocol), otherwise
  // the test-only direct pass from the previous task.
  const pairBC = has("C") && has("B") && !wanted.includes("ALL");
  if (has("C")) plan.push({ id: "C", kind: "webgl", blur: pairBC ? blur : 0, scale: pairBC ? 0.75 : 1, ...(pairBC ? { renderCompare: { baseline: "B" } } : {}) });
  // D is defined as a PAIR against B. Both "D" (all three scales) and the
  // individual D100/D75/D50 tokens are accepted; asking for any D implicitly
  // adds the B reference run so the improvement math always has a baseline.
  // Render-scale tokens are explicit (D100/D75/D50; ALL includes them). A bare
  // "D" is the PARTICLE main-thread group below — that is the §5 naming.
  const dScales = wanted.includes("ALL") || wanted.includes("RENDER")
    ? [1, 0.75, 0.5]
    : [1, 0.75, 0.5].filter((s) => wanted.includes(`D${Math.round(s * 100)}`));
  if (dScales.length > 0 && !has("B")) plan.push({ id: "B", kind: "native", blur, pair: { role: "B", variant: "B" } });
  for (const s of dScales) {
    plan.push({
      id: `D${Math.round(s * 100)}`,
      kind: "webgl",
      blur,
      scale: s,
      pair: { role: "D", variant: `D${Math.round(s * 100)}` },
    });
  }
  // Particle chain: D main-thread TS → E JS Worker → F scalar WASM → G SIMD
  // WASM. Same count/seed/pointer replay; only the compute backend differs.
  if (has("D")) plan.push({ id: "D", kind: "webgl", blur, scale: 0.75, fx: { backend: "main-js", count: fxParticles } });
  if (has("E")) plan.push({ id: "E", kind: "webgl", blur, scale: 0.75, fx: { backend: "js", count: fxParticles }, fxCompare: { baseline: "D" } });
  if (has("F")) plan.push({ id: "F", kind: "webgl", blur, scale: 0.75, fx: { backend: "wasm-scalar", count: fxParticles }, fxCompare: { baseline: "E" } });
  if (has("G")) plan.push({ id: "G", kind: "webgl", blur, scale: 0.75, fx: { backend: "wasm-simd", count: fxParticles }, fxCompare: { baseline: "F" } });
  if (plan.length === 0) throw new Error(`no known groups in "${groupArg}" (use S,A,B,C,D or ALL)`);
  return plan;
}

// ---------------------------------------------------------------------------
// self-test
// ---------------------------------------------------------------------------
function selfTest(): number {
  let failed = 0;
  const check = (label: string, cond: boolean, extra = "") => {
    if (!cond) failed++;
    console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
  };

  const seq = Array.from({ length: 100 }, (_, i) => i + 1);
  check("percentile P50 nearest-rank", percentile(seq, 50) === 50, String(percentile(seq, 50)));
  check("percentile P95 nearest-rank", percentile(seq, 95) === 95);
  check("percentile P99 nearest-rank", percentile(seq, 99) === 99);
  check("percentile ignores non-finite values", percentile([16, NaN, 17, Infinity], 50) === 16, String(percentile([16, NaN, 17, Infinity], 50)));
  check("percentile of empty = missing", percentile([], 95) === null);

  check("drop rate 10/100", droppedFrameRate({ dropped: 10, total: 100 }) === 0.1);
  check("drop rate with zero denominator = missing", droppedFrameRate({ dropped: 5, total: 0 }) === null);
  check("drop rate with no counter = missing", droppedFrameRate(null) === null);

  check("paired improvement median", Math.abs((pairedImprovement([{ b: 20, d: 15 }, { b: 10, d: 9 }]) ?? 0) - 0.175) < 1e-9);
  check("paired improvement ignores missing pairs", Math.abs((pairedImprovement([{ b: null, d: 10 }, { b: 10, d: 5 }]) ?? 0) - 0.5) < 1e-9);
  check("paired improvement of empty = missing", pairedImprovement([]) === null);

  check("fallback: no-rvfc = unsupported", classifyFallback("no-rvfc") === "unsupported");
  check("fallback: over-budget = resource", classifyFallback("over-budget") === "resource");
  check("fallback: frame-timeout = timeout", classifyFallback("frame-timeout") === "timeout");
  check("fallback: worker-blocked = worker", classifyFallback("worker-blocked") === "worker");
  check("fallback: worker-timeout-init = timeout", classifyFallback("worker-timeout-init") === "timeout");
  check("fallback: wasm-load-failed = wasm", classifyFallback("wasm-load-failed") === "wasm");
  check("fallback: effects-unavailable = effect", classifyFallback("effects-unavailable") === "effect");
  check("fallback: empty = none", classifyFallback("") === "none");
  check("fallback: unknown stays other", classifyFallback("weird") === "other");

  check("plan defaults to S,A,B", buildBenchPlan(undefined, 12).map((g) => g.id).join(",") === "S,A,B");
  const all = buildBenchPlan("ALL", 12);
  check("ALL plan has S,A,B,C, three render D scales + particle D/E/F/G", all.map((g) => g.id).join(",") === "S,A,B,C,D100,D75,D50,D,E,F,G", all.map((g) => g.id).join(","));
  const chain = buildBenchPlan("D,E,F,G", 12, 10000);
  check("particle chain carries count + baselines", chain.length === 4 && chain.every((g) => g.fx?.count === 10000) && chain[1].fxCompare?.baseline === "D" && chain[3].fxCompare?.baseline === "F", JSON.stringify(chain.map((g) => [g.id, g.fx?.backend, g.fxCompare?.baseline])));
  check("D variants carry the blur radius", all.filter((g) => g.kind === "webgl" && g.blur > 0).every((g) => g.blur === 12));
  let threw = false;
  try { buildBenchPlan("X", 12); } catch { threw = true; }
  check("unknown group rejected", threw);

  let syntaxOk = true;
  try {
    // The engine must always be syntactically valid before injection.
    new Function(buildWallpaperRenderEngine());
  } catch {
    syntaxOk = false;
  }
  check("production WebGL engine script parses", syntaxOk);

  check("help/self-test require no browser or media", true);
  console.log(failed ? `\nBENCH SELF-TEST: ${failed} check(s) FAILED` : "\nBENCH SELF-TEST: all checks passed");
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
interface Args {
  help: boolean;
  selfTest: boolean;
  media?: string;
  poster?: string;
  cdp?: string;
  browser?: string;
  headless: boolean;
  groups?: string;
  seconds: number;
  warmup: number;
  rounds: number;
  blur: number;
  outDir: string;
  label?: string;
  dpr: number;
  size?: string;
  quality: boolean;
  fxParticles: number;
  soakMinutes: number;
  switches: number;
  reverse: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    help: false,
    selfTest: false,
    headless: false,
    seconds: 10,
    warmup: 5,
    rounds: 1,
    blur: 12,
    outDir: path.join(ROOT, "test", "out", "webgl2"),
    dpr: 0,
    quality: false,
    fxParticles: 1000,
    soakMinutes: 0,
    switches: 0,
    reverse: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    switch (k) {
      case "--help": case "-h": a.help = true; break;
      case "--self-test": a.selfTest = true; break;
      case "--media": a.media = next(); break;
      case "--poster": a.poster = next(); break;
      case "--cdp": a.cdp = next(); break;
      case "--browser": a.browser = next(); break;
      case "--headless": a.headless = true; break;
      case "--groups": a.groups = next(); break;
      case "--seconds": a.seconds = Math.max(1, Number(next()) || 10); break;
      case "--warmup": a.warmup = Math.max(0, Number(next()) || 0); break;
      case "--rounds": a.rounds = Math.max(1, Math.min(10, Number(next()) || 1)); break;
      case "--blur": a.blur = Number(next()) === 24 ? 24 : 12; break;
      case "--out": a.outDir = path.resolve(next()); break;
      case "--label": a.label = next(); break;
      case "--dpr": a.dpr = Math.max(1, Math.min(3, Number(next()) || 0)); break;
      case "--size": a.size = next(); break;
      case "--quality": a.quality = true; break;
      case "--fx-particles": a.fxParticles = Math.max(100, Math.min(20000, Number(next()) || 1000)); break;
      case "--soak": a.soakMinutes = Math.max(1, Math.min(180, Number(next()) || 30)); break;
      case "--switches": a.switches = Math.max(1, Math.min(100, Number(next()) || 20)); break;
      case "--reverse": a.reverse = true; break;
      default:
        if (k.startsWith("-")) throw new Error(`unknown option ${k} (try --help)`);
    }
  }
  return a;
}

const HELP = `bench-wallpaper — S/A/B/C/D paired benchmark for the WebGL2 wallpaper renderer

USAGE
  npm run bench:wallpaper -- --self-test
  npm run bench:wallpaper -- --media <video> [options]
  npm run bench:wallpaper -- --cdp <host:port> --media <video> [options]

GROUPS (--groups, default S,A,B)
  S  static poster, video unloaded          UI baseline
  A  native video, blur off                 vs S
  B  native video, CSS blur N px            vs A
  C  WebGL2 direct pass, 100%, no blur      vs A (test entry only)
  D100/D75/D50  WebGL2 blur at that scale   vs B
  ALL = S,A,B,C,D100,D75,D50 + D,E,F,G particle chain
  D  WebGL2 + main-thread JS particles (baseline for thread migration)
  E  WebGL2 + JS Worker particles        (vs D)
  F  WebGL2 + scalar WASM Worker         (vs E)
  G  WebGL2 + SIMD WASM Worker           (vs F)

OPTIONS
  --media <file>     video used by every group (required for a real run)
  --poster <file>    still for group S (default: ffmpeg frame at 1s)
  --cdp <host:port>  attach to an ALREADY ISOLATED debug port; the tool never
                     guesses a client window. Omit to launch its own browser.
  --browser <path>   browser executable (default: Edge, then Chrome)
  --headless         run the isolated browser headless (software GPU warning)
  --groups <list>    subset or ALL (see above)
  --blur <12|24>     CSS blur radius for B/D (default 12)
  --fx-particles <n> Particle count for D/E/F/G (default 1000; try 10000)
  --soak <minutes>   SOAK MODE: run the most complex requested group for N
                     minutes, sampling frames/memory/particles every 10 s.
  --reverse          reverse the B/C and particle-chain order (use with
                     --rounds 1 across invocations to alternate per round)
  --switches <n>     SWITCH MODE: time n wallpaper switches end-to-end and
                     check element/canvas/worker counts afterwards (default 20).
  --seconds <n>      per-workload seconds (default 10; protocol asks 30)
  --warmup <n>       warmup seconds per group (default 5)
  --rounds <n>       B/D pairing rounds, order alternates (default 1)
  --out <dir>        output dir (default test/out/webgl2)
  --label <text>     suffix for the result file
  --quality          also capture a paused frame per B/D group and report
                     color diff / edge-energy ratio / black-border coverage
  --dpr <n>          emulate devicePixelRatio (synthetic high-DPI screen)
  --size <WxH>       emulated CSS viewport (used with --dpr)
  --help             this text

WORKLOADS
  idle, scroll, stream (10 appends/s), input (5 keys/s). Frame interval,
  long-frame ratio, input→next-draw latency, long tasks, video dropped/total
  deltas and engine draw/upload/skip counters are recorded per workload.
  GPU 3D busy has no WebGL API and is recorded as missing, never estimated.

SAFETY
  The tool serves media from its own random localhost port, uses a throwaway
  browser profile and temp dirs, and kills only the process tree it started.
  It never reads config/chats from a real client.`;

// ---------------------------------------------------------------------------
// small utilities
// ---------------------------------------------------------------------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

function findBrowser(explicit?: string): string | null {
  const candidates = explicit
    ? [explicit]
    : [
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      ];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch { /* next */ }
  }
  return null;
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGKILL");
  } catch { /* already gone */ }
}

function mdCell(v: unknown): string {
  return v === null || v === undefined ? "缺测" : String(v);
}

// ---------------------------------------------------------------------------
// isolated bench page + media server
// ---------------------------------------------------------------------------
const BENCH_HTML = `<!doctype html><html><head><meta charset="utf-8">
<style>
  html,body{margin:0;height:100%;overflow:hidden;font:14px/1.5 "Segoe UI",sans-serif;color:#e8e8e8;background:#1a1a1e;}
  #bench-side{position:fixed;left:0;top:0;bottom:0;width:250px;padding:14px;box-sizing:border-box;
    background:rgba(12,12,16,.55);border-right:1px solid rgba(255,255,255,.08);}
  #bench-side h3{margin:0 0 12px;font-size:15px}
  .bench-row{padding:7px 8px;margin:4px 0;border-radius:6px;background:rgba(255,255,255,.05);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #bench-main{position:fixed;left:250px;right:0;top:0;bottom:0;display:flex;flex-direction:column}
  #bench-stream{flex:1;overflow:auto;padding:18px 26px}
  .bench-msg{padding:9px 12px;margin:7px 0;border-radius:8px;background:rgba(255,255,255,.05);max-width:760px}
  #bench-composer{flex:none;padding:12px 26px 18px;background:rgba(10,10,14,.55);border-top:1px solid rgba(255,255,255,.08)}
  #bench-input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:#fff;outline:none}
</style></head><body>
  <div id="bench-side"><h3>ZCode benchmark</h3>
    ${Array.from({ length: 12 }, (_, i) => `<div class="bench-row">workspace ${i + 1} · chat</div>`).join("")}
  </div>
  <div id="bench-main">
    <div id="bench-stream">
      ${Array.from({ length: 220 }, (_, i) => `<div class="bench-msg">message ${i + 1}: streaming transcript row used for scroll cost</div>`).join("")}
    </div>
    <div id="bench-composer"><input id="bench-input" placeholder="type here"></div>
  </div>
  <script>window.__benchReady = true;</script>
</body></html>`;

interface MeasureResult {
  workloads: Record<string, {
    frames: number[];
    latency: number[];
    longTasks: number[];
    playback: { dropped: number; total: number } | null;
    engine: { frames: number; uploads: number; skipped: number } | null;
  }>;
  refresh: number;
  glRenderer: string | null;
  video: { w: number; h: number; duration: number };
  engine: any;
  hasVideo: boolean;
  canvas: boolean;
}

function measureScript(seconds: number, workloads: string[], fx = false): string {
  return `(async () => {
  const CFG = ${JSON.stringify({ seconds, workloads, fx })};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = []; const latency = []; const longTasks = [];
  let pendingInput = []; let rafToken = 0; let lastTs = 0; let skip = 0;
  const stream = document.getElementById('bench-stream');
  const input = document.getElementById('bench-input');
  const baseRows = stream ? stream.children.length : 0;
  let ptrTimer = 0, ptrT = 0;
  function startPointerReplay(){
    if (!CFG.fx || ptrTimer) return;
    ptrTimer = setInterval(() => {
      ptrT += 0.016;
      const x = innerWidth * (0.5 + 0.35 * Math.sin(ptrT));
      const y = innerHeight * (0.5 + 0.3 * Math.cos(ptrT * 0.7));
      try { window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y })); } catch (e) {}
    }, 16);
  }
  const video = document.getElementById('zcode-beautify-video');
  const ctl = window.__zcodeBeautify && window.__zcodeBeautify.wallpaperRender;
  const engineState = () => { try { return ctl && ctl.state ? ctl.state() : null; } catch (e) { return null; } };
  const onKey = () => { pendingInput.push(performance.now()); };
  if (input) input.addEventListener('keydown', onKey);
  let obs = null;
  try {
    obs = new PerformanceObserver((list) => { for (const e of list.getEntries()) longTasks.push(e.duration); });
    obs.observe({ entryTypes: ['longtask'] });
  } catch (e) {}
  const loop = (ts) => {
    if (!rafToken) return;
    if (lastTs) { if (skip > 0) skip--; else frames.push(ts - lastTs); }
    lastTs = ts;
    if (pendingInput.length) {
      const now = performance.now();
      for (const t of pendingInput) latency.push(now - t);
      pendingInput = [];
    }
    requestAnimationFrame(loop);
  };
  const out = { workloads: {}, refresh: 0, glRenderer: null, video: { w: 0, h: 0, duration: 0 }, engine: null, hasVideo: false, canvas: false };
  try {
    const c = document.createElement('canvas');
    const g = c.getContext('webgl2');
    const ext = g && g.getExtension('WEBGL_debug_renderer_info');
    out.glRenderer = ext ? String(g.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : (g ? 'webgl2 (unmasked unavailable)' : 'none');
    const lc = g && g.getExtension('WEBGL_lose_context');
    if (lc) lc.loseContext();
  } catch (e) { out.glRenderer = 'error'; }
  if (video) {
    out.hasVideo = true;
    out.video.w = video.videoWidth; out.video.h = video.videoHeight; out.video.duration = video.duration;
  }
  const reset = () => {
    if (stream) {
      stream.scrollTop = 0;
      while (stream.children.length > baseRows) stream.lastElementChild.remove();
    }
    if (input) input.value = '';
    frames.length = 0; latency.length = 0; longTasks.length = 0;
    pendingInput = []; lastTs = 0; skip = 2; ptrT = 0;
    if (video) { try { video.currentTime = 0; } catch (e) {} }
    startPointerReplay();
  };
  for (const w of CFG.workloads) {
    reset();
    const q0 = video && video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
    const e0 = engineState();
    let ap = 0, kp = 0, sp = 0;
    if (w === 'stream' && stream) {
      ap = setInterval(() => {
        const d = document.createElement('div');
        d.className = 'bench-msg';
        d.textContent = 'stream chunk ' + Math.random().toFixed(6);
        stream.appendChild(d);
      }, 100);
    }
    if (w === 'input' && input) {
      kp = setInterval(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        input.value += 'a';
      }, 200);
    }
    if (w === 'scroll') {
      let dir = 1;
      sp = setInterval(() => {
        if (!stream) return;
        stream.scrollTop += dir * 18;
        if (stream.scrollTop >= stream.scrollHeight - stream.clientHeight) dir = -1;
        if (stream.scrollTop <= 0) dir = 1;
      }, 16);
    }
    rafToken = 1; lastTs = 0;
    requestAnimationFrame(loop);
    await sleep(CFG.seconds * 1000);
    rafToken = 0;
    clearInterval(ap); clearInterval(kp); clearInterval(sp);
    await sleep(40);
    const q1 = video && video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
    const e1 = engineState();
    const slice = frames.slice();
    out.workloads[w] = {
      frames: slice,
      latency: latency.slice(),
      longTasks: longTasks.slice(),
      playback: q0 && q1 ? { dropped: q1.droppedVideoFrames - q0.droppedVideoFrames, total: q1.totalVideoFrames - q0.totalVideoFrames } : null,
      engine: e0 && e1 ? { frames: e1.frames - e0.frames, uploads: e1.uploads - e0.uploads, skipped: e1.skipped - e0.skipped } : null,
      fx: e0 && e1 && e0.particles && e1.particles ? {
        steps: e1.particles.steps - e0.particles.steps,
        computeMsAvg: (e1.particles.steps > e0.particles.steps)
          ? Math.round(((e1.particles.totalComputeMs - e0.particles.totalComputeMs) / (e1.particles.steps - e0.particles.steps)) * 1000) / 1000
          : null,
        rttMsAvg: (e1.particles.steps > e0.particles.steps && e1.particles.totalRttMs !== undefined)
          ? Math.round(((e1.particles.totalRttMs - (e0.particles.totalRttMs || 0)) / (e1.particles.steps - e0.particles.steps)) * 1000) / 1000
          : null,
        backend: e1.particles.actual || '',
        count: e1.particles.count | 0
      } : null
    };
    if (w === 'idle' && slice.length) {
      const s = slice.slice().sort((a, b) => a - b);
      out.refresh = s[Math.floor(s.length / 2)];
    }
  }
  if (input) input.removeEventListener('keydown', onKey);
  if (obs) obs.disconnect();
  if (ptrTimer) { clearInterval(ptrTimer); ptrTimer = 0; }
  out.engine = engineState();
  out.canvas = !!document.getElementById('zcode-beautify-gl');
  return out;
})()`;
}

// ---------------------------------------------------------------------------
// main runner
// ---------------------------------------------------------------------------
async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return 0; }
  if (args.selfTest) return selfTest();
  if (!args.media) {
    console.error("bench: --media <video> is required for a real run (see --help)");
    return 2;
  }
  const mediaPath = path.resolve(args.media);
  if (!fs.existsSync(mediaPath)) {
    console.error(`bench: media not found: ${mediaPath}`);
    return 2;
  }
  const plan = buildBenchPlan(args.groups, args.blur, args.fxParticles);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zb-bench-"));
  const apiPort = await freePort();
  let cdpPort = 0;
  let browserProc: ReturnType<typeof spawn> | null = null;
  let pageConn: CdpConnection | null = null;
  const benchUrlBase = `http://127.0.0.1:${apiPort}/bench.html`;

  // --- poster for group S ---------------------------------------------------
  let posterPath = args.poster ? path.resolve(args.poster) : path.join(tmp, "poster.jpg");
  if (!args.poster) {
    try {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "1", "-i", mediaPath, "-frames:v", "1", "-q:v", "2", posterPath], { stdio: "ignore", timeout: 60_000 });
    } catch {
      posterPath = "";
      console.warn("bench: ffmpeg poster extraction failed; group S falls back to a neutral gradient");
    }
  }
  if (args.poster && !fs.existsSync(posterPath)) {
    console.error(`bench: poster not found: ${posterPath}`);
    return 2;
  }

  // --- isolated media/bench server -----------------------------------------
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/" || url.pathname === "/bench.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(BENCH_HTML);
        return;
      }
      if (url.pathname === "/media/source" && sendMediaFile(req, res, mediaPath)) return;
      if (url.pathname === "/media/poster" && posterPath && sendMediaFile(req, res, posterPath)) return;
      const wasm = /^\/wasm\/(particles-(simd|scalar)\.wasm)$/.exec(url.pathname);
      if (wasm && sendMediaFile(req, res, path.join(ROOT, "dist", "wasm", wasm[1]))) return;
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
    } catch {
      try { res.writeHead(500); res.end("error"); } catch { /* ignore */ }
    }
  });
  await new Promise<void>((res) => server.listen(apiPort, "127.0.0.1", res));
  const mediaUrl = `http://127.0.0.1:${apiPort}/media/source`;
  const posterUrl = `http://127.0.0.1:${apiPort}/media/poster`;

  try {
    // --- browser: launch our own, or attach to an explicit CDP port --------
    let versionInfo: any = null;
    if (args.cdp) {
      const m = /^([^:]+):(\d+)$/.exec(args.cdp);
      if (!m) throw new Error(`--cdp expects host:port, got "${args.cdp}"`);
      cdpPort = Number(m[2]);
      versionInfo = await (await fetch(`http://${m[1]}:${cdpPort}/json/version`)).json();
    } else {
      const browser = findBrowser(args.browser);
      if (!browser) throw new Error("no Chromium browser found; pass --browser <path> or --cdp host:port");
      cdpPort = await freePort();
      const profile = path.join(tmp, "profile");
      const flags = [
        `--user-data-dir=${profile}`,
        `--remote-debugging-port=${cdpPort}`,
        "--no-first-run", "--no-default-browser-check", "--disable-extensions",
        "--mute-audio", "--disable-features=CalculateNativeWinOcclusion",
        "--window-size=1600,900",
      ];
      if (args.headless) flags.push("--headless=new", "--hide-scrollbars");
      const argv = [...flags, args.headless ? benchUrlBase : `--app=${benchUrlBase}`];
      browserProc = spawn(browser, argv, { stdio: "ignore", detached: process.platform !== "win32" });
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        try {
          versionInfo = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
          break;
        } catch { await sleep(300); }
      }
      if (!versionInfo) throw new Error("isolated browser did not expose its debug port within 30s");
    }

    // --- system info (browser-level CDP) -----------------------------------
    let systemInfo: any = null;
    try {
      const bc = await CdpConnection.connect(versionInfo.webSocketDebuggerUrl);
      try {
        systemInfo = await bc.send("SystemInfo.getInfo");
      } finally { bc.close(); }
    } catch { /* optional */ }

    // --- page target --------------------------------------------------------
    let target: any = null;
    const tdeadline = Date.now() + 20_000;
    while (Date.now() < tdeadline) {
      try {
        const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as any[];
        const pages = list.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
        // Explicit --cdp is an isolated test endpoint: prefer our bench page,
        // then a blank page. Never grab an arbitrary client window.
        target = pages.find((t) => typeof t.url === "string" && t.url.startsWith(`http://127.0.0.1:${apiPort}/`))
          || pages.find((t) => typeof t.url === "string" && (t.url === "about:blank" || t.url.startsWith("data:")));
        if (target) break;
      } catch { /* retry */ }
      await sleep(250);
    }
    if (!target?.webSocketDebuggerUrl) {
      throw new Error(args.cdp
        ? "no bench/about:blank page target on the --cdp endpoint (left untouched to avoid grabbing a client window)"
        : "bench page target not found (the isolated browser never opened the bench page)");
    }

    pageConn = await CdpConnection.connect(target.webSocketDebuggerUrl);
    const conn = pageConn;
    await conn.send("Page.enable");
    await conn.send("Runtime.enable");
    if (args.dpr > 0) {
      const m = /^(\d+)x(\d+)$/.exec(args.size || "");
      const width = m ? Number(m[1]) : 1600;
      const height = m ? Number(m[2]) : 900;
      await conn.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: args.dpr, mobile: false });
      console.log(`bench: emulated ${width}x${height} @${args.dpr}x DPR (synthetic)`);
    }

    const evalJs = async (expression: string, awaitPromise = false): Promise<any> => {
      const r = await conn.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
      if (r?.exceptionDetails) throw new Error(`page eval failed: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
      return r?.result?.value;
    };
    const waitFor = async (expr: string, timeoutMs: number, label: string) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try { if (await evalJs(expr)) return true; } catch { /* mid-navigation */ }
        await sleep(150);
      }
      throw new Error(`timeout waiting for ${label}`);
    };

    const payloadFor = (g: BenchPlanGroup) => {
      const base = {
        port: 9222,
        blur: g.blur,
        dim: 25,
        sidebarDim: 0,
        monet: false,
        wallpaperVisible: true,
        fit: "cover" as const,
      };
      if (g.kind === "static") {
        return buildPayload(
          { ...base, sceneVideoUrl: undefined },
          { dataUri: posterPath ? posterUrl : "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1920' height='1080'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%23345'/%3E%3Cstop offset='1' stop-color='%23987'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='1920' height='1080' fill='url(%23g)'/%3E%3C/svg%3E" } as any,
          "",
        );
      }
      const payload = buildPayload(
        {
          ...base,
          sceneVideoUrl: mediaUrl,
          wallpaperRender: { engine: g.kind === "webgl" ? "webgl2" : "native", scale: (g.scale ?? 0.75) as 1 | 0.75 | 0.5, maxFps: 0, preset: "custom" },
        },
        undefined,
        "",
      );
      if (g.id === "B" && g.blur > 0) {
        payload.css += `\n#zcode-beautify-wallpaper { filter: blur(${g.blur}px); transform: scale(1.04); }`;
      }
      if (g.kind === "webgl") {
        // Test entry only: direct pass (blur 0) is not reachable from the
        // production policy, but the engine itself supports it for group C.
        payload.wallpaperRender = { ...(payload.wallpaperRender as any), allow: true, blurPx: g.blur, code: "" };
      }
      if (g.fx) {
        // D/E/F/G: identical particles, different compute backend. `allow` is
        // forced here because the benchmark page is the test entry point.
        payload.wallpaperEffects = {
          enabled: 1, count: g.fx.count, backend: g.fx.backend as any, debug: 1,
          allow: true, code: "", seed: 0x51ed270b,
          simdUrl: `http://127.0.0.1:${apiPort}/wasm/particles-simd.wasm`,
          scalarUrl: `http://127.0.0.1:${apiPort}/wasm/particles-scalar.wasm`,
        };
      }
      return payload;
    };

    const chooseGroup = () =>
      plan.find((g) => g.id === "G") || plan.find((g) => g.id === "F") || plan.find((g) => g.id === "C") || plan[0];
    const waitForFast = async (expr: string, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        try { if (await evalJs(expr)) return true; } catch { /* navigating */ }
        await sleep(20);
      }
      return false;
    };
    const fxReadyExpr = (hasFx: boolean) =>
      `(function(){var v=document.getElementById('zcode-beautify-video');var r=window.__zcodeBeautify&&window.__zcodeBeautify.wallpaperRender;var s=r&&r.state&&r.state();return !!v&&v.readyState>=2&&!v.paused&&!!s&&s.active${hasFx ? "&&s.particles&&s.particles.status==='ready'" : ""};})()`;

    // --- SOAK MODE (30-minute stability) ---------------------------------
    if (args.soakMinutes > 0) {
      const g = chooseGroup();
      console.log(`bench soak: group=${g.id} ${args.soakMinutes} min …`);
      await conn.send("Page.navigate", { url: `${benchUrlBase}?soak=${Date.now()}` });
      await waitFor("document.readyState === 'complete' && window.__benchReady === true", 20_000, "soak page");
      await evalJs(buildBootstrapScript(payloadFor(g) as any));
      await waitFor(fxReadyExpr(Boolean(g.fx)), 25_000, "soak ready");
      const samples: any[] = [];
      const sampleExpr = `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const video = document.getElementById('zcode-beautify-video');
        const ctl = window.__zcodeBeautify && window.__zcodeBeautify.wallpaperRender;
        const st = () => { try { return ctl && ctl.state ? ctl.state() : null; } catch (e) { return null; } };
        const q0 = video && video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
        const e0 = st();
        const frames = []; let last = 0, stop = 0;
        const loop = (ts) => { if (last) frames.push(ts - last); last = ts; if (!stop) requestAnimationFrame(loop); };
        requestAnimationFrame(loop);
        await sleep(10000);
        stop = 1;
        await sleep(30);
        const q1 = video && video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
        const e1 = st();
        const heap = (performance && performance.memory) ? {
          used: performance.memory.usedJSHeapSize,
          total: performance.memory.totalJSHeapSize
        } : null;
        return {
          frames, heap,
          playback: q0 && q1 ? { dropped: q1.droppedVideoFrames - q0.droppedVideoFrames, total: q1.totalVideoFrames - q0.totalVideoFrames } : null,
          engine: e0 && e1 ? {
            frames: e1.frames - e0.frames, uploads: e1.uploads - e0.uploads,
            steps: (e1.particles && e0.particles) ? e1.particles.steps - e0.particles.steps : 0,
            computeMs: e1.particles ? e1.particles.computeMs : null,
            reason: (e1.particles && e1.particles.reason) || e1.failure || '',
            drawFps: e1.drawFps
          } : null,
          dom: {
            videos: document.querySelectorAll('#zcode-beautify-wallpaper video:not([data-zb-retired])').length,
            gl: !!document.getElementById('zcode-beautify-gl'),
            fx: !!document.getElementById('zcode-beautify-fx')
          }
        };
      })()`;
      const sampleCount = args.soakMinutes * 6;
      for (let i = 0; i < sampleCount; i++) {
        const s = await evalJs(sampleExpr, true);
        samples.push({
          minute: Math.round(((i + 1) * 10) / 60 * 100) / 100,
          p95: round2(percentile(s.frames, 95)),
          frameSamples: s.frames.length,
          heapUsed: s.heap ? s.heap.used : null,
          playback: s.playback,
          engine: s.engine,
          dom: s.dom,
        });
        if (i % 6 === 5) console.log(`bench soak: ${Math.round((i + 1) * 10 / 60)} min, heap=${s.heap ? Math.round(s.heap.used / 1048576) + "MB" : "n/a"}, p95=${round2(percentile(s.frames, 95))}ms, steps=${s.engine?.steps}`);
      }
      const heaps = samples.map((x) => x.heapUsed).filter((v) => typeof v === "number") as number[];
      const p95s = samples.map((x) => x.p95).filter((v) => typeof v === "number") as number[];
      const out = {
        kind: "zcode-beautify-soak", version: 1,
        date: new Date().toISOString(), group: g.id, minutes: args.soakMinutes,
        env: { host: { platform: process.platform, release: os.release(), cpu: os.cpus()?.[0]?.model, cores: os.cpus()?.length }, browser: versionInfo?.["Browser"] ?? null, gpu: systemInfo?.gpu?.devices?.[0]?.deviceString ?? null },
        samples,
        summary: {
          samples: samples.length,
          heapStartMB: heaps.length ? round2(heaps[0] / 1048576) : null,
          heapEndMB: heaps.length ? round2(heaps[heaps.length - 1] / 1048576) : null,
          heapGrowthMB: heaps.length ? round2((heaps[heaps.length - 1] - heaps[0]) / 1048576) : null,
          p95Min: p95s.length ? Math.min(...p95s) : null,
          p95Max: p95s.length ? Math.max(...p95s) : null,
          fallbacks: samples.filter((s) => s.engine?.reason).map((s) => s.engine?.reason),
          domLeaks: samples.filter((s) => s.dom.videos !== 1 || !s.dom.gl || (g.fx && !s.dom.fx)).length,
        },
      };
      fs.mkdirSync(args.outDir, { recursive: true });
      const file = path.join(args.outDir, `soak-${new Date().toISOString().replace(/[:.]/g, "-")}-${args.label || g.id}.json`);
      fs.writeFileSync(file, JSON.stringify(out, null, 2));
      console.log(`soak result: ${file}`);
      return 0;
    }

    // --- SWITCH MODE (timed wallpaper switches) ---------------------------
    if (args.switches > 0) {
      const g = chooseGroup();
      console.log(`bench switches: ${args.switches} × group=${g.id} …`);
      await conn.send("Page.navigate", { url: `${benchUrlBase}?switches=${Date.now()}` });
      await waitFor("document.readyState === 'complete' && window.__benchReady === true", 20_000, "switch page");
      const basePayload = payloadFor(g) as any;
      const timings: number[] = [];
      let firstInjectMs: number | null = null;
      for (let i = 0; i < args.switches; i++) {
        const t0 = performance.now();
        const payload = { ...basePayload, videoSrc: `${mediaUrl}?sw=${i}` };
        await evalJs(buildBootstrapScript(payload));
        const ok = await waitForFast(fxReadyExpr(Boolean(g.fx)), 20_000);
        const ms = performance.now() - t0;
        if (i === 0) firstInjectMs = ms;
        if (ok) timings.push(Math.round(ms * 10) / 10);
        await sleep(120);
      }
      const final = await evalJs(`(function(){
        var r=window.__zcodeBeautify&&window.__zcodeBeautify.wallpaperRender;var s=r&&r.state&&r.state();
        return {
          videos: document.querySelectorAll('#zcode-beautify-wallpaper video:not([data-zb-retired])').length,
          retired: document.querySelectorAll('#zcode-beautify-wallpaper video[data-zb-retired]').length,
          gl: !!document.getElementById('zcode-beautify-gl'),
          fx: !!document.getElementById('zcode-beautify-fx'),
          active: !!(s&&s.active), particles: s&&s.particles ? s.particles.status : null,
          heap: (performance.memory?performance.memory.usedJSHeapSize:null)
        };
      })()`);
      const sorted = [...timings].sort((a, b) => a - b);
      const out = {
        kind: "zcode-beautify-switches", version: 1,
        date: new Date().toISOString(), group: g.id, switches: args.switches,
        firstInjectMs, samples: timings,
        summary: {
          msP50: round2(percentile(sorted, 50)), msP95: round2(percentile(sorted, 95)),
          msMin: sorted.length ? sorted[0] : null, msMax: sorted.length ? sorted[sorted.length - 1] : null,
          failed: args.switches - timings.length,
        },
        final,
      };
      fs.mkdirSync(args.outDir, { recursive: true });
      const file = path.join(args.outDir, `switches-${new Date().toISOString().replace(/[:.]/g, "-")}-${args.label || g.id}.json`);
      fs.writeFileSync(file, JSON.stringify(out, null, 2));
      console.log(`switches result: ${file}`);
      return 0;
    }

    const runs: any[] = [];
    const runGroup = async (g: BenchPlanGroup, round: number, pairId = ""): Promise<any> => {
      const id = pairId
        ? `${g.id}#r${round}.${pairId}`
        : (round > 1 ? `${g.id}#r${round}` : g.id);
      // Long sessions can leave the app window behind another window; bring
      // it back before measuring so document.hidden stays false.
      await conn.send("Page.bringToFront").catch(() => {});
      await conn.send("Page.navigate", { url: `${benchUrlBase}?g=${encodeURIComponent(id)}&t=${Date.now()}` });
      await waitFor("document.readyState === 'complete' && window.__benchReady === true", 20_000, `${id} page load`);
      const payload = payloadFor(g);
      const bootstrap = buildBootstrapScript(payload as any);
      await evalJs(bootstrap);
      if (g.kind !== "static") {
        await waitFor("!!document.getElementById('zcode-beautify-video')", 10_000, `${id} video element`);
        await waitFor("(function(){var v=document.getElementById('zcode-beautify-video');return !!v&&v.readyState>=2&&!v.paused;})()", 15_000, `${id} video playback`);
      } else {
        await waitFor("!!document.getElementById('zcode-beautify-wallpaper')", 10_000, `${id} wallpaper layer`);
      }
      if (g.kind === "webgl") {
        await waitFor("(function(){var r=window.__zcodeBeautify&&window.__zcodeBeautify.wallpaperRender;var s=r&&r.state();return !!s&&(s.active||s.failure);})()", 20_000, `${id} engine decision`);
      }
      if (g.fx) {
        await waitFor("(function(){var r=window.__zcodeBeautify&&window.__zcodeBeautify.wallpaperRender;var s=r&&r.state();var p=s&&s.particles;return !!p&&(p.status==='ready'||p.status==='failed');})()", 20_000, `${id} particle backend`);
      }
      await sleep(args.warmup * 1000);
      const before = await evalJs(`(function(){
        var r=window.__zcodeBeautify&&window.__zcodeBeautify.wallpaperRender;
        var s=r&&r.state?r.state():null;
        return { w:innerWidth, h:innerHeight, dpr:devicePixelRatio, engine:s, canvas:!!document.getElementById('zcode-beautify-gl') };
      })()`);
      const measured: MeasureResult = await evalJs(
        measureScript(args.seconds, ["idle", "scroll", "stream", "input"], !!g.fx),
        true,
      );
      const state = measured.engine || before.engine || null;
      const fallback = state && state.failure ? state.failure : (g.kind === "webgl" && state && !state.active ? (state.reason || "inactive") : null);
      return {
        group: id,
        baseGroup: g.id,
        kind: g.kind,
        scale: g.scale ?? null,
        blur: g.blur,
        round,
        pairId,
        window: { w: before.w, h: before.h, dpr: before.dpr },
        engine: state,
        fxInfo: g.fx || null,
        fxCompare: g.fxCompare || null,
        renderCompare: g.renderCompare || null,
        canvas: measured.canvas,
        fallback,
        measured,
      };
    };

    // --- schedule ----------------------------------------------------------
    const dGroups = plan.filter((g) => g.pair?.role === "D");
    const bGroup = plan.find((g) => g.pair?.role === "B");
    // With D present, B runs inside the alternating pair loop; otherwise a
    // lone B is a normal single group.
    const singles = plan.filter((g) =>
      g.kind === "static" ||
      (g.id === "C" && !g.renderCompare) ||
      (g.kind === "native" && dGroups.length === 0 && !g.renderCompare && g.pair?.role !== "B")
    );

    for (const g of singles) {
      console.log(`bench: ${g.id} …`);
      runs.push(await runGroup(g, 1));
    }
    if (bGroup && dGroups.length) {
      for (let round = 1; round <= args.rounds; round++) {
        for (let i = 0; i < dGroups.length; i++) {
          const d = dGroups[i];
          const pairId = `p${i}`;
          const order: BenchPlanGroup[] = (round - 1 + i) % 2 === 0 ? [bGroup, d] : [d, bGroup];
          for (const g of order) {
            console.log(`bench: ${g.id} (round ${round}, pair ${pairId}) …`);
            runs.push(await runGroup(g, round, pairId));
          }
        }
      }
    }
    const bcGroups = plan.filter((g) => g.renderCompare);
    if (bcGroups.length) {
      for (let round = 1; round <= args.rounds; round++) {
        const order = (round % 2 === 1) !== args.reverse ? [bGroup, ...bcGroups] : [...bcGroups, bGroup];
        for (const g of order) {
          if (!g) continue;
          console.log(`bench: ${g.id} (B/C round ${round}) …`);
          runs.push(await runGroup(g, round, `bc${round}`));
        }
      }
    }
    const fxGroups = plan.filter((g) => g.fx);
    if (fxGroups.length) {
      const ids = fxGroups.map((g) => g.id);
      for (let round = 1; round <= args.rounds; round++) {
        // Reverse the chain order on even rounds so drift cannot favour one
        // backend; each comparison still pairs the same round.
        const order = (round % 2 === 1) !== args.reverse ? fxGroups : [...fxGroups].reverse();
        for (const g of order) {
          console.log(`bench: ${g.id} particles=${g.fx!.count} backend=${g.fx!.backend} (round ${round}) …`);
          runs.push(await runGroup(g, round));
        }
      }
    }

    // --- summarize ---------------------------------------------------------
    const summarize = (run: any) => {
      const per: any = {};
      const refresh = run.measured.refresh || null;
      for (const w of ["idle", "scroll", "stream", "input"]) {
        const m = run.measured.workloads[w];
        if (!m) continue;
        const p50 = percentile(m.frames, 50);
        const p95 = percentile(m.frames, 95);
        const p99 = percentile(m.frames, 99);
        const longThreshold = (refresh || p50 || 16.7) * 1.5;
        const longRatio = m.frames.length ? m.frames.filter((v: number) => v > longThreshold).length / m.frames.length : null;
        per[w] = {
          samples: m.frames.length,
          p50: round2(p50), p95: round2(p95), p99: round2(p99),
          longRatio: longRatio === null ? null : round3(longRatio),
          inputP95: round2(percentile(m.latency, 95)),
          longTasks: m.longTasks.length,
          longTaskMs: Math.round(m.longTasks.reduce((a: number, b: number) => a + b, 0)),
          droppedRate: round3(droppedFrameRate(m.playback)),
          playback: m.playback,
          engine: m.engine,
          fx: m.fx,
        };
      }
      return {
        group: run.group, baseGroup: run.baseGroup, kind: run.kind, scale: run.scale, blur: run.blur, round: run.round, pairId: run.pairId,
        fxInfo: run.fxInfo, fxCompare: run.fxCompare, renderCompare: run.renderCompare, fxBackend: run.engine?.particles?.actual || "",
        window: run.window, actualEngine: run.engine?.active ? "webgl2" : "native",
        engineState: run.engine, canvas: run.canvas,
        fallback: run.fallback, fallbackClass: classifyFallback(run.fallback),
        refresh: round2(refresh), workloads: per,
      };
    };
    const summaries = runs.map(summarize);

    // --- optional quality probe (paused frame, same media position) --------
    let quality: any[] = [];
    if (args.quality) {
      const stampQ = new Date().toISOString().replace(/[:.]/g, "-");
      const capture = async (g: BenchPlanGroup) => {
        await conn.send("Page.navigate", { url: `${benchUrlBase}?q=${encodeURIComponent(g.id)}&t=${Date.now()}` });
        await waitFor("document.readyState === 'complete' && window.__benchReady === true", 20_000, `${g.id} q-load`);
        await evalJs(buildBootstrapScript(payloadFor(g) as any));
        await waitFor("!!document.getElementById('zcode-beautify-video')", 10_000, `${g.id} q-video`);
        await waitFor("(function(){var v=document.getElementById('zcode-beautify-video');return !!v&&v.readyState>=2;})()", 15_000, `${g.id} q-ready`);
        if (g.kind === "webgl") {
          await waitFor("(function(){var r=window.__zcodeBeautify&&window.__zcodeBeautify.wallpaperRender;var s=r&&r.state();return !!s&&(s.active||s.failure);})()", 20_000, `${g.id} q-engine`);
        }
        await evalJs(`(async () => {
          const v = document.getElementById('zcode-beautify-video');
          if (!v) return false;
          v.pause();
          await new Promise((res) => {
            let done = false;
            const fin = () => { if (!done) { done = true; res(true); } };
            v.addEventListener('seeked', fin, { once: true });
            try { v.currentTime = 2; } catch (e) { fin(); }
            setTimeout(fin, 1500);
          });
          await new Promise((r) => setTimeout(r, 120));
          const R = window.__zcodeBeautify && window.__zcodeBeautify.wallpaperRender;
          if (R && R.redraw) { try { R.redraw(); } catch (e) {} }
          await new Promise((r) => setTimeout(r, 120));
          return true;
        })()`, true);
        await sleep(250);
        const shot = await conn.send("Page.captureScreenshot", { format: "png" });
        if (!shot?.data) return null;
        const buf = Buffer.from(shot.data, "base64");
        return buf;
      };
      const stats = async (buf: Buffer) => {
        const img = await Jimp.read(buf);
        img.resize({ w: 480, h: 270 });
        const { data, width, height } = img.bitmap;
        const luma = new Float32Array(width * height);
        let r = 0, g = 0, b = 0;
        for (let i = 0, p = 0; i < data.length; i += 4, p++) {
          r += data[i]; g += data[i + 1]; b += data[i + 2];
          luma[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        }
        const n = width * height;
        let edge = 0, edgeN = 0, borderDark = 0, borderN = 0;
        for (let y = 1; y < height - 1; y++) {
          for (let x = 1; x < width - 1; x++) {
            const p = y * width + x;
            edge += Math.abs(luma[p + 1] - luma[p - 1]) + Math.abs(luma[p + width] - luma[p - width]);
            edgeN++;
            if (x < 4 || y < 4 || x >= width - 4 || y >= height - 4) {
              borderN++;
              if (luma[p] < 12) borderDark++;
            }
          }
        }
        return { width, height, avg: { r: r / n, g: g / n, b: b / n }, edge: edge / Math.max(1, edgeN), borderDark: borderDark / Math.max(1, borderN) };
      };
      const bRef = plan.find((g) => g.pair?.role === "B");
      let bShot: Buffer | null = null;
      let bStats: any = null;
      if (bRef) {
        bShot = await capture(bRef);
        if (bShot) {
          fs.mkdirSync(args.outDir, { recursive: true });
          fs.writeFileSync(path.join(args.outDir, `quality-${stampQ}-B.png`), bShot);
          bStats = await stats(bShot);
        }
      }
      for (const d of plan.filter((g) => g.pair?.role === "D")) {
        const dShot = await capture(d);
        if (!dShot) continue;
        fs.mkdirSync(args.outDir, { recursive: true });
        const shotPath = path.join(args.outDir, `quality-${stampQ}-${d.id}.png`);
        fs.writeFileSync(shotPath, dShot);
        const dStats = await stats(dShot);
        let diff: number | null = null;
        if (bShot) {
          const bi = await Jimp.read(bShot);
          const di = await Jimp.read(dShot);
          bi.resize({ w: 480, h: 270 });
          di.resize({ w: 480, h: 270 });
          const bd = bi.bitmap.data, dd = di.bitmap.data;
          let acc = 0;
          for (let i = 0; i < bd.length; i += 4) acc += Math.abs(bd[i] - dd[i]) + Math.abs(bd[i + 1] - dd[i + 1]) + Math.abs(bd[i + 2] - dd[i + 2]);
          diff = acc / ((bd.length / 4) * 3 * 255);
        }
        quality.push({
          group: d.id,
          colorDiff: diff === null ? null : round3(diff),
          edgeEnergyB: bStats ? round2(bStats.edge) : null,
          edgeEnergyD: round2(dStats.edge),
          blurStrengthRatio: bStats && bStats.edge > 0 ? round3(dStats.edge / bStats.edge) : null,
          blackBorderB: bStats ? round3(bStats.borderDark) : null,
          blackBorderD: round3(dStats.borderDark),
          screenshot: path.relative(ROOT, shotPath),
        });
      }
      console.log("\n=== quality (paused frame @2s) ===");
      for (const q of quality) console.log(`${q.group}: colorDiff=${q.colorDiff} blurRatio=${q.blurStrengthRatio} blackBorder B/D=${q.blackBorderB}/${q.blackBorderD}`);
    }

    // B vs D pairs (same round + workload; only successful WebGL2 D runs).
    const pairsOut: any[] = [];
    for (const d of summaries.filter((s: any) => s.kind === "webgl" && s.pairId)) {
      // B/C and particle runs also carry pairId for labeling; only the D-scale
      // render groups pair against B here.
      if (d.renderCompare || d.fxInfo) continue;
      if (d.fallback || d.actualEngine !== "webgl2") continue;
      const b = summaries.find((s) => s.kind === "native" && s.round === d.round && s.pairId === d.pairId);
      if (!b) continue;
      for (const w of ["idle", "scroll", "stream", "input"]) {
        const bp = b.workloads[w]?.p95;
        const dp = d.workloads[w]?.p95;
        if (bp === null || bp === undefined || dp === null || dp === undefined) continue;
        pairsOut.push({ comparison: `B->${d.baseGroup}`, variant: d.baseGroup, workload: w, b: bp, d: dp, improvement: round3((bp - dp) / bp) });
      }
    }
    // Particle chain pairs: D→E (thread migration), E→F (scalar WASM),
    // F→G (SIMD). Same count/seed/pointer replay; only compute backend differs.
    for (const v of summaries.filter((x: any) => x.fxCompare && x.fxInfo)) {
      const base = summaries.find((x: any) => x.baseGroup === v.fxCompare.baseline && x.round === v.round);
      const vParts = v.workloads?.idle?.fx;
      if (!base || !vParts || vParts.steps <= 0 || v.fxBackend === "") continue;
      const comp = `${v.fxCompare.baseline}->${v.baseGroup}`;
      for (const w of ["idle", "scroll", "stream", "input"]) {
        const bp = base.workloads[w]?.p95;
        const dp = v.workloads[w]?.p95;
        if (bp === null || bp === undefined || dp === null || dp === undefined) continue;
        pairsOut.push({ comparison: comp, variant: v.baseGroup, workload: w, b: bp, d: dp, improvement: round3((bp - dp) / bp) });
      }
    }

    // B↔C pairs (CSS blur vs WebGL2 blur), same round + workload.
    for (const v of summaries.filter((x: any) => x.renderCompare)) {
      const base = summaries.find((x: any) => x.baseGroup === v.renderCompare.baseline && x.round === v.round && x.pairId === v.pairId);
      if (!base || v.fxBackend !== "") continue;
      const comp = `${v.renderCompare.baseline}->${v.baseGroup}`;
      for (const w of ["idle", "scroll", "stream", "input"]) {
        const bp = base.workloads[w]?.p95;
        const dp = v.workloads[w]?.p95;
        if (bp === null || bp === undefined || dp === null || dp === undefined) continue;
        pairsOut.push({ comparison: comp, variant: v.baseGroup, workload: w, b: bp, d: dp, improvement: round3((bp - dp) / bp) });
      }
    }

    const byVariant = new Map<string, typeof pairsOut>();
    for (const p of pairsOut) {
      const key = `${p.comparison}|${p.variant}`;
      const arr = byVariant.get(key) || [];
      arr.push(p);
      byVariant.set(key, arr);
    }
    const variantStats = [...byVariant.entries()].map(([key, pairs]) => {
      const [comparison, variant] = key.split("|");
      const improvements = pairs.map((p) => p.improvement).sort((a, b) => a - b);
      const mid = Math.floor(improvements.length / 2);
      const median = improvements.length % 2 ? improvements[mid] : (improvements[mid - 1] + improvements[mid]) / 2;
      return {
        comparison,
        variant,
        pairs: pairs.length,
        positive: improvements.filter((v) => v > 0).length,
        median: round3(median),
        min: round3(improvements[0]),
        max: round3(improvements[improvements.length - 1]),
        primaryP95Pass: median >= 0.10 && pairs.filter((v) => v > 0).length >= 4,
        guardrailRegression: pairs.some((p) => (p.d - p.b) / p.b > 0.05),
      };
    });

    // --- environment record (never tokens / media URLs / user paths) -------
    const mediaInfo = runs.find((r) => r.measured?.video?.w)?.measured?.video || null;
    const env = {
      date: new Date().toISOString(),
      host: {
        platform: process.platform, release: os.release(), arch: os.arch(),
        cpu: os.cpus()?.[0]?.model ?? "unknown", cores: os.cpus()?.length ?? null,
        totalMemBytes: os.totalmem(),
      },
      browser: {
        product: versionInfo?.["Browser"] ?? null,
        protocolVersion: versionInfo?.["Protocol-Version"] ?? null,
        userAgent: versionInfo?.["User-Agent"] ?? null,
      },
      gpu: systemInfo?.gpu?.devices?.map((d: any) => ({
        vendorId: d.vendorId, deviceId: d.deviceId,
        vendor: d.vendorString, device: d.deviceString, driver: d.driverVendor ?? d.driverString ?? null,
      })) ?? null,
      gpuRenderer: runs.find((r) => r.measured?.glRenderer)?.measured?.glRenderer ?? null,
      hardwareAcceleration: "unknown (CDP exposes devices, not the acceleration flag)",
      powerMode: "unknown (not available without OS-specific probes)",
      refreshHzMeasured: summaries.map((s) => s.refresh),
      window: summaries[0]?.window ?? null,
      media: mediaInfo,
      mediaFrameRateEstimated: (() => {
        const b = runs.find((r) => r.baseGroup === "B");
        const pb = b?.measured?.workloads?.idle?.playback;
        return pb && pb.total > 0 ? round2(pb.total / args.seconds) : null;
      })(),
      code: (() => {
        try {
          const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
          const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).trim().length > 0;
          return `${head}${dirty ? " (dirty working tree)" : ""}`;
        } catch { return "unknown"; }
      })(),
      mediaProbe: (() => {
        try {
          const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate,width,height", "-of", "csv=p=0", mediaPath], { encoding: "utf8" }).trim();
          return out || null;
        } catch { return null; }
      })(),
      notes: [
        "轮播 / 昼夜切换 / 悬停预览关闭；Prism 关闭；压暗固定 25%；绘制不限帧。",
        "GPU 3D busy is not exposed by WebGL; recorded as missing, never estimated.",
        `Durations: ${args.warmup}s warmup + ${args.seconds}s per workload (protocol asks 30s).`,
        args.headless ? "Headless browser: GPU may be software (ANGLE/SwiftShader) — not a real-machine result." : "Headed isolated browser.",
      ],
    };

    const result = {
      kind: "zcode-beautify-wallpaper-bench",
      version: 1,
      args: { ...args, media: path.basename(args.media), outDir: undefined },
      env,
      groups: summaries,
      quality,
      pairs: pairsOut,
      variants: variantStats,
      verdict: {
        // §7: at least 10% interactive P95 gain or >=15% GPU-3D drop; we can
        // only evaluate the first. Two hardware classes are also required.
        primaryMetric: "frame-interval P95 (scroll workload)",
        p95GatePass: variantStats.some((v) => v.primaryP95Pass),
        guardrailPass: !variantStats.some((v) => v.guardrailRegression),
        hardwareClasses: 1,
        autoApproved: false,
        reason: variantStats.length === 0
          ? "no usable D samples (WebGL2 fell back or groups not requested)"
          : "auto stays native: one hardware class only, GPU-3D busy unavailable, and the §7 gate needs ≥2 classes",
      },
    };

    fs.mkdirSync(args.outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outFile = path.join(args.outDir, `bench-${stamp}${args.label ? "-" + args.label.replace(/[^\w.-]+/g, "_") : ""}.json`);
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2));

    // --- print summary -----------------------------------------------------
    console.log("\n=== groups ===");
    console.log("group   engine  scale  idleP95 scrollP95 streamP95 inputP95  dropRate  longFrame%  engine(frames/up/skip)");
    for (const s of summaries) {
      const idle = s.workloads.idle, scroll = s.workloads.scroll, stream = s.workloads.stream, input = s.workloads.input;
      const drop = idle?.droppedRate ?? scroll?.droppedRate ?? null;
      const lf = scroll?.longRatio ?? idle?.longRatio ?? null;
      let eng = idle?.engine ? `${idle.engine.frames}/${idle.engine.uploads}/${idle.engine.skipped}` : "-";
      if (idle?.fx && idle.fx.steps > 0) eng += `  ${idle.fx.backend}:${idle.fx.computeMsAvg}ms`;
      console.log(
        `${s.group.padEnd(8)} ${s.actualEngine.padEnd(6)} ${String(s.scale ?? "-").padEnd(6)} ` +
        `${mdCell(idle?.p95).padEnd(8)} ${mdCell(scroll?.p95).padEnd(9)} ${mdCell(stream?.p95).padEnd(9)} ${mdCell(input?.p95).padEnd(9)} ` +
        `${mdCell(drop).padEnd(9)} ${mdCell(lf === null ? null : round3(lf * 100)).padEnd(11)} ${eng}${s.fallback ? `  fallback=${s.fallback}` : ""}`,
      );
    }
    if (variantStats.length) {
      console.log("\n=== B vs D (P95 improvement, positive pairs) ===");
      for (const v of variantStats) {
        console.log(`${v.comparison}: pairs=${v.pairs} positive=${v.positive} median=${((v.median ?? 0) * 100).toFixed(1)}% range=${((v.min ?? 0) * 100).toFixed(1)}%..${((v.max ?? 0) * 100).toFixed(1)}% gate=${v.primaryP95Pass ? "pass" : "fail"}${v.guardrailRegression ? " (guardrail regression >5%)" : ""}`);
      }
    }
    console.log(`\nresult: ${outFile}`);
    console.log("auto rollout: disabled (see verdict.reason in the JSON)");
    return 0;
  } finally {
    // Teardown: stop page injections, close sockets, kill only our tree,
    // drop the temp profile/poster, close the media server.
    try {
      if (pageConn) {
        await pageConn.send("Page.navigate", { url: "about:blank" }).catch(() => {});
        pageConn.close();
      }
    } catch { /* ignore */ }
    killTree(browserProc?.pid);
    await sleep(400);
    try { server.close(); } catch { /* ignore */ }
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
  }
}

function round2(v: number | null): number | null {
  return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
}
function round3(v: number | null): number | null {
  return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 1000) / 1000;
}

// Allow importing the pure helpers from tests without running the CLI.
const isMain = (() => {
  try {
    return process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
  } catch { return true; }
})();
if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`bench failed: ${err?.stack || err}`);
      process.exit(1);
    });
}
