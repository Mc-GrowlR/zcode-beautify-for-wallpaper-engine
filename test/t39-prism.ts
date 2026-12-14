/**
 * T39 PRISM verification: the fixed four-palette theme added on top of the
 * wallpaper/Monet pipeline.
 *
 *   part A  normalizePrism: defaults, clamps, legacy aliases, font sanitiser.
 *   part B  resolvePrismPair + buildPrismCss: the exact four base-color pairs,
 *           host light/dark blocks, accents, radius, fonts, status separation,
 *           wallpaper-vs-opaque surfaces and component selectors.
 *   part C  buildPayload integration: Prism wins over Monet while the
 *           wallpaper layer survives; disabled Prism keeps Monet intact.
 *   part D  renderer engine in jsdom: follow-model accent, glow rAF counter,
 *           visibility pause, reduced motion, destroy-on-disable.
 *   part E  panel contract + a jsdom click-through: the 外观 tab toggle and
 *           palette/preset controls POST the same full Prism object.
 *
 * Run: npx tsx test/t39-prism.ts   (also part of: npm test)
 */
import { JSDOM, VirtualConsole } from "jsdom";
import { themeFromSourceColor, argbFromRgb } from "@material/material-color-utilities";
import {
  DEFAULT_PRISM,
  PRISM_PRESETS,
  normalizePrism,
  resolvePrismPair,
  buildPrismCss,
  buildPrismEngineScript,
  sanitizeFontFamilyList,
} from "../src/core/prism.js";
import { buildPayload, DEFAULT_CONFIG, type BeautifyConfig } from "../src/core/inject.js";
import { buildVariableOverrides } from "../src/core/tokens.js";
import { buildPanelScript } from "../src/panel/panelScript.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- part A: normalizer --------------------------------------------------------
{
  const d = normalizePrism();
  check("empty input → full defaults",
    d.enabled === false && d.palette === "obsidian" && d.accentTone === "follow" &&
    d.cornerStyle === "balanced" && d.motionLevel === "ultra" && d.ambientIntensity === 100 &&
    d.homeGlow === true && d.homeRipple === true && d.smoothCaret === true && d.convRipple === "off");

  const weird = normalizePrism({
    palette: "nope" as never,
    accentTone: "rainbow" as never,
    cornerStyle: "round" as never,
    chatFont: "comic" as never,
    codeFont: "wingdings" as never,
    motionLevel: "hyper" as never,
    darkAura: "loud" as never,
    ambientIntensity: 51 as never,
    codeLigatures: "yes" as never,
  });
  check("unknown enums fall back", weird.palette === "obsidian" && weird.accentTone === "follow" &&
    weird.cornerStyle === "balanced" && weird.chatFont === "default" && weird.codeFont === "default" &&
    weird.motionLevel === "ultra" && weird.darkAura === "balanced");
  check("ambient quantizes to nearest step", weird.ambientIntensity === 35, String(weird.ambientIntensity));
  check("ambient also accepts numeric strings", normalizePrism({ ambientIntensity: "70" as never }).ambientIntensity === 70);
  check("non-boolean switches stay off", weird.codeLigatures === false && weird.sidebarCompact === false);

  check("legacy palette claude → warm", normalizePrism({ palette: "claude" as never }).palette === "warm");
  check("legacy palette host → obsidian", normalizePrism({ palette: "host" as never }).palette === "obsidian");

  check("custom font control chars stripped",
    normalizePrism({ chatFontCustom: "Inter\nPingFang" as never }).chatFontCustom === "InterPingFang");
  check("custom font list clamps to 160 chars",
    normalizePrism({ codeFontCustom: "A".repeat(300) }).codeFontCustom.length === 160);

  check("sanitizer quotes safe families",
    sanitizeFontFamilyList("Source Han Sans SC, PingFang SC") === '"Source Han Sans SC", "PingFang SC"');
  check("sanitizer drops CSS metacharacters",
    sanitizeFontFamilyList('Inter; } body{display:none}, Fira Code') === '"Fira Code"');
  check("sanitizer drops url()/quotes/@import",
    sanitizeFontFamilyList("url(evil), 'Bad\"Name', @import x") === "");
  check("sanitizer caps at 8 families",
    sanitizeFontFamilyList("A,B,C,D,E,F,G,H,I,J").split(",").length === 8);
}

// --- part B: palette maths + CSS ------------------------------------------------
{
  check("pair obsidian → crystal/obsidian", JSON.stringify(resolvePrismPair("obsidian")) === JSON.stringify({ light: "crystal", dark: "obsidian" }));
  check("pair warm → alabaster/warm (upstream warm forces alabaster)", JSON.stringify(resolvePrismPair("warm")) === JSON.stringify({ light: "alabaster", dark: "warm" }));
  check("pair crystal → crystal/obsidian (dark fallback)", JSON.stringify(resolvePrismPair("crystal")) === JSON.stringify({ light: "crystal", dark: "obsidian" }));
  check("pair alabaster → alabaster/warm (dark fallback)", JSON.stringify(resolvePrismPair("alabaster")) === JSON.stringify({ light: "alabaster", dark: "warm" }));

  const css = (palette: string) => buildPrismCss(normalizePrism({ enabled: true, palette: palette as never }), { wallpaperActive: false });
  const pairs: Array<[string, string, string, string, string]> = [
    ["obsidian", "#E8EEF6", "#F4F7FB", "#09090B", "#0E0E11"],
    ["warm", "#EBE6DC", "#F6F4EE", "#10100F", "#141413"],
    ["crystal", "#E8EEF6", "#F4F7FB", "#09090B", "#0E0E11"],
    ["alabaster", "#EBE6DC", "#F6F4EE", "#10100F", "#141413"],
  ];
  for (const [palette, lSidebar, lCanvas, dSidebar, dCanvas] of pairs) {
    const s = css(palette);
    check(`${palette}: light sidebar/canvas exact`, s.includes(`--color-sidebar:${lSidebar};`) && s.includes(`--color-background:${lCanvas};`));
    check(`${palette}: dark sidebar/canvas exact`, s.includes(`--color-sidebar:${dSidebar};`) && s.includes(`--color-background:${dCanvas};`));
  }
  check("host selectors present", css("obsidian").includes("html:not(.dark):not(.theme-zai-dark){") && css("obsidian").includes("html.dark,html.theme-zai-dark{"));

  const accent = buildPrismCss(normalizePrism({ enabled: true, palette: "obsidian", accentTone: "iris" }), { wallpaperActive: false });
  check("fixed accent iris dark", accent.includes("--color-primary:#A58AF8;"));
  check("fixed accent iris light", accent.includes("--color-primary:#7C3AED;"));
  const follow = buildPrismCss(normalizePrism({ enabled: true, accentTone: "follow" }), { wallpaperActive: false });
  check("follow accent reads the engine var", follow.includes("--color-primary:var(--zb-prism-accent,"));
  check("follow on-color has a fallback", follow.includes("--color-primary-foreground:var(--zb-prism-on-accent,"));

  const radii = buildPrismCss(normalizePrism({ enabled: true, cornerStyle: "soft" }), { wallpaperActive: false });
  check("soft radii applied", radii.includes("--radius-xl:20px;") && radii.includes("--radius-2xl:24px;"));
  check("balanced radii applied", css("obsidian").includes("--radius-xl:16px;"));

  const fonts = buildPrismCss(normalizePrism({
    enabled: true, chatFont: "inter", codeFont: "cascadia", codeLigatures: true,
  }), { wallpaperActive: false });
  check("code font overrides --font-mono", fonts.includes("--font-mono:'Cascadia Code'"));
  check("ligatures enabled", fonts.includes("font-variant-ligatures:contextual common-ligatures") && fonts.includes("'liga' 1"));
  check("chat font scoped to chat containers", fonts.includes("--font-sans:'Inter'") && fonts.includes("data-v4-timeline-content-column"));
  check("custom font only in custom mode",
    !buildPrismCss(normalizePrism({ enabled: true, chatFont: "inter", chatFontCustom: "Fira Sans" }), { wallpaperActive: false }).includes("Fira Sans"));

  for (const palette of ["obsidian", "warm", "crystal", "alabaster"]) {
    const s = css(palette);
    const grab = (name: string) => new RegExp(`--color-${name}:([^;]+);`).exec(s)?.[1] ?? "";
    const values = [grab("success"), grab("warning"), grab("destructive")];
    check(`${palette}: success/warning/destructive stay distinct`, new Set(values).size === 3, values.join(" | "));
  }

  // WCAG contrast of the opaque (no-wallpaper) text pairs, both host modes.
  const relLum = (hex: string): number => {
    const h = hex.replace("#", "");
    const px = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    const chan = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * chan(parseInt(px.slice(0, 2), 16)) + 0.7152 * chan(parseInt(px.slice(2, 4), 16)) + 0.0722 * chan(parseInt(px.slice(4, 6), 16));
  };
  const ratio = (a: string, b: string): number => {
    const la = relLum(a), lb = relLum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const vals = (s: string, name: string): string[] =>
    [...s.matchAll(new RegExp(`--color-${name}:(#[0-9a-fA-F]{6});`, "g"))].map((m) => m[1]);
  for (const palette of ["obsidian", "warm", "crystal", "alabaster"]) {
    const s = buildPrismCss(normalizePrism({ enabled: true, palette: palette as never, accentTone: "mono" }), { wallpaperActive: false });
    const fg = vals(s, "foreground"), bg = vals(s, "background"), sub = vals(s, "foreground-subtle");
    const pri = vals(s, "primary"), pfg = vals(s, "primary-foreground");
    for (let i = 0; i < 2; i++) {
      const mode = i === 0 ? "light" : "dark";
      check(`${palette} ${mode}: body text contrast >= 4.5`, ratio(fg[i], bg[i]) >= 4.5, ratio(fg[i], bg[i]).toFixed(2));
      check(`${palette} ${mode}: subtle text contrast >= 4.5`, ratio(sub[i], bg[i]) >= 4.5, ratio(sub[i], bg[i]).toFixed(2));
      check(`${palette} ${mode}: accent text contrast >= 4.5`, ratio(pfg[i], pri[i]) >= 4.5, ratio(pfg[i], pri[i]).toFixed(2));
    }
  }

  const opaque = css("obsidian");
  check("no wallpaper → opaque canvas", opaque.includes("--color-background:#0E0E11;") && !opaque.includes("--color-background:transparent;"));
  const wall = buildPrismCss(normalizePrism({ enabled: true }), { wallpaperActive: true });
  check("wallpaper → transparent canvas + translucent surfaces",
    wall.includes("--color-background:transparent;") && wall.includes("--color-sidebar:rgba(9,9,11,0.7);"));
  check("dark bubble lifts onto an accent-tinted selected card",
    wall.includes("--color-user-message-bubble:color-mix(in srgb, var(--color-primary) 15%, rgba(28,28,34,0.8));"));
  check("opaque dark bubble keeps the same elevation",
    opaque.includes("--color-user-message-bubble:color-mix(in srgb, var(--color-primary) 15%, #1C1C22);"));
  check("light bubble stays the plain palette surface",
    opaque.includes("--color-user-message-bubble:#EAF1FB;"));

  const components = css("obsidian");
  for (const sel of ["#sidebar", "[data-v4-user-input-bubble]", "[data-testid=\"v4-composer\"] [data-composer-layout]",
    "chat-tool-call-block", "composer-status-row", "data-v4-timeline-scroll", "role=\"menu\"", "[data-radix-popper-content-wrapper]"]) {
    check(`component rule covers ${sel}`, components.includes(sel));
  }
  check("focus ring rule present", components.includes(":focus-visible"));
  check("composer input drops the duplicate focus outline",
    /\[data-testid="v4-composer-input"\][\s\S]{0,400}outline:\s*none !important/.test(components));
  check("ripple keyframes present", components.includes("@keyframes zb-prism-ripple"));
  check("compact sidebar rule present", components.includes("data-zb-prism-compact=\"1\""));
  // Tool blocks are a bare w-full wrapper in the host: without padding the
  // card edge touches the summary text / expanded command body.
  check("tool cards keep breathing room inside the background",
    /\[data-testid\^="chat-tool-call-block"\]\s*\{[^}]*padding:\s*6px 12px/.test(components) &&
    /\[data-testid\^="chat-tool-call-block"\]\s*\{[^}]*box-sizing:\s*border-box/.test(components));
  check("expanded tool detail + command/output frames are padded",
    components.includes('data-testid="execute-detail"') && /border-radius:\s*10px !important/.test(components)
    && /max-height:\s*72px !important/.test(components) && /max-height:\s*120px !important/.test(components)
    && /padding:\s*8px 12px !important/.test(components));
  check("command/output pre frames flatten onto their containers",
    components.includes('[data-testid="bash-result-output"]')
    && /background:\s*transparent !important/.test(components)
    && /border:\s*0 !important/.test(components));
}

// --- part C: payload integration ------------------------------------------------
{
  const theme = themeFromSourceColor(argbFromRgb(200, 30, 30));
  const assets = {
    dataUri: "data:image/png;base64,AA",
    sourceArgb: 0,
    theme,
    focus: { x: 0.5, y: 0.5, fit: "cover" as const },
  };
  const base: BeautifyConfig = {
    ...DEFAULT_CONFIG,
    blur: 0,
    dim: 25,
    monet: true,
    wallpaperVisible: true,
    prism: {
      enabled: true,
      palette: "warm",
      accentTone: "amber",
      cornerStyle: "soft",
      chatFont: "harmony",
      codeFont: "jetbrains",
      codeLigatures: true,
      ambientIntensity: 70,
      darkAuraStyle: "neon",
      darkAura: "vivid",
      motionLevel: "standard",
      homeGlow: true,
      homeRipple: true,
      convRipple: "medium",
      smoothCaret: true,
      sidebarCompact: true,
      ignoreReducedMotion: false,
    },
  };
  const payload = buildPayload(base, assets, "t39");
  check("payload carries normalized prism", payload.prism.enabled && payload.prism.palette === "warm" && payload.prism.accentTone === "amber");
  check("prism CSS injected", payload.css.includes("html[data-zb-prism=\"1\"] #sidebar"));
  check("warm palette present in both host modes",
    payload.css.includes("--color-sidebar:rgba(235,230,220,0.7);") &&
    payload.css.includes("--color-sidebar:rgba(16,16,15,0.7);"));
  check("wallpaper layer survives", payload.css.includes("#zcode-beautify-wallpaper") && Boolean(payload.wallpaperDataUri));
  check("wallpaper data URI carried", payload.wallpaperDataUri === assets.dataUri);
  const monetCss = buildVariableOverrides(theme, { dim: 25, wallpaperVisible: true });
  check("Monet token block skipped while Prism is on", !payload.css.includes(monetCss));

  const off = buildPayload({ ...base, prism: { ...base.prism!, enabled: false } }, assets, "t39");
  check("disabled Prism keeps Monet", off.css.includes(monetCss));
  check("disabled Prism emits no Prism component rules", !off.css.includes("html[data-zb-prism=\"1\"] #sidebar") && off.prism.enabled === false);

  // Rotation + chat masks keep their own payload fields while Prism owns colour.
  const withRot = buildPayload({
    ...base,
    blur: 12,
    dim: 40,
    chatLook: { chatDim: 30, maskTop: 20, maskBottom: 10, frost: 5 },
    rotation: {
      enabled: true,
      activePlanId: "p1",
      plans: [{ id: "p1", name: "plan", mode: "sequence", transition: "slide", entries: [{ seconds: 15 }] }],
    },
  }, assets, "t39");
  check("rotation transition survives Prism", withRot.transition === "slide");
  check("chat masks survive Prism", withRot.chatLook?.chatDim === 30 && withRot.chatLook?.maskTop === 20 && withRot.chatLook?.frost === 5);
  check("wallpaper blur/dim survive Prism", withRot.css.includes("filter: blur(12px)") && withRot.css.includes("--zcode-beautify-dim:0.4"));

  const noWall = buildPayload({ ...base, wallpaperPath: undefined, sceneVideoUrl: undefined, wallpaperVisible: true }, undefined, "");
  check("no wallpaper → Prism opaque", noWall.css.includes("--color-background:#F6F4EE;") && noWall.css.includes("--color-background:#141413;") &&
    !noWall.css.includes("--color-background:transparent;"));
  check("no wallpaper still carries Prism components", noWall.css.includes("html[data-zb-prism=\"1\"] #sidebar"));

  const hiddenWall = buildPayload({ ...base, wallpaperVisible: false }, assets, "");
  check("wallpaper hidden → opaque Prism", hiddenWall.css.includes("--color-background:#F6F4EE;") && hiddenWall.css.includes("--color-background:#141413;"));

  check("unknown prism config still yields disabled default", buildPayload({ ...base, prism: undefined }, assets, "").prism.enabled === false);
}

// --- part D: scene presets -----------------------------------------------------
{
  check("preset ultra owns the upstream fields",
    PRISM_PRESETS.ultra.motionLevel === "ultra" && PRISM_PRESETS.ultra.homeRipple === true &&
    PRISM_PRESETS.ultra.homeGlow === true && PRISM_PRESETS.ultra.sidebarCompact === false &&
    PRISM_PRESETS.ultra.smoothCaret === true && PRISM_PRESETS.ultra.ambientIntensity === 100);
  check("preset focus owns the upstream fields",
    PRISM_PRESETS.focus.motionLevel === "subtle" && PRISM_PRESETS.focus.homeRipple === false &&
    PRISM_PRESETS.focus.homeGlow === false && PRISM_PRESETS.focus.convRipple === "off" &&
    PRISM_PRESETS.focus.sidebarCompact === true && PRISM_PRESETS.focus.smoothCaret === true &&
    PRISM_PRESETS.focus.ambientIntensity === 35);
  check("preset eco owns the upstream fields",
    PRISM_PRESETS.eco.motionLevel === "off" && PRISM_PRESETS.eco.homeRipple === false &&
    PRISM_PRESETS.eco.homeGlow === false && PRISM_PRESETS.eco.convRipple === "off" &&
    PRISM_PRESETS.eco.sidebarCompact === false && PRISM_PRESETS.eco.smoothCaret === false &&
    PRISM_PRESETS.eco.ambientIntensity === 0);
  check("presets do NOT touch accent/palette/fonts",
    !("accentTone" in PRISM_PRESETS.focus) && !("palette" in PRISM_PRESETS.eco) && !("chatFont" in PRISM_PRESETS.ultra));
  check("defaults match the schema contract",
    DEFAULT_PRISM.palette === "obsidian" && DEFAULT_PRISM.accentTone === "follow" && DEFAULT_PRISM.cornerStyle === "balanced" &&
    DEFAULT_PRISM.motionLevel === "ultra" && DEFAULT_PRISM.ambientIntensity === 100 && DEFAULT_PRISM.darkAura === "balanced" &&
    DEFAULT_PRISM.darkAuraStyle === "prism" && DEFAULT_PRISM.convRipple === "off");
}

// --- part E: renderer engine (jsdom) -------------------------------------------
{
  const dom = new JSDOM("<!doctype html><html><body><div data-session-id=\"draft\"><button>x</button></div></body></html>", {
    url: "http://zb.test/",
    pretendToBeVisual: true,
    runScripts: "outside-only",
    virtualConsole: new VirtualConsole(),
  });
  const w = dom.window as unknown as {
    eval: (s: string) => unknown;
    document: Document;
    __zcodeBeautify?: { hostAccent?: string };
    __zbPrismEngine?: Record<string, any>;
    matchMedia: (q: string) => any;
    requestAnimationFrame: (cb: (t: number) => void) => number;
    cancelAnimationFrame: (id: number) => void;
    Event: typeof Event;
  };
  let rafQ: Array<((t: number) => void) | null> = [];
  w.requestAnimationFrame = (cb) => { rafQ.push(cb); return rafQ.length; };
  w.cancelAnimationFrame = (id) => { rafQ[id - 1] = null; };
  let reduced = false;
  w.matchMedia = () => ({ get matches() { return reduced; }, addEventListener() {}, removeEventListener() {} });
  let nowMs = 0;
  Object.defineProperty(dom.window.performance, "now", { value: () => nowMs });
  function tick(timestamp: number) {
    const index = rafQ.findIndex(Boolean);
    const callback = rafQ[index];
    if (!callback) throw new Error("No pending animation frame");
    rafQ[index] = null;
    nowMs = timestamp;
    callback(timestamp);
  }
  const pendingFrames = () => rafQ.filter(Boolean).length;
  w.__zcodeBeautify = { hostAccent: "#123456" };
  // Dark host: the follow-model map must pick its dark variant.
  w.document.documentElement.classList.add("dark");

  const enabled = { ...DEFAULT_PRISM, enabled: true, palette: "obsidian", accentTone: "follow" as const };
  const script = buildPrismEngineScript(enabled);
  new Function(script); // syntax gate
  w.eval(script);
  const root = w.document.documentElement;
  check("engine marks the root", root.getAttribute("data-zb-prism") === "1");
  check("engine moves stored options to DOM attrs",
    root.getAttribute("data-zb-prism-palette") === "obsidian" && root.getAttribute("data-zb-prism-motion") === "ultra" &&
    root.getAttribute("data-zb-prism-corner") === "balanced");
  check("follow accent falls back to the host accent",
    root.style.getPropertyValue("--zb-prism-accent") === "#123456" && root.getAttribute("data-zb-prism-accent-src") === "host");
  check("glow loop started", rafQ.filter(Boolean).length === 1 && !!w.__zbPrismEngine?.raf);
  tick(1000);
  check("glow loop counts frames", (w.__zbPrismEngine?.frames ?? 0) >= 1, String(w.__zbPrismEngine?.frames));
  const draft = w.document.querySelector('[data-session-id="draft"]')!;
  draft.setAttribute("data-session-id", "chat");
  await Promise.resolve();
  check("a chat-only window stops requesting glow frames", !w.__zbPrismEngine?.raf && pendingFrames() === 0);
  const fragment = w.document.createElement("div");
  fragment.innerHTML = '<div><span>new message</span></div>';
  w.document.body.appendChild(fragment);
  await Promise.resolve();
  check("streamed chat DOM does not wake the glow", pendingFrames() === 0);
  nowMs = 3500;
  draft.setAttribute("data-session-id", "draft");
  await Promise.resolve();
  check("reusing a pane for a draft wakes the glow", pendingFrames() === 1);
  tick(4000);
  check("returning to draft preserves drift phase", root.style.getPropertyValue("--zb-prism-glow-x") === (50 + Math.sin(4 * 0.11) * 10).toFixed(2) + "%");
  const secondPane = w.document.createElement("section");
  secondPane.innerHTML = '<div data-session-id="draft"></div>';
  w.document.body.appendChild(secondPane);
  await Promise.resolve();
  const pendingId = w.__zbPrismEngine?.raf;
  draft.remove();
  await Promise.resolve();
  check("a second draft keeps exactly the same loop alive", pendingFrames() === 1 && pendingId === w.__zbPrismEngine?.raf);
  secondPane.remove();
  await Promise.resolve();
  check("removing the last draft subtree stops the glow", pendingFrames() === 0);
  w.document.body.appendChild(secondPane);
  await Promise.resolve();
  check("a nested draft starts the glow on mount", pendingFrames() === 1);
  reduced = true;
  w.__zbPrismEngine?.mqHandler();
  check("live reduced-motion change suspends the loop", pendingFrames() === 0);
  reduced = false;
  w.__zbPrismEngine?.mqHandler();
  check("live reduced-motion change resumes one loop", pendingFrames() === 1);

  // follow the model: click re-scan finds a freshly-mounted trigger
  const trig = w.document.createElement("button");
  trig.setAttribute("data-testid", "chat-model-select-trigger");
  trig.setAttribute("data-model-current-value", "custom:anthropic:claude-4");
  w.document.body.appendChild(trig);
  w.document.dispatchEvent(new w.Event("click", { bubbles: true }));
  await sleep(30);
  check("model family drives the accent", root.style.getPropertyValue("--zb-prism-accent").toLowerCase() === "#d97757" &&
    root.getAttribute("data-zb-prism-accent-src") === "model");

  // hidden window pauses the only continuous loop
  Object.defineProperty(w.document, "hidden", { configurable: true, value: true });
  w.document.dispatchEvent(new w.Event("visibilitychange"));
  check("hidden window cancels the rAF loop", !w.__zbPrismEngine?.raf);
  secondPane.remove();
  Object.defineProperty(w.document, "hidden", { configurable: true, value: false });
  w.document.dispatchEvent(new w.Event("visibilitychange"));
  check("showing a chat-only window does not rearm the loop", pendingFrames() === 0);
  const snapshotScript = buildPrismEngineScript(DEFAULT_PRISM, true);
  const evalSnapshot = (preset: string) => w.eval(`(function(){
    var snapshot = { prism: ${JSON.stringify(enabled)} };
    var BUBBLE = JSON.stringify({preset: ${JSON.stringify(preset)}});
    var CUSTOM_CSS = 'background-position: var(--zb-prism-glow-y, 0)';
    ${snapshotScript}
  })();`);
  evalSnapshot("default");
  check("snapshot mode ignores unused custom bubble CSS", root.hasAttribute("data-zb-prism") && pendingFrames() === 0);
  evalSnapshot("custom");
  check("active custom bubbles can consume glow outside a draft", pendingFrames() === 1);
  evalSnapshot("default");
  check("leaving custom bubbles releases the glow", pendingFrames() === 0);

  // disabled generation tears everything down
  const offScript = buildPrismEngineScript({ ...enabled, enabled: false });
  w.eval(offScript);
  check("disable removes root attrs + vars",
    !root.hasAttribute("data-zb-prism") && !root.getAttribute("style")?.includes("--zb-prism-accent"));
  check("disable clears the loop + model timer", !w.__zbPrismEngine?.raf && !w.__zbPrismEngine?.modelTimer);
  w.document.body.appendChild(draft);
  await Promise.resolve();
  check("old observers cannot rearm glow after disable", pendingFrames() === 0);

  // reduced motion: no loop unless explicitly ignored
  reduced = true;
  Object.defineProperty(w.document, "hidden", { configurable: true, value: false });
  rafQ = [];
  w.eval(buildPrismEngineScript({ ...enabled, motionLevel: "ultra" }));
  check("reduced motion suppresses the glow loop", rafQ.filter(Boolean).length === 0 && root.getAttribute("data-zb-prism-reduced") === "1");
  rafQ = [];
  w.eval(buildPrismEngineScript({ ...enabled, ignoreReducedMotion: true }));
  check("ignoreReducedMotion restores the loop", rafQ.filter(Boolean).length === 1);
  w.eval(buildPrismEngineScript({ ...enabled, enabled: false }));
  dom.window.close();
}

// --- part F: panel contract + click-through ------------------------------------
{
  const panelSrc = buildPanelScript(9223, "t39-token", false);
  for (const id of ["zb-prism-block", "zb-prism-on", "zb-prism-body", "zb-prism-chat-font", "zb-prism-code-font",
    "zb-prism-lig", "zb-prism-conv-ripple", "zb-prism-home-glow", "zb-prism-home-ripple", "zb-prism-smooth-caret",
    "zb-prism-sidebar-compact", "zb-prism-ignore-rm"]) {
    check(`panel HTML carries #${id}`, panelSrc.includes(`id="${id}"`));
  }
  for (const attr of ["data-prism-palette", "data-prism-accent", "data-prism-corner", "data-prism-ambient",
    "data-prism-aura-style", "data-prism-aura", "data-prism-motion", "data-prism-preset"]) {
    check(`panel carries ${attr} controls`, panelSrc.includes(attr));
  }
  check("panel embeds the scene-preset table", panelSrc.includes('"ultra":{"motionLevel":"ultra"'));
  check("panel hides Prism on non-ZCode clients", /if \(!CHAT_UI\)[\s\S]{0,400}zb-prism-block/.test(panelSrc));

  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://zb.test/",
    pretendToBeVisual: true,
    runScripts: "outside-only",
    virtualConsole: new VirtualConsole(),
  });
  const w = dom.window as unknown as {
    eval: (s: string) => unknown;
    document: Document;
    fetch: unknown;
    Event: typeof Event;
    __zbTimers?: number[];
  };
  const posts: Array<Record<string, any>> = [];
  w.fetch = (input: unknown, init?: { method?: string; body?: string }) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, "");
    if (init?.method === "POST" && path.startsWith("/api/config")) {
      posts.push(init.body ? JSON.parse(init.body) : {});
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, windows: 1, prism: { ...DEFAULT_PRISM, enabled: true } }) });
    }
    return Promise.resolve({ ok: true, json: async () => ({ blur: 0, dim: 25, monet: true, wallpaperVisible: true, fit: "cover", prism: { ...DEFAULT_PRISM, enabled: false } }) });
  };
  (w as unknown as { Element: { prototype: Record<string, unknown> } }).Element.prototype.scrollIntoView = () => {};
  w.eval(panelSrc);
  await sleep(150);
  for (const t of w.__zbTimers ?? []) clearInterval(t);
  w.__zbTimers = [];
  const doc = w.document;
  const $id = (id: string) => doc.getElementById(id) as HTMLElement;
  const fire = (el: Element, type: string) => el.dispatchEvent(new w.Event(type, { bubbles: true }));
  $id("zb-fab").click();
  await sleep(120);
  const lookTab = Array.from(doc.querySelectorAll<HTMLElement>(".zb-tab")).find((b) => (b.textContent || "").includes("外观"))!;
  lookTab.click();
  await sleep(60);
  check("Prism block lives in the 外观 pane", !!doc.querySelector("#zb-tab-look #zb-prism-block"));
  const on = $id("zb-prism-on") as HTMLInputElement;
  check("Prism body starts collapsed", $id("zb-prism-body").hidden && !on.checked);
  on.checked = true;
  fire(on, "change");
  await sleep(320);
  const enablePost = posts.filter((p) => p.prism).pop();
  check("toggle POSTs the full Prism object", !!enablePost && enablePost.prism.enabled === true &&
    enablePost.prism.palette === "obsidian" && enablePost.prism.motionLevel === "ultra");
  check("toggle reveals the options", !$id("zb-prism-body").hidden);

  (doc.querySelector('[data-prism-palette="warm"]') as HTMLElement).click();
  await sleep(320);
  let last = posts.filter((p) => p.prism).pop();
  check("palette swatch posts warm", last?.prism?.palette === "warm");

  (doc.querySelector('[data-prism-accent="iris"]') as HTMLElement).click();
  await sleep(320);
  last = posts.filter((p) => p.prism).pop();
  check("accent segment posts iris", last?.prism?.accentTone === "iris");

  (doc.querySelector('[data-prism-preset="focus"]') as HTMLElement).click();
  await sleep(320);
  last = posts.filter((p) => p.prism).pop();
  check("focus preset changes only its own fields", last?.prism?.motionLevel === "subtle" &&
    last?.prism?.homeGlow === false && last?.prism?.homeRipple === false && last?.prism?.convRipple === "off" &&
    last?.prism?.sidebarCompact === true && last?.prism?.smoothCaret === true && last?.prism?.ambientIntensity === 35);
  check("preset keeps the palette/accent chosen above", last?.prism?.palette === "warm" && last?.prism?.accentTone === "iris");

  const fontSel = $id("zb-prism-chat-font") as HTMLSelectElement;
  fontSel.value = "custom";
  fire(fontSel, "change");
  await sleep(320);
  last = posts.filter((p) => p.prism).pop();
  check("custom chat font enables its input", last?.prism?.chatFont === "custom" &&
    !($id("zb-prism-chat-font-custom") as HTMLInputElement).disabled);
  dom.window.close();
}

console.log(failed === 0 ? "\nT39: all checks passed" : `\nT39: ${failed} check(s) FAILED`);
if (failed > 0) process.exitCode = 1;
