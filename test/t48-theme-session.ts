import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { buildBootstrapScript, buildResetScript } from "../src/core/cdp.js";
import { buildPayload, DEFAULT_CONFIG } from "../src/core/inject.js";
import { boundedSend, clearTheme, evaluateChecked, publishTheme, themeSnapshot, type ThemeSession } from "../src/core/themeSession.js";

function createPage() {
  const dom = new JSDOM('<!doctype html><html><body class="zcode-startup-ready"><div id="root"></div></body></html>', {
    url: "https://fixture.invalid/", runScripts: "outside-only", pretendToBeVisual: true,
  });
  dom.window.fetch = async () => new Response('{"ok":true,"sessions":{}}');
  return dom.window;
}

const registrations = new Map<string, string>();
let page = createPage();
let identifier = 0;
let failEval = false;
let bytes = 0;
const session: ThemeSession = {
  conn: {
    async send(method, params = {}) {
      bytes += Buffer.byteLength(JSON.stringify({ id: 101, method, params }));
      if (method === "Page.addScriptToEvaluateOnNewDocument") {
        const next = String(++identifier);
        registrations.set(next, String(params.source));
        return { identifier: next };
      }
      if (method === "Page.removeScriptToEvaluateOnNewDocument") {
        assert.ok(registrations.delete(String(params.identifier)));
        return {};
      }
      assert.equal(method, "Runtime.evaluate");
      if (failEval) return { exceptionDetails: { text: "fixture error" } };
      return { result: { value: page.eval(String(params.expression)) } };
    },
  },
};

const token = "a".repeat(48);
const initial = themeSnapshot(buildPayload(DEFAULT_CONFIG, undefined, token));
const next = themeSnapshot(buildPayload({ ...DEFAULT_CONFIG, dim: 29 }, undefined, token));
const prism = themeSnapshot(buildPayload({ ...DEFAULT_CONFIG, dim: 31, prism: { enabled: true } }, undefined, token));
const fresh = createPage();
try {
  await publishTheme(session, initial);
  const cold = bytes;
  assert.equal(registrations.size, 2);
  const stale = registrations.get(session.themeScriptId!)!;
  bytes = 0;
  await publishTheme(session, next);
  const warm = bytes;
  assert.ok(warm < 16000);
  assert.equal(page.eval(stale), false);
  assert.equal(page.__zcodeBeautify.cssText, next.css);
  bytes = 0;
  await publishTheme(session, prism);
  const warmPrism = bytes;
  assert.ok(warmPrism < 60000);
  assert.equal(registrations.size, 2);
  assert.equal(page.__zcodeBeautify.goalApi, prism.goalApi);
  assert.equal(page.document.documentElement.dataset.zbPrism, "1");
  const custom = { ...prism, bubbleLook: { ...prism.bubbleLook!, preset: "custom" as const, customCss: ".zb-bubble{color:red}" },
    listPaging: { initial: 6, step: 3, collapse: 1, showTotal: 1, collapseAll: 1 } as const,
    chatLook: { ...prism.chatLook!, sessionHover: 1 as const }, previewApi: "https://fixture.invalid/preview" };
  const snapshot = themeSnapshot({ ...buildPayload(DEFAULT_CONFIG), ...custom });
  await publishTheme(session, snapshot);
  fresh.eval(buildBootstrapScript(snapshot));
  page.close();
  page = createPage();
  for (const source of registrations.values()) page.eval(source);
  for (const key of ["cssText", "previewApi", "goalApi", "chatKey", "listKey", "bubbleKey", "loadKey", "spinnerKey"]) {
    assert.equal(page.__zcodeBeautify[key], fresh.__zcodeBeautify[key], key);
  }
  assert.equal(page.document.getElementById("zcode-beautify-bubble-style")?.textContent,
    fresh.document.getElementById("zcode-beautify-bubble-style")?.textContent);
  assert.equal(page.localStorage.getItem("zcode-beautify:css"), snapshot.css);
  delete page.__zbThemeRuntime;
  await publishTheme(session, next);
  assert.equal(page.__zcodeBeautify.cssText, next.css);
  const previous = [...registrations];
  failEval = true;
  await assert.rejects(publishTheme(session, prism), /fixture error/);
  assert.deepEqual([...registrations], previous);
  failEval = false;
  await boundedSend(Promise.resolve(true), 1000);
  await assert.rejects(boundedSend(new Promise(() => {}), 10), /timed out/);
  await clearTheme(session);
  await evaluateChecked(session, buildResetScript());
  assert.equal(registrations.size, 0);
  assert.equal(page.__zbThemeRuntime, undefined);
  assert.equal(page.document.getElementById("zcode-beautify-style"), null);
  await publishTheme(session, initial);
  assert.equal(page.__zcodeBeautify.cssText, initial.css);
  assert.equal(registrations.size, 2);
  console.log("T48: all checks passed", { cold, warm, warmPrism });
} finally {
  page.close();
  fresh.close();
}
