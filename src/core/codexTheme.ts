
import { argbToCss } from "./monet.js";
import type { Theme } from "@material/material-color-utilities";

export interface CodexOverrideOptions {
  dim: number;
  wallpaperVisible: boolean;
}

const LIGHT_SURFACE_TONES = { lowest: 100, low: 96, container: 94, high: 92, highest: 90 };
const DARK_SURFACE_TONES = { lowest: 4, low: 10, container: 12, high: 17, highest: 22 };

const LIGHT_SCRIM = "255,255,255";
const DARK_SCRIM = "18,18,22";

export function buildCodexOverrides(theme: Theme, opts: CodexOverrideOptions): string {
  return `:root,:host{${codexRows(theme, "light", opts).join("")}}\nhtml[data-theme=dark],html.dark{${codexRows(theme, "dark", opts).join("")}}`;
}

export function buildCodexTransparency(opts: { dim: number }): string {
  return `:root,:host{${codexTransparencyRows("light", opts).join("")}}\nhtml[data-theme=dark],html.dark{${codexTransparencyRows("dark", opts).join("")}}`;
}

function codexTransparencyRows(mode: "light" | "dark", opts: { dim: number }): string[] {
  const rgb = mode === "light" ? LIGHT_SCRIM : DARK_SCRIM;
  const baseAlpha = 0.72;
  const panelAlpha = 0.62;
  const inputAlpha = 0.5;
  return [
    `--app-color-background-shell:transparent;`,
    `--app-shell-panel-background:rgba(${rgb},${panelAlpha});`,
    `--app-shell-sidebar-docked-background:rgba(${rgb},${panelAlpha});`,
    `--color-background-composer-surface:rgba(${rgb},${inputAlpha});`,
    `--color-background-user-message:rgba(${rgb},${baseAlpha});`,
    `--color-token-bg-primary:rgba(${rgb},${baseAlpha});`,
    `--color-token-main-surface-primary:rgba(${rgb},${baseAlpha});`,
    opts.dim > 0 ? `--zcode-beautify-dim:${opts.dim / 100};` : "",
  ].filter(Boolean);
}

function codexRows(theme: Theme, mode: "light" | "dark", opts: CodexOverrideOptions): string[] {
  const scheme = mode === "light" ? theme.schemes.light : theme.schemes.dark;
  const tones = mode === "light" ? LIGHT_SURFACE_TONES : DARK_SURFACE_TONES;
  const neutral = theme.palettes.neutral;
  const color = (argb: number, alpha = 1) => argbToCss(argb, alpha);

  const baseAlpha = opts.wallpaperVisible ? 0.72 : 1;
  const panelAlpha = opts.wallpaperVisible ? 0.62 : 1;
  const inputAlpha = opts.wallpaperVisible ? 0.5 : 1;

  return [
    `--app-color-background-shell:${opts.wallpaperVisible ? "transparent" : color(scheme.surface)};`,
    `--app-shell-panel-background:${color(neutral.tone(tones.low), panelAlpha)};`,
    `--app-shell-sidebar-docked-background:${color(neutral.tone(tones.low), panelAlpha)};`,
    `--color-background-composer-surface:${color(neutral.tone(tones.highest), inputAlpha)};`,
    `--color-background-user-message:${color(neutral.tone(tones.container), baseAlpha)};`,
    `--color-token-bg-primary:${color(neutral.tone(tones.container), baseAlpha)};`,
    `--color-token-main-surface-primary:${color(neutral.tone(tones.lowest === 100 ? 98 : 6), baseAlpha)};`,

    `--color-text-user-message:${color(scheme.onSurface)};`,
    `--color-token-text-primary:${color(scheme.onSurface)};`,
    `--color-token-text-secondary:${color(scheme.onSurfaceVariant)};`,
    `--color-token-text-link:${color(scheme.primary)};`,

    `--color-primary:${color(scheme.primary)};`,
    `--color-on-primary:${color(scheme.onPrimary)};`,
    `--color-foreground:${color(scheme.onSurface)};`,
    `--color-surface:${color(neutral.tone(tones.lowest === 100 ? 98 : 6), baseAlpha)};`,
    opts.dim > 0 ? `--zcode-beautify-dim:${opts.dim / 100};` : "",
  ].filter(Boolean);
}


const PRISM_LIGHT = "html:not(.dark):not([data-theme=dark])";
const PRISM_DARK = "html.dark,html[data-theme=dark]";

export function codexPrismBridge(wallpaperVisible: boolean): string {
  const rows = [
    `--app-color-background-shell:var(--color-background);`,
    `--app-shell-panel-background:var(--color-sidebar);`,
    `--app-shell-sidebar-docked-background:var(--color-sidebar);`,
    `--color-background-composer-surface:var(--color-input);`,
    `--color-background-user-message:var(--color-user-message-bubble);`,
    `--color-text-user-message:var(--color-foreground);`,
    `--color-token-bg-primary:var(--color-card);`,
    `--color-token-main-surface-primary:var(--color-surface);`,
    `--color-token-text-primary:var(--color-foreground);`,
    `--color-token-text-secondary:var(--color-foreground-subtle);`,
    `--color-token-text-link:var(--color-primary);`,
  ].join("");
  const shell = wallpaperVisible
    ? `${PRISM_LIGHT},${PRISM_DARK}{--app-color-background-shell:transparent !important;--app-shell-panel-background:var(--color-sidebar) !important;}`
    : "";
  return [
    `${PRISM_LIGHT}{${rows}}`,
    `${PRISM_DARK}{${rows}}`,
    shell,
  ].filter(Boolean).join("\n");
}
