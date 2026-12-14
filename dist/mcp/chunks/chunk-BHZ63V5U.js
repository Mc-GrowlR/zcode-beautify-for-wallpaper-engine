import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  codexWindowsCandidates
} from "./chunk-MWBJPM45.js";

// dist/core/target.js
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function localAppData() {
  return process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
}
function workbuddyCandidates() {
  const out = [];
  for (const key of ["WORKBUDDY_EXE_PATH", "WORKBUDDY_WINDOWS_APP_INSTALL_DIR", "WORKBUDDY_APP_INSTALL_DIR"]) {
    const v = process.env[key];
    if (!v)
      continue;
    out.push(v.toLowerCase().endsWith(".exe") ? v : path.join(v, "WorkBuddy.exe"));
  }
  out.push(path.join(localAppData(), "Programs", "WorkBuddy", "WorkBuddy.exe"), "C:\\Program Files\\WorkBuddy\\WorkBuddy.exe", path.join(os.homedir(), "AppData", "Local", "WorkBuddy", "WorkBuddy.exe"));
  const discovered = readWindowsInstallPath("WorkBuddy");
  if (discovered)
    out.push(discovered);
  return out.filter(Boolean);
}
function zcodeCandidates() {
  const out = [];
  const dir = process.env.ZCODE_WINDOWS_APP_INSTALL_DIR;
  if (dir)
    out.push(path.join(dir, "ZCode.exe"));
  out.push("C:\\Program Files\\ZCode\\ZCode.exe", path.join(localAppData(), "Programs", "ZCode", "ZCode.exe"));
  const discovered = readWindowsInstallPath("ZCode");
  if (discovered)
    out.push(discovered);
  return out.filter(Boolean);
}
var installPathCache;
function safeIsFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function readWindowsInstallPath(product) {
  if (process.platform !== "win32")
    return void 0;
  installPathCache ??= /* @__PURE__ */ new Map();
  if (installPathCache.has(product))
    return installPathCache.get(product);
  const result = queryRegistry(product) ?? queryRegistryViaPowerShell(product);
  installPathCache.set(product, result);
  return result;
}
function queryRegistry(product) {
  for (const root of ["HKCU", "HKLM"]) {
    const key = `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${product}.exe`;
    try {
      const stdout = execFileSync("reg", ["query", key, "/ve"], {
        encoding: "utf8",
        timeout: 4e3,
        windowsHide: true
      });
      const match = stdout.match(/([A-Za-z]:\\[^"\r\n]*?\.exe)/i);
      if (match && safeIsFile(match[1]))
        return match[1];
    } catch {
    }
  }
  for (const root of ["HKCU", "HKLM"]) {
    const key = `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`;
    try {
      const stdout = execFileSync("reg", ["query", key, "/s", "/f", `${product}.exe`, "/d"], { encoding: "utf8", timeout: 8e3, windowsHide: true });
      for (const line of stdout.split(/\r?\n/)) {
        if (!new RegExp(`${product}\\.exe`, "i").test(line))
          continue;
        const match = line.match(/([A-Za-z]:\\[^",\r\n]*?\.exe)/i);
        if (match && safeIsFile(match[1]))
          return match[1];
      }
    } catch {
    }
  }
  return void 0;
}
function queryRegistryViaPowerShell(product) {
  const script = [
    `$p='${product.replace(/'/g, "''")}'`,
    `$out=@()`,
    `foreach($r in 'HKCU','HKLM'){`,
    `  try{ $k=Get-Item "Registry::$r\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$p.exe" -ErrorAction Stop; $d=$k.GetValue(''); if($d){$out+=$d} }catch{}`,
    `  try{ Get-ChildItem "Registry::$r\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall" -ErrorAction SilentlyContinue | ForEach-Object {`,
    `    $v=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue`,
    `    if($v.DisplayIcon -and $v.DisplayIcon -match [regex]::Escape($p)){ $out+=$v.DisplayIcon }`,
    `  } }catch{}`,
    `}`,
    `$out | ForEach-Object { if($_ -match '([A-Za-z]:\\\\[^",]*?\\.exe)'){ $Matches[1] } }`
  ].join("\n");
  try {
    const stdout = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: 12e3,
      windowsHide: true
    });
    for (const line of stdout.split(/\r?\n/)) {
      const candidate = line.trim();
      if (candidate && safeIsFile(candidate))
        return candidate;
    }
  } catch {
  }
  return void 0;
}
var CODEX = {
  id: "codex",
  appName: "Codex",
  exeName: "Codex.exe",
  exeEnvVars: ["CODEX_EXE_PATH"],
  macExeEnvVar: "CODEX_APP_PATH",
  tokens: "codex",
  dataDirEnvVars: ["CODEX_BEAUTIFY_DATA_DIR"],
  cdpPort: 9444,
  apiPort: 9445,
  defaultDataDir: () => path.join(os.homedir(), ".codex-beautify"),
  rendererUrlIncludes: ["app://-/index.html", "app://-/", "webview/index.html"],
  rendererTitles: [],
  updaterUrlIncludes: [],
  launchArgs: [
    "--remote-debugging-address=127.0.0.1",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding"
  ],
  supportsChatUi: true,
  sidebarSelector: ".app-shell-left-panel, [data-sidebar-navigation-root]:not(.app-shell-left-panel *)",
  startupProbe: "codex-skeleton",
  launcher: {
    shortcutMatch: "*Codex.exe",
    registryKeys: []
  }
};
var ZCODE = {
  id: "zcode",
  appName: "ZCode",
  exeName: "ZCode.exe",
  exeEnvVars: ["ZCODE_WINDOWS_APP_INSTALL_DIR"],
  macExeEnvVar: "ZCODE_APP_PATH",
  tokens: "color",
  dataDirEnvVars: ["ZCODE_BEAUTIFY_DATA_DIR"],
  cdpPort: 9222,
  apiPort: 9223,
  defaultDataDir: () => path.join(os.homedir(), ".zcode", "cli", "plugins", "data", "zcode-beautify"),
  rendererUrlIncludes: ["out/renderer/index.html"],
  rendererTitles: ["ZCode"],
  updaterUrlIncludes: ["windowKind=update-status"],
  launchArgs: [
    // A transparent window gets misjudged as fully occluded, which stops all
    // renderer painting and throttles timers past 1s.
    "--disable-features=CalculateNativeWinOcclusion",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding"
  ],
  sidebarSelector: "#sidebar",
  supportsChatUi: true,
  startupProbe: "zcode-body-class",
  launcher: {
    shortcutMatch: "*ZCode.exe",
    registryKeys: [
      "HKCU:\\Software\\Classes\\zcode\\shell\\open\\command",
      "HKCU:\\Software\\Classes\\Directory\\shell\\ZCode.OpenInZCode\\command",
      "HKCU:\\Software\\Classes\\Drive\\shell\\ZCode.OpenInZCode\\command"
    ]
  }
};
var WORKBUDDY = {
  id: "workbuddy",
  appName: "WorkBuddy",
  exeName: "WorkBuddy.exe",
  exeEnvVars: ["WORKBUDDY_EXE_PATH", "WORKBUDDY_WINDOWS_APP_INSTALL_DIR", "WORKBUDDY_APP_INSTALL_DIR"],
  macExeEnvVar: "WORKBUDDY_APP_PATH",
  tokens: "wb",
  dataDirEnvVars: ["WORKBUDDY_BEAUTIFY_DATA_DIR"],
  cdpPort: 9333,
  apiPort: 9334,
  defaultDataDir: () => path.join(os.homedir(), ".workbuddy", "plugins", "data", "zcode-beautify"),
  // file:///<install>/resources/app.asar/renderer/index.html?windowTheme=…
  // …/resources/app.asar/renderer/index.html (ZCode's is app.asar/out/renderer,
  // so the anchored fragment keeps the two apart when both clients run).
  rendererUrlIncludes: ["/app.asar/renderer/index.html"],
  rendererTitles: ["WorkBuddy"],
  updaterUrlIncludes: [],
  launchArgs: [
    // Same rationale as ZCode minus the occlusion experiment: a wallpaper
    // <video> must keep decoding while the window sits in the background.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding"
  ],
  sidebarSelector: "[data-sidebar-motion]",
  supportsChatUi: false,
  startupProbe: "workbuddy-skeleton",
  launcher: {
    shortcutMatch: "*WorkBuddy.exe",
    // Only the deep-link handler: WorkBuddy also registers file-type handlers
    // (WorkBuddy.image / .pdfX / …) whose command lines are shared with the
    // shell's "open with" flow — rewriting those risks breaking file open.
    registryKeys: ["HKCU:\\Software\\Classes\\workbuddy\\shell\\open\\command"]
  }
};
var TARGETS = { codex: CODEX, zcode: ZCODE, workbuddy: WORKBUDDY };
var builtHost = typeof __BEAUTIFY_HOST__ === "undefined" ? void 0 : __BEAUTIFY_HOST__;
function serviceName(app = target()) {
  return app.id === "codex" ? "codex-beautify" : "zcode-beautify";
}
var activeId;
function isTargetId(v) {
  return v === "codex" || v === "zcode" || v === "workbuddy";
}
function fallbackCdpPorts(app = target()) {
  return app.id === "zcode" ? [9229] : [];
}
function executableCandidates(app = target(), platform = process.platform) {
  if (platform === "win32") {
    if (app.id === "codex")
      return codexWindowsCandidates();
    return app.id === "workbuddy" ? workbuddyCandidates() : zcodeCandidates();
  }
  if (platform === "darwin")
    return macCandidates(app);
  if (app.id === "codex")
    return [];
  return app.id === "workbuddy" ? ["/usr/bin/workbuddy", "/opt/WorkBuddy/workbuddy"] : ["/usr/bin/zcode", "/opt/ZCode/zcode"];
}
function macCandidates(app) {
  const executable = (bundle) => path.join(bundle, "Contents", "MacOS", app.appName);
  const override = process.env[app.macExeEnvVar];
  return [
    ...override ? [override.toLowerCase().endsWith(".app") ? executable(override) : override] : [],
    executable(`/Applications/${app.appName}.app`),
    executable(path.join(os.homedir(), "Applications", `${app.appName}.app`))
  ];
}
function findExecutable(app = target()) {
  return executableCandidates(app).find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
}
function resolveTargetId(requested) {
  if (builtHost)
    return builtHost;
  if (isTargetId(requested))
    return requested;
  if (requested === "auto")
    return detectTargetId();
  const env = process.env.BEAUTIFY_TARGET;
  if (isTargetId(env))
    return env;
  if (env === "auto")
    return detectTargetId();
  if (process.env.WORKBUDDY_BEAUTIFY_DATA_DIR && !process.env.ZCODE_BEAUTIFY_DATA_DIR)
    return "workbuddy";
  return "zcode";
}
function detectTargetId() {
  const zcode = findExecutable(ZCODE);
  const workbuddy = findExecutable(WORKBUDDY);
  if (workbuddy && !zcode)
    return "workbuddy";
  return "zcode";
}
function target() {
  return TARGETS[activeId ?? (activeId = resolveTargetId())];
}

export {
  TARGETS,
  serviceName,
  fallbackCdpPorts,
  findExecutable,
  target
};
