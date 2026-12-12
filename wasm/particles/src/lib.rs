//! Deterministic particle updater for the zcode-beautify wallpaper effect.
//!
//! ABI (all indices are particle indices, all lengths in ELEMENTS):
//!   zb_capacity() -> u32                         max particle count (20000)
//!   zb_init(count, seed) -> u32                  particles actually initialized
//!   zb_resize(aspect) -> u32                     stores the frame aspect (1 = unused)
//!   zb_step(dt, px, py, active, attract, damping, speed, time) -> u32
//!   zb_output_ptr() -> u32                       base pointer, LAYOUT below
//!   zb_output_len() -> u32                       floats currently valid (3 * count)
//!   zb_dispose() -> u32                          clears the particle count
//!
//! OUTPUT LAYOUT (three contiguous SoA blocks, f32):
//!   [ x0..xN-1 | y0..yN-1 | intensity0..intensityN-1 ]
//! The buffer is owned by the WASM instance and is valid until the next
//! zb_init/zb_step/zb_dispose. Callers must COPY it into a JS-owned
//! ArrayBuffer before transferring anything to another thread.
//!
//! Positions are normalized to [0, 1] (y grows downward, matching pointer
//! coordinates); the renderer flips y for GL. The integrator is fixed in
//! media-independent seconds: callers clamp dt (<= 50 ms) and drive it with a
//! fixed 1/60 s step. Edge crossings wrap to the opposite side (deterministic
//! "respawn"); there is no allocation, no time source and no randomness after
//! init, so identical inputs produce identical output.

#![allow(clippy::missing_safety_doc)]

const MAX_PARTICLES: usize = 20_000;

static mut X: [f32; MAX_PARTICLES] = [0.0; MAX_PARTICLES];
static mut Y: [f32; MAX_PARTICLES] = [0.0; MAX_PARTICLES];
static mut VX: [f32; MAX_PARTICLES] = [0.0; MAX_PARTICLES];
static mut VY: [f32; MAX_PARTICLES] = [0.0; MAX_PARTICLES];
// ONE allocation: the ABI promises [X | Y | I] contiguously.
static mut OUT: [f32; MAX_PARTICLES * 3] = [0.0; MAX_PARTICLES * 3];
static mut COUNT: usize = 0;
static mut ASPECT: f32 = 1.0;

#[inline]
fn xorshift(mut s: u32) -> u32 {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    s
}

#[inline]
fn unit(s: u32) -> f32 {
    (s as f32) / (u32::MAX as f32)
}

#[inline]
fn clamp01(v: f32) -> f32 {
    if v < 0.0 {
        0.0
    } else if v > 1.0 {
        1.0
    } else {
        v
    }
}

#[no_mangle]
pub extern "C" fn zb_capacity() -> u32 {
    MAX_PARTICLES as u32
}

#[no_mangle]
pub extern "C" fn zb_init(count: u32, seed: u32) -> u32 {
    let n = core::cmp::min(count as usize, MAX_PARTICLES);
    let mut s = seed | 1;
    unsafe {
        for i in 0..n {
            s = xorshift(s);
            X[i] = 0.04 + unit(s) * 0.92;
            s = xorshift(s);
            Y[i] = 0.04 + unit(s) * 0.92;
            s = xorshift(s);
            VX[i] = (unit(s) - 0.5) * 0.05;
            s = xorshift(s);
            VY[i] = (unit(s) - 0.5) * 0.05;
            let mag = (VX[i] * VX[i] + VY[i] * VY[i]).sqrt();
            OUT[i] = X[i];
            OUT[n + i] = Y[i];
            OUT[n * 2 + i] = clamp01(0.25 + mag * 2.5);
        }
        COUNT = n;
    }
    n as u32
}

#[no_mangle]
pub extern "C" fn zb_resize(aspect: f32) -> u32 {
    unsafe {
        ASPECT = if aspect.is_finite() && aspect > 0.0 {
            aspect
        } else {
            1.0
        };
    }
    1
}

#[no_mangle]
pub extern "C" fn zb_step(
    dt: f32,
    px: f32,
    py: f32,
    pointer_active: u32,
    attract: f32,
    damping: f32,
    speed: f32,
    _time: f32,
) -> u32 {
    unsafe {
        let n = COUNT;
        if n == 0 {
            return 0;
        }
        let dt = if dt.is_finite() { dt.clamp(0.0, 0.05) } else { 0.0 };
        let damp = (1.0 - damping * dt).clamp(0.0, 1.0);
        let sp = if speed.is_finite() { speed.clamp(0.1, 3.0) } else { 1.0 };
        let _ = ASPECT; // reserved: particle force stays isotropic in normalized space
        let a = if pointer_active != 0 && attract.is_finite() { attract } else { 0.0 };
        step_impl(n, dt, px, py, a, damp, sp);
        n as u32
    }
}

#[inline]
fn integrate(
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    dt: f32,
    px: f32,
    py: f32,
    attract: f32,
    damp: f32,
    sp: f32,
) -> (f32, f32, f32, f32, f32) {
    // Pointer attraction/repulsion (normalized space).
    let dx = px - x;
    let dy = py - y;
    let d2 = dx * dx + dy * dy + 0.0004;
    let f = attract * dt / (d2 * 10.0 + 0.02);
    let mut nvx = vx + dx * f;
    let mut nvy = vy + dy * f;
    // Deterministic swirl keeps the field alive without a time-based random.
    let sw = 0.35 * dt;
    let tx = -nvy;
    let ty = nvx;
    nvx += tx * sw;
    nvy += ty * sw;
    nvx *= damp;
    nvy *= damp;
    let step = dt * sp;
    let mut nx = x + nvx * step;
    let mut ny = y + nvy * step;
    // Wrap at the edges (edge = respawn on the opposite side).
    nx -= nx.floor();
    ny -= ny.floor();
    let speed2 = (nvx * nvx + nvy * nvy).sqrt();
    let intensity = clamp01(0.25 + speed2 * 2.5);
    (nx, ny, nvx, nvy, intensity)
}

#[cfg(not(all(target_arch = "wasm32", feature = "simd")))]
unsafe fn step_impl(n: usize, dt: f32, px: f32, py: f32, attract: f32, damp: f32, sp: f32) {
    for i in 0..n {
        let (nx, ny, nvx, nvy, ii) =
            integrate(X[i], Y[i], VX[i], VY[i], dt, px, py, attract, damp, sp);
        X[i] = nx;
        Y[i] = ny;
        VX[i] = nvx;
        VY[i] = nvy;
        OUT[i] = nx;
        OUT[n + i] = ny;
        OUT[n * 2 + i] = ii;
    }
}

#[cfg(all(target_arch = "wasm32", feature = "simd"))]
unsafe fn step_impl(n: usize, dt: f32, px: f32, py: f32, attract: f32, damp: f32, sp: f32) {
    use core::arch::wasm32::*;
    let dtv = f32x4_splat(dt);
    let pxv = f32x4_splat(px);
    let pyv = f32x4_splat(py);
    let av = f32x4_splat(attract);
    let dampv = f32x4_splat(damp);
    let spv = f32x4_splat(sp);
    let eps = f32x4_splat(0.0004);
    let ten = f32x4_splat(10.0);
    let off = f32x4_splat(0.02);
    let swv = f32x4_splat(0.35 * dt);
    let zero = f32x4_splat(0.0);
    let one = f32x4_splat(1.0);
    let mut i = 0usize;
    while i + 4 <= n {
        let x = v128_load(X.as_ptr().add(i) as *const v128);
        let y = v128_load(Y.as_ptr().add(i) as *const v128);
        let vx = v128_load(VX.as_ptr().add(i) as *const v128);
        let vy = v128_load(VY.as_ptr().add(i) as *const v128);
        let dx = f32x4_sub(pxv, x);
        let dy = f32x4_sub(pyv, y);
        let d2 = f32x4_add(f32x4_add(f32x4_mul(dx, dx), f32x4_mul(dy, dy)), eps);
        let denom = f32x4_add(f32x4_mul(d2, ten), off);
        let f = f32x4_div(f32x4_mul(av, dtv), denom);
        let mut nvx = f32x4_add(vx, f32x4_mul(dx, f));
        let mut nvy = f32x4_add(vy, f32x4_mul(dy, f));
        let tx = f32x4_neg(nvy);
        let ty = nvx;
        nvx = f32x4_add(nvx, f32x4_mul(tx, swv));
        nvy = f32x4_add(nvy, f32x4_mul(ty, swv));
        nvx = f32x4_mul(nvx, dampv);
        nvy = f32x4_mul(nvy, dampv);
        let step = f32x4_mul(dtv, spv);
        let mut nx = f32x4_add(x, f32x4_mul(nvx, step));
        let mut ny = f32x4_add(y, f32x4_mul(nvy, step));
        nx = f32x4_sub(nx, f32x4_floor(nx));
        ny = f32x4_sub(ny, f32x4_floor(ny));
        v128_store(X.as_mut_ptr().add(i) as *mut v128, nx);
        v128_store(Y.as_mut_ptr().add(i) as *mut v128, ny);
        v128_store(VX.as_mut_ptr().add(i) as *mut v128, nvx);
        v128_store(VY.as_mut_ptr().add(i) as *mut v128, nvy);
        v128_store(OUT.as_mut_ptr().add(i) as *mut v128, nx);
        v128_store(OUT.as_mut_ptr().add(n + i) as *mut v128, ny);
        let sq = f32x4_add(f32x4_mul(nvx, nvx), f32x4_mul(nvy, nvy));
        let mag = f32x4_sqrt(sq);
        let inten = f32x4_min(
            f32x4_max(f32x4_add(f32x4_splat(0.25), f32x4_mul(mag, f32x4_splat(2.5))), zero),
            one,
        );
        v128_store(OUT.as_mut_ptr().add(n * 2 + i) as *mut v128, inten);
        i += 4;
    }
    // Vector tail: the remaining 0..3 particles use the same scalar math.
    while i < n {
        let (nx, ny, nvx, nvy, ii) =
            integrate(X[i], Y[i], VX[i], VY[i], dt, px, py, attract, damp, sp);
        X[i] = nx;
        Y[i] = ny;
        VX[i] = nvx;
        VY[i] = nvy;
        OUT[i] = nx;
        OUT[n + i] = ny;
        OUT[n * 2 + i] = ii;
        i += 1;
    }
}

#[no_mangle]
pub extern "C" fn zb_output_ptr() -> u32 {
    unsafe { OUT.as_ptr() as u32 }
}

#[no_mangle]
pub extern "C" fn zb_output_len() -> u32 {
    unsafe { (COUNT * 3) as u32 }
}

#[no_mangle]
pub extern "C" fn zb_dispose() -> u32 {
    unsafe {
        COUNT = 0;
    }
    0
}
