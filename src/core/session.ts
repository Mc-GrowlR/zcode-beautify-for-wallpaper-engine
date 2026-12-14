/**
 * Shared high-level operations used by both the CLI and the MCP server.
 */

import fs from "node:fs";
import path from "node:path";
import { applyToZCode, buildPayload, DEFAULT_CONFIG, loadWallpaper, resetZCode, normalizeChatLoadLook, normalizeChatLook, normalizeFabLook, normalizeListPaging, normalizeTaskSpinnerLook, type BeautifyConfig, type BubbleLookConfig, type ChatLoadLookConfig, type ChatLookConfig, type FabLookConfig, type ListPagingConfig, type TaskSpinnerLookConfig, type BuiltPayload } from "./inject.js";
import { dataDir, loadConfig, saveConfig } from "./launch.js";
import { normalizePrism, type PrismConfig } from "./prism.js";
import { mergeWallpaperRender, mergeWallpaperEffects, type WallpaperRenderConfig, type WallpaperEffectsConfig } from "./wallpaperRender.js";
import { serviceName, target } from "./target.js";
import { detectWallpaperType } from "./wallpaperType.js";
import { importScene, MissingDependencyError, type SceneImportResult } from "./scenePipeline.js";
import { getInstallGuide } from "./dependencyCheck.js";

export interface ApplyOptions {
  port?: number;
  blur?: number;
  dim?: number;
  /** Extra sidebar-only darkening (侧边栏压暗), 0-100. */
  sidebarDim?: number;
  monet?: boolean;
  wallpaperVisible?: boolean;
  fit?: "cover" | "contain" | "smart";
  /** User message bubble look (聊天气泡); merged over the stored config. */
  bubbleLook?: Partial<BubbleLookConfig>;
  /** Session-list running indicator look (运行中图标); merged over the stored config. */
  taskSpinnerLook?: Partial<TaskSpinnerLookConfig>;
  /** Conversation-footer loading icon (会话底部加载图标); merged over the stored config. */
  chatLoadLook?: Partial<ChatLoadLookConfig>;
  /** Chat-area look patch (聊天界面); merged over the stored config. */
  chatLook?: Partial<ChatLookConfig>;
  /** Sidebar session-list paging patch (会话列表分页); merged over the stored config. */
  listPaging?: Partial<ListPagingConfig>;
  /** Panel-opener FAB look patch (设置按钮); merged over the stored config. */
  fabLook?: Partial<FabLookConfig>;
  /** Prism 主题 patch; merged over the stored object (engine owns validation). */
  prism?: Partial<PrismConfig>;
  /** 动态壁纸渲染器 patch (native/auto/webgl2 + scale/maxFps/preset). */
  wallpaperRender?: Partial<WallpaperRenderConfig>;
  /** 互动粒子 patch (enabled/count/backend/debug). */
  wallpaperEffects?: Partial<WallpaperEffectsConfig>;
  /** 混合渲染总闸 (default on); false forces native. */
  hybridRender?: boolean;
}

async function notifyCodexService(config: Partial<BeautifyConfig>, action = "refresh"): Promise<number | undefined> {
  if (target().id !== "codex") return;
  const token = serveMediaToken();
  if (!token) return;
  const api = "http://127.0.0.1:" + (config.apiPort ?? target().apiPort);
  try {
    const health = await fetch(api + "/api/health", { signal: AbortSignal.timeout(1200), redirect: "error" });
    const info = await health.json() as { service?: string, cdpPort?: number };
    if (info.service !== "codex-beautify" || info.cdpPort !== (config.port ?? target().cdpPort)) return;
    const response = await fetch(api + "/api/" + action, {
      method: "POST", headers: {"X-Beautify-Token":token}, redirect:"error", signal:AbortSignal.timeout(15000),
    });
    if (response.ok) return Number((await response.json() as {windows?: number}).windows ?? 0);
  } catch { return undefined; }
}

async function applyStored(config: BeautifyConfig) {
  return await notifyCodexService(config) || applyToZCode(config, await buildPayloadFromConfig(config));
}

/** Applies (or refreshes) the theme using the stored config. */
export async function reapplyStored(): Promise<number> {
  const config = mergedConfig();
  return applyStored(config);
}

export async function applyWallpaper(imagePath: string, opts: ApplyOptions): Promise<{ windows: number; config: BeautifyConfig }> {
  const abs = path.resolve(imagePath);
  if (!fs.existsSync(abs)) throw new Error(`Image not found: ${abs}`);

  // Scene and video wallpapers route through the render pipeline and end up
  // as a loop video + Monet theme from the poster frame.
  const kind = detectWallpaperType(abs);
  if (kind === "scene" || kind === "video") {
    const result = await applySceneWallpaper(abs, opts);
    return { windows: result.windows, config: result.config };
  }

  const stored = loadConfig();
  const config: BeautifyConfig = { ...baseConfig(opts, stored), mediaType: "image", sceneHash: undefined, sceneVideoUrl: undefined };

  // Keep a copy of the wallpaper inside the data dir so the theme survives
  // the original file being moved/deleted.
  fs.mkdirSync(dataDir(), { recursive: true });
  const dest = path.join(dataDir(), "wallpaper" + path.extname(abs).toLowerCase());
  if (dest !== abs) fs.copyFileSync(abs, dest);

  config.wallpaperPath = dest;
  const assets = await loadWallpaper(dest);
  const payload = buildPayload(config, assets, serveMediaToken());
  // Persist first: even if the app is not running yet, `launch` + `refresh_theme`
  // can pick the stored theme up later.
  saveConfig(config);

  const windows = await notifyCodexService(config) || await applyToZCode(config, payload);
  return { windows, config };
}

/** The running serve's per-start token (read from disk). Injected media URLs
 *  must carry ?t= — the serve auth gate 401s a bare <video>/background-image
 *  URL, which reads as a blank/black wallpaper. */
function serveMediaToken(): string {
  try {
    return fs.readFileSync(path.join(dataDir(), "serve.token"), "utf8").trim();
  } catch {
    return "";
  }
}

export async function applyColorsOnly(opts: ApplyOptions): Promise<number> {
  const stored = loadConfig();
  const config = baseConfig(opts, stored);
  saveConfig(config);
  return applyStored(config);
}

/** Merges ApplyOptions over the stored config (CLI/MCP flags win). Exported
 *  for tests: the partial-bubble merge semantics live here, and exercising
 *  them needs neither a running ZCode nor a data dir. */
export function baseConfig(opts: ApplyOptions, stored: Partial<BeautifyConfig>): BeautifyConfig {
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
    chatLook: normalizeChatLook(
      opts.chatLook ? { ...stored.chatLook, ...opts.chatLook } : stored.chatLook
    ),
    // 运行中图标 merges the same way (mode/image/spin/size), then normalizes
    // inside buildPayload where the image reference is resolved too.
    taskSpinnerLook: normalizeTaskSpinnerLook(
      opts.taskSpinnerLook ? { ...stored.taskSpinnerLook, ...opts.taskSpinnerLook } : stored.taskSpinnerLook
    ),
    // 会话底部加载图标 merges the same way (mode/image/spin/size).
    chatLoadLook: normalizeChatLoadLook(
      opts.chatLoadLook ? { ...stored.chatLoadLook, ...opts.chatLoadLook } : stored.chatLoadLook
    ),
    // 会话列表分页 merges the same way (initial/step/collapse).
    listPaging: normalizeListPaging(
      opts.listPaging ? { ...stored.listPaging, ...opts.listPaging } : stored.listPaging
    ),
    // 设置按钮 merges the same way (mode/image/size).
    fabLook: normalizeFabLook(
      opts.fabLook ? { ...stored.fabLook, ...opts.fabLook } : stored.fabLook
    ),
    // Prism 主题: partial patches merge over the stored object (one slider or
    // palette swatch must not reset the rest), then normalize once.
    prism: opts.prism ? normalizePrism({ ...stored.prism, ...opts.prism }) : stored.prism,
    // 动态壁纸渲染器: field-level merge so a scale-only patch keeps the engine
    // choice; explicit preset values win, manual values become "custom".
    wallpaperRender: mergeWallpaperRender(stored.wallpaperRender, opts.wallpaperRender),
    // 互动粒子: field-level merge; turning it on is the only path that loads
    // a Worker/WASM at runtime.
    wallpaperEffects: mergeWallpaperEffects(stored.wallpaperEffects, opts.wallpaperEffects),
    hybridRender: opts.hybridRender ?? stored.hybridRender ?? true,
  };
}

/**
 * Imports a Wallpaper Engine scene and applies it as an animated wallpaper.
 * The loop video is served from the serve-mode media endpoint; without a
 * running serve the poster frame is applied as a static wallpaper instead,
 * with an install hint rather than a silent failure.
 */
export async function applySceneWallpaper(
  scenePath: string,
  opts: ApplyOptions & { onProgress?: (stage: string, detail?: string) => void } = {},
): Promise<{ windows: number; config: BeautifyConfig; scene: SceneImportResult; served: boolean }> {
  const abs = path.resolve(scenePath);
  const { importScene } = await import("./scenePipeline.js");

  const scene = await importScene(abs, opts.onProgress ?? (() => undefined));
  const stored = loadConfig();
  const config = baseConfig(opts, stored);
  const apiPort = stored.apiPort ?? target().apiPort;
  const sceneVideoUrl = `http://127.0.0.1:${apiPort}/media/scene/${scene.hash}.mp4`;

  // Serve must be reachable for the renderer to stream the loop; otherwise
  // fall back to the poster frame and tell the user how to get motion.
  const served = await isServeAlive(apiPort);

  const next: BeautifyConfig = {
    ...config,
    mediaType: "video",
    sceneHash: scene.hash,
    wallpaperPath: scene.loopPath,
    apiPort,
    ...(served ? { sceneVideoUrl } : {}),
  };
  saveConfig(next);

  if (!served) {
    console.warn(
      "scene loop stored, but serve is not running — applying the poster frame as a static wallpaper.\n" +
        "Run `" + serviceName() + " serve --detach` and `refresh_theme` to enable motion.",
    );
    const assets = await loadWallpaper(scene.posterPath);
    const payload = buildPayload({ ...next, sceneVideoUrl: undefined }, assets, serveMediaToken());
    const windows = await applyToZCode({ ...next, sceneVideoUrl: undefined }, payload);
    return { windows, config: next, scene, served: false };
  }

  const windows = await applyStored(next);
  return { windows, config: next, scene, served: true };
}

async function isServeAlive(apiPort: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${apiPort}/api/health`, { signal: AbortSignal.timeout(1200) });
    const body = (await res.json()) as { service?: string; target?: string };
    return body?.service === serviceName() && (body.target ?? "zcode") === target().id;
  } catch {
    return false;
  }
}

export { MissingDependencyError, getInstallGuide };

export async function resetAppearance(port?: number): Promise<number> {
  const stored = loadConfig();
  const cleared = await notifyCodexService({ ...stored, port: port ?? stored.port }, "reset");
  if (cleared !== undefined) return cleared;
  await resetZCode(port ?? stored.port ?? target().cdpPort);
  // Match the serve-side reset contract: keep a backup for /api/restore (a
  // Prism-only look is restorable even without a wallpaper), clear the
  // wallpaper fields, and leave Prism. normalizePrism keeps the other options
  // so re-enabling later starts from the user's last choices.
  if ((stored.wallpaperPath && fs.existsSync(stored.wallpaperPath)) || stored.prism?.enabled === true) {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(path.join(dataDir(), "config.backup.json"), JSON.stringify(stored));
  }
  saveConfig({
    ...stored,
    wallpaperPath: undefined,
    mediaType: undefined,
    sceneHash: undefined,
    sceneVideoUrl: undefined,
    prism: stored.prism ? { ...normalizePrism(stored.prism), enabled: false } : undefined,
  });
  return 0;
}

export async function buildPayloadFromConfig(config: BeautifyConfig): Promise<BuiltPayload> {
  let assets;
  if (config.mediaType === "video" && config.wallpaperPath && fs.existsSync(config.wallpaperPath)) {
    // Monet colors come from the poster frame; the loop video streams via HTTP.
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

function mergedConfig(): BeautifyConfig {
  return { ...DEFAULT_CONFIG, ...loadConfig(), port: loadConfig().port ?? target().cdpPort };
}
