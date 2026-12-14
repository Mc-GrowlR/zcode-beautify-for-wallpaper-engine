/**
 * Source of the particle Web Worker, kept as a self-contained string so the
 * injected engine can start it from a Blob URL (no cross-origin worker script,
 * no extra network dependency). The worker:
 *   - tries SIMD wasm → scalar wasm → (auto only) JS, or a forced backend;
 *   - owns the kernel state and a two-buffer pool;
 *   - copies the WASM SoA output into a JS ArrayBuffer and TRANSFERS it (the
 *     WASM linear memory itself is never transferred);
 *   - echoes {session, seq} so the main thread can drop stale results;
 *   - never touches video frames, pixels, chat text or DOM.
 */

export const PARTICLE_WORKER_SOURCE = `(function(){
  'use strict';
  var MAX_PARTICLES = 20000;
  var backend = 'none';
  var wasm = null;
  var wasmMemory = null;
  var wasmOutPtr = 0;
  var count = 0;
  var outLen = 0;
  var pool = [];
  var jsState = null;

  function f32(v){ return Math.fround(v); }
  function xorshift(s){ s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return s >>> 0; }
  function unit(s){ return s / 4294967295; }

  function jsInit(n, seed){
    var st = { x: new Float32Array(n), y: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n) };
    var s = (seed | 1) >>> 0;
    for (var i = 0; i < n; i++) {
      s = xorshift(s); st.x[i] = 0.04 + unit(s) * 0.92;
      s = xorshift(s); st.y[i] = 0.04 + unit(s) * 0.92;
      s = xorshift(s); st.vx[i] = (unit(s) - 0.5) * 0.05;
      s = xorshift(s); st.vy[i] = (unit(s) - 0.5) * 0.05;
    }
    return st;
  }

  // Same equations as the Rust kernel. Plain JS arithmetic (Float32Array
  // stores round each assignment) keeps the JavaScript comparison honest —
  // forcing Math.fround on every op would make this baseline artificially slow.
  function jsStep(st, n, dt, px, py, active, attract, damping, speed){
    dt = Math.max(0, Math.min(0.05, isFinite(dt) ? dt : 0));
    var damp = Math.max(0, Math.min(1, 1 - damping * dt));
    var sp = Math.max(0.1, Math.min(3, isFinite(speed) ? speed : 1));
    var a = active ? attract : 0;
    var sw = 0.35 * dt;
    for (var i = 0; i < n; i++) {
      var x = st.x[i], y = st.y[i], vx = st.vx[i], vy = st.vy[i];
      var dx = px - x, dy = py - y;
      var d2 = dx * dx + dy * dy + 0.0004;
      var f = (a * dt) / (d2 * 10 + 0.02);
      var nvx = vx + dx * f, nvy = vy + dy * f;
      var tx = -nvy, ty = nvx;
      nvx += tx * sw; nvy += ty * sw;
      nvx *= damp; nvy *= damp;
      var nx = x + nvx * (dt * sp), ny = y + nvy * (dt * sp);
      nx -= Math.floor(nx); ny -= Math.floor(ny);
      st.x[i] = nx; st.y[i] = ny; st.vx[i] = nvx; st.vy[i] = nvy;
    }
  }

  function jsPack(st, n, out){
    for (var i = 0; i < n; i++) {
      out[i] = st.x[i];
      out[n + i] = st.y[i];
      var vx = st.vx[i], vy = st.vy[i];
      var mag = Math.sqrt(vx * vx + vy * vy);
      var inten = 0.25 + mag * 2.5;
      out[n * 2 + i] = inten < 0 ? 0 : (inten > 1 ? 1 : inten);
    }
  }

  function newBuffer(){
    return new Float32Array(outLen);
  }
  function fillPool(){
    pool = [newBuffer(), newBuffer()];
  }

  function validate(exp){
    var names = ['zb_init', 'zb_step', 'zb_output_ptr', 'zb_output_len', 'zb_dispose', 'zb_capacity'];
    for (var i = 0; i < names.length; i++) if (typeof exp[names[i]] !== 'function') throw new Error('missing export ' + names[i]);
    return exp;
  }

  async function loadWasm(url){
    if (url.startsWith('data:application/wasm;base64,')) {
      var bytes = Uint8Array.from(atob(url.split(',')[1]), function(character){ return character.charCodeAt(0); });
      var local = await WebAssembly.instantiate(bytes, {});
      return validate(local.instance.exports);
    }
    var res = await fetch(url, { credentials: 'omit', cache: 'no-store' });
    if (!res.ok) throw new Error('wasm HTTP ' + res.status);
    var inst;
    try {
      inst = await WebAssembly.instantiateStreaming(res.clone(), {});
    } catch (e) {
      inst = await WebAssembly.instantiate(await res.arrayBuffer(), {});
    }
    return validate(inst.instance.exports);
  }

  async function init(msg){
    count = Math.max(0, Math.min(MAX_PARTICLES, Math.floor(msg.count || 0)));
    var order = [];
    if (msg.backend === 'js') order = ['js'];
    else if (msg.backend === 'wasm-scalar') order = ['scalar'];
    else if (msg.backend === 'wasm-simd') order = ['simd'];
    else if (msg.backend === 'wasm') order = ['simd', 'scalar'];
    else order = ['simd', 'scalar', 'js'];
    // An explicit backend that fails must NOT silently switch (bench needs to
    // see the failure); auto may fall through to the next implementation.
    var fallbackAllowed = msg.backend === 'auto' || !msg.backend || msg.backend === 'wasm';
    for (var i = 0; i < order.length; i++) {
      try {
        var kind = order[i];
        if (kind === 'js') {
          jsState = jsInit(count, msg.seed >>> 0);
          backend = 'js';
          outLen = count * 3;
          fillPool();
          self.postMessage({ type: 'ready', session: msg.session, backend: backend, count: count, initMs: 0 });
          return;
        }
        var url = kind === 'simd' ? msg.simdUrl : msg.scalarUrl;
        if (!url) throw new Error('no ' + kind + ' url');
        var exp = await loadWasm(url);
        var n = exp.zb_init(count, msg.seed >>> 0) | 0;
        if (n !== count) throw new Error('kernel init count mismatch');
        wasm = exp;
        wasmMemory = exp.memory;
        wasmOutPtr = exp.zb_output_ptr() >>> 0;
        outLen = exp.zb_output_len() >>> 0;
        backend = kind === 'simd' ? 'wasm-simd' : 'wasm-scalar';
        fillPool();
        self.postMessage({ type: 'ready', session: msg.session, backend: backend, count: count, initMs: 0 });
        return;
      } catch (e) {
        if (!fallbackAllowed) { self.postMessage({ type: 'init-error', session: msg.session, reason: 'wasm-load-failed', detail: String(e && e.message || e) }); return; }
      }
    }
    self.postMessage({ type: 'init-error', session: msg.session, reason: 'no-backend', detail: 'all backends failed' });
  }

  function step(msg){
    if (!outLen || !count) { self.postMessage({ type: 'step-error', session: msg.session, seq: msg.seq, reason: 'not-ready' }); return; }
    var t0 = (self.performance && performance.now) ? performance.now() : Date.now();
    try {
      if (backend === 'js') {
        jsStep(jsState, count, msg.dt, msg.px, msg.py, msg.pointerActive, msg.attract, msg.damping, msg.speed);
      } else {
        wasm.zb_step(msg.dt, msg.px, msg.py, msg.pointerActive ? 1 : 0, msg.attract, msg.damping, msg.speed, msg.time);
      }
      var buf = pool.pop();
      if (!buf) { self.postMessage({ type: 'step-drop', session: msg.session, seq: msg.seq }); return; }
      if (backend === 'js') {
        jsPack(jsState, count, buf);
      } else {
        // Memory may have grown: rebuild the view every step, copy, never
        // transfer the WASM buffer itself.
        var view = new Float32Array(wasmMemory.buffer, wasmOutPtr, outLen);
        buf.set(view);
      }
      var ms = ((self.performance && performance.now) ? performance.now() : Date.now()) - t0;
      self.postMessage({ type: 'step', session: msg.session, seq: msg.seq, buffer: buf.buffer, count: count, computeMs: ms }, [buf.buffer]);
    } catch (e) {
      self.postMessage({ type: 'step-error', session: msg.session, seq: msg.seq, reason: 'step-failed', detail: String(e && e.message || e) });
    }
  }

  self.onmessage = function(ev){
    var msg = ev.data || {};
    if (msg.type === 'init') { init(msg); return; }
    if (msg.type === 'step') { step(msg); return; }
    if (msg.type === 'recycle') {
      var ab = msg.buffer;
      if (ab && ab.byteLength) pool.push(new Float32Array(ab));
      return;
    }
    if (msg.type === 'dispose') {
      if (wasm && wasm.zb_dispose) { try { wasm.zb_dispose(); } catch (e) {} }
      wasm = null; wasmMemory = null; jsState = null; pool = []; count = 0; outLen = 0;
      try { self.close(); } catch (e) {}
    }
  };
})();`;
