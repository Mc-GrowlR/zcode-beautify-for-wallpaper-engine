import { themeFromSourceColor, argbFromRgb } from "@material/material-color-utilities";
import { buildCodexOverrides, buildCodexTransparency, codexPrismBridge } from "../../src/core/codexTheme.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}

const theme = themeFromSourceColor(argbFromRgb(42, 96, 153));

{
  const wall = buildCodexOverrides(theme, { dim: 25, wallpaperVisible: true });
  check("Monet light block targets :root,:host", wall.includes(":root,:host{"));
  check("Monet dark block targets .dark", wall.includes("html[data-theme=dark],html.dark{"));
  check("有壁纸 → 壳背景透明", wall.includes("--app-color-background-shell:transparent;"));
  check("有壁纸 → 面板/侧栏半透明", wall.includes("--app-shell-panel-background:rgba(") && wall.includes("--app-shell-sidebar-docked-background:rgba("));
  check("有壁纸 → 输入框半透明", wall.includes("--color-background-composer-surface:rgba("));
  check("有壁纸 → 用户消息表面半透明", wall.includes("--color-background-user-message:rgba("));
  check("Codex 原生变量全部落位",
    wall.includes("--color-token-bg-primary:") && wall.includes("--color-token-main-surface-primary:") &&
    wall.includes("--color-token-text-primary:") && wall.includes("--color-token-text-secondary:") &&
    wall.includes("--color-token-text-link:") && wall.includes("--color-text-user-message:"));
  check("气泡兼容变量保留", wall.includes("--color-primary:") && wall.includes("--color-foreground:") && wall.includes("--color-surface:"));
  check("dim 变量注入", wall.includes("--zcode-beautify-dim:0.25;"));

  const opaque = buildCodexOverrides(theme, { dim: 0, wallpaperVisible: false });
  check("无壁纸 → 不透明（无 rgba）",
    !opaque.includes("rgba(") && opaque.includes("--color-background-composer-surface:#") &&
    opaque.includes("--color-token-main-surface-primary:#"));
  check("无壁纸 → 壳不透明", opaque.includes("--app-color-background-shell:#"));
  check("无壁纸 dim=0 → 不注入 dim 变量", !opaque.includes("--zcode-beautify-dim"));
}

{
  const css = buildCodexTransparency({ dim: 40 });
  check("透明覆盖 light/dark 双块", css.includes(":root,:host{") && css.includes("html[data-theme=dark],html.dark{"));
  check("透明覆盖壳背景透明", css.includes("--app-color-background-shell:transparent;"));
  check("透明覆盖中性 scrim", css.includes("rgba(255,255,255,") && css.includes("rgba(18,18,22,"));
  check("透明覆盖动输入/消息/表面", css.includes("--color-background-composer-surface:rgba(") &&
    css.includes("--color-background-user-message:rgba(") && css.includes("--color-token-main-surface-primary:rgba("));
  check("透明覆盖 dim 注入", css.includes("--zcode-beautify-dim:0.4;"));
}

{
  const bridge = codexPrismBridge(true);
  check("桥使用 Prism 明暗选择器",
    bridge.includes("html:not(.dark):not([data-theme=dark]){") && bridge.includes("html.dark,html[data-theme=dark]{"));
  check("桥把 Prism 变量接到 Codex 变量名",
    bridge.includes("--color-background-composer-surface:var(--color-input);") &&
    bridge.includes("--color-background-user-message:var(--color-user-message-bubble);") &&
    bridge.includes("--color-token-bg-primary:var(--color-card);") &&
    bridge.includes("--color-token-main-surface-primary:var(--color-surface);"));
  check("桥映射 Codex 文本变量",
    bridge.includes("--color-token-text-primary:var(--color-foreground);") &&
    bridge.includes("--color-token-text-secondary:var(--color-foreground-subtle);") &&
    bridge.includes("--color-token-text-link:var(--color-primary);") &&
    bridge.includes("--color-text-user-message:var(--color-foreground);"));
  check("Prism 变量不能自引用", !/(--[\w-]+):var\(\1\)/.test(bridge));
  check("有壁纸 → 桥把壳背景压透明", bridge.includes("--app-color-background-shell:transparent !important;"));

  const opaque = codexPrismBridge(false);
  check("无壁纸 → 桥不压壳背景", !opaque.includes("transparent !important"));
}

console.log(failed === 0 ? "\nT49: all checks passed" : `\nT49: ${failed} check(s) FAILED`);
if (failed > 0) process.exitCode = 1;
