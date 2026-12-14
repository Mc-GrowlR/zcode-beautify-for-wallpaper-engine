/**
 * Optional WebGL2 wallpaper renderer — configuration, presets and the
 * eligibility decision. The injected engine itself lives in
 * ./wallpaperWebgl.ts; everything here is pure (no DOM, no Node APIs) so the
 * serve sanitizers, the panel, the CLI and the tests share one source of
 * truth for validation.
 *
 * The native <video> stays the one and only playback source. WebGL2 is a
 * *display* experiment for blurred dynamic wallpapers: it can only paint when
 * a video is actually playing behind the UI, the effective blur is > 0 and the
 * fit resolves to cover. Everything else keeps the stock pipeline.
 */

/** Build stamp of the injected WebGL engine (bump with any engine change). */
export const WALLPAPER_RENDER_VER = "17";

export type WallpaperRenderEngine = "native" | "auto" | "webgl2";
export type WallpaperRenderPreset = "quality" | "balanced" | "eco" | "custom";
export type WallpaperRenderScale = 1 | 0.75 | 0.5;
export type WallpaperRenderMaxFps = 0 | 60 | 30 | 24;

export interface WallpaperRenderConfig {
  /** native = stock <video>; auto = engine only where §7 proved a gain;
   *  webgl2 = manual trial (still falls back on any failure). */
  engine: WallpaperRenderEngine;
  /** Work-texture precision (width and height scale together). */
  scale: WallpaperRenderScale;
  /** Draw-rate cap; 0 = follow every available video frame. */
  maxFps: WallpaperRenderMaxFps;
  /** quality/balanced/eco pin scale+maxFps; custom keeps the two fields. */
  preset: WallpaperRenderPreset;
}

export const RENDER_ENGINES: readonly WallpaperRenderEngine[] = ["native", "auto", "webgl2"];
export const RENDER_PRESETS = ["quality", "balanced", "eco", "custom"] as const;
export const RENDER_SCALES: readonly WallpaperRenderScale[] = [1, 0.75, 0.5];
export const RENDER_MAX_FPS: readonly WallpaperRenderMaxFps[] = [0, 60, 30, 24];

/** Preset table: 画质优先 100% 不限帧, 均衡 75% 不限帧, 节能 50% 且 ≤30 fps. */
export const PRESET_VALUES: Record<Exclude<WallpaperRenderPreset, "custom">, { scale: WallpaperRenderScale; maxFps: WallpaperRenderMaxFps }> = {
  quality: { scale: 1, maxFps: 0 },
  balanced: { scale: 0.75, maxFps: 0 },
  eco: { scale: 0.5, maxFps: 30 },
};

export const DEFAULT_WALLPAPER_RENDER: WallpaperRenderConfig = {
  engine: "native",
  scale: 0.75,
  maxFps: 0,
  preset: "balanced",
};

/**
 * Whether `auto` may engage on this build. It stays false until the §7 paired
 * measurements show a repeatable gain on at least two hardware classes; until
 * then auto resolves to native everywhere and only the manual `webgl2` trial
 * reaches the engine. Flipping this constant (with benchmark evidence in
 * reports/wallpaper-webgl2-benchmark.md) is the whole rollout switch.
 */
export const AUTO_WEBGL2_APPROVED = false;

function asScale(v: unknown): WallpaperRenderScale | undefined {
  return v === 1 || v === 0.75 || v === 0.5 ? v : undefined;
}

function asMaxFps(v: unknown): WallpaperRenderMaxFps | undefined {
  return v === 0 || v === 60 || v === 30 || v === 24 ? v : undefined;
}

function asEngine(v: unknown): WallpaperRenderEngine | undefined {
  return v === "native" || v === "auto" || v === "webgl2" ? v : undefined;
}

/** Preset whose table exactly matches the pair, if any. */
export function presetForValues(scale: WallpaperRenderScale, maxFps: WallpaperRenderMaxFps): WallpaperRenderPreset {
  for (const id of ["quality", "balanced", "eco"] as const) {
    const v = PRESET_VALUES[id];
    if (v.scale === scale && v.maxFps === maxFps) return id;
  }
  return "custom";
}

/**
 * Clamp a stored/partial config. Invalid fields fall back to their defaults;
 * a non-custom preset is authoritative for scale/maxFps (so a hand-edited
 * config cannot claim "eco" with 100%/unlimited). When no preset arrives but
 * scale/maxFps do, the pair decides: an exact preset match adopts that preset,
 * anything else becomes custom.
 */
export function normalizeWallpaperRender(raw?: Partial<WallpaperRenderConfig> | null): WallpaperRenderConfig {
  const engine = asEngine(raw?.engine) ?? DEFAULT_WALLPAPER_RENDER.engine;
  const presetRaw = raw?.preset;
  const scale = asScale(raw?.scale);
  const maxFps = asMaxFps(raw?.maxFps);
  if (presetRaw === "quality" || presetRaw === "balanced" || presetRaw === "eco") {
    return { engine, preset: presetRaw, ...PRESET_VALUES[presetRaw] };
  }
  if (presetRaw === "custom") {
    return { engine, preset: "custom", scale: scale ?? 0.75, maxFps: maxFps ?? 0 };
  }
  // No explicit preset: infer from the values that were actually provided.
  if (scale !== undefined || maxFps !== undefined) {
    const s = scale ?? 0.75;
    const f = maxFps ?? 0;
    return { engine, preset: presetForValues(s, f), scale: s, maxFps: f };
  }
  return { engine, scale: DEFAULT_WALLPAPER_RENDER.scale, maxFps: DEFAULT_WALLPAPER_RENDER.maxFps, preset: DEFAULT_WALLPAPER_RENDER.preset };
}

/** Field-level sanitizer for PATCH-style writes: only valid provided fields. */
export function sanitizeWallpaperRenderPatch(raw: unknown): Partial<WallpaperRenderConfig> {
  const out: Partial<WallpaperRenderConfig> = {};
  if (!raw || typeof raw !== "object") return out;
  const body = raw as Record<string, unknown>;
  const engine = asEngine(body.engine);
  if (engine !== undefined) out.engine = engine;
  if (body.preset === "quality" || body.preset === "balanced" || body.preset === "eco" || body.preset === "custom") {
    out.preset = body.preset;
  }
  const scale = asScale(body.scale);
  if (scale !== undefined) out.scale = scale;
  const maxFps = asMaxFps(body.maxFps);
  if (maxFps !== undefined) out.maxFps = maxFps;
  return out;
}

/**
 * Merge a patch over a stored config. A patch that only changes scale/maxFps
 * (no preset) turns the result into the matching preset or custom — "手动改
 * 数值转为自定义". An explicit preset always wins over carried-over numbers.
 */
export function mergeWallpaperRender(
  stored?: Partial<WallpaperRenderConfig> | null,
  patch?: Partial<WallpaperRenderConfig> | null,
): WallpaperRenderConfig {
  const base = normalizeWallpaperRender(stored);
  if (!patch) return base;
  const clean = sanitizeWallpaperRenderPatch(patch);
  const next: Partial<WallpaperRenderConfig> = { ...base, ...clean };
  if (clean.preset === undefined && (clean.scale !== undefined || clean.maxFps !== undefined)) {
    const s = clean.scale ?? base.scale;
    const f = clean.maxFps ?? base.maxFps;
    next.preset = presetForValues(s, f);
    next.scale = s;
    next.maxFps = f;
    return normalizeWallpaperRender({ ...next, preset: "custom" });
  }
  return normalizeWallpaperRender(next);
}

/**
 * 互动粒子特效 (interactive particles). Off by default: when disabled the
 * engine never starts a Worker and never fetches WASM. `backend` selects the
 * computation path; the ACTUAL backend/reason stays window-local (state()).
 */
export type ParticleEffectBackend = "auto" | "wasm" | "js";

export interface WallpaperEffectsConfig {
  /** 0 = off (default). Turning it on is the only way a Worker/WASM loads. */
  enabled: 0 | 1;
  /** Particle count, 100..20000. */
  count: number;
  /** auto: SIMD wasm → scalar wasm → JS worker; wasm: SIMD → scalar;
   *  js: JavaScript worker only (benchmark / troubleshooting). */
  backend: ParticleEffectBackend;
  /** Low-frequency diagnostics on the panel (0 = off, the default). */
  debug: 0 | 1;
}

export const DEFAULT_WALLPAPER_EFFECTS: WallpaperEffectsConfig = {
  enabled: 0,
  count: 1000,
  backend: "auto",
  debug: 0,
};

export const EFFECT_MIN_PARTICLES = 100;
export const EFFECT_MAX_PARTICLES = 20_000;

export function normalizeWallpaperEffects(raw?: Partial<WallpaperEffectsConfig> | null): WallpaperEffectsConfig {
  const enabledRaw = raw?.enabled as unknown;
  const enabled = enabledRaw === 1 || enabledRaw === true ? 1 : 0;
  const countRaw = typeof raw?.count === "number" && Number.isFinite(raw.count) ? Math.round(raw.count) : 1000;
  const count = Math.max(EFFECT_MIN_PARTICLES, Math.min(EFFECT_MAX_PARTICLES, countRaw));
  const backend: ParticleEffectBackend = raw?.backend === "wasm" || raw?.backend === "js" ? raw.backend : "auto";
  const debugRaw = raw?.debug as unknown;
  const debug = debugRaw === 1 || debugRaw === true ? 1 : 0;
  return { enabled: enabled as 0 | 1, count, backend, debug: debug as 0 | 1 };
}

/** Field-level sanitizer for PATCH-style writes (invalid fields are ignored). */
export function sanitizeWallpaperEffectsPatch(raw: unknown): Partial<WallpaperEffectsConfig> {
  const out: Partial<WallpaperEffectsConfig> = {};
  if (!raw || typeof raw !== "object") return out;
  const body = raw as Record<string, unknown>;
  if (body.enabled === 1 || body.enabled === true) out.enabled = 1;
  else if (body.enabled === 0 || body.enabled === false) out.enabled = 0;
  if (typeof body.count === "number" && Number.isFinite(body.count)) {
    out.count = Math.max(EFFECT_MIN_PARTICLES, Math.min(EFFECT_MAX_PARTICLES, Math.round(body.count)));
  }
  if (body.backend === "auto" || body.backend === "wasm" || body.backend === "js") out.backend = body.backend;
  if (body.debug === 1 || body.debug === true) out.debug = 1;
  else if (body.debug === 0 || body.debug === false) out.debug = 0;
  return out;
}

export function mergeWallpaperEffects(
  stored?: Partial<WallpaperEffectsConfig> | null,
  patch?: unknown,
): WallpaperEffectsConfig {
  return normalizeWallpaperEffects({ ...normalizeWallpaperEffects(stored), ...sanitizeWallpaperEffectsPatch(patch) });
}

export interface WallpaperEffectsContext {
  appId: string;
  hasVideo: boolean;
  fit: "cover" | "contain";
  /** The GL pipeline itself is allowed (see resolveWallpaperRender). */
  renderAttempt: boolean;
}

export function resolveWallpaperEffects(
  cfg: WallpaperEffectsConfig,
  ctx: WallpaperEffectsContext,
): { allow: boolean; code: string } {
  if (cfg.enabled !== 1) return { allow: false, code: "effects-disabled" };
  if (ctx.appId !== "zcode" && ctx.appId !== "codex") return { allow: false, code: "target-not-zcode" };
  if (!ctx.hasVideo) return { allow: false, code: "no-video" };
  if (ctx.fit !== "cover") return { allow: false, code: "fit-not-cover" };
  if (!ctx.renderAttempt) return { allow: false, code: "render-unavailable" };
  if (cfg.count < EFFECT_MIN_PARTICLES) return { allow: false, code: "no-particles" };
  return { allow: true, code: "" };
}

/** Effects config the injected payload carries (URLs tokenized by buildPayload). */
export interface WallpaperEffectsPayload extends WallpaperEffectsConfig {
  allow: boolean;
  code: string;
  /** Tokenized serve URLs (only when allow; empty otherwise). */
  simdUrl: string;
  scalarUrl: string;
  /** Deterministic seed for this injection (bench overrides it). */
  seed: number;
}

export interface WallpaperRenderContext {
  /** Target app id ("zcode" | "workbuddy"). */
  appId: string;
  /** True for the update-status window. */
  isUpdateWindow?: boolean;
  /** A loop video is actually present in this payload. */
  hasVideo: boolean;
  /** Effective blur (day/night schedule already applied). */
  blur: number;
  /** Resolved fit (cover/contain). */
  fit: "cover" | "contain";
  /** 互动粒子 enabled: a blur=0 direct pass is then still allowed. */
  effectsEnabled?: boolean;
}

export interface WallpaperRenderDecision {
  /** Should the engine be allowed to try in this window? */
  attempt: boolean;
  /** Stable reason code, surfaced by the panel/tests. */
  code: string;
}

/**
 * The single eligibility rule used by buildPayload and re-checked by the
 * injected engine. `code` is empty only when attempt is true.
 */
export function resolveWallpaperRender(
  cfg: WallpaperRenderConfig,
  ctx: WallpaperRenderContext,
): WallpaperRenderDecision {
  if (cfg.engine === "native") return { attempt: false, code: "engine-native" };
  if (ctx.appId !== "zcode" && ctx.appId !== "codex") return { attempt: false, code: "target-not-zcode" };
  if (ctx.isUpdateWindow) return { attempt: false, code: "update-window" };
  if (!ctx.hasVideo) return { attempt: false, code: "no-video" };
  if (ctx.fit !== "cover") return { attempt: false, code: "fit-not-cover" };
  if (!(ctx.blur > 0) && !ctx.effectsEnabled) return { attempt: false, code: "no-blur" };
  if (cfg.engine === "auto" && !AUTO_WEBGL2_APPROVED) {
    return { attempt: false, code: "auto-unverified" };
  }
  return { attempt: true, code: "" };
}

/** Render config the injected payload carries (allow is resolved serve-side). */
export interface WallpaperRenderPayload extends WallpaperRenderConfig {
  allow: boolean;
  /** Effective blur radius in CSS px (0 for the test-only direct pass). */
  blurPx: number;
  /** Why the engine was not allowed (empty when allow). */
  code: string;
}
