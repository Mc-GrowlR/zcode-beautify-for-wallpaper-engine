/**
 * Shared jsdom harness for the WebGL2 wallpaper renderer tests (t43/t44).
 *
 * jsdom has no media pipeline, no WebGL and no layout, so this module stubs
 * exactly the surface the production bootstrap + engine touch: HTMLMediaElement
 * play/pause/load/currentTime, requestVideoFrameCallback (hand-driven), canvas
 * getContext('webgl2') (recording mock), ResizeObserver-less layout via
 * getBoundingClientRect, and manually ticking intervals. Nothing here is used
 * by the shipped code.
 */
import { JSDOM, VirtualConsole } from "jsdom";

export interface FakeDomOptions {
  /** Fake Worker: "ok" records instances, "blocked" throws on construction. */
  worker?: "ok" | "blocked";
  /** Install requestVideoFrameCallback (default true). */
  rvfc?: boolean;
  /** getShaderParameter/getProgramParameter result (default true). */
  compileOk?: boolean;
  /** texSubImage2D throws (CORS-tainted / upload failure). */
  texThrows?: boolean;
  maxTexture?: number;
  videoWidth?: number;
  videoHeight?: number;
  rect?: { width: number; height: number };
}

export interface GlMock {
  [k: string]: unknown;
}

export function createWallpaperDom(opts: FakeDomOptions = {}) {
  const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
    url: "http://zb.test/",
    pretendToBeVisual: true,
    runScripts: "outside-only",
    virtualConsole: new VirtualConsole(),
  });
  const w = dom.window as any;
  const doc = w.document as Document;

  // --- media element -------------------------------------------------------
  const mediaProto = w.HTMLMediaElement.prototype as Record<string, unknown>;
  Object.defineProperty(mediaProto, "paused", {
    configurable: true,
    get(this: { __paused?: boolean }) { return this.__paused !== false; },
  });
  Object.defineProperty(mediaProto, "ended", { configurable: true, get() { return false; } });
  Object.defineProperty(mediaProto, "readyState", { configurable: true, get() { return 4; } });
  Object.defineProperty(mediaProto, "currentTime", {
    configurable: true,
    get(this: { __ct?: number }) { return this.__ct ?? 0; },
    set(this: { __ct?: number }, v: number) { this.__ct = v; },
  });
  mediaProto.play = function (this: Record<string, unknown>) {
    this.__paused = false;
    this.__playCount = ((this.__playCount as number) || 0) + 1;
    return Promise.resolve();
  };
  mediaProto.pause = function (this: { __paused?: boolean }) { this.__paused = true; };
  mediaProto.load = function (this: Record<string, unknown>) {
    this.__loadCount = ((this.__loadCount as number) || 0) + 1;
  };
  const videoProto = w.HTMLVideoElement.prototype as Record<string, unknown>;
  Object.defineProperty(videoProto, "videoWidth", {
    configurable: true,
    get(this: { __vw?: number }) { return this.__vw ?? opts.videoWidth ?? 1920; },
  });
  Object.defineProperty(videoProto, "videoHeight", {
    configurable: true,
    get(this: { __vh?: number }) { return this.__vh ?? opts.videoHeight ?? 1080; },
  });
  // Playback-quality counter used by the rVFC starvation detector.
  videoProto.getVideoPlaybackQuality = function (this: { __frames?: number; __dropped?: number }) {
    return { totalVideoFrames: this.__frames ?? 0, droppedVideoFrames: this.__dropped ?? 0 };
  };

  // requestVideoFrameCallback: one registry; fireFrames() drains it once.
  const frameCbs = new Map<number, (ts: number, meta: unknown) => void>();
  let nextFrameId = 1;
  let rvfcOn = opts.rvfc !== false;
  Object.defineProperty(videoProto, "requestVideoFrameCallback", {
    configurable: true,
    get() {
      if (!rvfcOn) return undefined;
      return function (this: unknown, cb: (ts: number, meta: unknown) => void) {
        const id = nextFrameId++;
        frameCbs.set(id, cb);
        return id;
      };
    },
  });
  Object.defineProperty(videoProto, "cancelVideoFrameCallback", {
    configurable: true,
    get() {
      if (!rvfcOn) return undefined;
      return function (id: number) { frameCbs.delete(id); };
    },
  });
  const fireFrames = (ts = 1000, meta: unknown = {}) => {
    const pending = [...frameCbs.values()];
    frameCbs.clear();
    for (const cb of pending) cb(ts, meta);
  };
  const setRvfcEnabled = (on: boolean) => {
    rvfcOn = on;
    if (!on) frameCbs.clear();
  };

  // --- visibility ----------------------------------------------------------
  let hidden = false;
  Object.defineProperty(doc, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(doc, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  const setHidden = (v: boolean) => {
    hidden = v;
    doc.dispatchEvent(new w.Event("visibilitychange"));
  };

  // --- timers (engine watchdog + bootstrap) --------------------------------
  const intervals = new Map<number, { fn: () => void; ms: number }>();
  let nextTimer = 1;
  w.setInterval = ((fn: () => void, ms: number) => {
    const id = nextTimer++;
    intervals.set(id, { fn, ms });
    return id;
  }) as typeof w.setInterval;
  w.clearInterval = ((id: number) => { intervals.delete(id); }) as typeof w.clearInterval;
  const tickTimers = (times = 1) => {
    for (let i = 0; i < times; i++) for (const it of [...intervals.values()]) it.fn();
  };

  // --- requestAnimationFrame (hand-driven, like the frame callback) --------
  const rafCbs = new Map<number, (ts: number) => void>();
  let nextRafId = 1;
  w.requestAnimationFrame = ((cb: (ts: number) => void) => {
    const id = nextRafId++;
    rafCbs.set(id, cb);
    return id;
  }) as typeof w.requestAnimationFrame;
  w.cancelAnimationFrame = ((id: number) => { rafCbs.delete(id); }) as typeof w.cancelAnimationFrame;
  const tickRaf = (ts = 1000) => {
    const cbs = [...rafCbs.values()];
    rafCbs.clear();
    for (const cb of cbs) cb(ts);
  };

  // --- layout --------------------------------------------------------------
  const rect = opts.rect ?? { width: 1280, height: 720 };
  w.Element.prototype.getBoundingClientRect = function () {
    const r = (this as { __rect?: { width: number; height: number } }).__rect ?? rect;
    return { width: r.width, height: r.height, left: 0, top: 0, right: r.width, bottom: r.height, x: 0, y: 0, toJSON() { return this; } };
  };

  // --- WebGL2 mock ---------------------------------------------------------
  // --- Blob/Worker (jsdom ships neither) ----------------------------------
  const workerInstances: any[] = [];
  if (typeof (w.URL as any).createObjectURL !== "function") {
    (w.URL as any).createObjectURL = () => "blob:zb-test";
    (w.URL as any).revokeObjectURL = () => undefined;
  }
  if (opts.worker === "blocked") {
    w.Worker = class {
      constructor() { throw new Error("CSP blocked worker"); }
    };
  } else if (opts.worker === "ok") {
    w.Worker = class {
      url: string;
      posted: any[] = [];
      terminated = false;
      onmessage: ((ev: { data: any }) => void) | null = null;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      constructor(url: string) { this.url = url; workerInstances.push(this); }
      postMessage(msg: any) { this.posted.push(msg); }
      terminate() { this.terminated = true; }
    };
  }
  const lastWorker = () => workerInstances[workerInstances.length - 1];
  const emitWorker = (data: any) => {
    const wk = lastWorker();
    if (wk && wk.onmessage) wk.onmessage({ data });
  };

  const glCalls: { name: string; args: unknown[] }[] = [];
  const gl: GlMock = {
    canvas: null as unknown,
    MAX_TEXTURE_SIZE: "MAX_TEXTURE_SIZE",
    MAX_VIEWPORT_DIMS: "MAX_VIEWPORT_DIMS",
    ALIASED_POINT_SIZE_RANGE: "ALIASED_POINT_SIZE_RANGE",
    DYNAMIC_DRAW: "DYNAMIC_DRAW",
    POINTS: "POINTS",
    SRC_ALPHA: "SRC_ALPHA",
    ONE: "ONE",
    BLEND: "BLEND",
    COMPILE_STATUS: "COMPILE_STATUS",
    LINK_STATUS: "LINK_STATUS",
    VERTEX_SHADER: "VERTEX_SHADER",
    FRAGMENT_SHADER: "FRAGMENT_SHADER",
    FRAMEBUFFER: "FRAMEBUFFER",
    COLOR_ATTACHMENT0: "COLOR_ATTACHMENT0",
    FRAMEBUFFER_COMPLETE: "FRAMEBUFFER_COMPLETE",
    TEXTURE_2D: "TEXTURE_2D",
    TEXTURE_MIN_FILTER: "TEXTURE_MIN_FILTER",
    TEXTURE_MAG_FILTER: "TEXTURE_MAG_FILTER",
    TEXTURE_WRAP_S: "TEXTURE_WRAP_S",
    TEXTURE_WRAP_T: "TEXTURE_WRAP_T",
    LINEAR: "LINEAR",
    CLAMP_TO_EDGE: "CLAMP_TO_EDGE",
    RGBA8: "RGBA8",
    RGBA: "RGBA",
    UNSIGNED_BYTE: "UNSIGNED_BYTE",
    STATIC_DRAW: "STATIC_DRAW",
    FLOAT: "FLOAT",
    ARRAY_BUFFER: "ARRAY_BUFFER",
    DEPTH_TEST: "DEPTH_TEST",
    UNPACK_FLIP_Y_WEBGL: "UNPACK_FLIP_Y_WEBGL",
    TRIANGLE_STRIP: "TRIANGLE_STRIP",
    TEXTURE0: "TEXTURE0",
  };
  const rec = (name: string) => (...args: unknown[]) => { glCalls.push({ name, args }); };
  gl.getParameter = (p: unknown) => {
    if (p === "MAX_TEXTURE_SIZE") return opts.maxTexture ?? 8192;
    if (p === "MAX_VIEWPORT_DIMS") return [opts.maxTexture ?? 8192, opts.maxTexture ?? 8192];
    if (p === "ALIASED_POINT_SIZE_RANGE") return [1, 64];
    return 0;
  };
  gl.createShader = () => ({ kind: "shader" });
  gl.shaderSource = rec("shaderSource");
  gl.compileShader = rec("compileShader");
  gl.getShaderParameter = () => opts.compileOk !== false;
  gl.getShaderInfoLog = () => "mock shader log";
  gl.deleteShader = rec("deleteShader");
  gl.createProgram = () => ({ kind: "program" });
  gl.attachShader = rec("attachShader");
  gl.linkProgram = rec("linkProgram");
  gl.getProgramParameter = () => opts.compileOk !== false;
  gl.getProgramInfoLog = () => "mock program log";
  gl.deleteProgram = rec("deleteProgram");
  gl.createTexture = () => ({ kind: "texture" });
  gl.bindTexture = rec("bindTexture");
  gl.texParameteri = rec("texParameteri");
  gl.texImage2D = rec("texImage2D");
  gl.texSubImage2D = (...args: unknown[]) => {
    if (opts.texThrows) throw new Error("SecurityError: tainted canvas");
    glCalls.push({ name: "texSubImage2D", args });
  };
  gl.deleteTexture = rec("deleteTexture");
  gl.createFramebuffer = () => ({ kind: "fbo" });
  gl.bindFramebuffer = rec("bindFramebuffer");
  gl.framebufferTexture2D = rec("framebufferTexture2D");
  gl.checkFramebufferStatus = () => "FRAMEBUFFER_COMPLETE";
  gl.deleteFramebuffer = rec("deleteFramebuffer");
  gl.createBuffer = () => ({ kind: "buffer" });
  gl.bindBuffer = rec("bindBuffer");
  gl.bufferData = rec("bufferData");
  gl.bufferSubData = rec("bufferSubData");
  gl.blendFunc = rec("blendFunc");
  gl.enable = rec("enable");
  gl.disable = rec("disable");
  gl.deleteBuffer = rec("deleteBuffer");
  gl.createVertexArray = () => ({ kind: "vao" });
  gl.bindVertexArray = rec("bindVertexArray");
  gl.deleteVertexArray = rec("deleteVertexArray");
  gl.enableVertexAttribArray = rec("enableVertexAttribArray");
  gl.vertexAttribPointer = rec("vertexAttribPointer");
  gl.getUniformLocation = () => ({ kind: "uniform" });
  gl.useProgram = rec("useProgram");
  gl.uniform1i = rec("uniform1i");
  gl.uniform2f = rec("uniform2f");
  gl.uniform1fv = rec("uniform1fv");
  gl.uniform1f = rec("uniform1f");
  gl.clearColor = rec("clearColor");
  gl.clear = rec("clear");
  gl.viewport = rec("viewport");
  gl.drawArrays = rec("drawArrays");
  gl.pixelStorei = rec("pixelStorei");
  gl.activeTexture = rec("activeTexture");
  gl.getExtension = () => null;
  gl.deleteTextures = rec("deleteTextures");

  w.HTMLCanvasElement.prototype.getContext = function (this: unknown, type: string) {
    if (type !== "webgl2") return null;
    (gl as { canvas: unknown }).canvas = this;
    return gl;
  };

  const draws = () => glCalls.filter((c) => c.name === "drawArrays").length;
  const uploads = () => glCalls.filter((c) => c.name === "texSubImage2D").length;

  return {
    dom,
    w,
    doc,
    opts,
    gl,
    glCalls,
    draws,
    uploads,
    intervals,
    tickTimers,
    fireFrames,
    advanceFrames: (n: number) => {
      const v = doc.getElementById("zcode-beautify-video") as (HTMLElement & { __frames?: number }) | null;
      if (v) v.__frames = (v.__frames ?? 0) + n;
    },
    setRvfcEnabled,
    frameCbCount: () => frameCbs.size,
    rafCount: () => rafCbs.size,
    tickRaf,
    workerInstances,
    lastWorker,
    emitWorker,
    setHidden,
    isHidden: () => hidden,
    close: () => dom.window.close(),
  };
}
