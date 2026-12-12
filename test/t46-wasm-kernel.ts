/**
 * T46 WASM PARTICLE KERNEL verification: the Rust cdylib (scalar and simd128)
 * against the TypeScript reference, the exported ABI, output layout, vector
 * tails and determinism. Runs in Node directly (no browser/GPU).
 *
 * Requires `npm run build:wasm` first (dist/wasm/*.wasm).
 *
 * Run: npx tsx test/t46-wasm-kernel.ts   (also part of: npm test)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initParticles, stepParticles, particleOutput } from "../src/core/particleRef.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const wasmDir = path.join(root, "dist", "wasm");
const files = { scalar: path.join(wasmDir, "particles-scalar.wasm"), simd: path.join(wasmDir, "particles-simd.wasm") };
for (const [k, f] of Object.entries(files)) {
  check(`${k} wasm exists (run npm run build:wasm)`, fs.existsSync(f), f);
}

interface Kernel {
  memory: WebAssembly.Memory;
  zb_capacity(): number;
  zb_init(count: number, seed: number): number;
  zb_resize(aspect: number): number;
  zb_step(dt: number, px: number, py: number, active: number, attract: number, damping: number, speed: number, time: number): number;
  zb_output_ptr(): number;
  zb_output_len(): number;
  zb_dispose(): number;
}
async function load(file: string): Promise<Kernel> {
  const bytes = fs.readFileSync(file);
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  check(`${path.basename(file)} has no host imports`, imports.length === 0, imports.map((i) => `${i.module}.${i.name}`).join(","));
  const inst = await WebAssembly.instantiate(mod, {});
  return inst.exports as unknown as Kernel;
}
function outOf(k: Kernel): Float32Array {
  const len = k.zb_output_len();
  return new Float32Array(k.memory.buffer, k.zb_output_ptr(), len).slice();
}
function maxDiff(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let d = 0;
  for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
}

if (fs.existsSync(files.scalar) && fs.existsSync(files.simd)) {
  const scalar = await load(files.scalar);
  const simd = await load(files.simd);
  check("capacity limit is 20000", scalar.zb_capacity() === 20_000 && simd.zb_capacity() === 20_000);
  check("output pointer/len start empty", scalar.zb_output_len() === 0);

  const counts = [0, 1, 2, 3, 4, 5, 7, 17, 1000, 10_000];
  let worstRefScalar = 0;
  let worstRefSimd = 0;
  let worstScalarSimd = 0;
  for (const count of counts) {
    const seed = 0x12345678 ^ count;
    const ref = initParticles(count, seed);
    const n1 = scalar.zb_init(count, seed);
    const n2 = simd.zb_init(count, seed);
    check(`init(${count}) count matches both builds`, n1 === count && n2 === count, `${n1}/${n2}`);
    check(`output length = 3N (${count})`, scalar.zb_output_len() === count * 3 && simd.zb_output_len() === count * 3);
    worstRefScalar = Math.max(worstRefScalar, maxDiff(particleOutput(ref), outOf(scalar)));
    worstRefSimd = Math.max(worstRefSimd, maxDiff(particleOutput(ref), outOf(simd)));
    let stepWorst = 0;
    for (let s = 1; s <= 5; s++) {
      const input = {
        dt: 1 / 60 * (0.8 + s * 0.1),
        px: 0.5 + Math.sin(s) * 0.3,
        py: 0.5 + Math.cos(s) * 0.3,
        pointerActive: s % 2 === 1,
        attract: 1.4,
        damping: 0.9,
        speed: 1.0,
      };
      stepParticles(ref, input);
      scalar.zb_step(input.dt, input.px, input.py, input.pointerActive ? 1 : 0, input.attract, input.damping, input.speed, s);
      simd.zb_step(input.dt, input.px, input.py, input.pointerActive ? 1 : 0, input.attract, input.damping, input.speed, s);
      if (count > 0) {
        const r = particleOutput(ref);
        const a = outOf(scalar);
        const b = outOf(simd);
        stepWorst = Math.max(stepWorst, maxDiff(r, a), maxDiff(r, b), maxDiff(a, b));
        if (count % 4 !== 0 || count < 8) {
          // Vector tail: compare the last (count % 4) particles explicitly.
          const tail = count % 4;
          if (tail > 0) {
            const start = count - tail;
            const tailDiff = Math.max(
              maxDiff(r.subarray(start, count), a.subarray(start, count)),
              maxDiff(r.subarray(count + start, count + count), a.subarray(count + start, count + count)),
              maxDiff(r.subarray(2 * count + start, 3 * count), a.subarray(2 * count + start, 3 * count)),
            );
            worstRefScalar = Math.max(worstRefScalar, tailDiff);
          }
        }
      }
    }
    worstRefScalar = Math.max(worstRefScalar, stepWorst);
    worstRefSimd = Math.max(worstRefSimd, stepWorst);
    worstScalarSimd = Math.max(worstScalarSimd, stepWorst);
  }
  check("scalar matches the TS reference (<=1e-6)", worstRefScalar <= 1e-6, worstRefScalar.toExponential(2));
  check("simd128 matches the TS reference (<=1e-6)", worstRefSimd <= 1e-6, worstRefSimd.toExponential(2));
  check("scalar and simd128 agree (<=1e-6)", worstScalarSimd <= 1e-6, worstScalarSimd.toExponential(2));

  // Determinism: same seed + same steps twice = identical bytes.
  const run = (k: Kernel) => {
    k.zb_init(777, 42);
    for (let i = 0; i < 8; i++) k.zb_step(1 / 60, 0.7, 0.25, 1, -1.1, 0.8, 1.2, i);
    return outOf(k);
  };
  check("same inputs produce identical output (scalar)", maxDiff(run(scalar), run(scalar)) === 0);
  check("same inputs produce identical output (simd)", maxDiff(run(simd), run(simd)) === 0);

  // Clamp limits: absurd dt/speed must not produce NaN/Infinity.
  scalar.zb_init(64, 9);
  scalar.zb_step(999, 2, -3, 1, 50, -5, 99, 1);
  const clamped = outOf(scalar);
  check("clamping keeps every output finite", Array.from(clamped).every((v) => Number.isFinite(v)));
  check("positions stay normalized after wrap", clamped.slice(0, 64).every((v) => v >= 0 && v < 1) && clamped.slice(64, 128).every((v) => v >= 0 && v < 1));

  check("dispose clears the output length", scalar.zb_dispose() === 0 && scalar.zb_output_len() === 0);
  check("resize accepts a sane aspect", scalar.zb_resize(16 / 9) === 1 && scalar.zb_resize(Number.NaN) === 1);
}

console.log(failed ? `\nT46: ${failed} check(s) FAILED` : "\nT46: all checks passed");
process.exit(failed ? 1 : 0);
