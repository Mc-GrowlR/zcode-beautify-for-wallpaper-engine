import { publishTheme, themeSnapshot, type ThemeSession } from "../../src/core/themeSession.js";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { themeFromSourceColor } from "@material/material-color-utilities";
import { buildPayload, DEFAULT_CONFIG } from "../../src/core/inject.js";
import { buildBootstrapScript, buildResetScript } from "../../src/core/cdp.js";
import { buildPanelScript } from "../../src/panel/panelScript.js";
import { setTarget } from "../../src/core/target.js";
import { codexFileUrl, codexPanelProbe } from "../../src/core/codexBridge.js";

setTarget("codex");
const assets = {
  sourceArgb: 0xff13579b, theme: themeFromSourceColor(0xff13579b),
  dataUri: "data:image/jpeg;base64,AAAA", focus: { x:.5, y:.5, fit:"cover" as const },
};
const cfg = {
  ...DEFAULT_CONFIG, port:9444, wallpaperVisible:true, monet:true, sidebarDim: 26,
  bubbleLook:{preset:"glass" as const, radius:20, align:"left" as const},
  chatLook:{widthCapRem:70, composerFade:60, dragResize:1 as const, perfSmooth:1 as const, titleCites:1 as const, sessionHover:1 as const},
  chatLoadLook:{mode:"classic" as const}, listPaging:{initial:8,step:5},
};
const payload = buildPayload(cfg,assets,"test");
assert.equal(payload.previewApi,"");
assert.equal(payload.goalApi,"");
assert.equal(payload.listPaging?.initial,0);
assert.match(payload.css,/--app-shell-sidebar-docked-background/);
assert.match(payload.css,/app-shell-left-panel/);
assert.match(payload.css,/html\[data-theme=dark\]/);
assert.equal(payload.wallpaperDataUri,assets.dataUri);
const prism = buildPayload({...cfg,prism:{enabled:true}},assets);
assert.match(prism.css,/--color-token-text-primary:var\(--color-foreground\)/);
assert.doesNotMatch(prism.css,/--color-primary:var\(--color-primary\);/);
assert.match(codexFileUrl("a b#c?.jpg"),/a%20b%23c%3F.jpg$/);
const movie = buildPayload({...cfg,sceneHash:"abcdef1234",sceneVideoUrl:"http://127.0.0.1:9445/media/scene/abcdef1234.mp4",
  wallpaperRender:{engine:"webgl2"},wallpaperEffects:{enabled:1}},assets);
assert.match(movie.videoSrc!,/^app:\/\/fs\/@fs\/.*scenes\/abcdef1234\/loop.mp4$/);
assert.match(movie.posterSrc!,/poster.jpg$/);
assert.equal(movie.wallpaperRender?.allow,true);
assert.equal(movie.wallpaperEffects?.allow,true);
assert.match(movie.wallpaperEffects!.scalarUrl,/^data:application\/wasm;base64,/);
const html = `<!doctype html><html data-theme="dark"><body><div id="root">
<div data-app-shell-frame><aside class="app-shell-left-panel" data-sidebar-navigation-root></aside>
<div class="thread-scroll-container"><div data-turn-key="turn1"><div><div data-user-message-bubble>hello</div></div></div>
<div role="status" data-shimmer-visibility-root><div data-activity-icon-slot><svg></svg></div>
<span data-activity-text-slot>Working</span></div></div>
<div data-codex-composer-root><div data-composer-body></div></div></div></div></body></html>`;
const boot = buildBootstrapScript(payload);
const registrations = new Map<string, string>();
let sequence = 0;
const session: ThemeSession = {
  conn: {
    async send(method: string, args: any) {
      if (method === "Page.addScriptToEvaluateOnNewDocument") {
        const identifier = String(++sequence);
        registrations.set(identifier, args.source);
        return { identifier };
      }
      if (method === "Page.removeScriptToEvaluateOnNewDocument") registrations.delete(args.identifier);
      return { result: { value: true } };
    },
  },
};
await publishTheme(session, themeSnapshot(payload));
await publishTheme(session, themeSnapshot(buildPayload({ ...cfg, prism: { enabled: true },
  bubbleLook: { preset: "custom", customCss: ".zb-bubble{color:lime!important}" } }, assets)));
assert.equal(registrations.size, 2);
const replay = new JSDOM(html, { runScripts: "outside-only", url: "app://-/index.html", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
try {
  replay.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as any);
  for (const source of registrations.values()) replay.window.eval(source);
  const document = replay.window.document;
  assert.match(document.querySelector("#zcode-beautify-bubble-style")?.textContent ?? "", /\[data-user-message-bubble\]\{color:lime!important/);
  assert.match(document.querySelector("#zcode-beautify-style")?.textContent ?? "", /--color-token-text-primary:var\(--color-foreground\)/);
} finally {
  replay.window.close();
}
const panel = buildPanelScript(9445,"test",true,{appName:"Codex",chatUi:true,hasUpdater:false});
for (let reload=0;reload<2;reload++) {
  const dom = new JSDOM(html,{runScripts:"outside-only", url:"https://fixture.invalid/",pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
  const win=dom.window, doc=win.document;
  const style=(name:string)=>doc.getElementById("zcode-beautify-"+name+"-style")?.textContent||"";
  try {
    win.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}} as any);
    Object.assign(win,{Response, __codexBeautifyRequest:(raw:string)=>{
      const {id,path,token}=JSON.parse(raw);
      assert.equal(token,"test");
      queueMicrotask(()=>win.__codexBeautifyReply([id,200,JSON.stringify(path==="/api/config"?cfg:{ok:true})]));
    }});
    win.eval(boot);win.eval(boot);
    assert.equal(doc.querySelectorAll("#zcode-beautify-wallpaper").length,1);
    assert.match(style("bubble"),/data-user-message-bubble/);
    assert.doesNotMatch(style("bubble"),/data-v4-user-input-bubble/);
    assert.match(style("chatlook"),/--thread-content-max-width/);
    assert.match(style("chatlook"),/data-composer-body/);
    assert.equal(win.__zcodeBeautify.perfOn,true);
    const first=doc.querySelector<HTMLElement>("[data-turn-key]")!;
    first.getBoundingClientRect=()=>({top:-4000,bottom:-3800,width:600,height:200} as DOMRect);
    first.after(first.cloneNode(true));
    const status=doc.querySelector("[role=status]")!;
    status.remove();
    await new Promise(resolve=>setTimeout(resolve,330));
    assert.equal(first.style.contentVisibility,"auto");
    assert.equal(first.style.containIntrinsicSize,"600px 200px");
    doc.body.appendChild(status);
    assert.equal(doc.querySelectorAll("[data-activity-icon-slot] .zcode-beautify-ld-dot").length,9);
    assert.equal(doc.querySelector("[data-activity-text-slot]")!.textContent,"Working");
    assert.equal(win.eval(codexPanelProbe), false);
    const hostStyle = doc.createElement("style");
    hostStyle.textContent = "input { background: transparent !important; }";
    doc.head.appendChild(hostStyle);
    win.eval(panel);
    await new Promise(resolve=>setTimeout(resolve,60));
    assert.ok(doc.querySelector("#zb-fab"));
    assert.equal(win.eval(codexPanelProbe), true);
    const sliders = Array.from(doc.querySelectorAll<HTMLInputElement>('#zcode-beautify-panel-root input[type="range"]'));
    assert.ok(sliders.some(slider => slider.valueAsNumber === 0), "expected a zero-value Codex slider");
    const tracks = Array.from(doc.querySelectorAll("style")).flatMap(sheet =>
      Array.from(sheet.textContent.matchAll(/([^{}]+)::-webkit-slider-runnable-track\s*\{([^{}]+)\}/g)));
    for (const slider of sliders) {
      assert.ok(tracks.some(([, selector, declarations]) => {
        if (!/#(?:zcode-beautify-panel-root|zb-panel)\b/.test(selector) || !slider.matches(selector.trim())) return false;
        const background = declarations.match(/\bbackground(?:-color|-image)?\s*:\s*([^;!]+)/i)?.[1].trim();
        return background && !/^(transparent|none|initial|inherit|unset|revert|rgba\([^)]*,\s*0\s*\))$/i.test(background);
      }), "missing visible panel track for " + slider.id);
    }
    assert.match(doc.querySelector("#zb-fab")!.getAttribute("title")||"",/Codex/);
    win.eval(buildBootstrapScript(buildPayload({...cfg,bubbleLook:{preset:"custom",customCss:".zb-bubble{color:lime!important}"}},assets)));
    assert.match(style("bubble"),/\[data-user-message-bubble\]\{color:lime!important/);
    win.eval(buildResetScript(undefined,{disable:true}));
    assert.equal(doc.querySelectorAll('[id^="zcode-beautify-"]').length,0);
    assert.equal(win.eval(codexPanelProbe), false);
    assert.equal(first.style.contentVisibility,"");
    win.eval(boot);win.eval(panel);
    assert.equal(doc.querySelector("#zb-fab"),null);
    assert.equal(doc.querySelector("#zcode-beautify-wallpaper"),null);
  } finally { win.close(); }
}
console.log("T51 passed: Codex DOM, media, theme, chat, re-injection and disable");
