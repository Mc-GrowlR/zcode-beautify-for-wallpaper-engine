/**
 * Self-contained WebGL2 wallpaper renderer, emitted as an injectable script.
 *
 * The engine NEVER owns a video: it binds the live wallpaper <video> produced
 * by the bootstrap (one decoder, one playback clock, one volume) and only
 * paints its frames into a canvas that sits inside the wallpaper layer, above
 * the native video and below the dim ::after mask. Until the first successful
 * draw the canvas stays display:none and the native layer keeps its CSS
 * blur/scale; only then does the layer switch to the canvas (class
 * `<marker>-gl-on`) with the CSS filter/transform neutralised.
 *
 * Pipeline (per §3 of the task):
 *   pass 0  cover-crop + downsample video -> texture A (or straight to the
 *           canvas in the test-only direct mode)
 *   pass 1  horizontal Gaussian A -> B
 *   pass 2  vertical Gaussian B -> canvas
 *
 * Scheduling: exactly one requestVideoFrameCallback at a time; the fps cap
 * gates DRAWS only (it never claims to reduce decoding). A 1s watchdog
 * releases the window back to native if no output appears for 2s while the
 * media clock is advancing, and also notices devicePixelRatio changes.
 */

import { WALLPAPER_RENDER_VER } from "./wallpaperRender.js";
import { PARTICLE_WORKER_SOURCE } from "./particleWorker.js";

export const WALLPAPER_GL_CANVAS_ID = "zcode-beautify-gl";
export const WALLPAPER_GL_STYLE_ID = "zcode-beautify-gl-style";

/**
 * Returns the engine IIFE. It installs `window.__zcodeBeautify.wallpaperRender`
 * once per RENDER_VER and leaves an existing same-version controller alone
 * (a serve restart re-evaluates the bootstrap on every push).
 */
export function buildWallpaperRenderEngine(marker = "zcode-beautify"): string {
  return `(function(){
  var MARKER = ${JSON.stringify(marker)};
  var VER = ${JSON.stringify(WALLPAPER_RENDER_VER)};
  var WORKER_SRC = ${JSON.stringify(PARTICLE_WORKER_SOURCE)};
  var S = window.__zcodeBeautify;
  if (!S) return;
  if (S.wallpaperRender && S.wallpaperRender.version === VER) return;
  if (S.wallpaperRender) { try { S.wallpaperRender.destroy(); } catch (e) {} }
  var STYLE_ID = MARKER + '-gl-style';
  var CANVAS_ID = MARKER + '-gl';
  var CLASS_ON = MARKER + '-gl-on';
  var BUDGET_BYTES = 64 * 1024 * 1024;
  var FAIL_CODES = { 'no-rvfc': 1, 'no-webgl2': 1, 'shader-failed': 1, 'fbo-incomplete': 1, 'over-budget': 1, 'context-lost': 1, 'upload-failed': 1, 'draw-failed': 1, 'frame-timeout': 1, 'texture-limit': 1, 'viewport-limit': 1 };

  var st = {
    version: VER,
    requestedEngine: 'native',
    allow: false,
    blockCode: '',
    reason: '',
    failure: null,
    manualNative: false,
    needsReload: false,
    scale: 0.75,
    actualScale: 0,
    maxFps: 0,
    blurPx: 0,
    fit: 'cover',
    workW: 0,
    workH: 0,
    srcW: 0,
    srcH: 0,
    dpr: 1,
    texBytes: 0,
    cssW: 0,
    cssH: 0,
    layoutDirty: true,
    layout: null,
    gpuMaxTex: 0,
    gpuMaxVp: 0,
    canvasW: 0,
    canvasH: 0,
    gaussKey: '',
    gaussWeights: null,
    gaussStep: 1,
    fboOk: false,
    active: false,
    starting: false,
    suspended: false,
    frames: 0,
    skipped: 0,
    uploads: 0,
    lastUploadKey: "",
    framePeriod: 1 / 60,
    lastMediaTime: -1,
    lastPresented: -1,
    lastRvfcAt: 0,
    pumpMode: false,
    switchHold: false,
    effectsFallback: false,
    drawFps: 0,
    fpsAt: 0,
    fpsFrames: 0,
    lastFrameIndex: -1,
    periodLearned: false,
    fpsSampleAt: 0,
    fpsSampleFrames: 0,
    fpsSampleCb: 0,
    lastGoodDraw: 0,
    lastClock: -1,
    nextDeadline: 0,
    gen: 0
  };
  var cv = null, gl = null, video = null, wpRef = null;
  var progCover = null, progBlur = null, vao = null, vbo = null;
  var texSrc = null, texA = null, texB = null, fbo = null;
  var uniforms = {};
  var ro = null, rvfc = 0, rafId = 0, pumpId = 0, syncTimer = 0, loadListener = null;
  var tornDown = false;

  var now = function(){ return (window.performance && performance.now) ? performance.now() : Date.now(); };
  var stateApi = function(){
    return {
      version: VER,
      active: !!st.active,
      mode: st.active ? 'webgl2' : 'native',
      requestedEngine: st.requestedEngine,
      allow: !!st.allow,
      reason: st.reason || '',
      failure: st.failure ? st.failure.code : '',
      manualNative: !!st.manualNative,
      needsReload: !!st.needsReload,
      scale: st.actualScale || 0,
      requestedScale: st.scale,
      maxFps: st.maxFps,
      blurPx: st.blurPx,
      width: st.workW,
      height: st.workH,
      srcWidth: st.srcW,
      srcHeight: st.srcH,
      dpr: st.dpr,
      texBytes: st.texBytes,
      frames: st.frames,
      skipped: st.skipped,
      uploads: st.uploads,
      pumpMode: !!st.pumpMode,
      switchHold: !!st.switchHold,
      effectsFallback: !!st.effectsFallback,
      drawFps: st.drawFps,
      generation: st.gen,
      framePeriod: Math.round(st.framePeriod * 100000) / 100000,
      particles: {
        requested: (fx.cfg && fx.cfg.backend) || '',
        actual: fx.actual,
        status: fx.status,
        reason: fx.reason,
        count: fx.count,
        renderCount: fx.renderCount,
        computeMs: fx.computeMs,
        rttMs: fx.rttMs,
        totalComputeMs: Math.round(fx.totalComputeMs * 100) / 100,
        totalRttMs: fx.totalRttMs,
        initMs: fx.initMs,
        steps: fx.steps,
        frames: fx.frame,
        drops: fx.drops,
        debug: !!(fx.cfg && fx.cfg.debug)
      }
    };
  };
  var report = function(){ return stateApi(); };
  var liveVideo = function(){
    var v = document.getElementById(MARKER + '-video');
    return v && !v.dataset.zbRetired ? v : null;
  };
  var layerEl = function(){ return document.getElementById(MARKER + '-wallpaper'); };
  var isVisible = function(){ return !document.hidden; };
  var isUpdateWindow = function(){
    try { return String(location.href || '').indexOf('windowKind=update-status') >= 0; } catch (e) { return false; }
  };

  function ensureStyle(){
    var el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(el);
    }
    // The canvas paints the same picture as the native video and sits ON TOP
    // of it (hiding a playing <video> can stall its frame sink). The layer's
    // own CSS filter/transform must be neutralised only while the canvas is
    // live; before that the browser keeps the native blurred picture.
    el.textContent = '#' + CANVAS_ID + '{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none;}' +
      '#' + MARKER + '-wallpaper.' + CLASS_ON + '{filter:none !important;transform:none !important;}';
  }

  function ensureCanvas(){
    var wp = layerEl();
    if (!wp) return null;
    wpRef = wp;
    var c = document.getElementById(CANVAS_ID);
    if (!c) {
      c = document.createElement('canvas');
      c.id = CANVAS_ID;
      c.setAttribute('aria-hidden', 'true');
    }
    // Above every <video> but BELOW the particle canvas (if present); the
    // layer's positioned ::after dim mask still paints above both.
    var fxCanvas = document.getElementById(MARKER + '-fx');
    if (fxCanvas && fxCanvas.parentNode === wp) {
      if (c.nextElementSibling !== fxCanvas) wp.insertBefore(c, fxCanvas);
    } else if (wp.lastElementChild !== c) {
      wp.appendChild(c);
    }
    return c;
  }

  function compile(glc, type, src){
    var sh = glc.createShader(type);
    glc.shaderSource(sh, src);
    glc.compileShader(sh);
    if (!glc.getShaderParameter(sh, glc.COMPILE_STATUS)) {
      var log = '';
      try { log = glc.getShaderInfoLog(sh) || ''; } catch (e) {}
      glc.deleteShader(sh);
      throw new Error('shader: ' + log.slice(0, 200));
    }
    return sh;
  }
  function link(glc, vsSrc, fsSrc){
    var vs = compile(glc, glc.VERTEX_SHADER, vsSrc);
    var fs = compile(glc, glc.FRAGMENT_SHADER, fsSrc);
    var p = glc.createProgram();
    glc.attachShader(p, vs);
    glc.attachShader(p, fs);
    glc.linkProgram(p);
    glc.deleteShader(vs);
    glc.deleteShader(fs);
    if (!glc.getProgramParameter(p, glc.LINK_STATUS)) {
      var log = '';
      try { log = glc.getProgramInfoLog(p) || ''; } catch (e) {}
      glc.deleteProgram(p);
      throw new Error('program: ' + log.slice(0, 200));
    }
    return p;
  }

  var VS = '#version 300 es\\n' +
    'layout(location=0) in vec2 aPos; out vec2 vUv;' +
    'void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';
  var FS_COVER = '#version 300 es\\n' +
    'precision highp float; in vec2 vUv; out vec4 outColor;' +
    'uniform sampler2D uTex; uniform vec2 uRange;' +
    'void main(){ vec2 uv = 0.5 + (vUv - 0.5) * uRange; outColor = texture(uTex, uv); }';
  var FS_BLUR = '#version 300 es\\n' +
    'precision highp float; in vec2 vUv; out vec4 outColor;' +
    'uniform sampler2D uTex; uniform vec2 uStep; uniform float uW[9];' +
    'void main(){ vec4 sum = texture(uTex, vUv) * uW[0];' +
    'for (int i = 1; i < 9; i++) { vec2 d = uStep * float(i);' +
    'sum += (texture(uTex, vUv + d) + texture(uTex, vUv - d)) * uW[i]; }' +
    'outColor = sum; }';

  function initGL(){
    if (gl) return true;
    cv = ensureCanvas();
    if (!cv) { st.reason = 'no-video'; return false; }
    var ctx = null;
    try {
      ctx = cv.getContext('webgl2', {
        alpha: true, depth: false, stencil: false, antialias: false,
        preserveDrawingBuffer: false, desynchronized: true, powerPreference: 'high-performance'
      });
    } catch (e) { ctx = null; }
    if (!ctx) { fail('no-webgl2'); return false; }
    gl = ctx;
    try {
      progCover = link(gl, VS, FS_COVER);
      progBlur = link(gl, VS, FS_BLUR);
      vbo = gl.createBuffer();
      vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      uniforms.coverTex = gl.getUniformLocation(progCover, 'uTex');
      uniforms.coverRange = gl.getUniformLocation(progCover, 'uRange');
      uniforms.blurTex = gl.getUniformLocation(progBlur, 'uTex');
      uniforms.blurStep = gl.getUniformLocation(progBlur, 'uStep');
      uniforms.blurW = gl.getUniformLocation(progBlur, 'uW[0]');
      fbo = gl.createFramebuffer();
      // GPU limits are queried ONCE; layout math never calls getParameter.
      st.gpuMaxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
      var vpDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) || [st.gpuMaxTex, st.gpuMaxTex];
      st.gpuMaxVp = Math.min(vpDims[0] || st.gpuMaxTex, vpDims[1] || st.gpuMaxTex);
      measureLayer();
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      // Video pixels are top-left origin; GL texture v=0 is the bottom row.
      // Without the flip the canvas renders the whole wallpaper upside down.
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      // The canvas is hidden until the first successful frame; hiding it does
      // not stop the drawing buffer from being rendered into.
      ensureStyle();
      return true;
    } catch (e) {
      fail('shader-failed');
      return false;
    }
  }

  function makeTex(w, h){
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return t;
  }

  // The layer rect is measured on ResizeObserver / init only — never per frame.
  function measureLayer(){
    var wp = layerEl();
    if (!wp) return;
    var rect = wp.getBoundingClientRect();
    var w = Math.round(rect.width), h = Math.round(rect.height);
    if (w !== st.cssW || h !== st.cssH) {
      st.cssW = w;
      st.cssH = h;
      st.layoutDirty = true;
    }
  }

  function computeLayout(){
    var cssW = st.cssW, cssH = st.cssH;
    if (!(cssW > 0 && cssH > 0)) return null; // zero-size: defer until a resize lands
    var dpr = Math.max(1, window.devicePixelRatio || 1);
    var vw = video ? (video.videoWidth || 0) : 0;
    var vh = video ? (video.videoHeight || 0) : 0;
    if (!(vw > 0 && vh > 0)) return null;
    if (!st.gpuMaxTex || !st.gpuMaxVp) return null; // initGL fills these once
    var maxTex = st.gpuMaxTex, maxVp = st.gpuMaxVp;
    var wanted = [st.scale, 0.75, 0.5];
    var tried = {};
    for (var i = 0; i < wanted.length; i++) {
      var s = wanted[i];
      if (tried[s]) continue;
      tried[s] = 1;
      if (s > st.scale + 1e-6) continue; // never exceed the requested precision
      var w = Math.max(1, Math.round(cssW * dpr * s));
      var h = Math.max(1, Math.round(cssH * dpr * s));
      if (Math.max(vw, vh, w, h) > maxTex) continue;
      if (w > maxVp || h > maxVp) continue;
      if (w * h * 4 * 2 + vw * vh * 4 > BUDGET_BYTES) continue;
      return { scale: s, workW: w, workH: h, srcW: vw, srcH: vh, dpr: dpr };
    }
    return { error: (Math.max(vw, vh) > maxTex ? 'texture-limit' : 'over-budget') };
  }

  // Allocate/reallocate only when the layout really changed; canvas buffer
  // size, FBO completeness and Gaussian weights are settled here once.
  function allocFor(L){
    var sizeChanged = !st.layout || st.workW !== L.workW || st.workH !== L.workH || st.srcW !== L.srcW || st.srcH !== L.srcH || st.dpr !== L.dpr;
    st.layout = L;
    st.layoutDirty = false;
    if (!texSrc || st.srcW !== L.srcW || st.srcH !== L.srcH) {
      if (texSrc) gl.deleteTexture(texSrc);
      texSrc = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texSrc);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, L.srcW, L.srcH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      st.lastUploadKey = "";
    }
    var useBlur = st.blurPx > 0 && st.fit === 'cover';
    if (useBlur) {
      if (!texA || !texB || sizeChanged) {
        if (texA) gl.deleteTexture(texA);
        if (texB) gl.deleteTexture(texB);
        texA = makeTex(L.workW, L.workH);
        texB = makeTex(L.workW, L.workH);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texA, 0);
        st.fboOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    } else {
      if (texA) { gl.deleteTexture(texA); texA = null; }
      if (texB) { gl.deleteTexture(texB); texB = null; }
      st.fboOk = true;
    }
    if (st.canvasW !== L.workW || st.canvasH !== L.workH) {
      cv.width = L.workW;
      cv.height = L.workH;
      st.canvasW = L.workW;
      st.canvasH = L.workH;
    }
    if (fx.canvas) fxResizeCanvas();
    var gk = st.blurPx + '|' + L.dpr + '|' + L.scale + '|' + st.fit;
    if (gk !== st.gaussKey) {
      st.gaussKey = gk;
      if (st.blurPx > 0 && st.fit === 'cover') {
        var g = gaussWeights(L.dpr, L.scale);
        st.gaussWeights = g.weights;
        st.gaussStep = g.stepPx;
      } else {
        st.gaussWeights = null;
        st.gaussStep = 1;
      }
    }
    st.actualScale = L.scale;
    st.workW = L.workW;
    st.workH = L.workH;
    st.srcW = L.srcW;
    st.srcH = L.srcH;
    st.dpr = L.dpr;
    st.texBytes = 4 * (L.srcW * L.srcH + (useBlur ? 2 * L.workW * L.workH : 0));
  }

  // Frame identity: currentTime advances CONTINUOUSLY (not once per frame), so
  // the rAF pump and rVFC must agree on a MEDIA-FRAME index. The period is
  // measured from rVFC mediaTime deltas (starts at 1/60); the key is
  // floor(t / period). Both paths then upload at most once per media frame —
  // no duplicate uploads when the decoder runs ahead or rVFC is starved.
  function updatePeriod(meta){
    if (!meta || typeof meta.mediaTime !== 'number') return;
    var mt = meta.mediaTime;
    var pf = typeof meta.presentedFrames === 'number' ? meta.presentedFrames : -1;
    if (st.lastMediaTime >= 0 && mt > st.lastMediaTime) {
      // presentedFrames counts how many frames the compositor advanced, so
      // dTime / dFrames stays exact even when callbacks were skipped (a 60 fps
      // clip with 30 callbacks must not be learned as 30 fps).
      var n = pf >= 0 && st.lastPresented >= 0 && pf > st.lastPresented ? pf - st.lastPresented : 1;
      var d = (mt - st.lastMediaTime) / n;
      // Reject seek catch-up jumps and wild outliers.
      var plausible = d > 0.004 && d < 0.1 && (!st.periodLearned || (d > st.framePeriod * 0.5 && d < st.framePeriod * 2));
      if (plausible) {
        st.framePeriod = st.periodLearned ? st.framePeriod * 0.85 + d * 0.15 : d;
        st.periodLearned = true;
      }
    }
    st.lastMediaTime = mt;
    if (pf >= 0) st.lastPresented = pf;
  }
  function frameIndex(t){
    var v = video;
    if (!v) return -1;
    var time = typeof t === 'number' ? t : Number(v.currentTime || 0);
    return Math.floor(time / st.framePeriod + 1e-4);
  }
  function frameKey(t){
    var i = frameIndex(t);
    return i < 0 ? '' : 'f' + i;
  }
  function upload(force, key){
    if (!video || !texSrc) return false;
    if (!video.videoWidth || !video.videoHeight) return false;
    var k = key || frameKey();
    // A configure-only redraw (blur slider, resize) reuses the last uploaded
    // frame: never upload the same frame twice unless explicitly forced.
    if (!force && st.uploads > 0 && k === st.lastUploadKey) return true;
    try {
      gl.bindTexture(gl.TEXTURE_2D, texSrc);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
      st.lastUploadKey = k;
      st.uploads++;
      return true;
    } catch (e) {
      fail('upload-failed');
      return false;
    }
  }

  function gaussWeights(dpr, scale){
    // CSS filter: blur(r) uses r as the Gaussian standard deviation. The
    // layer is scaled by 1.04 while the existing CSS path runs, so match that
    // zoom here too (the cover range below is divided by the same factor).
    var sigma = Math.max(0.0001, st.blurPx * dpr * scale * 1.04);
    var stepPx = Math.max(1, Math.round((sigma * 2.5) / 4));
    var w = new Float32Array(9);
    var sum = 0;
    for (var i = 0; i < 9; i++) {
      var x = i * stepPx;
      var v = Math.exp(-(x * x) / (2 * sigma * sigma));
      w[i] = v;
      sum += v * (i === 0 ? 1 : 2);
    }
    for (var j = 0; j < 9; j++) w[j] /= sum;
    return { weights: w, stepPx: stepPx };
  }

  function drawQuad(){
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  function drawFrame(allowUpload, forceUpload, uploadKey){
    if (!gl || !video || st.suspended || !isVisible()) return false;
    // Video dimensions change on source switch: invalidate the cached layout.
    var sourceResized = video.videoWidth !== st.srcW || video.videoHeight !== st.srcH;
    if (sourceResized) st.layoutDirty = true;
    var L = st.layout;
    if (st.layoutDirty || !L) {
      L = computeLayout();
      if (!L) return false;
      if (L.error) { fail(L.error); return false; }
      allocFor(L);
    }
    if (!texSrc) return false;
    if (!st.fboOk) { fail('fbo-incomplete'); return false; }
    if ((allowUpload || sourceResized) && !upload(!!forceUpload, uploadKey)) return false;
    try {
      var s = st.srcW / st.srcH;
      var d = st.workW / st.workH;
      var pad = st.blurPx > 0 && st.fit === 'cover' ? 1.04 : 1;
      var rangeW = Math.min(1, d / s) / pad;
      var rangeH = Math.min(1, s / d) / pad;
      // Pass 0: cover crop + downsample.
      if (st.blurPx > 0 && st.fit === 'cover') {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texA, 0);
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      gl.viewport(0, 0, st.workW, st.workH);
      gl.useProgram(progCover);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texSrc);
      gl.uniform1i(uniforms.coverTex, 0);
      gl.uniform2f(uniforms.coverRange, rangeW, rangeH);
      drawQuad();
      if (st.blurPx > 0 && st.fit === 'cover' && st.gaussWeights) {
        // Pass 1: horizontal A -> B.
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texB, 0);
        gl.viewport(0, 0, st.workW, st.workH);
        gl.useProgram(progBlur);
        gl.bindTexture(gl.TEXTURE_2D, texA);
        gl.uniform1i(uniforms.blurTex, 0);
        gl.uniform2f(uniforms.blurStep, st.gaussStep / st.workW, 0);
        gl.uniform1fv(uniforms.blurW, st.gaussWeights);
        drawQuad();
        // Pass 2: vertical B -> canvas.
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, st.workW, st.workH);
        gl.bindTexture(gl.TEXTURE_2D, texB);
        gl.uniform2f(uniforms.blurStep, 0, st.gaussStep / st.workH);
        drawQuad();
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      st.frames++;
      st.lastGoodDraw = now();
      if (!st.active) markActive();
      return true;
    } catch (e) {
      if (!st.failure) fail('draw-failed');
      return false;
    }
  }

  // =========================================================================
  // 互动粒子特效: Worker/WASM manager + one shared canvas
  // =========================================================================
  var PX_VS = '#version 300 es\\n' +
    'layout(location=0) in float aX; layout(location=1) in float aY; layout(location=2) in float aI;' +
    'uniform float uPx; out float vI;' +
    'void main(){ gl_Position = vec4(aX * 2.0 - 1.0, 1.0 - aY * 2.0, 0.0, 1.0);' +
    'gl_PointSize = (2.0 + 3.0 * aI) * uPx; vI = aI; }';
  var PX_FS = '#version 300 es\\n' +
    'precision highp float; in float vI; out vec4 outColor;' +
    'void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d);' +
    'float a = smoothstep(0.5, 0.05, r) * vI * 0.55;' +
    'outColor = vec4(1.0, 0.96, 0.9, a); }';

  var fx = {
    cfg: null,
    key: '',
    wants: false,
    failLock: false,
    status: 'off',
    reason: '',
    actual: '',
    requested: '',
    count: 0,
    renderCount: 0,
    worker: null,
    blobUrl: '',
    session: 0,
    seq: 0,
    pending: false,
    pendingAt: 0,
    pendingSeq: 0,
    ready: false,
    initAt: 0,
    initTimer: 0,
    computeMs: 0,
    rttMs: 0,
    totalComputeMs: 0,
    totalRttMs: 0,
    initMs: 0,
    steps: 0,
    drops: 0,
    dirty: false,
    nextDeadline: 0,
    acc: 0,
    lastTick: 0,
    running: false,
    pointer: { x: 0.5, y: 0.5, active: false },
    pointerBound: false,
    mainJs: null,
    mainOut: null,
    pProg: null,
    pVao: null,
    pVbo: null,
    pUni: {},
    pCapacity: 0,
    maxPoint: 64,
    canvas: null,
    fxGl: null,
    frame: 0
  };

  function fxCanRun(){
    return !!(fx.cfg && fx.wants && st.active && st.allow && !st.suspended && isVisible() && !fx.failLock && gl);
  }

  // A dedicated transparent canvas above the video canvas: a particle update
  // clears/draws only point sprites, never re-runs the video/blur passes.
  function ensureFxCanvas(){
    var wp = layerEl();
    if (!wp) return null;
    if (fx.canvas && fx.canvas.parentNode === wp) return fx.canvas;
    var c = document.getElementById(MARKER + '-fx');
    if (!c) {
      c = document.createElement('canvas');
      c.id = MARKER + '-fx';
      c.setAttribute('aria-hidden', 'true');
      c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none;';
    }
    wp.appendChild(c);
    fx.canvas = c;
    return c;
  }

  function fxInitParticleGL(){
    if (fx.pProg) return true;
    if (!ensureFxCanvas()) return false;
    var fg = null;
    try {
      fg = fx.canvas.getContext('webgl2', {
        alpha: true, depth: false, stencil: false, antialias: false,
        preserveDrawingBuffer: false, desynchronized: true, powerPreference: 'high-performance'
      });
    } catch (e) { fg = null; }
    if (!fg) { fxFail('particle-no-webgl2'); return false; }
    fx.fxGl = fg;
    try {
      var vs = compile(fg, fg.VERTEX_SHADER, PX_VS);
      var fs = compile(fg, fg.FRAGMENT_SHADER, PX_FS);
      var p = fg.createProgram();
      fg.attachShader(p, vs); fg.attachShader(p, fs); fg.linkProgram(p);
      fg.deleteShader(vs); fg.deleteShader(fs);
      if (!fg.getProgramParameter(p, fg.LINK_STATUS)) {
        var log = '';
        try { log = fg.getProgramInfoLog(p) || ''; } catch (e) {}
        fg.deleteProgram(p);
        throw new Error('particle program: ' + log.slice(0, 120));
      }
      fx.pProg = p;
      fx.pVao = fg.createVertexArray();
      fx.pVbo = fg.createBuffer();
      fx.pUni.px = fg.getUniformLocation(p, 'uPx');
      try {
        var range = fg.getParameter(fg.ALIASED_POINT_SIZE_RANGE);
        fx.maxPoint = range && range[1] ? range[1] : 64;
      } catch (e) { fx.maxPoint = 64; }
      if (fx.maxPoint < 3) { fxFail('point-size-limit'); return false; }
      fx.canvas.addEventListener('webglcontextlost', fxOnLost, false);
      fxResizeCanvas();
      return true;
    } catch (e) {
      fxFail('particle-shader-failed');
      return false;
    }
  }

  function fxOnLost(e){
    try { e.preventDefault(); } catch (err) {}
    fxFail('particle-context-lost');
  }

  function fxResizeCanvas(){
    if (!fx.canvas || !fx.fxGl) return;
    var dpr = Math.max(1, window.devicePixelRatio || 1);
    var w = Math.max(1, Math.round(st.cssW * dpr));
    var h = Math.max(1, Math.round(st.cssH * dpr));
    if (fx.canvas.width !== w || fx.canvas.height !== h) {
      fx.canvas.width = w;
      fx.canvas.height = h;
    }
  }

  function fxUploadParticles(buf, n){
    if (!n) return false;
    if (!fxInitParticleGL()) return false;
    var fg = fx.fxGl;
    try {
      fg.bindVertexArray(fx.pVao);
      fg.bindBuffer(fg.ARRAY_BUFFER, fx.pVbo);
      if (!fx.pCapacity || fx.pCapacity < n) {
        fg.bufferData(fg.ARRAY_BUFFER, n * 3 * 4, fg.DYNAMIC_DRAW);
        fx.pCapacity = n;
      }
      fg.bufferSubData(fg.ARRAY_BUFFER, 0, buf, 0, n * 3);
      var stride = 4;
      fg.enableVertexAttribArray(0);
      fg.vertexAttribPointer(0, 1, fg.FLOAT, false, stride, 0);
      fg.enableVertexAttribArray(1);
      fg.vertexAttribPointer(1, 1, fg.FLOAT, false, stride, n * 4);
      fg.enableVertexAttribArray(2);
      fg.vertexAttribPointer(2, 1, fg.FLOAT, false, stride, n * 8);
      fg.bindVertexArray(null);
      fx.renderCount = n;
      fx.count = n;
      fx.dirty = true;
      return true;
    } catch (e) {
      fxFail('particle-upload-failed');
      return false;
    }
  }

  function drawParticles(){
    var fg = fx.fxGl;
    if (!fg || !fx.renderCount || !fx.pProg || !fx.canvas) return;
    try {
      fxResizeCanvas();
      fx.canvas.style.display = 'block';
      fg.viewport(0, 0, fx.canvas.width, fx.canvas.height);
      fg.clearColor(0, 0, 0, 0);
      fg.clear(fg.COLOR_BUFFER_BIT);
      fg.useProgram(fx.pProg);
      fg.enable(fg.BLEND);
      fg.blendFunc(fg.SRC_ALPHA, fg.ONE);
      // gl_PointSize is in device pixels of the FX canvas (CSS * dpr).
      fg.uniform1f(fx.pUni.px, Math.max(1, window.devicePixelRatio || 1));
      fg.bindVertexArray(fx.pVao);
      fg.drawArrays(fg.POINTS, 0, fx.renderCount);
      fg.bindVertexArray(null);
      fg.disable(fg.BLEND);
      fx.frame++;
    } catch (e) {
      fxFail('particle-draw-failed');
    }
  }

  function fxClearGL(){
    var fg = fx.fxGl;
    if (fg) {
      try {
        if (fx.pVbo) fg.deleteBuffer(fx.pVbo);
        if (fx.pVao) fg.deleteVertexArray(fx.pVao);
        if (fx.pProg) fg.deleteProgram(fx.pProg);
      } catch (e) {}
    }
    if (fx.canvas) {
      try { fx.canvas.removeEventListener('webglcontextlost', fxOnLost); } catch (e) {}
      try { fx.canvas.remove(); } catch (e) {}
    }
    fx.canvas = null;
    fx.fxGl = null;
    fx.pVbo = fx.pVao = fx.pProg = null;
    fx.pUni = {};
    fx.pCapacity = 0;
    fx.renderCount = 0;
    fx.frame = 0;
  }

  function fxTerminateWorker(){
    if (fx.initTimer) { clearTimeout(fx.initTimer); fx.initTimer = 0; }
    if (fx.worker) {
      try { fx.worker.postMessage({ type: 'dispose' }); } catch (e) {}
      try { fx.worker.terminate(); } catch (e) {}
      fx.worker = null;
    }
    if (fx.blobUrl) {
      try { URL.revokeObjectURL(fx.blobUrl); } catch (e) {}
      fx.blobUrl = '';
    }
    fx.ready = false;
    fx.pending = false;
  }

  function fxBindPointer(on){
    if (on === fx.pointerBound) return;
    fx.pointerBound = on;
    if (on) {
      window.addEventListener('pointermove', fxOnPointer, { passive: true });
      window.addEventListener('pointerleave', fxOnPointerLeave, { passive: true });
      window.addEventListener('blur', fxOnPointerLeave);
    } else {
      window.removeEventListener('pointermove', fxOnPointer);
      window.removeEventListener('pointerleave', fxOnPointerLeave);
      window.removeEventListener('blur', fxOnPointerLeave);
    }
  }
  function fxOnPointer(e){
    if (!fx.wants) return;
    // Only coordinates: no button handling, no preventDefault, no capture.
    var w = window.innerWidth || 1, h = window.innerHeight || 1;
    fx.pointer.x = Math.max(0, Math.min(1, e.clientX / w));
    fx.pointer.y = Math.max(0, Math.min(1, e.clientY / h));
    fx.pointer.active = true;
  }
  function fxOnPointerLeave(){ fx.pointer.active = false; }

  function fxStop(reason, detail){
    fx.wants = false;
    fx.running = false;
    fxTerminateWorker();
    fxBindPointer(false);
    fxClearGL();
    fx.count = 0;
    fx.renderCount = 0;
    fx.dirty = false;
    fx.acc = 0;
    fx.lastTick = 0;
    fx.status = reason === 'effects-disabled' ? 'off' : (reason ? 'stopped' : 'off');
    if (reason) fx.reason = detail || reason;
    if (detail === undefined && reason && reason !== 'effects-disabled') fx.reason = reason;
  }

  /** Release runtime resources on GL teardown but keep the last reason/status. */
  function fxReleaseRuntime(){
    fx.running = false;
    fxTerminateWorker();
    fxBindPointer(false);
    fxClearGL();
    fx.dirty = false;
  }

  function fxFail(code){
    if (fx.failLock && fx.reason === code) return;
    fx.failLock = true;
    fx.status = 'failed';
    fx.reason = code;
    fx.running = false;
    fxTerminateWorker();
    fxBindPointer(false);
    // "关闭受影响特效并保留可用的 WebGL2 画面；若剩余效果为空则回原生."
    if (st.blurPx <= 0) {
      st.effectsFallback = true;
      restoreNative('effects-unavailable');
    }
  }

  function fxKeyOf(cfg){
    return [cfg.backend, cfg.count, cfg.simdUrl, cfg.scalarUrl, cfg.seed].join('|');
  }

  function fxConfigure(cfg){
    if (!cfg || typeof cfg !== 'object') return;
    var nextKey = fxKeyOf(cfg);
    var changed = nextKey !== fx.key;
    fx.cfg = cfg;
    fx.requested = cfg.backend || 'auto';
    var wants = cfg.allow === true && (cfg.enabled === 1 || cfg.enabled === true);
    if (!wants) {
      fx.key = nextKey;
      fxStop('effects-disabled', cfg.code || '');
      return;
    }
    if (changed) {
      fx.key = nextKey;
      fx.failLock = false;
      fx.reason = '';
      fx.status = 'idle';
      fxReleaseRuntime();
    }
    fx.wants = true;
    if (!fxCanRun()) return;
    fxMaybeStart();
  }

  function fxMaybeStart(){
    if (!fxCanRun() || fx.ready || fx.mainJs || fx.worker) return;
    if (fx.cfg.backend === 'main-js') { fxStartMainJs(); return; }
    fxStartWorker();
  }

  function fxStartMainJs(){
    // Benchmark-only (group D): same JS equations on the main thread.
    var n = fx.cfg.count | 0;
    fx.mainJs = { x: new Float32Array(n), y: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n), n: n };
    var seed = (fx.cfg.seed >>> 0) || 1;
    var s = seed | 1;
    function xs(v){ v ^= v << 13; v ^= v >>> 17; v ^= v << 5; return v >>> 0; }
    function unit(v){ return v / 4294967295; }
    for (var i = 0; i < n; i++) {
      s = xs(s); fx.mainJs.x[i] = 0.04 + unit(s) * 0.92;
      s = xs(s); fx.mainJs.y[i] = 0.04 + unit(s) * 0.92;
      s = xs(s); fx.mainJs.vx[i] = (unit(s) - 0.5) * 0.05;
      s = xs(s); fx.mainJs.vy[i] = (unit(s) - 0.5) * 0.05;
    }
    fx.mainOut = new Float32Array(n * 3);
    fx.count = n;
    fx.renderCount = 0;
    fx.actual = 'main-js';
    fx.status = 'ready';
    fx.ready = true;
    fxBindPointer(true);
    fxPackMain();
    fx.dirty = true;
    if (st.active && !st.suspended) fxSetRunning(true);
  }

  function fxStepMain(dt){
    var q = fx.mainJs;
    if (!q) return false;
    var t0 = now();
    var n = q.n;
    var px = fx.pointer.x, py = fx.pointer.y;
    var active = fx.pointer.active ? 1 : 0;
    var attract = active ? 1.4 : 0;
    var damping = 0.9, speed = 1.0;
    var damp = Math.max(0, Math.min(1, 1 - damping * dt));
    var sw = 0.35 * dt;
    var step = dt * speed;
    for (var i = 0; i < n; i++) {
      var x = q.x[i], y = q.y[i], vx = q.vx[i], vy = q.vy[i];
      var dx = px - x, dy = py - y;
      var d2 = dx * dx + dy * dy + 0.0004;
      var f = (attract * dt) / (d2 * 10 + 0.02);
      var nvx = vx + dx * f, nvy = vy + dy * f;
      var tx = -nvy, ty = nvx;
      nvx += tx * sw; nvy += ty * sw;
      nvx *= damp; nvy *= damp;
      var nx = x + nvx * step, ny = y + nvy * step;
      nx -= Math.floor(nx); ny -= Math.floor(ny);
      q.x[i] = nx; q.y[i] = ny; q.vx[i] = nvx; q.vy[i] = nvy;
    }
    fxPackMain();
    var ms = now() - t0;
    fx.computeMs = Math.round(ms * 100) / 100;
    fx.totalComputeMs += ms;
    return true;
  }
  function fxPackMain(){
    var q = fx.mainJs, o = fx.mainOut, n = q.n;
    if (!o || o.length !== n * 3) { o = fx.mainOut = new Float32Array(n * 3); }
    for (var i = 0; i < n; i++) {
      o[i] = q.x[i];
      o[n + i] = q.y[i];
      var vx = q.vx[i], vy = q.vy[i];
      var mag = Math.sqrt(vx * vx + vy * vy);
      var inten = 0.25 + mag * 2.5;
      o[n * 2 + i] = inten < 0 ? 0 : (inten > 1 ? 1 : inten);
    }
    fxUploadParticles(o, n);
    fx.steps++;
    fx.dirty = true;
  }

  function fxStartWorker(){
    fx.actual = '';
    fx.status = 'starting';
    fx.initAt = now();
    var ctorOk = false, worker = null, url = '';
    try {
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || !URL.createObjectURL) throw new Error('worker unavailable');
      var blob = new Blob([WORKER_SRC], { type: 'text/javascript' });
      url = URL.createObjectURL(blob);
      worker = new Worker(url);
      ctorOk = true;
    } catch (e) { ctorOk = false; }
    if (!ctorOk || !worker) {
      if (url) { try { URL.revokeObjectURL(url); } catch (e) {} }
      fxFail('worker-blocked');
      return;
    }
    fx.worker = worker;
    fx.blobUrl = url;
    fx.session++;
    var mySession = fx.session;
    worker.onmessage = function(ev){ fxOnWorkerMessage(mySession, ev); };
    worker.onerror = function(){ if (mySession === fx.session) fxFail('worker-crash'); };
    worker.onmessageerror = function(){ if (mySession === fx.session) fxFail('worker-message-error'); };
    try {
      worker.postMessage({
        type: 'init', session: mySession, count: fx.cfg.count, seed: fx.cfg.seed,
        backend: fx.cfg.backend || 'auto', simdUrl: fx.cfg.simdUrl || '', scalarUrl: fx.cfg.scalarUrl || ''
      });
    } catch (e) { fxFail('worker-blocked'); return; }
    fx.initTimer = setTimeout(function(){
      fx.initTimer = 0;
      if (mySession === fx.session && !fx.ready) fxFail('worker-timeout-init');
    }, 5000);
  }

  function fxOnWorkerMessage(session, ev){
    if (session !== fx.session) return;
    var m = ev && ev.data ? ev.data : {};
    // Stale generation/sequence results are dropped (buffer recycled if any).
    if (m.session !== undefined && m.session !== fx.session) {
      if (m.buffer) {
        try { fx.worker.postMessage({ type: 'recycle', buffer: m.buffer }, [m.buffer]); } catch (e) {}
      }
      return;
    }
    if (m.type === 'ready') {
      if (fx.initTimer) { clearTimeout(fx.initTimer); fx.initTimer = 0; }
      fx.actual = m.backend || 'unknown';
      fx.initMs = Math.round(now() - fx.initAt);
      fx.count = m.count | 0;
      fx.status = 'ready';
      fx.ready = true;
      fxBindPointer(true);
      if (st.active && !st.suspended && isVisible() && !fxInitParticleGL()) return;
      // Draw the initial particle state immediately when the worker sends one.
      fx.dirty = true;
      if (st.active && !st.suspended) fxSetRunning(true);
      return;
    }
    if (m.type === 'init-error') { fxFail(m.reason || 'worker-init-failed'); return; }
    if (m.type === 'step') {
      fx.pending = false;
      if (m.buffer) {
        if (fx.running && !st.suspended && isVisible()) {
          try { fxUploadParticles(new Float32Array(m.buffer), m.count | 0); } catch (error) {}
        }
        try { fx.worker.postMessage({ type: 'recycle', buffer: m.buffer }, [m.buffer]); } catch (e) {}
      }
      fx.steps++;
      fx.computeMs = Math.round((m.computeMs || 0) * 100) / 100;
      fx.totalComputeMs += m.computeMs || 0;
      fx.rttMs = Math.round(now() - fx.pendingAt);
      fx.totalRttMs += fx.rttMs;
      return;
    }
    if (m.type === 'step-error') {
      fx.pending = false;
      fxFail(m.reason || 'worker-step-failed');
      return;
    }
    if (m.type === 'step-drop') {
      fx.pending = false;
      fx.drops++;
    }
  }

  function fxStepOnce(dt){
    if (fx.mainJs) {
      return fxStepMain(dt);
    }
    if (!fx.worker || !fx.ready) return false;
    if (fx.pending) {
      if (now() - fx.pendingAt > 2000) fxFail('worker-timeout-step');
      return false;
    }
    fx.seq++;
    fx.pending = true;
    fx.pendingAt = now();
    fx.pendingSeq = fx.seq;
    try {
      fx.worker.postMessage({
        type: 'step', session: fx.session, seq: fx.seq, dt: dt,
        px: fx.pointer.x, py: fx.pointer.y, pointerActive: fx.pointer.active ? 1 : 0,
        attract: 1.4, damping: 0.9, speed: 1.0, time: now() / 1000
      });
      return true;
    } catch (e) {
      fxFail('worker-post-failed');
      return false;
    }
  }

  function fxTick(t){
    if (!fx.running || !fx.ready || st.suspended || !isVisible()) return;
    if (!fx.lastTick) { fx.lastTick = t; return; }
    var dt = (t - fx.lastTick) / 1000;
    fx.lastTick = t;
    if (!(dt > 0)) return;
    if (dt > 0.1) dt = 0.1;
    fx.acc += dt;
    var guard = 0;
    while (fx.acc >= (1 / 60) && guard < 2) {
      if (!fxStepOnce(1 / 60)) break;
      fx.acc -= 1 / 60;
      guard++;
    }
    if (fx.acc > 0.25) fx.acc = 0; // no long catch-up bursts
  }

  function fxSetRunning(on){
    if (on) {
      if (!fx.wants || !fx.ready) return;
      if (!fx.running) { fx.running = true; fx.lastTick = 0; fx.acc = 0; }
    } else {
      fx.running = false;
      fx.lastTick = 0;
      fx.acc = 0;
    }
  }

  function markActive(){
    var wp = layerEl();
    if (wp) wp.classList.add(CLASS_ON);
    if (cv) cv.style.display = 'block';
    st.active = true;
    st.nextDeadline = fx.nextDeadline = 0;
    st.lastRvfcAt = now();
    st.pumpMode = false;
    st.lastFrameIndex = -1;
    st.periodLearned = false;
    st.fpsSampleAt = 0;
    st.fpsSampleCb = 0;
    ensureStyle();
    schedule();
    startPump();
    if (!syncTimer) syncTimer = setInterval(watchdog, 1000);
    fxMaybeStart();
    fxSetRunning(true);
  }

  function schedule(){
    if (rvfc || !video || st.suspended || tornDown || !st.active || st.pumpMode) return;
    if (typeof video.requestVideoFrameCallback !== 'function') return;
    var myGen = st.gen;
    rvfc = video.requestVideoFrameCallback(function(ts, meta){
      rvfc = 0;
      if (myGen !== st.gen || st.suspended || tornDown) return;
      st.lastRvfcAt = now();
      onVideoFrame(ts, meta);
      schedule();
    });
  }

  // FPS cap with accumulated deadlines: skipped periods are dropped, never
  // replayed ("跳过过期周期，不追帧"). Shared by the video-frame callback and
  // the rAF pump so the two paths cannot double-draw one slot.
  function paceAllowed(timestamp, clock){
    if (!(st.maxFps > 0)) return true;
    var period = 1000 / st.maxFps;
    var deadline = clock.nextDeadline || timestamp;
    var elapsed = timestamp + 0.5 - deadline;
    if (elapsed < 0) {
      if (clock === st) st.skipped++;
      return false;
    }
    clock.nextDeadline = deadline + (Math.floor(elapsed / period) + 1) * period;
    return true;
  }

  function onVideoFrame(ts, meta){
    if (!isVisible() || !st.active || st.pumpMode) return;
    st.fpsSampleCb++;
    updatePeriod(meta);
    // rVFC mode is the authority: one callback == one presented media frame,
    // so every callback uploads exactly once. Key-based dedupe here caused
    // dropped frames (~27% at 30 fps due to period jitter); the pump only
    // checks keys BECAUSE it cannot observe presentation.
    if (meta && typeof meta.mediaTime === 'number') st.lastFrameIndex = frameIndex(meta.mediaTime);
    else st.lastFrameIndex = frameIndex();
    var t = typeof ts === 'number' && ts > 0 ? ts : now();
    if (!paceAllowed(t, st)) return;
    drawFrame(true, true);
  }

  // rAF pump: requestVideoFrameCallback stops firing when the video surface is
  // fully covered (the opaque canvas above it) or the compositor culls it — a
  // live 60 fps measurement showed only ~43 draws/s. The pump checks the media
  // clock each display frame and uploads only when the frame actually changed,
  // so "at most one upload per video frame" still holds while the canvas stays
  // smooth. It never runs while suspended/hidden.
  function pump(ts){
    pumpId = 0;
    if (tornDown || st.suspended || !st.active) return;
    var v = video;
    var t = typeof ts === 'number' && ts > 0 ? ts : now();
    fxTick(t);
    if (v && !v.paused && v.readyState >= 2 && isVisible()) {
      // rVFC is the primary clock (one upload per PRESENTED frame). If the
      // compositor stops delivering callbacks for >150ms while the video is
      // playing (fully covered surface), switch this window to the rAF pump —
      // one upload per MEDIA-FRAME index. The switch cancels rVFC so the two
      // paths can never upload the same frame.
      // Starvation detection compares the DELIVERED callback rate against the
      // decoder's own frame counter over ~1s. A single callback interval is not
      // enough: a 30 fps clip legitimately gaps 33ms and must not be mistaken
      // for a starved 60 fps clip (that misread doubled uploads).
      if (!st.pumpMode && (!st.fpsSampleAt || t - st.fpsSampleAt >= 1000)) {
        var quality = null;
        try { quality = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null; } catch (error) {}
        var decoded = quality && typeof quality.totalVideoFrames === 'number' ? quality.totalVideoFrames : -1;
        if (st.fpsSampleAt && st.fpsSampleFrames >= 0 && decoded >= 0 && st.periodLearned) {
          var seconds = (t - st.fpsSampleAt) / 1000;
          var decodedFps = (decoded - st.fpsSampleFrames) / seconds;
          var cbFps = st.fpsSampleCb / seconds;
          if (decodedFps > 5 && cbFps < decodedFps * 0.85) {
            st.pumpMode = true;
            if (rvfc && typeof v.cancelVideoFrameCallback === 'function') {
              try { v.cancelVideoFrameCallback(rvfc); } catch (e) {}
            }
            rvfc = 0;
          }
        }
        st.fpsSampleAt = t;
        st.fpsSampleFrames = decoded;
        st.fpsSampleCb = 0;
      }
      if (st.pumpMode) {
        var idx = frameIndex();
        // Seek / loop wrap moves the index backwards: a new frame is on screen.
        if (idx < st.lastFrameIndex) st.lastFrameIndex = -1;
        // Monotonic media-frame index: never upload the same frame twice.
        if (idx > st.lastFrameIndex && paceAllowed(t, st)) {
          if (drawFrame(true, false)) st.lastFrameIndex = idx;
        }
      }
    }
    // Particle updates share this one scheduling loop: a new worker result
    // redraws the canvas WITHOUT re-uploading the video texture.
    if (fx.dirty && fx.renderCount && st.active && !st.suspended && isVisible() && paceAllowed(t, fx)) {
      fx.dirty = false;
      drawParticles();
    }
    if (!tornDown && !st.suspended && st.active) pumpId = requestAnimationFrame(pump);
  }
  function startPump(){
    if (pumpId || !st.active || st.suspended) return;
    pumpId = requestAnimationFrame(pump);
  }

  function redrawLayout(){
    if (tornDown || !st.active || st.suspended || !isVisible() || !video) return;
    if (Math.max(1, window.devicePixelRatio || 1) !== st.dpr) {
      measureLayer();
      st.layoutDirty = true;
    }
    if (st.layoutDirty || (video.readyState >= 2 && (video.videoWidth !== st.srcW || video.videoHeight !== st.srcH))) drawFrame(false);
  }

  function watchdog(){
    if (tornDown || !st.active || st.suspended || !isVisible()) return;
    // Low-frequency draw-rate summary (1 s window); diagnostics stay cheap.
    var tn = now();
    if (!st.fpsAt) { st.fpsAt = tn; st.fpsFrames = st.frames; }
    else if (tn - st.fpsAt >= 1000) {
      st.drawFps = Math.round(((st.frames - st.fpsFrames) * 1000) / (tn - st.fpsAt));
      st.fpsAt = tn;
      st.fpsFrames = st.frames;
    }
    // DPR change (drag to another monitor) may not fire ResizeObserver.
    redrawLayout();
    var v = video;
    if (!v || v.paused || v.readyState < 2) return;
    // Media clock advancing + no output for 2s = frozen pipeline. Hidden
    // windows, buffering (readyState/paused) and the fps gate (≤41ms) never
    // reach this threshold.
    if (v.currentTime === st.lastClock) return;
    st.lastClock = v.currentTime;
    if (st.lastGoodDraw && now() - st.lastGoodDraw > 2000) fail('frame-timeout');
  }

  function cancelSchedule(){
    st.gen++;
    if (rvfc && video && typeof video.cancelVideoFrameCallback === 'function') {
      try { video.cancelVideoFrameCallback(rvfc); } catch (e) {}
    }
    rvfc = 0;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (pumpId) { cancelAnimationFrame(pumpId); pumpId = 0; }
  }

  function releaseGL(){
    cancelSchedule();
    // Worker and particle GL resources die with the canvas; the last failure
    // reason/status stays readable for the panel.
    fxReleaseRuntime();
    if (syncTimer) { clearInterval(syncTimer); syncTimer = 0; }
    if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
    if (loadListener && video) {
      try { video.removeEventListener('loadeddata', loadListener); } catch (e) {}
      loadListener = null;
    }
    if (gl) {
      try {
        if (texSrc) gl.deleteTexture(texSrc);
        if (texA) gl.deleteTexture(texA);
        if (texB) gl.deleteTexture(texB);
        if (fbo) gl.deleteFramebuffer(fbo);
        if (progCover) gl.deleteProgram(progCover);
        if (progBlur) gl.deleteProgram(progBlur);
        if (vbo) gl.deleteBuffer(vbo);
        if (vao) gl.deleteVertexArray(vao);
      } catch (e) {}
    }
    texSrc = texA = texB = fbo = progCover = progBlur = vbo = vao = null;
    gl = null;
    if (cv) {
      try { cv.removeEventListener('webglcontextlost', onLost); } catch (e) {}
      try { cv.remove(); } catch (e) {}
    }
    cv = null;
    var style = document.getElementById(STYLE_ID);
    if (style) style.remove();
    st.active = false;
    st.lastUploadKey = "";
    st.nextDeadline = fx.nextDeadline = 0;
    // GL-dependent caches die with the context; the next initGL rebuilds them.
    st.layout = null;
    st.layoutDirty = true;
    st.gpuMaxTex = 0;
    st.gpuMaxVp = 0;
    st.canvasW = 0;
    st.canvasH = 0;
    st.gaussKey = "";
    st.gaussWeights = null;
    st.srcW = 0;
    st.srcH = 0;
    st.fboOk = false;
  }

  function restoreNative(reason){
    if (reason) st.reason = reason;
    fxSetRunning(false);
    fxReleaseRuntime();
    // 1. Native picture and layer styles come back FIRST; the canvas is
    //    cleared afterwards so a failure never flashes a black rectangle.
    var wp = layerEl();
    if (wp) wp.classList.remove(CLASS_ON);
    if (cv) cv.style.display = 'none';
    st.active = false;
    releaseGL();
  }

  function fail(code){
    if (st.failure) { restoreNative(code); return; }
    st.failure = { code: code, at: Date.now() };
    st.reason = code;
    restoreNative(code);
  }

  function onLost(e){
    try { e.preventDefault(); } catch (err) {}
    st.reason = 'context-lost';
    fail('context-lost');
  }

  function bindVideo(v){
    if (video === v) return;
    // A requested switch kept the native picture up; the moment the NEW
    // element is bound (promote / instant apply) the engine may take over.
    st.switchHold = false;
    if (loadListener && video) {
      try { video.removeEventListener('loadeddata', loadListener); } catch (e) {}
      loadListener = null;
    }
    cancelSchedule();
    video = v;
    st.lastUploadKey = "";
    st.lastFrameIndex = -1;
    st.lastMediaTime = -1;
    st.lastPresented = -1;
    st.periodLearned = false;
    st.fpsSampleAt = 0;
    st.fpsSampleCb = 0;
    st.lastClock = -1;
    if (!v) return;
    if (typeof v.requestVideoFrameCallback === 'function' || st.failure) {
      // No extra listeners when rVFC drives the loop.
    }
    loadListener = function(){ if (video === v) start(); };
    try { v.addEventListener('loadeddata', loadListener); } catch (e) {}
    try {
      v.addEventListener('seeked', function(){ if (video === v) { st.lastMediaTime = -1; st.lastPresented = -1; } });
    } catch (e) {}
    if (st.active) {
      // Keep the last canvas frame on screen while the new decoder warms up;
      // re-stack above the newly appended element so it cannot cover us.
      ensureCanvas();
      drawFrame(false);
      schedule();
    }
    // A fresh element may be ready already (readyState ≥ 2 fires no event).
    if (v.readyState >= 2) start();
  }

  function ensureObserver(){
    if (ro) return;
    var wp = layerEl();
    if (!wp || typeof ResizeObserver !== 'function') return;
    ro = new ResizeObserver(function(){
      measureLayer();
      if (!st.layoutDirty || rafId || st.suspended || !isVisible()) return;
      rafId = requestAnimationFrame(function(){
        rafId = 0;
        redrawLayout();
      });
    });
    try { ro.observe(wp); } catch (e) {}
  }

  function start(){
    if (tornDown || !st.allow || st.active || st.starting || st.switchHold) return;
    // Effects failed with no blur left: the remaining effect set is empty, so
    // stay native until the user changes the effect/blur settings.
    if (st.effectsFallback && st.blurPx <= 0) return;
    if (st.failure && FAIL_CODES[st.failure.code]) return;
    if (st.manualNative) return;
    if (isUpdateWindow()) { st.reason = 'update-window'; return; }
    if (!isVisible() || st.suspended) return;
    var v = liveVideo();
    if (!v) { st.reason = 'no-video'; return; }
    if (v !== video) bindVideo(v);
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
    if (v.getAttribute('crossorigin') !== 'anonymous') {
      // Pre-6.5.2 videos were created without crossOrigin; their pixels are
      // tainted for WebGL. The element is still the only decoder — keep the
      // native picture and tell the user the next load enables the renderer.
      st.reason = 'reload-required';
      st.needsReload = true;
      return;
    }
    if (typeof v.requestVideoFrameCallback !== 'function') { fail('no-rvfc'); return; }
    st.starting = true;
    try {
      if (!gl && !initGL()) { st.starting = false; return; }
      // Re-stack above the (possibly newly promoted) video: prepareSwitch does
      // not free the canvas, but a fresh element was appended after it.
      ensureCanvas();
      cv.addEventListener('webglcontextlost', onLost, false);
      ensureObserver();
      if (!drawFrame(true)) {
        // First draw failed (fail() already recorded a lock code when it was
        // a real error; a zero-size layer just leaves native visible).
        st.starting = false;
        return;
      }
      st.needsReload = false;
      if (!st.effectsFallback) st.reason = '';
    } catch (e) {
      fail(gl ? 'draw-failed' : 'no-webgl2');
    } finally {
      st.starting = false;
    }
  }

  function sync(){
    if (tornDown) return;
    if (!st.allow) { if (st.active) restoreNative(st.blockCode || 'not-allowed'); else st.reason = st.blockCode || 'not-allowed'; return; }
    var v = liveVideo();
    if (!v) { if (st.active) restoreNative('no-video'); else st.reason = 'no-video'; return; }
    if (video !== v) bindVideo(v);
    if (st.manualNative) { if (st.active) restoreNative('manual'); return; }
    if (st.failure && FAIL_CODES[st.failure.code]) { if (st.active) restoreNative(st.failure.code); return; }
    if (!isVisible()) { suspend(); return; }
    st.suspended = false;
    if (st.active) { redrawLayout(); schedule(); return; }
    start();
  }

  function suspend(){
    if (tornDown) return;
    st.suspended = true;
    cancelSchedule();
    st.nextDeadline = fx.nextDeadline = 0;
    fxSetRunning(false);
  }

  function resume(){
    if (tornDown || !isVisible()) return;
    if (st.suspended && st.active) {
      measureLayer();
      st.lastGoodDraw = now();
    }
    st.suspended = false;
    // A fresh visible period starts in rVFC mode again (the pump may have
    // taken over while the surface was covered).
    if (st.pumpMode || !pumpId) {
      st.pumpMode = false;
      st.lastRvfcAt = now();
      st.lastFrameIndex = -1;
      st.periodLearned = false;
      st.fpsSampleAt = 0;
      st.fpsSampleCb = 0;
    }
    sync();
    if (st.active) { schedule(); startPump(); fxMaybeStart(); fxSetRunning(true); }
  }

  function prepareSwitch(){
    // Wallpaper switch: drop this generation's frame scheduling and hand the
    // picture back to the native video BEFORE the existing warm-up/transition.
    // GL objects are kept for a fast re-attach; no listener/texture is freed.
    cancelSchedule();
    var wp = layerEl();
    if (wp) wp.classList.remove(CLASS_ON);
    if (cv) cv.style.display = 'none';
    st.active = false;
    st.switchHold = true;
    st.lastUploadKey = "";
    st.lastFrameIndex = -1;
    st.lastMediaTime = -1;
    st.lastPresented = -1;
    st.framePeriod = 1 / 60;
    st.periodLearned = false;
    st.pumpMode = false;
    fxSetRunning(false);
  }

  function configure(cfg){
    if (tornDown) return;
    if (!cfg || typeof cfg !== 'object') return;
    var prevEngine = st.requestedEngine;
    var prevScale = st.scale, prevBlur = st.blurPx, prevFit = st.fit;
    st.requestedEngine = cfg.engine || 'native';
    st.allow = cfg.allow === true;
    st.blockCode = typeof cfg.code === 'string' ? cfg.code : '';
    if (cfg.scale === 1 || cfg.scale === 0.75 || cfg.scale === 0.5) st.scale = cfg.scale;
    if (cfg.maxFps !== st.maxFps && (cfg.maxFps === 0 || cfg.maxFps === 60 || cfg.maxFps === 30 || cfg.maxFps === 24)) {
      st.maxFps = cfg.maxFps;
      st.nextDeadline = fx.nextDeadline = 0;
    }
    if (typeof cfg.blurPx === 'number' && cfg.blurPx >= 0) st.blurPx = cfg.blurPx;
    if (cfg.fit === 'cover' || cfg.fit === 'contain') st.fit = cfg.fit;
    if (prevScale !== st.scale || prevBlur !== st.blurPx || prevFit !== st.fit) st.layoutDirty = true;
    if (st.effectsFallback && (st.blurPx > 0 || !cfg.effects || cfg.effects.enabled !== 1 || cfg.effects.allow !== true)) {
      st.effectsFallback = false;
    }
    fxConfigure(cfg.effects);
    // An explicit re-enable from the panel clears the failure lock; the same
    // engine asks again only through retry().
    if (st.requestedEngine !== prevEngine && st.requestedEngine !== 'native') {
      st.failure = null;
      st.manualNative = false;
    }
    if (!st.allow) {
      st.reason = st.blockCode || 'not-allowed';
      if (st.active) restoreNative(st.reason);
      return;
    }
    if (st.manualNative) return;
    if (st.failure && FAIL_CODES[st.failure.code]) return;
    if (st.active) {
      // Live parameter changes (blur slider, precision, fps) reuse the last
      // uploaded frame — a redraw, never a new decode or upload.
      redrawLayout();
      return;
    }
    sync();
  }

  function retry(){
    st.failure = null;
    st.manualNative = false;
    st.reason = '';
    st.needsReload = false;
    sync();
    return report();
  }

  function destroy(){
    tornDown = true;
    try { restoreNative('destroyed'); } catch (e) {}
    try { fxStop(); } catch (e) {}
    try { if (syncTimer) { clearInterval(syncTimer); syncTimer = 0; } } catch (e) {}
    st.active = false;
    st.failure = null;
    st.allow = false;
    st.suspended = true;
    video = null;
    wpRef = null;
    if (S.wallpaperRender === api) S.wallpaperRender = null;
  }

  var api = {
    version: VER,
    configure: configure,
    bind: function(){ sync(); },
    sync: sync,
    suspend: suspend,
    resume: resume,
    restoreNative: function(reason){ st.manualNative = true; restoreNative(reason || 'manual'); },
    retry: retry,
    prepareSwitch: prepareSwitch,
    /** The live <video> this controller is bound to (null before bind). */
    video: function(){ return video; },
    // Force one draw from the CURRENT video frame (fresh upload). Used by the
    // quality probe after a pause+seek and available to the panel preview.
    redraw: function(){ if (st.active && !st.suspended) drawFrame(true, true); },
    state: report,
    destroy: destroy
  };
  S.wallpaperRender = api;
})();`;
}
