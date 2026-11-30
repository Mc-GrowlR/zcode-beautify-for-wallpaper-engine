import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);

// dist/core/bubbleRecipes.js
var BUBBLE_SELECTOR_REAL = "[data-v4-user-input-bubble]";
var BUBBLE_ROW_SELECTOR_REAL = '[class~="group/user-row"]';
var BUBBLE_SELECTOR_PREVIEW = ".zb-bubble";
var CUSTOM_CSS_MAX = 8e3;
function bubbleRecipes(sel) {
  return {
    accent: sel + "{background:color-mix(in srgb,var(--color-primary) calc(var(--zb-bubble-tint)*100%),var(--color-surface))!important;border:1px solid color-mix(in srgb,var(--color-primary) 55%,transparent)!important;box-shadow:0 4px 18px rgb(0 0 0/0.28)!important}",
    glass: sel + "{background:color-mix(in srgb,var(--color-surface) 55%,transparent)!important;border:1px solid color-mix(in srgb,var(--color-primary) calc(var(--zb-bubble-tint)*60% + 15%),transparent)!important;backdrop-filter:blur(8px)!important;box-shadow:0 4px 18px rgb(0 0 0/0.28)!important}",
    outline: sel + "{background:transparent!important;border:1.5px solid color-mix(in srgb,var(--color-primary) calc(var(--zb-bubble-tint)*100% + 20%),transparent)!important}",
    flat: sel + "{background:var(--color-surface)!important;border-color:transparent!important}"
  };
}
function sanitizeCustomBubbleCss(raw) {
  if (typeof raw !== "string")
    return "";
  let css = raw.slice(0, CUSTOM_CSS_MAX);
  css = css.replace(/<\/style/gi, "");
  css = css.replace(/@import[^;{]*[;{]?/gi, "");
  css = css.replace(/javascript:/gi, "");
  return css.trim();
}
function rewriteCustomBubbleCss(css, sel, rowSel) {
  return css.replace(/\.zb-bubble-row(?![\w-])/g, rowSel).replace(/\.zb-bubble(?![\w-])/g, sel);
}

export {
  BUBBLE_SELECTOR_REAL,
  BUBBLE_ROW_SELECTOR_REAL,
  BUBBLE_SELECTOR_PREVIEW,
  bubbleRecipes,
  sanitizeCustomBubbleCss,
  rewriteCustomBubbleCss
};
