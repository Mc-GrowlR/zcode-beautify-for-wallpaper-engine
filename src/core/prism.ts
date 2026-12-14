/**
 * Prism 主题 (基于 RMvdesi/obsidian-prism v1.0.8 的视觉规则重写)。
 *
 * This module is the server-side owner of the Prism look:
 *   - `normalizePrism()` validates/merges the persisted option object;
 *   - `PRISM_PRESETS` is the 全效 / 专注 / 节能 scene-preset table (each preset
 *     only lists the fields it owns);
 *   - `buildPrismCss()` bakes both host light and host dark token blocks plus
 *     the Smoked Obsidian component rules into the payload CSS;
 *   - `buildPrismEngineScript()` is the renderer side: follow-model accent,
 *     home glow rAF, pointer ripples, smooth caret, reduced-motion handling and
 *     a destroy path that removes every listener/timer/animation it started.
 *
 * The fixed palette is independent of the wallpaper: when Prism is enabled
 * `buildPayload` skips the Monet token block, while the wallpaper layer,
 * dim/blur, sidebar dim and chat masks keep working.
 */

export type PrismPalette = "obsidian" | "warm" | "crystal" | "alabaster";
export type PrismAccentTone = "follow" | "cobalt" | "iris" | "amber" | "mono";
export type PrismCornerStyle = "sharp" | "balanced" | "soft";
export type PrismChatFont = "default" | "system-sans" | "noto-sans" | "inter" | "harmony" | "custom";
export type PrismCodeFont = "default" | "jetbrains" | "cascadia" | "sfmono" | "custom";
export type PrismAuraStyle = "prism" | "neon";
export type PrismAura = "subtle" | "balanced" | "vivid";
export type PrismMotionLevel = "off" | "subtle" | "standard" | "ultra";
export type PrismConvRipple = "off" | "subtle" | "medium" | "full";

export interface PrismConfig {
  /** Master switch: false keeps the original wallpaper/Monet appearance. */
  enabled: boolean;
  /** Base palette; the host's light/dark mode decides which half applies. */
  palette: PrismPalette;
  accentTone: PrismAccentTone;
  cornerStyle: PrismCornerStyle;
  chatFont: PrismChatFont;
  chatFontCustom: string;
  codeFont: PrismCodeFont;
  codeFontCustom: string;
  codeLigatures: boolean;
  /** 0 / 35 / 70 / 100 — home ambient glow strength. */
  ambientIntensity: 0 | 35 | 70 | 100;
  darkAuraStyle: PrismAuraStyle;
  darkAura: PrismAura;
  motionLevel: PrismMotionLevel;
  homeGlow: boolean;
  homeRipple: boolean;
  convRipple: PrismConvRipple;
  smoothCaret: boolean;
  sidebarCompact: boolean;
  /** Honour the system reduce-motion setting unless this is true. */
  ignoreReducedMotion: boolean;
}

export const DEFAULT_PRISM: PrismConfig = {
  enabled: false,
  palette: "obsidian",
  accentTone: "follow",
  cornerStyle: "balanced",
  chatFont: "default",
  chatFontCustom: "",
  codeFont: "default",
  codeFontCustom: "",
  codeLigatures: false,
  ambientIntensity: 100,
  darkAuraStyle: "prism",
  darkAura: "balanced",
  motionLevel: "ultra",
  homeGlow: true,
  homeRipple: true,
  convRipple: "off",
  smoothCaret: true,
  sidebarCompact: false,
  ignoreReducedMotion: false,
};

/** Scene presets: only the fields listed here change on click. */
export type PrismPresetId = "ultra" | "focus" | "eco";

export const PRISM_PRESETS: Record<PrismPresetId, Partial<PrismConfig>> = {
  // Full Visuals / 全效 (upstream `ultra`; targetFps + mascot have no ZCode落点)
  ultra: {
    motionLevel: "ultra",
    homeRipple: true,
    homeGlow: true,
    sidebarCompact: false,
    smoothCaret: true,
    ambientIntensity: 100,
  },
  // Deep Focus / 专注
  focus: {
    motionLevel: "subtle",
    homeRipple: false,
    homeGlow: false,
    convRipple: "off",
    sidebarCompact: true,
    smoothCaret: true,
    ambientIntensity: 35,
  },
  // Silent Eco / 节能
  eco: {
    motionLevel: "off",
    homeRipple: false,
    homeGlow: false,
    convRipple: "off",
    sidebarCompact: false,
    smoothCaret: false,
    ambientIntensity: 0,
  },
};

const PALETTES: readonly PrismPalette[] = ["obsidian", "warm", "crystal", "alabaster"];
const ACCENT_TONES: readonly PrismAccentTone[] = ["follow", "cobalt", "iris", "amber", "mono"];
const CORNER_STYLES: readonly PrismCornerStyle[] = ["sharp", "balanced", "soft"];
const CHAT_FONTS: readonly PrismChatFont[] = ["default", "system-sans", "noto-sans", "inter", "harmony", "custom"];
const CODE_FONTS: readonly PrismCodeFont[] = ["default", "jetbrains", "cascadia", "sfmono", "custom"];
const AURA_STYLES: readonly PrismAuraStyle[] = ["prism", "neon"];
const AURAS: readonly PrismAura[] = ["subtle", "balanced", "vivid"];
const MOTION_LEVELS: readonly PrismMotionLevel[] = ["off", "subtle", "standard", "ultra"];
const CONV_RIPPLES: readonly PrismConvRipple[] = ["off", "subtle", "medium", "full"];
const AMBIENT_STEPS = [0, 35, 70, 100] as const;

function pickEnum<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

function cleanCustomFont(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\0\r\n]/g, "").slice(0, 160);
}

/**
 * Font-family list sanitiser (same threat model as the upstream font
 * customizer): no CSS metacharacters, at most 8 families, each ≤64 chars and
 * limited to letters/numbers/space/._-. Returns a ready-to-insert CSS string
 * (quoted names + fallback) or "" when nothing usable remains.
 */
export function sanitizeFontFamilyList(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of raw.slice(0, 160).split(",")) {
    if (!segment.trim()) continue;
    if (/[;{}()\\<>`$\r\n\0\x01-\x1f\x7f]|url\s*\(|expression\s*\(|@import|@charset|@font-face|@media|@layer|javascript:|data:/i.test(segment)) continue;
    let name = segment.trim();
    while (name.length >= 2 && ((name[0] === '"' && name[name.length - 1] === '"') || (name[0] === "'" && name[name.length - 1] === "'"))) {
      name = name.slice(1, -1).trim();
    }
    if (/['"]/.test(name)) continue;
    name = name.replace(/\s+/g, " ");
    if (!name || name.length > 64 || !/^[\p{L}\p{N} ._-]+$/u.test(name)) continue;
    if (/^(inherit|initial|unset|revert|revert-layer|default|none|auto)$/i.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`"${name}"`);
    if (out.length >= 8) break;
  }
  return out.join(", ");
}

const CHAT_FALLBACK =
  "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans SC', sans-serif";
const CHAT_FONT_STACKS: Record<Exclude<PrismChatFont, "default" | "custom">, string> = {
  "system-sans": CHAT_FALLBACK,
  "noto-sans": "'Noto Sans SC', 'Noto Sans TC', 'Noto Sans JP', 'Noto Sans KR', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif",
  inter: "'Inter', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei UI', system-ui, -apple-system, sans-serif",
  harmony: "'HarmonyOS Sans SC', 'HarmonyOS Sans', 'MiSans', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei UI', system-ui, sans-serif",
};

const CODE_STACK_DEFAULT = "'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Google Sans Code', Consolas, ui-monospace, monospace";
const CODE_STACKS: Record<Exclude<PrismCodeFont, "default" | "custom">, string> = {
  jetbrains: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, ui-monospace, monospace",
  cascadia: "'Cascadia Code', 'Cascadia Mono', 'Fira Code', Consolas, ui-monospace, monospace",
  sfmono: "'SF Mono', SFMono-Regular, Menlo, Monaco, Consolas, ui-monospace, monospace",
};
const CODE_FALLBACK = "'Cascadia Code', 'JetBrains Mono', 'SF Mono', SFMono-Regular, Menlo, Consolas, ui-monospace, monospace";

/** Merge/clamp a partial Prism patch over the defaults (or a stored object). */
export function normalizePrism(raw?: Partial<PrismConfig> | null): PrismConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const enabled = r.enabled === true;
  let palette = pickEnum(r.palette, PALETTES, DEFAULT_PRISM.palette);
  // Upstream legacy values: `claude` was renamed to `warm`; `host` has no
  // fixed-palette equivalent and degrades to the default obsidian.
  if (r.palette === "claude") palette = "warm";
  if (r.palette === "host") palette = "obsidian";
  const ambientNum = typeof r.ambientIntensity === "number" && Number.isFinite(r.ambientIntensity)
    ? r.ambientIntensity
    : typeof r.ambientIntensity === "string" ? Number(r.ambientIntensity) : DEFAULT_PRISM.ambientIntensity;
  let ambient: PrismConfig["ambientIntensity"] = 100;
  let best = Infinity;
  for (const step of AMBIENT_STEPS) {
    const d = Math.abs(step - ambientNum);
    if (d < best) {
      best = d;
      ambient = step;
    }
  }
  return {
    enabled,
    palette,
    accentTone: pickEnum(r.accentTone, ACCENT_TONES, DEFAULT_PRISM.accentTone),
    cornerStyle: pickEnum(r.cornerStyle, CORNER_STYLES, DEFAULT_PRISM.cornerStyle),
    chatFont: pickEnum(r.chatFont, CHAT_FONTS, DEFAULT_PRISM.chatFont),
    chatFontCustom: cleanCustomFont(r.chatFontCustom),
    codeFont: pickEnum(r.codeFont, CODE_FONTS, DEFAULT_PRISM.codeFont),
    codeFontCustom: cleanCustomFont(r.codeFontCustom),
    codeLigatures: r.codeLigatures === true,
    ambientIntensity: ambient,
    darkAuraStyle: pickEnum(r.darkAuraStyle, AURA_STYLES, DEFAULT_PRISM.darkAuraStyle),
    darkAura: pickEnum(r.darkAura, AURAS, DEFAULT_PRISM.darkAura),
    motionLevel: pickEnum(r.motionLevel, MOTION_LEVELS, DEFAULT_PRISM.motionLevel),
    homeGlow: r.homeGlow !== false,
    homeRipple: r.homeRipple !== false,
    convRipple: pickEnum(r.convRipple, CONV_RIPPLES, DEFAULT_PRISM.convRipple),
    smoothCaret: r.smoothCaret !== false,
    sidebarCompact: r.sidebarCompact === true,
    ignoreReducedMotion: r.ignoreReducedMotion === true,
  };
}

/** Effective palettes for the two host modes (see docs/prism-upstream.md §2). */
export function resolvePrismPair(palette: PrismPalette): { light: PrismPalette; dark: PrismPalette } {
  switch (palette) {
    case "warm":
      return { light: "alabaster", dark: "warm" };
    case "crystal":
      return { light: "crystal", dark: "obsidian" };
    case "alabaster":
      return { light: "alabaster", dark: "warm" };
    case "obsidian":
    default:
      return { light: "crystal", dark: "obsidian" };
  }
}

/* ------------------------------------------------------------------------- *
 * Palette definitions (upstream style.css Obsidian/Warm/Crystal/Alabaster)
 * ------------------------------------------------------------------------- */

interface ModeSpec {
  sidebar: string;
  canvas: string;
  card: string;
  cardSelected: string;
  cardBorder: string;
  border: string;
  foreground: string;
  foregroundSubtle: string;
  foregroundSubtlest: string;
  inverse: string;
  input: string;
  inputBorder: string;
  placeholder: string;
  /** Default primary before the accent tone is applied. */
  primary: string;
  link: string;
  success: string;
  warning: string;
  danger: string;
  menu: string;
  popover: string;
  popoverHeader: string;
  bubble: string;
  inlineCode: string;
  specular: string;
  aura2: string;
  aura3: string;
  scrim: string;
  shadow: string;
}

const SPECS: Record<PrismPalette, ModeSpec> = {
  obsidian: {
    sidebar: "#09090B",
    canvas: "#0E0E11",
    card: "#141418",
    cardSelected: "#1C1C22",
    cardBorder: "rgba(218,228,255,.067)",
    border: "rgba(218,228,255,.051)",
    foreground: "#F2F2F5",
    foregroundSubtle: "#C4C4CE",
    foregroundSubtlest: "#8A8A98",
    inverse: "#0B0B0E",
    input: "#141418",
    inputBorder: "rgba(218,228,255,.09)",
    placeholder: "#626270",
    primary: "#669DF6",
    link: "#8AB4F8",
    success: "#50A37B",
    warning: "#F2B84B",
    danger: "#E5534B",
    menu: "#0D0E12",
    popover: "#17181E",
    popoverHeader: "#1C1D24",
    bubble: "#1A1B21",
    inlineCode: "#1C1E26",
    specular: "rgba(235,243,255,.114)",
    aura2: "#9B72CB",
    aura3: "#FBBC04",
    scrim: "rgba(9,9,11,.74)",
    shadow: "0 20px 46px -14px rgba(0,0,0,.7)",
  },
  warm: {
    sidebar: "#10100F",
    canvas: "#141413",
    card: "#1B1A18",
    cardSelected: "#22201D",
    cardBorder: "rgba(245,240,230,.078)",
    border: "rgba(245,240,230,.055)",
    foreground: "#F2EFE9",
    foregroundSubtle: "#CEC8BC",
    foregroundSubtlest: "#A39E93",
    inverse: "#141413",
    input: "#1B1A18",
    inputBorder: "rgba(245,240,230,.09)",
    placeholder: "#6E6A61",
    primary: "#D97757",
    link: "#E59377",
    success: "#56A87E",
    warning: "#E5A93B",
    danger: "#E5534B",
    menu: "#181614",
    popover: "#191816",
    popoverHeader: "#23211E",
    bubble: "#201E1B",
    inlineCode: "#23211E",
    specular: "rgba(255,248,236,.10)",
    aura2: "#E59377",
    aura3: "#F6BD60",
    scrim: "rgba(0,0,0,.64)",
    shadow: "0 20px 46px -14px rgba(0,0,0,.62)",
  },
  crystal: {
    sidebar: "#E8EEF6",
    canvas: "#F4F7FB",
    card: "#FFFFFF",
    cardSelected: "#EDF3FB",
    cardBorder: "rgba(15,23,42,.15)",
    border: "rgba(15,23,42,.11)",
    foreground: "#0F172A",
    foregroundSubtle: "#334155",
    foregroundSubtlest: "#4B5B73",
    inverse: "#FFFFFF",
    input: "#FFFFFF",
    inputBorder: "rgba(15,23,42,.15)",
    placeholder: "#596880",
    primary: "#2563EB",
    link: "#1D4ED8",
    success: "#059669",
    warning: "#D97706",
    danger: "#DC2626",
    menu: "#FCFDFF",
    popover: "#FFFFFF",
    popoverHeader: "#F8FAFC",
    bubble: "#EAF1FB",
    inlineCode: "#E6EDF7",
    specular: "rgba(255,255,255,.95)",
    aura2: "#7C3AED",
    aura3: "#D97706",
    scrim: "rgba(15,23,42,.36)",
    shadow: "0 18px 38px -12px rgba(15,23,42,.24)",
  },
  alabaster: {
    sidebar: "#EBE6DC",
    canvas: "#F6F4EE",
    card: "#FFFFFF",
    cardSelected: "#F1ECE2",
    cardBorder: "rgba(42,32,20,.157)",
    border: "rgba(42,32,20,.114)",
    foreground: "#1C1814",
    foregroundSubtle: "#3F3830",
    foregroundSubtlest: "#574F45",
    inverse: "#FFFFFF",
    input: "#FFFFFF",
    inputBorder: "rgba(42,32,20,.15)",
    placeholder: "#645B50",
    primary: "#C25934",
    link: "#B54D28",
    success: "#15803D",
    warning: "#D97706",
    danger: "#DC2626",
    menu: "#FDFBF7",
    popover: "#FFFFFF",
    popoverHeader: "#F8F4EC",
    bubble: "#EFECE2",
    inlineCode: "#EAE4D8",
    specular: "rgba(255,255,255,.9)",
    aura2: "#D97757",
    aura3: "#D97706",
    scrim: "rgba(32,24,16,.34)",
    shadow: "0 18px 38px -12px rgba(42,32,20,.2)",
  },
};

interface AccentSpec {
  dark: string;
  light: string;
}

const ACCENTS: Record<Exclude<PrismAccentTone, "follow">, AccentSpec> = {
  cobalt: { dark: "#669DF6", light: "#2563EB" },
  iris: { dark: "#A58AF8", light: "#7C3AED" },
  amber: { dark: "#F2B84B", light: "#D97706" },
  mono: { dark: "#D4D7E0", light: "#334155" },
};

const CORNER_RADII: Record<PrismCornerStyle, { xs: string; sm: string; md: string; lg: string; xl: string; xxl: string; xxxl: string; chip: string }> = {
  sharp: { xs: "2px", sm: "4px", md: "6px", lg: "8px", xl: "10px", xxl: "12px", xxxl: "14px", chip: "4px" },
  balanced: { xs: "4px", sm: "6px", md: "9px", lg: "12px", xl: "16px", xxl: "18px", xxxl: "22px", chip: "8px" },
  soft: { xs: "6px", sm: "8px", md: "12px", lg: "16px", xl: "20px", xxl: "24px", xxxl: "28px", chip: "12px" },
};

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgba(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

function luminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}

/** Readable on-color for an accent fill (WCAG-ish, both directions). */
export function onColor(hex: string): string {
  return luminance(hex) > 0.42 ? "#0B0B0E" : "#FFFFFF";
}

export interface PrismCssOptions {
  /** True only when a wallpaper layer actually paints behind the UI. */
  wallpaperActive: boolean;
  /** Wallpaper dim, mirrored into the existing --zcode-beautify-dim var. */
  dim?: number;
}

/**
 * Bake the Prism token blocks + component rules. Host light/dark is selected
 * with `html:not(.dark)...` / `html.dark,html.theme-zai-dark` so the normal
 * ZCode theme switch re-colours the UI without a re-injection.
 */
export function buildPrismCss(prism: PrismConfig, opts: PrismCssOptions): string {
  const p = normalizePrism(prism);
  const pair = resolvePrismPair(p.palette);
  const wall = opts.wallpaperActive;
  const light = specRows(SPECS[pair.light], p, "light", wall, opts.dim ?? 0);
  const dark = specRows(SPECS[pair.dark], p, "dark", wall, opts.dim ?? 0);
  const radius = CORNER_RADII[p.cornerStyle];
  const radiusRows = [
    `--radius-xs:${radius.xs};--radius-sm:${radius.sm};--radius-md:${radius.md};--radius-lg:${radius.lg};`,
    `--radius-xl:${radius.xl};--radius-2xl:${radius.xxl};--radius-3xl:${radius.xxxl};`,
    `--zb-prism-radius-chip:${radius.chip};`,
  ].join("");
  const lightSel = "html:not(.dark):not(.theme-zai-dark)";
  const darkSel = "html.dark,html.theme-zai-dark";
  const css: string[] = [
    `${lightSel}{${light.join("")}${radiusRows}}`,
    `${darkSel}{${dark.join("")}${radiusRows}}`,
  ];

  const chatStack = resolveChatStack(p);
  const codeStack = resolveCodeStack(p);
  if (codeStack) css.push(`html[data-zb-prism="1"]{--font-mono:${codeStack};--editor-font-family:${codeStack};}`);
  if (chatStack) {
    const SCOPE = 'html[data-zb-prism="1"] :is([data-v4-timeline-scroll],[data-testid="v4-timeline"],[data-v4-timeline-content-column],[data-v4-composer-dock-content],[data-session-id="draft"])';
    css.push(
      `${SCOPE}{--font-sans:${chatStack};}`,
      `${SCOPE} :is(p,li,blockquote,h1,h2,h3,h4,h5,h6,td,th,dt,dd){font-family:${chatStack} !important;}`,
      `html[data-zb-prism="1"] [data-composer-layout] :is([contenteditable="true"],textarea){font-family:${chatStack} !important;}`,
      `${SCOPE} :is(code,pre,kbd,samp,[class*="font-mono"]){font-family:var(--font-mono) !important;}`
    );
  }
  css.push(
    `html[data-zb-prism="1"] :is(pre,code,kbd,samp){font-variant-ligatures:${p.codeLigatures ? "contextual common-ligatures" : "none"};` +
      `font-feature-settings:${p.codeLigatures ? "'liga' 1,'calt' 1" : "'liga' 0,'calt' 0"};}`
  );
  css.push(prismComponentCss(p, wall));
  return css.join("\n");
}

function resolveChatStack(p: PrismConfig): string {
  if (p.chatFont === "default") return "";
  if (p.chatFont === "custom") {
    const custom = sanitizeFontFamilyList(p.chatFontCustom);
    return custom ? `${custom}, ${CHAT_FALLBACK}` : "";
  }
  return CHAT_FONT_STACKS[p.chatFont] ?? "";
}

function resolveCodeStack(p: PrismConfig): string {
  if (p.codeFont === "default") return p.codeLigatures ? CODE_STACK_DEFAULT : "";
  if (p.codeFont === "custom") {
    const custom = sanitizeFontFamilyList(p.codeFontCustom);
    return custom ? `${custom}, ${CODE_FALLBACK}` : "";
  }
  return CODE_STACKS[p.codeFont] ?? "";
}

function specRows(spec: ModeSpec, p: PrismConfig, mode: "light" | "dark", wall: boolean, dim: number): string[] {
  const accent = p.accentTone === "follow" ? null : ACCENTS[p.accentTone];
  const primary = accent ? accent[mode] : `var(--zb-prism-accent,${spec.primary})`;
  const primaryFg = accent ? onColor(accent[mode]) : `var(--zb-prism-on-accent,${onColor(spec.primary)})`;
  const link = accent ? accent[mode] : `var(--zb-prism-accent,${spec.link})`;
  const surf = (hex: string, alpha: number) => (wall ? rgba(hex, alpha) : hex);
  const accentSoft = "color-mix(in srgb, var(--color-primary) 14%, transparent)";
  const accentWash = "color-mix(in srgb, var(--color-primary) 8%, transparent)";
  const specular = mode === "dark" ? spec.specular : spec.specular;
  // Dark host: the native bubble reads as almost the same value as the card,
  // so a native-preset bubble dissolves into the conversation. Lift it onto
  // the selected-card surface and tint it with the accent: still Prism's
  // elevation scale, but visibly separate from the chat background.
  const bubbleSurface = mode === "dark"
    ? `color-mix(in srgb, var(--color-primary) 15%, ${surf(spec.cardSelected, 0.8)})`
    : surf(spec.bubble, 0.6);
  return [
    `--color-background:${wall ? "transparent" : spec.canvas};`,
    `--color-background-alt:${surf(spec.canvas, 0.66)};`,
    `--color-background-win-alt:${surf(spec.sidebar, 0.72)};`,
    `--color-header:${surf(spec.sidebar, 0.74)};`,
    `--color-panel:${surf(spec.sidebar, 0.72)};`,
    `--color-sidebar:${surf(spec.sidebar, 0.7)};`,
    `--color-surface:${surf(spec.card, 0.62)};`,
    `--color-surface-hover:${surf(spec.card, 0.72)};`,
    `--color-hover:${surf(spec.card, 0.72)};`,
    `--color-selected:${accentSoft};`,
    `--color-card:${surf(spec.card, 0.7)};`,
    `--color-card-selected:${surf(spec.cardSelected, 0.8)};`,
    `--color-card-border:${spec.cardBorder};`,
    `--color-popover:${surf(spec.popover, 0.95)};`,
    `--color-popover-foreground:${spec.foreground};`,
    `--color-popover-header:${surf(spec.popoverHeader, 0.96)};`,
    `--color-popover-border:${spec.cardBorder};`,
    `--color-input:${surf(spec.input, 0.56)};`,
    `--color-input-focused:${surf(spec.input, 0.72)};`,
    `--color-input-border:${spec.inputBorder};`,
    `--color-input-border-hover:color-mix(in srgb, var(--color-primary) 34%, ${spec.inputBorder});`,
    `--color-input-border-focused:var(--color-primary);`,
    `--color-user-message-bubble:${bubbleSurface};`,
    `--color-markdown-inline-code:${surf(spec.inlineCode, 0.72)};`,
    `--color-menu:${surf(spec.menu, 0.95)};`,
    `--color-menu-hover:${accentWash};`,
    `--color-foreground:${spec.foreground};`,
    `--color-foreground-subtle:${spec.foregroundSubtle};`,
    `--color-foreground-subtlest:${spec.foregroundSubtlest};`,
    `--color-foreground-inverse:${spec.inverse};`,
    `--color-primary:${primary};`,
    `--color-primary-foreground:${primaryFg};`,
    `--color-brand:${primary};`,
    `--color-secondary:${surf(spec.card, 0.8)};`,
    `--color-accent:${accentSoft};`,
    `--color-border:${spec.border};`,
    `--color-border-hover:color-mix(in srgb, var(--color-primary) 28%, ${spec.border});`,
    `--color-find-highlight:${accentSoft};`,
    `--color-find-highlight-active:${accentWash};`,
    `--color-success:${spec.success};`,
    `--color-success-foreground:${onColor(spec.success)};`,
    `--color-success-surface:${rgba(spec.success, mode === "dark" ? 0.16 : 0.12)};`,
    `--color-success-surface-foreground:${spec.success};`,
    `--color-warning:${spec.warning};`,
    `--color-warning-foreground:${onColor(spec.warning)};`,
    `--color-warning-surface:${rgba(spec.warning, mode === "dark" ? 0.16 : 0.13)};`,
    `--color-warning-surface-foreground:${spec.warning};`,
    `--color-destructive:${spec.danger};`,
    `--color-destructive-foreground:${onColor(spec.danger)};`,
    `--color-destructive-surface:${rgba(spec.danger, mode === "dark" ? 0.17 : 0.1)};`,
    `--color-destructive-surface-foreground:${spec.danger};`,
    `--color-diff-added:${spec.success};`,
    `--color-diff-added-foreground:${spec.success};`,
    `--color-diff-removed:${spec.danger};`,
    `--color-diff-removed-foreground:${spec.danger};`,
    `--color-git-added:${spec.success};`,
    `--color-git-deleted:${spec.danger};`,
    `--color-git-modified:${spec.warning};`,
    `--color-git-renamed:${primary};`,
    `--color-git-untracked:${spec.success};`,
    `--color-git-ignored:${spec.foregroundSubtlest};`,
    `--color-git-descendant:${primary};`,
    `--color-git-none:${spec.foregroundSubtlest};`,
    `--color-scrim:${spec.scrim};`,
    `--zb-prism-border:${spec.border};`,
    `--zb-prism-card-border:${spec.cardBorder};`,
    `--zb-prism-specular:${specular};`,
    `--zb-prism-shadow:${spec.shadow};`,
    `--zb-prism-aura-1:var(--color-primary);`,
    `--zb-prism-aura-2:${spec.aura2};`,
    `--zb-prism-aura-3:${spec.aura3};`,
    `--zb-prism-ambient:${p.ambientIntensity / 100};`,
    `--zb-prism-chat-font:${resolveChatStack(p) || "inherit"};`,
    dim > 0 ? `--zcode-beautify-dim:${dim / 100};` : "",
  ].filter(Boolean);
}

function prismComponentCss(p: PrismConfig, wall: boolean): string {
  const auraMul = p.darkAura === "subtle" ? 0.55 : p.darkAura === "vivid" ? 1.5 : 1;
  const rippleDur = p.convRipple === "full" ? 620 : p.convRipple === "medium" ? 760 : 900;
  return `
html[data-zb-prism="1"] #root :where(button,a,input,select,textarea,[contenteditable="true"],[tabindex]):focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-primary) 72%, transparent) !important;
  outline-offset: 2px !important;
}
/* The composer already paints its own focus frame (border + soft ring); the
   global focus-visible outline added a SECOND colored bar around the text
   input itself. Keep the frame, drop the inner bar. */
html[data-zb-prism="1"] #root :is([data-testid="v4-composer-input"],[data-composer-layout] [contenteditable="true"],[data-composer-layout] textarea):focus,
html[data-zb-prism="1"] #root :is([data-testid="v4-composer-input"],[data-composer-layout] [contenteditable="true"],[data-composer-layout] textarea):focus-visible {
  outline: none !important;
  outline-offset: 0 !important;
}
html[data-zb-prism="1"] #sidebar {
  background: var(--color-sidebar) !important;
  border-right: 1px solid var(--zb-prism-border) !important;
  box-shadow: inset -1px 0 0 rgba(255,255,255,.035), inset 0 1px 0 var(--zb-prism-specular);
  backdrop-filter: blur(14px) saturate(125%);
}
html[data-zb-prism="1"] #sidebar [data-testid^="task-item-"] {
  border-radius: var(--zb-prism-radius-chip, 8px);
  transition: background-color .13s ease, box-shadow .13s ease;
}
html[data-zb-prism="1"] #sidebar [data-testid^="task-item-"]:hover { background: var(--color-hover) !important; }
html[data-zb-prism="1"] #sidebar [data-testid^="task-item-"][class*="bg-selected"] {
  background: var(--color-card-selected) !important;
  box-shadow: inset 2px 0 0 var(--color-primary);
}
html[data-zb-prism="1"][data-zb-prism-compact="1"] #sidebar [data-testid^="task-item-"] { min-height: 22px; padding-top: 1px; padding-bottom: 1px; gap: 4px; }
html[data-zb-prism="1"][data-zb-prism-compact="1"] #sidebar [data-testid^="task-item-"] .text-ui-2xs { display: none; }
html[data-zb-prism="1"][data-zb-prism-compact="1"] #sidebar [data-testid^="task-item-"] span { line-height: 1.25; }
html[data-zb-prism="1"] [data-session-id="draft"] { position: relative; isolation: isolate; }
html[data-zb-prism="1"] [data-session-id="draft"]::before {
  content: ""; position: absolute; inset: 0; z-index: 0; pointer-events: none;
  background:
    radial-gradient(58% 42% at var(--zb-prism-glow-x, 50%) var(--zb-prism-glow-y, 4%),
      color-mix(in srgb, var(--zb-prism-aura-1) calc(26% * var(--zb-prism-ambient, 1) * ${auraMul}), transparent), transparent 72%),
    radial-gradient(42% 34% at 80% 24%,
      color-mix(in srgb, var(--zb-prism-aura-2) calc(18% * var(--zb-prism-ambient, 1) * ${auraMul}), transparent), transparent 76%),
    radial-gradient(30% 26% at 18% 70%,
      color-mix(in srgb, var(--zb-prism-aura-3) calc(10% * var(--zb-prism-ambient, 1) * ${auraMul}), transparent), transparent 78%);
  opacity: calc(.55 + .45 * var(--zb-prism-ambient, 1));
}
html[data-zb-prism="1"][data-zb-prism-aura="neon"] [data-session-id="draft"]::before {
  background:
    radial-gradient(62% 46% at var(--zb-prism-glow-x, 50%) var(--zb-prism-glow-y, 4%),
      color-mix(in srgb, var(--zb-prism-aura-1) calc(30% * var(--zb-prism-ambient, 1) * ${auraMul}), transparent), transparent 72%);
}
html[data-zb-prism="1"] [data-session-id="draft"] button[data-slot="button"]:not([data-testid]) {
  background: color-mix(in srgb, var(--color-card) 78%, transparent) !important;
  border: 1px solid var(--zb-prism-card-border) !important;
  border-radius: var(--zb-prism-radius-chip, 8px) !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular);
}
html[data-zb-prism="1"] [data-session-id="draft"] button[data-slot="button"]:not([data-testid]):hover {
  background: var(--color-hover) !important;
  border-color: color-mix(in srgb, var(--color-primary) 38%, var(--zb-prism-card-border)) !important;
}
html[data-zb-prism="1"] [data-testid="v4-composer"] [data-composer-layout] {
  background-color: var(--color-input) !important;
  border-color: var(--color-input-border) !important;
  border-radius: var(--radius-xl) !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular), 0 12px 32px -18px rgba(0,0,0,.55);
  backdrop-filter: blur(18px) saturate(132%);
}
html[data-zb-prism="1"] [data-testid="v4-composer"] [data-composer-layout]:focus-within {
  border-color: var(--color-input-border-focused) !important;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-primary) 26%, transparent), inset 0 1px 0 var(--zb-prism-specular) !important;
}
html[data-zb-prism="1"] [data-v4-user-input-bubble] {
  background: var(--color-user-message-bubble) !important;
  border: 1px solid color-mix(in srgb, var(--color-primary) 24%, var(--zb-prism-card-border)) !important;
  border-radius: var(--radius-xl) var(--radius-xs) var(--radius-xl) var(--radius-xl) !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular), 0 10px 26px -18px rgba(0,0,0,.55);
  backdrop-filter: blur(12px) saturate(118%);
}
html[data-zb-prism="1"] [data-testid^="chat-tool-call-block"] {
  background: var(--color-card) !important;
  border: 1px solid var(--zb-prism-card-border) !important;
  border-radius: var(--radius-lg) !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular);
  /* The host block is a bare w-full wrapper (0 padding), so the card edge cut
     straight into the summary text and the expanded command body. Breathing
     room inside the background keeps the pill/card readable in both the
     collapsed summary and the expanded output. */
  padding: 6px 12px !important;
  box-sizing: border-box !important;
}
/* Nested frames inside an expanded tool call: the host wraps the detail in a
   panel, then lets the command and output <pre> blocks carry their own card.
   Those pre elements had zero padding and a larger radius than the outer card,
   so the text touched the borders and the nesting read inside-out. Give each
   layer one clear frame: detail 10px, command/output 8px + real padding. */
html[data-zb-prism="1"] [data-testid^="chat-tool-call-block"] [data-testid="execute-detail"] {
  border-color: var(--zb-prism-card-border) !important;
  border-radius: 10px !important;
  padding: 10px 12px !important;
}
html[data-zb-prism="1"] [data-testid^="chat-tool-call-block"] [data-testid="execute-detail"] div[class*="col-span-2"][class*="max-h-"] {
  margin-right: 0 !important;
  max-height: 72px !important;
  padding: 6px 12px !important;
  background: var(--color-card) !important;
  border: 1px solid var(--zb-prism-card-border) !important;
  border-radius: 8px !important;
  box-sizing: border-box !important;
}
html[data-zb-prism="1"] [data-testid^="chat-tool-call-block"] [data-testid="execute-detail"] div[class*="mask-image"][class*="max-h-"] {
  max-height: 120px !important;
  padding: 8px 12px !important;
  background: var(--color-card) !important;
  border: 1px solid var(--zb-prism-card-border) !important;
  border-radius: 8px !important;
  box-sizing: border-box !important;
  -webkit-mask-image: none !important;
  mask-image: none !important;
}
html[data-zb-prism="1"] [data-testid^="chat-tool-call-block"] [data-testid="execute-detail"] div[class*="col-span-2"] pre,
html[data-zb-prism="1"] [data-testid^="chat-tool-call-block"] [data-testid="bash-result-output"] {
  background: transparent !important;
  border: 0 !important;
  border-radius: 0 !important;
  padding: 0 !important;
  margin: 0 !important;
  box-shadow: none !important;
}
html[data-zb-prism="1"] [data-testid="composer-status-row"] button {
  background: color-mix(in srgb, var(--color-card) 76%, transparent) !important;
  border: 1px solid var(--zb-prism-card-border) !important;
  border-radius: 999px !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular);
}
html[data-zb-prism="1"] [data-testid="composer-status-row"] button:hover {
  border-color: color-mix(in srgb, var(--color-primary) 34%, var(--zb-prism-card-border)) !important;
}
html[data-zb-prism="1"] :is([data-v4-timeline-scroll],[data-testid="v4-timeline"],[data-v4-timeline-content-column]) pre {
  background: var(--color-card) !important;
  border: 1px solid var(--zb-prism-card-border) !important;
  border-radius: var(--radius-lg) !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular);
}
html[data-zb-prism="1"] :is([data-v4-timeline-scroll],[data-testid="v4-timeline"],[data-v4-timeline-content-column]) code:not(pre code) {
  border-radius: var(--radius-xs);
  border: 1px solid color-mix(in srgb, var(--zb-prism-card-border) 70%, transparent);
}
html[data-zb-prism="1"] :is([data-v4-timeline-scroll],[data-testid="v4-timeline"],[data-v4-timeline-content-column]) :is(blockquote) {
  border-left: 2px solid color-mix(in srgb, var(--color-primary) 55%, transparent) !important;
  background: color-mix(in srgb, var(--color-primary) 5%, transparent);
  border-radius: 0 var(--radius-md) var(--radius-md) 0;
}
html[data-zb-prism="1"] :is([data-v4-timeline-scroll],[data-testid="v4-timeline"],[data-v4-timeline-content-column]) :is(table) {
  border: 1px solid var(--zb-prism-card-border) !important;
  border-radius: var(--radius-md);
  overflow: hidden;
}
html[data-zb-prism="1"] :is([data-v4-timeline-scroll],[data-testid="v4-timeline"],[data-v4-timeline-content-column]) :is(th) { background: var(--color-card-selected) !important; }
html[data-zb-prism="1"] :is([role="menu"],[role="dialog"],[data-slot="popover-content"],[data-slot="dropdown-menu-content"],[data-slot="dialog-content"]):not(.zu-settings):not(.zu-sub-pop):not(.zu-more-panel):not(.zusage-panel):not(.zb-dd-pop):not(.tip) {
  background-color: var(--color-popover) !important;
  background-image: linear-gradient(180deg, rgba(255,255,255,.045), transparent 52%) !important;
  border: 1px solid var(--color-popover-border) !important;
  border-radius: var(--radius-lg) !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular), ${"var(--zb-prism-shadow)"} !important;
  backdrop-filter: blur(18px) saturate(140%) !important;
}
html[data-zb-prism="1"] [data-radix-popper-content-wrapper] > :is(div,section):not(.zb-dd-pop):not(.tip):not(.zu-settings):not(.zu-sub-pop):not(.zu-more-panel):not(.zusage-panel) {
  background-color: var(--color-popover) !important;
  border: 1px solid var(--color-popover-border) !important;
  border-radius: var(--radius-lg) !important;
  box-shadow: inset 0 1px 0 var(--zb-prism-specular), var(--zb-prism-shadow) !important;
  backdrop-filter: blur(18px) saturate(140%) !important;
}
html[data-zb-prism="1"] :is([role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"]):hover {
  background: var(--color-menu-hover) !important;
}
html[data-zb-prism="1"] [data-testid="chat-model-select-trigger"]:hover,
html[data-zb-prism="1"] [data-testid="chat-context-usage-trigger"]:hover {
  background: color-mix(in srgb, var(--color-primary) 12%, transparent) !important;
}
html[data-zb-prism="1"] [data-testid="chat-context-usage-trigger"] {
  border: 1px solid color-mix(in srgb, var(--color-primary) 22%, transparent) !important;
  border-radius: 999px !important;
}
/* Reasoning/context meters keep their own semantic fill (success/warning/error
   bands); Prism only tints the empty track. */
html[data-zb-prism="1"] [data-testid="composer-thought-meter"] {
  background: color-mix(in srgb, var(--color-primary) 12%, transparent) !important;
}
html[data-zb-prism="1"] .zb-prism-caret {
  position: fixed; left: 0; top: 0; width: 2px; border-radius: 1px;
  background: var(--color-primary); pointer-events: none; opacity: 0;
  transition: transform 70ms linear, height 70ms linear, opacity 90ms linear;
  z-index: 2147483000; box-shadow: 0 0 8px color-mix(in srgb, var(--color-primary) 55%, transparent);
}
html[data-zb-prism="1"][data-zb-prism-motion="off"] .zb-prism-caret { transition: none; }
html[data-zb-prism="1"][data-zb-prism-reduced="1"] .zb-prism-caret { transition: none; }
html[data-zb-prism="1"] .zb-prism-ripple {
  position: fixed; left: 0; top: 0; width: 180px; height: 180px; border-radius: 50%;
  transform: translate(-50%, -50%) scale(.25); pointer-events: none; opacity: 0;
  background: radial-gradient(circle, color-mix(in srgb, var(--color-primary) 34%, transparent), transparent 68%);
  z-index: 2147482999; animation: zb-prism-ripple ${rippleDur}ms cubic-bezier(.16,1,.3,1) forwards;
}
html[data-zb-prism="1"] .zb-prism-ripple[data-kind="conv"] { width: 130px; height: 130px; }
html[data-zb-prism="1"] .zb-prism-ripple[data-strength="subtle"] { width: 110px; height: 110px; animation-duration: 980ms; }
html[data-zb-prism="1"] .zb-prism-ripple[data-strength="full"] { width: 210px; height: 210px; animation-duration: 620ms; }
html[data-zb-prism="1"][data-zb-prism-motion="off"] .zb-prism-ripple,
html[data-zb-prism="1"][data-zb-prism-reduced="1"] .zb-prism-ripple { display: none; animation: none; }
@keyframes zb-prism-ripple {
  from { opacity: .5; transform: translate(-50%, -50%) scale(.25); }
  to { opacity: 0; transform: translate(-50%, -50%) scale(2.6); }
}
`;
}

/* ------------------------------------------------------------------------- *
 * Renderer engine
 * ------------------------------------------------------------------------- */

const MODEL_TONES: Array<[string, string, string]> = [
  // keyword, dark-host accent, light-host accent
  ["claude", "#D97757", "#B8571F"],
  ["anthropic", "#D97757", "#B8571F"],
  ["gemini", "#669DF6", "#2563EB"],
  ["google", "#669DF6", "#2563EB"],
  ["openai", "#67C69C", "#0F8A6D"],
  ["gpt", "#67C69C", "#0F8A6D"],
  ["deepseek", "#6E8BFF", "#3B5BDB"],
  ["grok", "#B6BFCC", "#5B6675"],
  ["xai", "#B6BFCC", "#5B6675"],
  ["qwen", "#8A76FF", "#5546D6"],
  ["tongyi", "#8A76FF", "#5546D6"],
  ["kimi", "#9A7BFF", "#6746E0"],
  ["moonshot", "#9A7BFF", "#6746E0"],
  ["glm", "#6C9BFF", "#2457BF"],
  ["zhipu", "#6C9BFF", "#2457BF"],
  ["llama", "#6C9BFF", "#0866FF"],
  ["mistral", "#F2A65A", "#C95600"],
];

/**
 * Self-contained bootstrap snippet. Runs after the payload CSS is applied;
 * when Prism is disabled it tears down the previous generation and returns.
 * Exposes `window.__zbPrismEngine.frames` (glow rAF counter) so tests can
 * prove the loop stops when motion is off or the window is hidden.
 */
export function buildPrismEngineScript(prism: PrismConfig, snapshotMode = false): string {
  return `(function(){
  var CFG = ${snapshotMode ? "snapshot.prism" : JSON.stringify(normalizePrism(prism))};
  var G = window.__zbPrismEngine || (window.__zbPrismEngine = {});
  var ROOT = document.documentElement;
  var ATTR = 'data-zb-prism';
  var ATTRS = [ATTR,'data-zb-prism-palette','data-zb-prism-accent','data-zb-prism-accent-src','data-zb-prism-corner','data-zb-prism-motion','data-zb-prism-compact','data-zb-prism-lig','data-zb-prism-aura','data-zb-prism-caret','data-zb-prism-reduced'];
  var VARS = ['--zb-prism-accent','--zb-prism-on-accent','--zb-prism-glow-x','--zb-prism-glow-y'];

  G.destroy = function(){
    if (G.raf) { try { cancelAnimationFrame(G.raf); } catch (e) {} G.raf = 0; }
    if (G.glowObs) { G.glowObs.disconnect(); G.glowObs = null; }
    if (G.modelTimer) { clearInterval(G.modelTimer); G.modelTimer = 0; }
    if (G.modelObs) { try { G.modelObs.disconnect(); } catch (e) {} G.modelObs = null; }
    if (G.htmlObs) { try { G.htmlObs.disconnect(); } catch (e) {} G.htmlObs = null; }
    if (G.mq && G.mqHandler) { try { G.mq.removeEventListener('change', G.mqHandler); } catch (e) {} }
    if (G.off) { try { G.off(); } catch (e) {} G.off = null; }
    for (var i = 0; i < ATTRS.length; i++) ROOT.removeAttribute(ATTRS[i]);
    for (var v = 0; v < VARS.length; v++) ROOT.style.removeProperty(VARS[v]);
    var caret = document.getElementById('zb-prism-caret'); if (caret) caret.remove();
    var ripples = document.querySelectorAll('.zb-prism-ripple');
    for (var r = 0; r < ripples.length; r++) ripples[r].remove();
    G.ripples = [];
    G.trig = null;
    G.frames = 0;
  };
  try { G.destroy(); } catch (e) {}
  if (!CFG.enabled) return;

  G.frames = 0;
  G.ripples = [];
  ROOT.setAttribute(ATTR, '1');
  ROOT.setAttribute('data-zb-prism-palette', CFG.palette);
  ROOT.setAttribute('data-zb-prism-accent', CFG.accentTone);
  ROOT.setAttribute('data-zb-prism-corner', CFG.cornerStyle);
  ROOT.setAttribute('data-zb-prism-motion', CFG.motionLevel);
  ROOT.setAttribute('data-zb-prism-compact', CFG.sidebarCompact ? '1' : '0');
  ROOT.setAttribute('data-zb-prism-lig', CFG.codeLigatures ? '1' : '0');
  ROOT.setAttribute('data-zb-prism-aura', CFG.darkAura);

  var mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduced(){ return !!(mq && mq.matches && !CFG.ignoreReducedMotion); }
  function isDark(){ return ROOT.classList.contains('dark') || ROOT.classList.contains('theme-zai-dark'); }
  function hexLum(hex){
    if (!hex || hex.charAt(0) !== '#') return -1;
    var h = hex.slice(1);
    if (h.length === 3) h = h.charAt(0)+h.charAt(0)+h.charAt(1)+h.charAt(1)+h.charAt(2)+h.charAt(2);
    if (h.length !== 6) return -1;
    var r = parseInt(h.slice(0,2),16)/255, g = parseInt(h.slice(2,4),16)/255, b = parseInt(h.slice(4,6),16)/255;
    function f(c){ return c <= 0.04045 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4); }
    return 0.2126*f(r) + 0.7152*f(g) + 0.0722*f(b);
  }
  function onColor(hex){ return hexLum(hex) > 0.42 ? '#0B0B0E' : '#FFFFFF'; }

  var HOST_ACCENT = '';
  try { HOST_ACCENT = (window.__zcodeBeautify && window.__zcodeBeautify.hostAccent) || ''; } catch (e) {}
  if (!HOST_ACCENT) {
    try { HOST_ACCENT = (getComputedStyle(ROOT).getPropertyValue('--color-primary') || '').trim(); } catch (e) {}
    if (window.__zcodeBeautify) window.__zcodeBeautify.hostAccent = HOST_ACCENT;
  }

  var TONES = ${JSON.stringify(MODEL_TONES)};
  function modelAccent(){
    var trig = document.querySelector('[data-testid="chat-model-select-trigger"]');
    if (!trig) return null;
    var raw = ((trig.getAttribute('data-model-current-value') || '') + ' ' + (trig.getAttribute('aria-label') || '')).toLowerCase();
    if (!raw) return null;
    for (var i = 0; i < TONES.length; i++) {
      if (raw.indexOf(TONES[i][0]) >= 0) return isDark() ? TONES[i][1] : TONES[i][2];
    }
    return null;
  }

  function applyAccent(){
    if (CFG.accentTone !== 'follow') {
      ROOT.removeAttribute('data-zb-prism-accent-src');
      ROOT.style.removeProperty('--zb-prism-accent');
      ROOT.style.removeProperty('--zb-prism-on-accent');
      return;
    }
    var hit = modelAccent();
    var color = hit || (/^#[0-9a-fA-F]{6}$/.test(HOST_ACCENT) ? HOST_ACCENT : '');
    if (!color) color = isDark() ? '#669DF6' : '#2563EB';
    ROOT.style.setProperty('--zb-prism-accent', color);
    ROOT.style.setProperty('--zb-prism-on-accent', onColor(color));
    ROOT.setAttribute('data-zb-prism-accent-src', hit ? 'model' : 'host');
  }

  var offFns = [];
  function on(target, ev, fn, opts){
    if (!target || !target.addEventListener) return;
    target.addEventListener(ev, fn, opts);
    offFns.push(function(){ try { target.removeEventListener(ev, fn, opts); } catch (e) {} });
  }
  G.off = function(){ for (var i = 0; i < offFns.length; i++) { try { offFns[i](); } catch (e) {} } offFns = []; };

  // --- follow-model accent: trigger attrs + a low-frequency finder ----------
  function watchTrigger(){
    var trig = document.querySelector('[data-testid="chat-model-select-trigger"]');
    if (!trig) return;
    if (G.trig === trig) return;
    if (G.modelObs) { try { G.modelObs.disconnect(); } catch (e) {} }
    G.trig = trig;
    if (typeof MutationObserver === 'function') {
      G.modelObs = new MutationObserver(function(){ applyAccent(); });
      G.modelObs.observe(trig, { attributes: true, attributeFilter: ['data-model-current-value','aria-label'] });
    }
    applyAccent();
  }
  watchTrigger();
  // The fallback accent must land even when no model trigger exists yet
  // (draft/new-window states) — otherwise follow-model has no colour until a
  // click or the finder interval fires.
  applyAccent();
  G.modelTimer = setInterval(function(){ if (document.hidden) return; watchTrigger(); }, 1500);
  on(document, 'click', function(){ setTimeout(function(){ watchTrigger(); applyAccent(); }, 0); }, true);
  if (typeof MutationObserver === 'function') {
    G.htmlObs = new MutationObserver(function(){ applyAccent(); });
    G.htmlObs.observe(ROOT, { attributes: true, attributeFilter: ['class'] });
  }

  // --- ambient glow drift (the only continuous loop) ------------------------
  var draftSelector = '[data-session-id="draft"]';
  var glowDraft = null;
  var glowEpoch = (window.performance && performance.now) ? performance.now() : Date.now();
  var customGlow = typeof CUSTOM_CSS === 'string' && /--zb-prism-glow-[xy]/.test(CUSTOM_CSS);
  if (customGlow && typeof BUBBLE === 'string') {
    try { customGlow = JSON.parse(BUBBLE).preset === 'custom'; } catch (error) {}
  }
  function stopGlow(){ if (G.raf) { try { cancelAnimationFrame(G.raf); } catch (e) {} G.raf = 0; } }
  function startGlow(){
    if (G.raf || document.hidden || reduced()) return;
    var speed = CFG.motionLevel === 'ultra' ? 0.11 : CFG.motionLevel === 'standard' ? 0.065 : 0.032;
    function step(t){
      if (!G.raf) return;
      if (document.hidden) { G.raf = 0; return; }
      G.frames++;
      var e = (t - glowEpoch) / 1000;
      var x = 50 + Math.sin(e * speed) * 10;
      var y = 5 + Math.cos(e * speed * 0.83) * 6;
      ROOT.style.setProperty('--zb-prism-glow-x', x.toFixed(2) + '%');
      ROOT.style.setProperty('--zb-prism-glow-y', y.toFixed(2) + '%');
      G.raf = requestAnimationFrame(step);
    }
    G.raf = requestAnimationFrame(step);
  }
  function watchDraft(changes){
    if (glowDraft) {
      if (glowDraft.isConnected && glowDraft.matches(draftSelector)) return;
      glowDraft = document.querySelector(draftSelector);
      if (!glowDraft) stopGlow();
      return;
    }
    for (var change of changes) {
      if (change.type === 'attributes') {
        if (change.target.isConnected && change.target.matches(draftSelector)) glowDraft = change.target;
      } else {
        for (var added of change.addedNodes) {
          if (added.nodeType !== 1 || !added.isConnected) continue;
          glowDraft = added.matches(draftSelector) ? added : added.firstElementChild && added.querySelector(draftSelector);
          if (glowDraft) break;
        }
      }
      if (glowDraft) { startGlow(); return; }
    }
  }
  function syncMotion(){
    ROOT.setAttribute('data-zb-prism-reduced', reduced() ? '1' : '0');
    if (G.glowObs) { G.glowObs.disconnect(); G.glowObs = null; }
    glowDraft = null;
    if (document.hidden || reduced() || CFG.motionLevel === 'off' || !CFG.homeGlow || CFG.ambientIntensity === 0 || typeof requestAnimationFrame !== 'function') {
      stopGlow();
      return;
    }
    if (customGlow || typeof MutationObserver !== 'function') { startGlow(); return; }
    glowDraft = document.querySelector(draftSelector);
    G.glowObs = new MutationObserver(watchDraft);
    G.glowObs.observe(ROOT, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-session-id'] });
    if (glowDraft) startGlow();
    else stopGlow();
  }
  syncMotion();
  on(document, 'visibilitychange', syncMotion);
  if (mq) {
    G.mq = mq;
    G.mqHandler = function(){ syncMotion(); };
    try { mq.addEventListener('change', G.mqHandler); } catch (e) {}
  }

  // --- pointer ripples -------------------------------------------------------
  function spawnRipple(e, kind){
    if (!document.body) return;
    var d = document.createElement('span');
    d.className = 'zb-prism-ripple';
    d.setAttribute('data-kind', kind);
    d.setAttribute('data-strength', CFG.convRipple);
    d.style.left = e.clientX + 'px';
    d.style.top = e.clientY + 'px';
    document.body.appendChild(d);
    G.ripples.push(d);
    setTimeout(function(){ if (d.parentNode) d.remove(); var i = G.ripples.indexOf(d); if (i >= 0) G.ripples.splice(i, 1); }, 1100);
  }
  on(document, 'pointerdown', function(e){
    if (reduced() || CFG.motionLevel === 'off') return;
    var t = e.target;
    if (!t || !t.closest) return;
    if (CFG.homeRipple && t.closest('[data-session-id="draft"]')) spawnRipple(e, 'home');
    else if (CFG.convRipple !== 'off' && t.closest('[data-v4-timeline-scroll],[data-testid="v4-timeline"],[data-v4-timeline-content-column]')) spawnRipple(e, 'conv');
  }, true);

  // --- smooth caret ----------------------------------------------------------
  if (CFG.smoothCaret && !reduced() && document.body) {
    var caret = document.createElement('div');
    caret.id = 'zb-prism-caret';
    caret.className = 'zb-prism-caret';
    document.body.appendChild(caret);
    var hide = function(){ caret.style.opacity = '0'; };
    var update = function(){
      if (document.hidden) { hide(); return; }
      var sel = window.getSelection && window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) { hide(); return; }
      var node = sel.anchorNode;
      if (!node) { hide(); return; }
      var el = node.nodeType === 1 ? node : node.parentElement;
      if (!el || !el.closest || !el.closest('[contenteditable="true"]')) { hide(); return; }
      var r = sel.getRangeAt(0).cloneRange();
      r.collapse(true);
      var rect = r.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { hide(); return; }
      var host = el.closest('[contenteditable="true"]');
      var cs = getComputedStyle(host);
      var lh = parseFloat(cs.lineHeight);
      if (!isFinite(lh) || lh <= 0) lh = rect.height || 18;
      caret.style.height = Math.max(10, lh) + 'px';
      caret.style.transform = 'translate3d(' + (rect.left - 1) + 'px,' + (rect.top + (rect.height - lh) / 2) + 'px,0)';
      caret.style.opacity = '1';
    };
    on(document, 'selectionchange', update);
    on(document, 'input', update, true);
    on(window, 'scroll', update, true);
    on(window, 'resize', update);
    ROOT.setAttribute('data-zb-prism-caret', '1');
    setTimeout(update, 60);
  }
  })();`;
}
