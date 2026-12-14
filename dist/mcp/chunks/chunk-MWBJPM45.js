import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);

// dist/core/codexWindows.js
import { execFile, execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { win32 as pathWin32 } from "node:path";
var IS_WINDOWS = process.platform === "win32";
var DESKTOP_EXECUTABLES = ["ChatGPT.exe", "Codex.exe"];
function expandEnvironmentVariables(value) {
  return value.replace(/%([^%]+)%/g, (match, name) => {
    const key = Object.keys(process.env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key ? process.env[key] ?? match : match;
  });
}
function normalizeWindowsPath(value) {
  if (!value)
    return "";
  let cleaned = value.replace(/\u0000/g, "").trim().replace(/^\uFEFF/, "");
  if (cleaned.length >= 2 && (cleaned.startsWith('"') && cleaned.endsWith('"') || cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = expandEnvironmentVariables(cleaned);
  if (!cleaned)
    return "";
  const normalized = pathWin32.normalize(cleaned);
  const root = pathWin32.parse(normalized).root;
  return normalized.length > root.length ? normalized.replace(/\\+$/, "") : normalized;
}
function isDirectoryPath(value) {
  const normalized = normalizeWindowsPath(value);
  if (!normalized)
    return false;
  try {
    return statSync(normalized).isDirectory();
  } catch {
    return pathWin32.extname(normalized).toLowerCase() !== ".exe";
  }
}
function addCandidate(paths, seen, value) {
  const candidate = normalizeWindowsPath(value);
  if (!candidate)
    return;
  const key = candidate.toLowerCase();
  if (seen.has(key))
    return;
  seen.add(key);
  paths.push(candidate);
}
function addCandidatesFromRoot(paths, seen, root) {
  const normalizedRoot = normalizeWindowsPath(root);
  if (!normalizedRoot)
    return;
  for (const executable of DESKTOP_EXECUTABLES) {
    addCandidate(paths, seen, pathWin32.join(normalizedRoot, "app", executable));
  }
  for (const executable of DESKTOP_EXECUTABLES) {
    addCandidate(paths, seen, pathWin32.join(normalizedRoot, executable));
  }
}
function addOverrideCandidates(paths, seen, override) {
  const normalized = normalizeWindowsPath(override);
  if (!normalized)
    return;
  if (isDirectoryPath(normalized)) {
    addCandidatesFromRoot(paths, seen, normalized);
  } else {
    addCandidate(paths, seen, normalized);
  }
}
function getAppxInstallLocation() {
  if (!IS_WINDOWS)
    return void 0;
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$package = Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1",
    "if ($package) { [string]$package.InstallLocation }"
  ].join("; ");
  try {
    const output = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 1e4,
      maxBuffer: 1024 * 1024
    });
    return output.replace(/\u0000/g, "").split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0);
  } catch {
    return void 0;
  }
}
function getCommonInstallRoots() {
  const localAppData = process.env.LOCALAPPDATA;
  const programFiles = process.env.ProgramFiles;
  const programFilesX86 = process.env["ProgramFiles(x86)"];
  const roots = [
    localAppData && pathWin32.join(localAppData, "Programs", "OpenAI", "Codex"),
    localAppData && pathWin32.join(localAppData, "Programs", "Codex"),
    localAppData && pathWin32.join(localAppData, "OpenAI", "Codex"),
    localAppData && pathWin32.join(localAppData, "Codex"),
    programFiles && pathWin32.join(programFiles, "OpenAI", "Codex"),
    programFiles && pathWin32.join(programFiles, "Codex"),
    programFilesX86 && pathWin32.join(programFilesX86, "OpenAI", "Codex"),
    programFilesX86 && pathWin32.join(programFilesX86, "Codex")
  ];
  return roots.filter((root) => Boolean(root));
}
function codexWindowsCandidates() {
  if (!IS_WINDOWS)
    return [];
  const paths = [];
  const seen = /* @__PURE__ */ new Set();
  const override = process.env.CODEX_EXE_PATH;
  if (override) {
    addOverrideCandidates(paths, seen, override);
  }
  const installLocation = getAppxInstallLocation();
  if (installLocation) {
    addCandidatesFromRoot(paths, seen, installLocation);
  }
  for (const root of getCommonInstallRoots()) {
    addCandidatesFromRoot(paths, seen, root);
  }
  return paths;
}
function codexWindowsLaunchPath(executable) {
  const store = /\\WindowsApps\\OpenAI\.Codex_[^\\]+__2p2nqsd0c76g0\\app\\ChatGPT\.exe$/i;
  if (!store.test(pathWin32.normalize(executable)))
    return executable;
  const local = process.env.LOCALAPPDATA;
  if (!local)
    throw new Error("Cannot locate the Codex Store launch alias because LOCALAPPDATA is missing.");
  return pathWin32.join(local, "Microsoft", "WindowsApps", "OpenAI.Codex_2p2nqsd0c76g0", "chatgpt-desktop.exe");
}
function isConfiguredCodexPath(executablePath) {
  const override = process.env.CODEX_EXE_PATH;
  if (!override)
    return false;
  const normalizedOverride = normalizeWindowsPath(override).toLowerCase();
  if (!normalizedOverride)
    return false;
  if (executablePath === normalizedOverride)
    return true;
  return isDirectoryPath(override) && executablePath.startsWith(`${normalizedOverride}\\`);
}
function isCodexDesktopProcessPath(value) {
  const executablePath = normalizeWindowsPath(value).toLowerCase();
  if (!executablePath)
    return false;
  const executableName = pathWin32.basename(executablePath);
  if (executableName !== "chatgpt.exe" && executableName !== "codex.exe") {
    return false;
  }
  if (executablePath.includes("\\resources\\") || executablePath.includes("\\node_modules\\")) {
    return false;
  }
  if (isConfiguredCodexPath(executablePath))
    return true;
  if (getCommonInstallRoots().some((root) => pathWin32.dirname(executablePath) === root.toLowerCase()))
    return true;
  if (!/\\app\\(chatgpt|codex)\.exe$/.test(executablePath)) {
    return false;
  }
  return executablePath.includes("\\openai.codex_") || executablePath.includes("\\codex\\app\\");
}
function getRunningExecutablePaths() {
  if (!IS_WINDOWS)
    return Promise.resolve([]);
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    `@(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'") | ForEach-Object { if ($_.ExecutablePath) { [string]$_.ExecutablePath } }`
  ].join("; ");
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 1e4,
      maxBuffer: 1024 * 1024
    }, (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }
      resolve(stdout.replace(/\u0000/g, "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0));
    });
  });
}
async function isCodexDesktopRunning() {
  const executablePaths = await getRunningExecutablePaths();
  return executablePaths.some(isCodexDesktopProcessPath);
}

export {
  codexWindowsCandidates,
  codexWindowsLaunchPath,
  isCodexDesktopProcessPath,
  isCodexDesktopRunning
};
