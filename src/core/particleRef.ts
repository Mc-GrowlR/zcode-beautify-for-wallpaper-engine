/**
 * Canonical JavaScript/TypeScript reference for the Rust particle kernel.
 *
 * The production renderer does NOT use this module: it is the parity oracle for
 * tests and the main-thread baseline in the benchmark (group D). Every
 * arithmetic step is rounded with Math.fround so the f32 sequence matches the
 * WASM build; with identical inputs the outputs agree within 1e-6 (the only
 * allowed drift is a different sqrt/lowering order in SIMD, which is measured).
 */

const f32 = Math.fround;

export interface ParticleState {
  count: number;
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
}

function xorshift(s: number): number {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return s >>> 0;
}

function unit(s: number): number {
  return f32(s / 0xffffffff);
}

export function initParticles(count: number, seed: number): ParticleState {
  const n = Math.max(0, Math.min(20_000, Math.floor(count)));
  const st: ParticleState = {
    count: n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    vx: new Float32Array(n),
    vy: new Float32Array(n),
  };
  let s = (seed | 1) >>> 0;
  for (let i = 0; i < n; i++) {
    s = xorshift(s);
    st.x[i] = f32(0.04 + unit(s) * 0.92);
    s = xorshift(s);
    st.y[i] = f32(0.04 + unit(s) * 0.92);
    s = xorshift(s);
    st.vx[i] = f32((unit(s) - 0.5) * 0.05);
    s = xorshift(s);
    st.vy[i] = f32((unit(s) - 0.5) * 0.05);
  }
  return st;
}

export interface ParticleStepInput {
  dt: number;
  px: number;
  py: number;
  pointerActive: boolean;
  attract: number;
  damping: number;
  speed: number;
}

export function stepParticles(st: ParticleState, input: ParticleStepInput): void {
  const dt = f32(Math.max(0, Math.min(0.05, Number.isFinite(input.dt) ? input.dt : 0)));
  const damp = f32(Math.max(0, Math.min(1, f32(1) - f32(input.damping * dt))));
  const sp = f32(Math.max(0.1, Math.min(3, Number.isFinite(input.speed) ? input.speed : 1)));
  const attract = input.pointerActive && Number.isFinite(input.attract) ? input.attract : 0;
  const px = f32(input.px);
  const py = f32(input.py);
  for (let i = 0; i < st.count; i++) {
    const x = st.x[i];
    const y = st.y[i];
    const vx = st.vx[i];
    const vy = st.vy[i];
    const dx = f32(px - x);
    const dy = f32(py - y);
    const d2 = f32(f32(f32(dx * dx) + f32(dy * dy)) + 0.0004);
    const denom = f32(f32(d2 * 10) + 0.02);
    const f = f32(f32(attract * dt) / denom);
    let nvx = f32(vx + f32(dx * f));
    let nvy = f32(vy + f32(dy * f));
    const sw = f32(0.35 * dt);
    const tx = f32(-nvy);
    const ty = nvx;
    nvx = f32(nvx + f32(tx * sw));
    nvy = f32(nvy + f32(ty * sw));
    nvx = f32(nvx * damp);
    nvy = f32(nvy * damp);
    const step = f32(dt * sp);
    let nx = f32(x + f32(nvx * step));
    let ny = f32(y + f32(nvy * step));
    nx = f32(nx - Math.floor(nx));
    ny = f32(ny - Math.floor(ny));
    st.x[i] = nx;
    st.y[i] = ny;
    st.vx[i] = nvx;
    st.vy[i] = nvy;
  }
}

/** Packed SoA output matching the WASM buffer: [X..., Y..., intensity...]. */
export function particleOutput(st: ParticleState): Float32Array {
  const out = new Float32Array(st.count * 3);
  for (let i = 0; i < st.count; i++) {
    out[i] = st.x[i];
    out[st.count + i] = st.y[i];
    const vx = st.vx[i];
    const vy = st.vy[i];
    const mag = f32(Math.sqrt(f32(f32(vx * vx) + f32(vy * vy))));
    out[st.count * 2 + i] = f32(Math.max(0, Math.min(1, f32(0.25 + f32(mag * 2.5)))));
  }
  return out;
}
