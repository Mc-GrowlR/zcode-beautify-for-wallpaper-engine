import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { mock } from "node:test";
import { codexWindowsLaunchPath, isCodexDesktopProcessPath } from "../../src/core/codexWindows.js";
import { spawnDetached } from "../../src/core/launch.js";
import os from "node:os";
import path from "node:path";
import { themeFromSourceColor, argbFromRgb } from "@material/material-color-utilities";
import {
  TARGETS,
  executableCandidates,
  fallbackCdpPorts,
  isTargetId,
  resolveTargetId,
  setTarget,
} from "../../src/core/target.js";
import { buildPayload, DEFAULT_CONFIG, type BeautifyConfig } from "../../src/core/inject.js";
import { buildBootstrapScript, pickRendererTargets, type CdpTarget } from "../../src/core/cdp.js";
import { startupProbeJs } from "../../src/core/startupProbe.js";
import type { WallpaperAssets } from "../../src/core/monet.js";

let failed = 0;
function check(label: string, fn: () => void): void {
  try {
    fn();
    console.log(`ok   ${label}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${label}: ${(err as Error).message}`);
  }
}


function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

const codex = TARGETS.codex;
const localAppData = () => process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");

check("codex target registered", () => assert.equal(codex.id, "codex"));
check("codex appName/exeName", () => {
  assert.equal(codex.appName, "Codex");
  assert.equal(codex.exeName, "Codex.exe");
});
check("codex uses the independent codex token family", () => assert.equal(codex.tokens, "codex"));
check("codex ports: CDP 9444 / API 9445", () => {
  assert.equal(codex.cdpPort, 9444);
  assert.equal(codex.apiPort, 9445);
});
check("codex data dir defaults to ~/.codex-beautify", () =>
  assert.equal(codex.defaultDataDir(), path.join(os.homedir(), ".codex-beautify")));
check("codex env vars", () => {
  assert.deepEqual(codex.exeEnvVars, ["CODEX_EXE_PATH"]);
  assert.deepEqual(codex.dataDirEnvVars, ["CODEX_BEAUTIFY_DATA_DIR"]);
});
check("codex supports chat UI", () => assert.equal(codex.supportsChatUi, true));
check("codex trusts URL only (no title matching)", () => {
  assert.deepEqual(codex.rendererUrlIncludes, ["app://-/index.html", "app://-/", "webview/index.html"]);
  assert.deepEqual(codex.rendererTitles, []);
});
check("codex startup probe is codex-skeleton", () => assert.equal(codex.startupProbe, "codex-skeleton"));
check("codex fallback CDP ports empty", () => assert.deepEqual(fallbackCdpPorts(codex), []));

check("isTargetId recognises codex / legacy ids", () => {
  assert.ok(isTargetId("codex"));
  assert.ok(isTargetId("zcode"));
  assert.ok(isTargetId("workbuddy"));
  assert.ok(!isTargetId("auto"));
  assert.ok(!isTargetId("gpt"));
});
check("shared source keeps its default and respects explicit Codex", () => {
  withEnv({ BEAUTIFY_TARGET: undefined, WORKBUDDY_BEAUTIFY_DATA_DIR: undefined, ZCODE_BEAUTIFY_DATA_DIR: undefined }, () => assert.equal(resolveTargetId(), "zcode"));
  for (const host of ["zcode", "workbuddy"]) {
    withEnv({ BEAUTIFY_TARGET: host }, () => assert.equal(resolveTargetId("codex"), "codex"));
  }
});
check("BEAUTIFY_TARGET env outranks data-dir heuristics", () => {
  withEnv(
    { BEAUTIFY_TARGET: "workbuddy", CODEX_BEAUTIFY_DATA_DIR: "c", ZCODE_BEAUTIFY_DATA_DIR: "z" },
    () => assert.equal(resolveTargetId(), "workbuddy")
  );
});
check("setTarget('codex') resolves the codex profile", () => assert.equal(setTarget("codex").id, "codex"));

check("store desktop and CLI use separate paths", () => {
  const base = "C:/Program Files/WindowsApps/OpenAI.Codex_26.1209_x64/app/";
  assert.ok(isCodexDesktopProcessPath(base + "ChatGPT.exe"));
  assert.ok(isCodexDesktopProcessPath(base + "Codex.exe"));
  assert.ok(!isCodexDesktopProcessPath(base + "resources/codex.exe"));
  assert.ok(!isCodexDesktopProcessPath("C:/npm/codex.exe"));
  assert.equal(resolveTargetId("codex"), "codex");
});
check("Store ChatGPT uses the package-specific execution alias, including after updates", () => {
  withEnv({ LOCALAPPDATA: "C:\\Users\\Test User\\AppData\\Local" }, () => {
    for (const pkg of ["OpenAI.Codex_26.1209.2770.0_x64", "openai.codex_27.1.2.3_arm64"]) {
      const image = `D:/WindowsApps/${pkg}__2p2nqsd0c76g0/app/ChatGPT.exe`;
      assert.equal(codexWindowsLaunchPath(image),
        "C:\\Users\\Test User\\AppData\\Local\\Microsoft\\WindowsApps\\OpenAI.Codex_2p2nqsd0c76g0\\chatgpt-desktop.exe");
    }
  });
});
check("ordinary installs, older shells and other publishers retain their executable", () => {
  for (const image of ["D:\\Codex\\app\\ChatGPT.exe", "C:\\custom\\Codex.exe",
    "D:/WindowsApps/OpenAI.Codex_26.1.0.0_x64__2p2nqsd0c76g0/app/Codex.exe",
    "D:/WindowsApps/OpenAI.Codex_26.1.0.0_x64__other/app/ChatGPT.exe"]) {
    assert.equal(codexWindowsLaunchPath(image), image);
  }
});
const denied = Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
const mocked = mock.method(ChildProcess.prototype, "spawn", () => { throw denied; });
try {
  await assert.rejects(spawnDetached("Codex desktop", "fixture.exe", [], { stdio: "ignore" }),
    (error: Error) => error.cause === denied && /Codex desktop .*fixture\.exe.*EPERM/.test(error.message));
} finally {
  mocked.mock.restore();
}
await assert.rejects(spawnDetached("beautify service", path.join(os.tmpdir(), "codex-test-missing-dir", "node.exe"),
  [], { stdio: "ignore" }), /beautify service .*node\.exe.*ENOENT/);
console.log("ok   detached startup reports desktop EPERM and asynchronous service ENOENT");
if(process.platform === "win32") check("win32 codex candidates: env override first + conventional paths", () => {
  withEnv({ CODEX_EXE_PATH: "C:\\opt\\Codex\\Codex.exe" }, () => {
    const candidates = executableCandidates(codex, "win32");
    assert.equal(candidates[0], "C:\\opt\\Codex\\Codex.exe");
    assert.ok(candidates.includes("C:\\Program Files\\Codex\\Codex.exe"));
    assert.ok(candidates.includes(path.join(localAppData(), "Programs", "Codex", "Codex.exe")));
    assert.ok(!candidates.includes(path.join(os.homedir(), "AppData", "Roaming", "npm", "codex.exe")));
  });
});
check("linux codex candidates empty (never the CLI)", () =>
  assert.deepEqual(executableCandidates(codex, "linux"), []));

const page = (url: string, title = "Codex"): CdpTarget =>
  ({ id: "t", type: "page", title, url, webSocketDebuggerUrl: "ws://127.0.0.1/devtools/page/t" });

check("codex accepts app://-/index.html", () =>
  assert.equal(pickRendererTargets([page("app://-/index.html")], codex).length, 1));
check("codex accepts app://-/", () =>
  assert.equal(pickRendererTargets([page("app://-/")], codex).length, 1));
check("codex accepts file webview/index.html", () =>
  assert.equal(
    pickRendererTargets([page("file:///C:/Program Files/WindowsApps/OpenAI.Codex/app/webview/index.html")], codex).length,
    1
  ));
check("codex rejects misleading URLs and auxiliary pages",()=>{
  for(const url of ["https://example.org/?q=app://-/","app://-/application-network","app://-/index.html?windowType=detached-window","devtools://-/webview/index.html","https://example.org/webview/index.html"]) {
    assert.equal(pickRendererTargets([page(url)], codex).length,0,url);
  }
});
check("codex rejects title-only match", () =>
  assert.equal(pickRendererTargets([page("https://example.com/", "Codex")], codex).length, 0));
check("codex never falls through to an arbitrary page", () =>
  assert.equal(pickRendererTargets([page("http://localhost:3000/")], codex).length, 0));
check("codex excludes non-page targets", () =>
  assert.equal(pickRendererTargets([{ ...page("app://-/index.html"), type: "worker" }], codex).length, 0));
check("codex excludes pages without a ws url", () => {
  const candidate = page("app://-/index.html");
  delete candidate.webSocketDebuggerUrl;
  assert.equal(pickRendererTargets([candidate], codex).length, 0);
});
check("zcode title matching is untouched (regression)", () =>
  assert.equal(pickRendererTargets([page("about:blank", "ZCode")], TARGETS.zcode).length, 1));

const theme = themeFromSourceColor(argbFromRgb(42, 96, 153));
const assets: WallpaperAssets = {
  dataUri: "data:image/jpeg;base64,AAAA",
  sourceArgb: argbFromRgb(42, 96, 153),
  theme,
  focus: { fit: "cover", x: 0.5, y: 0.5 },
};
const config = (): BeautifyConfig => ({ ...DEFAULT_CONFIG, monet: true, wallpaperVisible: true, sidebarDim: 20 });

setTarget("codex");
const payload = buildPayload(config(), assets);
check("codex payload flags chat UI on", () => assert.equal(payload.chatUi, true));
check("codex payload picks the codex probe", () => assert.equal(payload.startupProbe, "codex-skeleton"));
check("codex payload skips the ZCode queue mask", () =>
  assert.ok(!payload.css.includes('data-testid="v4-queue"')));
check("codex payload skips the ZCode file-tree sticky cover", () =>
  assert.ok(!payload.css.includes("workspace-file-tree-panel")));
check("codex payload leaks no WorkBuddy tokens", () =>
  assert.ok(!payload.css.includes("--wb-bg-primary")));

const boot = buildBootstrapScript(payload);
check("bootstrap bakes CHAT_UI=true", () => assert.ok(boot.includes("var CHAT_UI = true")));
check("bootstrap bakes the codex probe", () => assert.ok(boot.includes('var PROBE = "codex-skeleton"')));
check("bootstrap carries the codex splash selector", () =>
  assert.ok(boot.includes("#codex-splash, [data-codex-loading], .codex-loading")));

const probeJs = startupProbeJs("codex-skeleton");
check("startupProbeJs emits the codex branch", () => {
  assert.ok(probeJs.includes("'codex-skeleton'"));
  assert.ok(probeJs.includes("#codex-splash"));
});

console.log(failed === 0 ? "\nT48: all checks passed" : `\nT48: ${failed} check(s) FAILED`);
if (failed > 0) process.exitCode = 1;
