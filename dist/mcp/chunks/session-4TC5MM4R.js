import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  DEFAULT_CONFIG,
  applyToZCode,
  buildPayload,
  loadWallpaper,
  normalizeChatLoadLook,
  normalizeChatLook,
  normalizeFabLook,
  normalizeListPaging,
  normalizeTaskSpinnerLook,
  resetZCode
} from "./chunk-3RUFW7XO.js";
import "./chunk-OMUYYJ43.js";
import {
  mergeWallpaperEffects,
  mergeWallpaperRender
} from "./chunk-UBZQNMF5.js";
import {
  normalizePrism
} from "./chunk-GZ34K2E2.js";
import {
  MissingDependencyError,
  getInstallGuide
} from "./chunk-HOFT3JUW.js";
import {
  detectWallpaperType
} from "./chunk-GGDNSB2C.js";
import {
  dataDir,
  loadConfig,
  saveConfig
} from "./chunk-WKPUPYNZ.js";
import {
  serviceName,
  target
} from "./chunk-BHZ63V5U.js";
import "./chunk-MWBJPM45.js";
import "./chunk-MPJSK6NC.js";

// dist/core/session.js
import fs from "node:fs";
import path from "node:path";
async function notifyCodexService(config, action = "refresh") {
  if (target().id !== "codex")
    return;
  const token = serveMediaToken();
  if (!token)
    return;
  const api = "http://127.0.0.1:" + (config.apiPort ?? target().apiPort);
  try {
    const health = await fetch(api + "/api/health", { signal: AbortSignal.timeout(1200), redirect: "error" });
    const info = await health.json();
    if (info.service !== "codex-beautify" || info.cdpPort !== (config.port ?? target().cdpPort))
      return;
    const response = await fetch(api + "/api/" + action, {
      method: "POST",
      headers: { "X-Beautify-Token": token },
      redirect: "error",
      signal: AbortSignal.timeout(15e3)
    });
    if (response.ok)
      return Number((await response.json()).windows ?? 0);
  } catch {
    return void 0;
  }
}
async function applyStored(config) {
  return await notifyCodexService(config) || applyToZCode(config, await buildPayloadFromConfig(config));
}
async function reapplyStored() {
  const config = mergedConfig();
  return applyStored(config);
}
async function applyWallpaper(imagePath, opts) {
  const abs = path.resolve(imagePath);
  if (!fs.existsSync(abs))
    throw new Error(`Image not found: ${abs}`);
  const kind = detectWallpaperType(abs);
  if (kind === "scene" || kind === "video") {
    const result = await applySceneWallpaper(abs, opts);
    return { windows: result.windows, config: result.config };
  }
  const stored = loadConfig();
  const config = { ...baseConfig(opts, stored), mediaType: "image", sceneHash: void 0, sceneVideoUrl: void 0 };
  fs.mkdirSync(dataDir(), { recursive: true });
  const dest = path.join(dataDir(), "wallpaper" + path.extname(abs).toLowerCase());
  if (dest !== abs)
    fs.copyFileSync(abs, dest);
  config.wallpaperPath = dest;
  const assets = await loadWallpaper(dest);
  const payload = buildPayload(config, assets, serveMediaToken());
  saveConfig(config);
  const windows = await notifyCodexService(config) || await applyToZCode(config, payload);
  return { windows, config };
}
function serveMediaToken() {
  try {
    return fs.readFileSync(path.join(dataDir(), "serve.token"), "utf8").trim();
  } catch {
    return "";
  }
}
async function applyColorsOnly(opts) {
  const stored = loadConfig();
  const config = baseConfig(opts, stored);
  saveConfig(config);
  return applyStored(config);
}
function baseConfig(opts, stored) {
  return {
    ...DEFAULT_CONFIG,
    ...stored,
    port: opts.port ?? stored.port ?? target().cdpPort,
    blur: opts.blur ?? stored.blur ?? DEFAULT_CONFIG.blur,
    dim: opts.dim ?? stored.dim ?? DEFAULT_CONFIG.dim,
    sidebarDim: opts.sidebarDim ?? stored.sidebarDim ?? DEFAULT_CONFIG.sidebarDim,
    monet: opts.monet ?? stored.monet ?? DEFAULT_CONFIG.monet,
    wallpaperVisible: opts.wallpaperVisible ?? stored.wallpaperVisible ?? DEFAULT_CONFIG.wallpaperVisible,
    fit: opts.fit ?? stored.fit ?? DEFAULT_CONFIG.fit,
    // Partial bubble patches merge over the stored look so callers (MCP
    // apply_options / the bubble command) can change one aspect — radius only,
    // preset only — without re-sending (and resetting) the rest.
    bubbleLook: opts.bubbleLook ? { ...stored.bubbleLook, ...opts.bubbleLook } : stored.bubbleLook,
    // Chat look merges the same way (masks + column width), then normalizes.
    chatLook: normalizeChatLook(opts.chatLook ? { ...stored.chatLook, ...opts.chatLook } : stored.chatLook),
    // 运行中图标 merges the same way (mode/image/spin/size), then normalizes
    // inside buildPayload where the image reference is resolved too.
    taskSpinnerLook: normalizeTaskSpinnerLook(opts.taskSpinnerLook ? { ...stored.taskSpinnerLook, ...opts.taskSpinnerLook } : stored.taskSpinnerLook),
    // 会话底部加载图标 merges the same way (mode/image/spin/size).
    chatLoadLook: normalizeChatLoadLook(opts.chatLoadLook ? { ...stored.chatLoadLook, ...opts.chatLoadLook } : stored.chatLoadLook),
    // 会话列表分页 merges the same way (initial/step/collapse).
    listPaging: normalizeListPaging(opts.listPaging ? { ...stored.listPaging, ...opts.listPaging } : stored.listPaging),
    // 设置按钮 merges the same way (mode/image/size).
    fabLook: normalizeFabLook(opts.fabLook ? { ...stored.fabLook, ...opts.fabLook } : stored.fabLook),
    // Prism 主题: partial patches merge over the stored object (one slider or
    // palette swatch must not reset the rest), then normalize once.
    prism: opts.prism ? normalizePrism({ ...stored.prism, ...opts.prism }) : stored.prism,
    // 动态壁纸渲染器: field-level merge so a scale-only patch keeps the engine
    // choice; explicit preset values win, manual values become "custom".
    wallpaperRender: mergeWallpaperRender(stored.wallpaperRender, opts.wallpaperRender),
    // 互动粒子: field-level merge; turning it on is the only path that loads
    // a Worker/WASM at runtime.
    wallpaperEffects: mergeWallpaperEffects(stored.wallpaperEffects, opts.wallpaperEffects),
    hybridRender: opts.hybridRender ?? stored.hybridRender ?? true
  };
}
async function applySceneWallpaper(scenePath, opts = {}) {
  const abs = path.resolve(scenePath);
  const { importScene } = await import("./scenePipeline-UTNTY62H.js");
  const scene = await importScene(abs, opts.onProgress ?? (() => void 0));
  const stored = loadConfig();
  const config = baseConfig(opts, stored);
  const apiPort = stored.apiPort ?? target().apiPort;
  const sceneVideoUrl = `http://127.0.0.1:${apiPort}/media/scene/${scene.hash}.mp4`;
  const served = await isServeAlive(apiPort);
  const next = {
    ...config,
    mediaType: "video",
    sceneHash: scene.hash,
    wallpaperPath: scene.loopPath,
    apiPort,
    ...served ? { sceneVideoUrl } : {}
  };
  saveConfig(next);
  if (!served) {
    console.warn("scene loop stored, but serve is not running \u2014 applying the poster frame as a static wallpaper.\nRun `" + serviceName() + " serve --detach` and `refresh_theme` to enable motion.");
    const assets = await loadWallpaper(scene.posterPath);
    const payload = buildPayload({ ...next, sceneVideoUrl: void 0 }, assets, serveMediaToken());
    const windows2 = await applyToZCode({ ...next, sceneVideoUrl: void 0 }, payload);
    return { windows: windows2, config: next, scene, served: false };
  }
  const windows = await applyStored(next);
  return { windows, config: next, scene, served: true };
}
async function isServeAlive(apiPort) {
  try {
    const res = await fetch(`http://127.0.0.1:${apiPort}/api/health`, { signal: AbortSignal.timeout(1200) });
    const body = await res.json();
    return body?.service === serviceName() && (body.target ?? "zcode") === target().id;
  } catch {
    return false;
  }
}
async function resetAppearance(port) {
  const stored = loadConfig();
  const cleared = await notifyCodexService({ ...stored, port: port ?? stored.port }, "reset");
  if (cleared !== void 0)
    return cleared;
  await resetZCode(port ?? stored.port ?? target().cdpPort);
  if (stored.wallpaperPath && fs.existsSync(stored.wallpaperPath) || stored.prism?.enabled === true) {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(path.join(dataDir(), "config.backup.json"), JSON.stringify(stored));
  }
  saveConfig({
    ...stored,
    wallpaperPath: void 0,
    mediaType: void 0,
    sceneHash: void 0,
    sceneVideoUrl: void 0,
    prism: stored.prism ? { ...normalizePrism(stored.prism), enabled: false } : void 0
  });
  return 0;
}
async function buildPayloadFromConfig(config) {
  let assets;
  if (config.mediaType === "video" && config.wallpaperPath && fs.existsSync(config.wallpaperPath)) {
    const posterPath = path.join(path.dirname(config.wallpaperPath), "poster.jpg");
    if (fs.existsSync(posterPath)) {
      assets = await loadWallpaper(posterPath);
    }
    const apiPort = config.apiPort ?? target().apiPort;
    if (!config.sceneVideoUrl && config.sceneHash) {
      config = { ...config, sceneVideoUrl: `http://127.0.0.1:${apiPort}/media/scene/${config.sceneHash}.mp4` };
    }
    return buildPayload(config, assets, serveMediaToken());
  }
  if (config.wallpaperPath && fs.existsSync(config.wallpaperPath)) {
    assets = await loadWallpaper(config.wallpaperPath);
  }
  return buildPayload(config, assets, serveMediaToken());
}
function mergedConfig() {
  return { ...DEFAULT_CONFIG, ...loadConfig(), port: loadConfig().port ?? target().cdpPort };
}
export {
  MissingDependencyError,
  applyColorsOnly,
  applySceneWallpaper,
  applyWallpaper,
  baseConfig,
  buildPayloadFromConfig,
  getInstallGuide,
  reapplyStored,
  resetAppearance
};
