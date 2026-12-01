import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  sanitizeCustomBubbleCss
} from "./chunk-UT22KWFD.js";

// dist/core/bubbleLook.js
var DEFAULT_BUBBLE_LOOK = {
  preset: "default",
  tint: 28,
  radius: 12,
  width: 70,
  align: "right"
};
var BUBBLE_PRESETS = ["default", "accent", "glass", "outline", "flat", "custom"];
function normalizeBubbleLook(raw) {
  const num = (v, min, max, dflt) => typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : dflt;
  const preset = BUBBLE_PRESETS.includes(raw?.preset) ? raw.preset : "default";
  return {
    preset,
    tint: num(raw?.tint, 0, 100, DEFAULT_BUBBLE_LOOK.tint),
    radius: num(raw?.radius, 4, 24, DEFAULT_BUBBLE_LOOK.radius),
    width: num(raw?.width, 40, 90, DEFAULT_BUBBLE_LOOK.width),
    align: raw?.align === "left" ? "left" : "right",
    customCss: sanitizeCustomBubbleCss(raw?.customCss)
  };
}

export {
  DEFAULT_BUBBLE_LOOK,
  normalizeBubbleLook
};
