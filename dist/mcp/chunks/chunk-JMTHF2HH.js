import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  detectWallpaperType,
  hasVideoExtension
} from "./chunk-GGDNSB2C.js";
import {
  dataDir
} from "./chunk-HYEAXDTU.js";

// dist/core/scenePipeline.js
import fs3 from "node:fs";
import path5 from "node:path";

// dist/core/exec.js
import { execFile } from "node:child_process";
import { promisify } from "node:util";
var execRaw = promisify(execFile);
var execFileP = ((cmd, args, opts = {}) => execRaw(cmd, args, { windowsHide: true, ...opts }));

// dist/core/dependencyCheck.js
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
var exec = execFileP;
var WE_EXE_RELATIVE = path.join("steamapps", "common", "wallpaper_engine", "wallpaper64.exe");
var MIN_FFMPEG_MAJOR = 5;
async function checkWallpaperEngine() {
  if (process.platform !== "win32") {
    return { ok: false, detail: "Wallpaper Engine is Windows-only" };
  }
  const running = await findRunningWallpaperProcess();
  if (running)
    return { ok: true, path: running, detail: "detected via running wallpaper64.exe process" };
  const registry = await findWallpaperInRegistry();
  if (registry)
    return { ok: true, path: registry, detail: "detected via HKLM\\SOFTWARE\\Wallpaper Engine" };
  for (const candidate of steamLibraryCandidates()) {
    const exe = path.join(candidate, WE_EXE_RELATIVE);
    if (isFile(exe))
      return { ok: true, path: exe, detail: `detected via Steam library ${candidate}` };
  }
  const onPath = await whereExecutable("wallpaper64.exe");
  if (onPath[0])
    return { ok: true, path: onPath[0], detail: "detected on PATH" };
  return { ok: false, detail: "wallpaper64.exe not found in registry, Steam libraries or PATH" };
}
async function checkFfmpeg() {
  const override = process.env.ZCODE_BEAUTIFY_FFMPEG;
  const candidates = override ? [override, ...await ffmpegCandidates()] : await ffmpegCandidates();
  for (const candidate of candidates) {
    const exe = isFile(candidate) ? candidate : void 0;
    if (!exe)
      continue;
    const version = await ffmpegVersion(exe);
    if (version === void 0)
      continue;
    if (version.major < MIN_FFMPEG_MAJOR) {
      return {
        ok: false,
        path: exe,
        detail: `ffmpeg ${version.raw} found but ddagrab needs >= ${MIN_FFMPEG_MAJOR}.0`
      };
    }
    return { ok: true, path: exe, detail: `ffmpeg ${version.raw}` };
  }
  const extra = process.platform === "darwin" ? " or the Homebrew prefixes" : "";
  return { ok: false, detail: "ffmpeg not found on PATH" + extra + (override ? ` (env override ${override} not usable)` : "") };
}
function ffmpegSearchDirs(pathValue, platform = process.platform) {
  const dirs = (pathValue ?? "").split(platform === "win32" ? ";" : ":").map((dir) => dir.trim()).filter(Boolean);
  if (platform === "darwin")
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  return [...new Set(dirs)];
}
function getInstallGuide(missing, platform = process.platform) {
  const sections = [];
  if (missing.includes("we")) {
    sections.push([
      "## Wallpaper Engine \u672A\u68C0\u6D4B\u5230",
      "",
      "1. \u901A\u8FC7 Steam \u5B89\u88C5 Wallpaper Engine\uFF08\u5546\u5E97\u9875\uFF1Ahttps://store.steampowered.com/app/431960\uFF09\u3002",
      "2. \u542F\u52A8\u4E00\u6B21 Wallpaper Engine\uFF0C\u5E76\u81F3\u5C11\u8BA2\u9605\u4E00\u4E2A\u300C\u573A\u666F\uFF08Scene\uFF09\u300D\u7C7B\u578B\u58C1\u7EB8\u3002",
      "3. \u5982\u679C\u5B89\u88C5\u5728\u975E\u9ED8\u8BA4 Steam \u5E93\uFF0C\u65E0\u9700\u989D\u5916\u914D\u7F6E\u2014\u2014\u63D2\u4EF6\u4F1A\u81EA\u52A8\u626B\u63CF\u6240\u6709 Steam \u5E93\u3002",
      "4. \u5B89\u88C5\u5B8C\u6210\u540E\u70B9\u51FB\u300C\u5DF2\u5B89\u88C5\uFF0C\u91CD\u8BD5\u300D\u3002"
    ].join("\n"));
  }
  if (missing.includes("ffmpeg")) {
    sections.push([
      "## ffmpeg \u672A\u68C0\u6D4B\u5230\uFF08\u9700\u8981 5.0 \u6216\u66F4\u9AD8\u7248\u672C\uFF09",
      "",
      ...platform === "win32" ? [
        "\u4EFB\u9009\u4E00\u79CD\u65B9\u5F0F\u5B89\u88C5\uFF1A",
        "",
        "- winget\uFF1A`winget install Gyan.FFmpeg`\uFF08\u63A8\u8350\uFF0C\u81EA\u52A8\u52A0\u5165 PATH\uFF09",
        "- \u624B\u52A8\uFF1A\u4ECE https://www.gyan.dev/ffmpeg/builds/ \u4E0B\u8F7D essentials \u7248\uFF0C",
        "  \u89E3\u538B\u540E\u628A bin \u76EE\u5F55\u52A0\u5165 PATH\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF ZCODE_BEAUTIFY_FFMPEG \u6307\u5411 ffmpeg.exe\u3002",
        "",
        "\u5B89\u88C5\u5B8C\u6210\u540E\u91CD\u542F\u7EC8\u7AEF\uFF08\u8BA9 PATH \u751F\u6548\uFF09\uFF0C\u518D\u70B9\u51FB\u300C\u5DF2\u5B89\u88C5\uFF0C\u91CD\u8BD5\u300D\u3002"
      ] : platform === "darwin" ? [
        "- `brew install ffmpeg`\uFF08Homebrew \u9ED8\u8BA4\u88C5\u5230 /opt/homebrew/bin \u6216 /usr/local/bin\uFF0C\u63D2\u4EF6\u4F1A\u81EA\u52A8\u5230\u8FD9\u4E24\u4E2A\u76EE\u5F55\u67E5\u627E\uFF09",
        "- \u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF ZCODE_BEAUTIFY_FFMPEG \u6307\u5411 ffmpeg \u53EF\u6267\u884C\u6587\u4EF6\u3002",
        "",
        "\u5B89\u88C5\u5B8C\u6210\u540E\u70B9\u51FB\u300C\u5DF2\u5B89\u88C5\uFF0C\u91CD\u8BD5\u300D\u3002"
      ] : [
        "- \u7528\u53D1\u884C\u7248\u7684\u5305\u7BA1\u7406\u5668\u5B89\u88C5\uFF08\u5982 `sudo apt install ffmpeg`\uFF09\uFF0C\u5E76\u786E\u4FDD ffmpeg \u5728 PATH \u91CC",
        "- \u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF ZCODE_BEAUTIFY_FFMPEG \u6307\u5411 ffmpeg \u53EF\u6267\u884C\u6587\u4EF6\u3002",
        "",
        "\u5B89\u88C5\u5B8C\u6210\u540E\u70B9\u51FB\u300C\u5DF2\u5B89\u88C5\uFF0C\u91CD\u8BD5\u300D\u3002"
      ]
    ].join("\n"));
  }
  return sections.join("\n\n");
}
async function findRunningWallpaperProcess() {
  try {
    const { stdout } = await exec("powershell", [
      "-NoProfile",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "Name='wallpaper64.exe'" | Select-Object -First 1).ExecutablePath`
    ], { timeout: 8e3 });
    const p = stdout.trim();
    return p && isFile(p) ? p : void 0;
  } catch {
    return void 0;
  }
}
async function findWallpaperInRegistry() {
  for (const key of ["HKLM\\SOFTWARE\\Wallpaper Engine", "HKCU\\SOFTWARE\\Wallpaper Engine"]) {
    try {
      const { stdout } = await exec("reg", ["query", key, "/v", "InstallPath"], { timeout: 5e3 });
      const match = /\sInstallPath\s+REG_SZ\s+(.+)/.exec(stdout);
      const dir = match?.[1]?.trim();
      if (dir) {
        const exe = path.join(dir, "wallpaper64.exe");
        if (isFile(exe))
          return exe;
      }
    } catch {
    }
  }
  return void 0;
}
var registrySteamPathCache;
var registrySteamPathProbed = false;
function registrySteamPath() {
  if (registrySteamPathProbed)
    return registrySteamPathCache;
  registrySteamPathProbed = true;
  for (const key of ["HKCU\\Software\\Valve\\Steam", "HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", "HKLM\\SOFTWARE\\Valve\\Steam"]) {
    try {
      const out = execFileSync("reg", ["query", key, "/v", "SteamPath"], { timeout: 4e3, encoding: "utf8" });
      const m = /SteamPath\s+REG_SZ\s+(\S+)/.exec(out);
      if (m?.[1]) {
        registrySteamPathCache = m[1];
        return registrySteamPathCache;
      }
    } catch {
    }
  }
  return void 0;
}
function steamLibraryCandidates() {
  const candidates = /* @__PURE__ */ new Set();
  const vdfRoots = [
    registrySteamPath(),
    "C:\\Program Files (x86)\\Steam",
    "C:\\Program Files\\Steam",
    ...driveRoots().flatMap((d) => [path.join(d, "Steam"), path.join(d, "SteamLibrary")])
  ].filter((p) => Boolean(p));
  for (const root of vdfRoots) {
    const vdf = path.join(root, "steamapps", "libraryfolders.vdf");
    for (const lib of parseVdfPaths(readFileSafe(vdf)))
      candidates.add(lib);
  }
  for (const drive of driveRoots()) {
    for (const name of ["SteamLibrary", "Steam", "Games\\Steam", "Program Files (x86)\\Steam"]) {
      candidates.add(path.join(drive, name));
    }
  }
  return [...candidates];
}
function parseVdfPaths(vdf) {
  const paths = [];
  for (const match of vdf.matchAll(/"path"\s*"([^"]+)"/gi)) {
    paths.push(match[1].replace(/\\\\/g, "\\"));
  }
  return paths;
}
var driveRootsCache;
function driveRoots() {
  if (driveRootsCache)
    return driveRootsCache;
  const roots = [];
  for (let i = 67; i <= 90; i++) {
    const drive = `${String.fromCharCode(i)}:\\`;
    try {
      fs.accessSync(drive);
      roots.push(drive);
    } catch {
    }
  }
  driveRootsCache = roots;
  return roots;
}
async function ffmpegCandidates() {
  if (process.platform === "win32")
    return whereExecutable("ffmpeg");
  return ffmpegSearchDirs(process.env.PATH).map((dir) => path.join(dir, "ffmpeg"));
}
async function whereExecutable(name) {
  try {
    const { stdout } = await exec("where", [name], { timeout: 5e3 });
    return stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  } catch {
    return [];
  }
}
async function ffmpegVersion(exe) {
  try {
    const { stdout } = await exec(exe, ["-version"], { timeout: 8e3 });
    const match = /ffmpeg version (\S+)/.exec(stdout);
    if (!match)
      return void 0;
    const raw = match[1];
    const numeric = raw.replace(/^n/i, "").match(/^(\d+)/);
    if (!numeric)
      return { raw, major: Number.MAX_SAFE_INTEGER };
    return { raw, major: Number(numeric[1]) };
  } catch {
    return void 0;
  }
}
function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function readFileSafe(p) {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

// dist/core/weLauncher.js
import { spawn } from "node:child_process";
var exec2 = execFileP;
var SceneWindowError = class extends Error {
};
var SceneWindowBlackError = class extends Error {
};
var PS_WINDOW_HELPERS = `
# ddagrab captures PHYSICAL pixels; without DPI awareness PowerShell returns
# logical (virtualized) coordinates and the crop lands on the wrong region.
Add-Type -Namespace N -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[N.Dpi]::SetProcessDPIAware() | Out-Null
Add-Type -Namespace Native -Name Win -MemberDefinition @'
[DllImport("user32.dll")]
public static extern bool SetWindowPos(IntPtr h, IntPtr after, int X, int Y, int cx, int cy, uint flags);
[DllImport("user32.dll")]
public static extern bool GetClientRect(IntPtr h, out RECT r);
[DllImport("user32.dll")]
public static extern bool ClientToScreen(IntPtr h, ref POINT p);
public struct RECT { public int Left, Top, Right, Bottom; }
public struct POINT { public int X, Y; }
'@
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WinEnum {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int m);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public static string FindExact(string title) {
    string hit = null;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256);
      GetWindowText(h, sb, 256);
      if (sb.ToString() == title) { hit = h.ToString(); return false; }
      return true;
    }, IntPtr.Zero);
    return hit;
  }
}
'@
function Find-WindowByTitle([string]$Title) {
  # FindWindowW misbehaves under PowerShell string marshaling for these
  # windows (verified: EnumWindows sees WE_Render, FindWindowW returns 0).
  $r = [WinEnum]::FindExact($Title)
  if ($r) { [long]$r } else { $null }
}
function Measure-Client([IntPtr]$h) {
  $cr = New-Object Native.Win+RECT
  [Native.Win]::GetClientRect($h, [ref]$cr) | Out-Null
  $pt = New-Object Native.Win+POINT
  [Native.Win]::ClientToScreen($h, [ref]$pt) | Out-Null
  ,@($pt.X, $pt.Y, ($cr.Right - $cr.Left), ($cr.Bottom - $cr.Top))
}
`;
async function windowIsBlack(title) {
  const script = `
Add-Type -AssemblyName System.Drawing
$p = Get-Process | Where-Object { $_.MainWindowTitle -eq '${title.replace(/'/g, "''")}' } | Select-Object -First 1
if ($p) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class ZB2 {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
}
'@
  $r = New-Object ZB2+RECT
  [ZB2]::GetClientRect($p.MainWindowHandle, [ref]$r) | Out-Null
  $w = $r.R - $r.L; $h = $r.B - $r.T
  if ($w -gt 0 -and $h -gt 0) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    [ZB2]::PrintWindow($p.MainWindowHandle, $hdc, 3) | Out-Null
    $g.ReleaseHdc($hdc); $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Output $ms.Length
  } else { Write-Output -1 }
} else { Write-Output -1 }`;
  try {
    const { stdout } = await exec2("powershell", ["-NoProfile", "-Command", script], { timeout: 15e3 });
    const bytes = Number(stdout.trim());
    if (!Number.isFinite(bytes) || bytes < 0)
      return null;
    return bytes < 3e4;
  } catch {
    return null;
  }
}
async function openSceneWindow(pkgPath, opts, wallpaperExePath) {
  const exe = wallpaperExePath ?? (await checkWallpaperEngine()).path;
  if (!exe)
    throw new SceneWindowError("Wallpaper Engine not found \u2014 cannot open scene window");
  const proc = spawn(exe, [
    "-control",
    "openWallpaper",
    "-file",
    pkgPath,
    "-playInWindow",
    opts.title,
    "-width",
    String(opts.width),
    "-height",
    String(opts.height)
  ], { stdio: "ignore", detached: true, windowsHide: true });
  proc.unref();
  const hwnd = await waitForWindow(opts.title, 15e3);
  if (hwnd === null) {
    throw new SceneWindowError(`Window "${opts.title}" did not appear within 15s`);
  }
  const client = await measureClientRect(hwnd, opts.title);
  await exec2("powershell", [
    "-NoProfile",
    "-Command",
    `Add-Type -Namespace N -Name Z -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);'
[N.Z]::SetWindowPos([IntPtr]${hwnd}, [IntPtr]1, 0, 0, 0, 0, 0x0003) | Out-Null`
  ], { timeout: 1e4 }).catch(() => void 0);
  return { title: opts.title, hwnd, client, proc };
}
async function closeSceneWindow(handle, wallpaperExePath) {
  const exe = wallpaperExePath ?? (await checkWallpaperEngine()).path;
  if (!exe)
    throw new SceneWindowError("Wallpaper Engine not found \u2014 cannot close scene window");
  await exec2(exe, ["-control", "closeWallpaper", "-playInWindow", handle.title], { timeout: 1e4 });
  const deadline = Date.now() + 1e4;
  while (Date.now() < deadline) {
    const still = await findWindowOnce(handle.title);
    if (still === null)
      return;
    await sleep(300);
  }
  throw new SceneWindowError(`Window "${handle.title}" still present 10s after closeWallpaper`);
}
async function waitForWindow(title, timeoutMs) {
  const script = `${PS_WINDOW_HELPERS}
$deadline = (Get-Date).AddMilliseconds(${timeoutMs})
while ((Get-Date) -lt $deadline) {
  $h = Find-WindowByTitle '${title}'
  if ($null -ne $h) { Write-Output $h; exit 0 }
  Start-Sleep -Milliseconds 300
}
exit 3`;
  try {
    const { stdout } = await exec2("powershell", ["-NoProfile", "-Command", script], { timeout: timeoutMs + 1e4 });
    const hwnd = Number(stdout.trim());
    return Number.isFinite(hwnd) && hwnd > 0 ? hwnd : null;
  } catch {
    return null;
  }
}
async function findWindowOnce(title) {
  const script = `${PS_WINDOW_HELPERS}
$h = Find-WindowByTitle '${title}'
if ($null -ne $h) { Write-Output $h }`;
  try {
    const { stdout } = await exec2("powershell", ["-NoProfile", "-Command", script], { timeout: 15e3 });
    const hwnd = Number(stdout.trim());
    return Number.isFinite(hwnd) && hwnd > 0 ? hwnd : null;
  } catch {
    return null;
  }
}
async function measureClientRect(hwnd, title) {
  const script = `${PS_WINDOW_HELPERS}
$c = Measure-Client ([IntPtr]${hwnd})
Write-Output ("{0},{1},{2},{3}" -f $c[0], $c[1], $c[2], $c[3])`;
  const { stdout } = await exec2("powershell", ["-NoProfile", "-Command", script], { timeout: 15e3 });
  return parseClientRect(stdout, title);
}
function parseClientRect(stdout, title) {
  const [x, y, width, height] = stdout.trim().split(",").map(Number);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new SceneWindowError(`Failed to measure client rect for "${title}" (got "${stdout.trim()}")`);
  }
  return { x, y, width, height };
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// dist/core/recorder.js
import { mkdirSync, rmSync } from "node:fs";
import path2 from "node:path";
var exec3 = execFileP;
var RecordError = class extends Error {
};
async function recordWindowBackground(handle, out, opts, ffmpeg) {
  const seqDir = path2.join(path2.dirname(path2.resolve(out)), `seq-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(seqDir, { recursive: true });
  const frameMs = Math.max(20, Math.round(1e3 / opts.fps));
  const script = `
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PW {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
}
'@
$target = [IntPtr]${handle.hwnd}
$r = New-Object PW+RECT
[PW]::GetClientRect($target, [ref]$r) | Out-Null
$w = $r.R - $r.L; $h = $r.B - $r.T
if ($w -le 0 -or $h -le 0) { Write-Output "0"; exit 1 }
$dir = '${seqDir.replace(/\\/g, "\\\\")}'
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$n = 0
while ($sw.ElapsedMilliseconds -lt ${opts.duration * 1e3}) {
  $targetMs = [math]::Floor(($sw.ElapsedMilliseconds + $frameMs) / $frameMs) * $frameMs
  # frame-pace to the requested cadence
  while ($sw.ElapsedMilliseconds -lt $targetMs) { Start-Sleep -Milliseconds 1 }
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  [PW]::PrintWindow($target, $hdc, 3) | Out-Null   # PW_CLIENTONLY|PW_RENDERFULLCONTENT
  $g.ReleaseHdc($hdc); $g.Dispose()
  $bmp.Save((Join-Path $dir ('f_{0:d6}.png' -f $n)), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  $n++
}
$sw.Stop()
Write-Output $n`;
  let frames = 0;
  try {
    const { stdout } = await exec3("powershell", ["-NoProfile", "-Command", script], {
      timeout: (opts.duration + 40) * 1e3,
      maxBuffer: 4 * 1024 * 1024
    });
    frames = Number(stdout.trim().split(/\r?\n/).pop() ?? "0");
  } catch (err) {
    throw new RecordError(`PrintWindow capture failed: ${err.message}`);
  } finally {
  }
  if (frames < 10)
    throw new RecordError(`PrintWindow captured too few frames (${frames})`);
  const outW = opts.outWidth ?? 1920;
  const outH = opts.outHeight ?? 1080;
  try {
    await exec3(ffmpeg, [
      "-y",
      "-hide_banner",
      "-loglevel",
      "warning",
      "-framerate",
      String(opts.fps),
      "-i",
      path2.join(seqDir, "f_%06d.png"),
      "-vf",
      `scale=${outW}:${outH}`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-an",
      out
    ], { timeout: 12e4, maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    throw new RecordError(`frame-sequence encode failed: ${err.message}`);
  } finally {
    rmSync(seqDir, { recursive: true, force: true });
  }
}
async function recordSceneWindow(handle, out, opts, ffmpegPath) {
  const ffmpeg = ffmpegPath ?? (await checkFfmpeg()).path;
  if (!ffmpeg)
    throw new RecordError("ffmpeg not found \u2014 cannot record scene window");
  mkdirSync(path2.dirname(path2.resolve(out)), { recursive: true });
  await recordWindowBackground(handle, out, {
    duration: opts.duration,
    fps: opts.fps,
    outWidth: opts.outWidth ?? 1920,
    outHeight: opts.outHeight ?? 1080
  }, ffmpeg);
}
async function analyzeBlackness(file, ffmpegPath) {
  const ffmpeg = ffmpegPath ?? (await checkFfmpeg()).path;
  if (!ffmpeg)
    throw new RecordError("ffmpeg not found \u2014 cannot analyze footage");
  let stderr = "";
  try {
    await exec3(ffmpeg, [
      "-hide_banner",
      "-i",
      file,
      "-vf",
      "blackdetect=d=0.5:pix_th=0.05",
      "-an",
      "-f",
      "null",
      "-"
    ], { timeout: 12e4, maxBuffer: 16 * 1024 * 1024 }).then((r) => stderr = r.stderr);
  } catch (err) {
    stderr = err.stderr ?? String(err);
  }
  const durationSec = Number(/Duration: (\d+):(\d+):([\d.]+)/.exec(stderr)?.slice(1).reduce((acc, v) => acc * 60 + Number(v), 0) ?? 0);
  const blackRanges = [...stderr.matchAll(/black_start:[\d.]+ black_end:([\d.]+) black_duration:([\d.]+)/g)];
  const blackSec = blackRanges.reduce((sum, m) => sum + Number(m[2]), 0);
  const blackFraction = durationSec > 0 ? blackSec / durationSec : 1;
  const meanLuma = await meanLumaOf(file, ffmpeg);
  return { blackFraction, meanLuma, durationSec };
}
async function meanLumaOf(file, ffmpeg) {
  try {
    const { stdout } = await exec3(ffmpeg, [
      "-hide_banner",
      "-i",
      file,
      "-vf",
      "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
      "-an",
      "-f",
      "null",
      "-"
    ], { timeout: 12e4, maxBuffer: 16 * 1024 * 1024 });
    const values = [...stdout.matchAll(/YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
    if (values.length === 0)
      return -1;
    return values.reduce((a, b) => a + b, 0) / values.length;
  } catch {
    return -1;
  }
}

// dist/core/loopProcessor.js
import { mkdirSync as mkdirSync2 } from "node:fs";
import path3 from "node:path";
var exec4 = execFileP;
var LoopError = class extends Error {
};
async function makeSeamless(input, output, fadeSec, ffmpegPath, options = {}) {
  const ffmpeg = ffmpegPath ?? (await checkFfmpeg()).path;
  if (!ffmpeg)
    throw new LoopError("ffmpeg not found \u2014 cannot process loop");
  const fullDuration = await probeDuration(input, ffmpeg);
  if (!Number.isFinite(fullDuration) || fullDuration <= fadeSec + 1) {
    throw new LoopError(`Input too short for a ${fadeSec}s crossfade (duration ${fullDuration}s)`);
  }
  const duration = Math.min(fullDuration, options.seconds ?? fullDuration);
  const startAt = Math.min(options.startAt ?? 0, fullDuration - duration);
  if (duration <= fadeSec + 1) {
    throw new LoopError(`Truncated input too short for a ${fadeSec}s crossfade (duration ${duration}s)`);
  }
  const tailStart = duration - fadeSec;
  const mainEnd = duration - fadeSec;
  const scale = options.maxWidth && options.maxWidth > 0 ? `scale=w='min(${options.maxWidth}\\,iw)':h=-2,` : "";
  const filter = [
    `[0:v]split[base][src]`,
    // crossfade base: the source tail, head image fades in over it
    `[src]trim=start=${tailStart.toFixed(4)},setpts=PTS-STARTPTS[tail]`,
    `[base]trim=end=${fadeSec.toFixed(4)},setpts=PTS-STARTPTS,format=yuva420p,fade=t=in:d=${fadeSec.toFixed(4)}:alpha=1[head]`,
    `[tail][head]overlay=format=auto[xfade]`,
    // main body: the source between the crossfade end and the tail start
    `[base]trim=start=${fadeSec.toFixed(4)}:end=${mainEnd.toFixed(4)},setpts=PTS-STARTPTS[main]`,
    `[xfade][main]concat=n=2:v=1:a=0[joined]`,
    `[joined]${scale}format=yuv420p[out]`
  ].join(";");
  mkdirSync2(path3.dirname(path3.resolve(output)), { recursive: true });
  await exec4(ffmpeg, [
    "-y",
    "-hide_banner",
    "-loglevel",
    "warning",
    // -ss/-t BEFORE -i: they must limit what the FILTERS see (an output-side
    // -t would cap the result while the trims ran on the whole stream).
    ...options.startAt ? ["-ss", startAt.toFixed(3)] : [],
    ...options.seconds ? ["-t", duration.toFixed(3)] : [],
    "-i",
    input,
    "-filter_complex",
    filter,
    "-map",
    "[out]",
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-preset",
    "veryfast",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-an",
    output
  ], { timeout: 6e5, maxBuffer: 16 * 1024 * 1024 });
  const outputDuration = await probeDuration(output, ffmpeg);
  return { inputDuration: duration, outputDuration };
}
async function probeDuration(file, ffmpegPath) {
  const ffprobe = ffmpegPath.replace(/ffmpeg(\.exe)?$/i, "ffprobe$1");
  try {
    const { stdout } = await exec4(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { timeout: 3e4 });
    return Number(stdout.trim());
  } catch {
    const { stderr } = await exec4(ffmpegPath, ["-hide_banner", "-i", file, "-f", "null", "-"], { timeout: 3e4, maxBuffer: 4 * 1024 * 1024 });
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number.NaN;
  }
}

// dist/core/cacheManager.js
import crypto from "node:crypto";
import fs2 from "node:fs";
import path4 from "node:path";
function scenesCacheRoot() {
  return path4.join(dataDir(), "scenes");
}
function getCachePath(hash) {
  return path4.join(scenesCacheRoot(), hash, "loop.mp4");
}
function hasCache(hash) {
  try {
    return fs2.statSync(getCachePath(hash)).isFile() && fs2.statSync(getCachePath(hash)).size > 0;
  } catch {
    return false;
  }
}
function computeHash(pkgPath, opts) {
  const md5 = crypto.createHash("md5");
  md5.update(fingerprint(pkgPath));
  md5.update(JSON.stringify(normalizeOpts(opts)));
  return md5.digest("hex");
}
function touchCache(hash) {
  const file = getCachePath(hash);
  const now = /* @__PURE__ */ new Date();
  try {
    fs2.utimesSync(file, now, now);
  } catch {
  }
}
function enforceLimit(maxBytes) {
  const root = scenesCacheRoot();
  let entries;
  try {
    entries = fs2.readdirSync(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sized = entries.filter((e) => e.isDirectory()).map((e) => {
    const dir = path4.join(root, e.name);
    try {
      return { dir, size: dirSize(dir), lru: lastUseMs(dir) };
    } catch {
      return { dir, size: 0, lru: 0 };
    }
  });
  let total = sized.reduce((sum, e) => sum + e.size, 0);
  if (total <= maxBytes)
    return total;
  sized.sort((a, b) => a.lru - b.lru);
  for (const entry of sized) {
    if (total <= maxBytes)
      break;
    try {
      fs2.rmSync(entry.dir, { recursive: true, force: true });
    } catch {
      continue;
    }
    total -= entry.size;
  }
  return total;
}
function normalizeOpts(opts) {
  const sorted = {};
  for (const key of Object.keys(opts).sort()) {
    sorted[key] = opts[key];
  }
  return sorted;
}
function fingerprint(p) {
  let stat;
  try {
    stat = fs2.statSync(p);
  } catch {
    return `missing:${p}`;
  }
  if (stat.isFile()) {
    const buf = crypto.createHash("md5");
    buf.update(fs2.readFileSync(p));
    return `file:${stat.size}:${buf.digest("hex")}`;
  }
  if (stat.isDirectory()) {
    const manifest = [];
    const walk = (abs, rel) => {
      let items;
      try {
        items = fs2.readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const item of items) {
        const childAbs = path4.join(abs, item.name);
        const childRel = rel ? `${rel}/${item.name}` : item.name;
        if (item.isDirectory()) {
          walk(childAbs, childRel);
        } else if (item.isFile()) {
          let size = 0;
          try {
            size = fs2.statSync(childAbs).size;
          } catch {
          }
          if (size <= 16 * 1024 * 1024) {
            let content = "";
            try {
              content = crypto.createHash("md5").update(fs2.readFileSync(childAbs)).digest("hex");
            } catch {
              content = "unreadable";
            }
            manifest.push(`${childRel}:${size}:${content}`);
          } else {
            manifest.push(`${childRel}:${size}`);
          }
        }
      }
    };
    walk(p, "");
    manifest.sort();
    const buf = crypto.createHash("md5");
    buf.update(manifest.join("\n"));
    return `dir:${manifest.length}:${buf.digest("hex")}`;
  }
  return `other:${p}`;
}
function dirSize(dir) {
  let total = 0;
  walkSize(dir);
  return total;
  function walkSize(dir2) {
    let items;
    try {
      items = fs2.readdirSync(dir2, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const child = path4.join(dir2, item.name);
      if (item.isDirectory())
        walkSize(child);
      else if (item.isFile()) {
        try {
          total += fs2.statSync(child).size;
        } catch {
        }
      }
    }
  }
}
function lastUseMs(dir) {
  let newest = 0;
  const consider = (st) => {
    if (st?.isFile())
      newest = Math.max(newest, st.mtimeMs);
  };
  let items;
  try {
    items = fs2.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const item of items) {
    try {
      const st = fs2.statSync(path4.join(dir, item.name));
      consider(st);
      if (item.isDirectory()) {
        for (const inner of fs2.readdirSync(path4.join(dir, item.name), { withFileTypes: true })) {
          try {
            consider(fs2.statSync(path4.join(dir, item.name, inner.name)));
          } catch {
          }
        }
      }
    } catch {
    }
  }
  return newest;
}

// dist/core/scenePipeline.js
var MissingDependencyError = class extends Error {
  missing;
  constructor(missing) {
    super(`Missing dependencies: ${missing.join(", ")}`);
    this.missing = missing;
  }
};
var SceneImportError = class extends Error {
};
function findVideoInDir(dir) {
  for (const subdir of ["", "files"]) {
    const base = path5.join(dir, subdir);
    let entries;
    try {
      entries = fs3.readdirSync(base);
    } catch {
      continue;
    }
    const hit = entries.find((e) => hasVideoExtension(e));
    if (hit)
      return path5.join(base, hit);
  }
  return void 0;
}
function resolveSceneInput(input) {
  let stat;
  try {
    stat = fs3.statSync(input);
  } catch {
    return input;
  }
  if (stat.isDirectory())
    return input;
  if (input.toLowerCase().endsWith(".pkg"))
    return input;
  let dir = path5.dirname(path5.resolve(input));
  for (let hop = 0; hop < 4; hop++) {
    if (fs3.existsSync(path5.join(dir, "project.json")))
      return dir;
    const parent = path5.dirname(dir);
    if (parent === dir)
      break;
    dir = parent;
  }
  return input;
}
var DEFAULT_SCENE_OPTIONS = {
  width: 1920,
  height: 1080,
  fps: 30,
  duration: 15,
  fadeSec: 1,
  title: "WE_Render",
  maxCacheBytes: 10 * 1024 ** 3,
  maxSeconds: 60
};
async function importScene(pkgPath, onProgress = () => void 0, options = {}, ffmpegPath) {
  const opts = { ...DEFAULT_SCENE_OPTIONS, ...options };
  onProgress("detect", pkgPath);
  let type = detectWallpaperType(pkgPath);
  try {
    if (type === "video" && fs3.statSync(pkgPath).isDirectory()) {
      const videoFile = findVideoInDir(pkgPath);
      if (!videoFile)
        throw new SceneImportError(`No .mp4/.webm/.mov/.m4v inside video wallpaper directory: ${pkgPath}`);
      pkgPath = videoFile;
    } else if (type !== "video") {
      pkgPath = resolveSceneInput(pkgPath);
      type = detectWallpaperType(pkgPath);
    }
  } catch (err) {
    if (err instanceof SceneImportError)
      throw err;
  }
  if (type !== "scene" && type !== "video") {
    throw new SceneImportError(`Not a scene or video wallpaper (${type}): ${pkgPath}`);
  }
  const isVideo = type === "video";
  onProgress("deps");
  const missing = [];
  if (!isVideo && !(await checkWallpaperEngine()).ok)
    missing.push("we");
  if (!(await checkFfmpeg()).ok)
    missing.push("ffmpeg");
  if (missing.length > 0)
    throw new MissingDependencyError(missing);
  const hash = isVideo ? computeHash(pkgPath, { kind: "video", maxWidth: 1920, maxSeconds: opts.maxSeconds, fadeSec: opts.fadeSec }) : computeHash(pkgPath, {
    width: opts.width,
    height: opts.height,
    fps: opts.fps,
    duration: opts.duration,
    fadeSec: opts.fadeSec
  });
  const loopPath = getCachePath(hash);
  const posterPath = path5.join(path5.dirname(loopPath), "poster.jpg");
  if (hasCache(hash)) {
    onProgress("cache-hit", hash);
    touchCache(hash);
    enforceLimit(opts.maxCacheBytes);
    return { loopPath, posterPath, hash, blackness: { blackFraction: -1, meanLuma: -1, durationSec: -1 }, fromCache: true };
  }
  if (isVideo) {
    onProgress("analyzing", pkgPath);
    const sourceDuration = await probeDuration(pkgPath, ffmpegPath ?? (await checkFfmpeg()).path);
    const trim = sourceDuration > opts.maxSeconds ? { startAt: (sourceDuration - opts.maxSeconds) / 2, seconds: opts.maxSeconds } : void 0;
    if (trim)
      onProgress("truncating", `${sourceDuration.toFixed(1)}s -> ${opts.maxSeconds}s`);
    onProgress("processing", `crossfade ${opts.fadeSec}s`);
    const tmpLoop = `${loopPath}.tmp.mp4`;
    await makeSeamless(pkgPath, tmpLoop, opts.fadeSec, ffmpegPath, {
      startAt: trim?.startAt,
      seconds: trim?.seconds,
      maxWidth: 1920
    });
    onProgress("poster");
    await extractPoster(tmpLoop, posterPath, ffmpegPath);
    onProgress("saving", hash);
    fs3.mkdirSync(path5.dirname(loopPath), { recursive: true });
    fs3.renameSync(tmpLoop, loopPath);
    const blackness = await analyzeBlackness(loopPath, ffmpegPath);
    enforceLimit(opts.maxCacheBytes);
    onProgress("done", loopPath);
    return { loopPath, posterPath, hash, blackness, fromCache: false };
  }
  let pkgFile = pkgPath;
  try {
    if (fs3.statSync(pkgPath).isDirectory()) {
      let declared;
      try {
        declared = JSON.parse(fs3.readFileSync(path5.join(pkgPath, "project.json"), "utf8")).file;
      } catch {
      }
      const name = declared && /\.pkg$/i.test(declared) && fs3.existsSync(path5.join(pkgPath, declared)) ? declared : fs3.readdirSync(pkgPath).find((e) => /\.pkg$/i.test(e));
      if (!name)
        throw new SceneImportError(`No scene.pkg inside: ${pkgPath}`);
      pkgFile = path5.join(pkgPath, name);
    }
  } catch (err) {
    if (err instanceof SceneImportError)
      throw err;
  }
  const renderOnce = async () => {
    onProgress("opening", `window "${opts.title}"`);
    const handle = await openSceneWindow(pkgFile, { width: opts.width, height: opts.height, title: opts.title });
    try {
      onProgress("render-ready", JSON.stringify(handle.client));
      await new Promise((r) => setTimeout(r, 4e3));
      const preBlack = await windowIsBlack(opts.title);
      if (preBlack === true) {
        throw new SceneWindowBlackError("\u7A97\u53E3\u6E32\u67D3\u672A\u9644\u7740(\u9884\u68C0\u5E27\u5168\u9ED1)");
      }
      onProgress("recording", `${opts.duration}s @ ${opts.fps}fps`);
      const rawPath2 = path5.join(path5.dirname(loopPath), `raw-${Date.now()}.mp4`);
      fs3.mkdirSync(path5.dirname(rawPath2), { recursive: true });
      await recordSceneWindow(handle, rawPath2, { duration: opts.duration, fps: opts.fps, outWidth: opts.width, outHeight: opts.height }, ffmpegPath);
      return { rawPath: rawPath2 };
    } finally {
      onProgress("closing");
      await closeSceneWindow(handle).catch(() => void 0);
    }
  };
  const captureIsBlack = async (file) => {
    const b = await analyzeBlackness(file, ffmpegPath);
    return b.blackFraction > 0.95;
  };
  let rawPath = "";
  let black = true;
  for (let pass = 0; pass < 2 && black; pass++) {
    const out = await renderOnce();
    rawPath = out.rawPath;
    black = await captureIsBlack(rawPath).catch(() => false);
    if (black) {
      onProgress(`black-retry-${pass + 1}`, "reopen window");
      try {
        fs3.rmSync(rawPath, { force: true });
      } catch {
      }
      await new Promise((r) => setTimeout(r, 3e3));
    }
  }
  if (black) {
    try {
      if (rawPath)
        fs3.rmSync(rawPath, { force: true });
    } catch {
    }
    throw new SceneImportError("\u5F55\u5236\u753B\u9762\u5168\u9ED1(\u5DF2\u81EA\u52A8\u91CD\u5F00\u7A97\u53E3\u91CD\u8BD5)\u2014\u2014\u8BF7\u7A0D\u5019\u91CD\u8BD5\u6216\u91CD\u542F Wallpaper Engine");
  }
  try {
    onProgress("processing", `crossfade ${opts.fadeSec}s`);
    const tmpLoop = `${loopPath}.tmp.mp4`;
    await makeSeamless(rawPath, tmpLoop, opts.fadeSec, ffmpegPath);
    onProgress("poster");
    await extractPoster(tmpLoop, posterPath, ffmpegPath);
    onProgress("saving", hash);
    fs3.mkdirSync(path5.dirname(loopPath), { recursive: true });
    fs3.renameSync(tmpLoop, loopPath);
    fs3.rmSync(rawPath, { force: true });
    enforceLimit(opts.maxCacheBytes);
    onProgress("done", loopPath);
    return { loopPath, posterPath, hash, blackness: { blackFraction: black ? 1 : 0, meanLuma: 0, durationSec: opts.duration }, fromCache: false };
  } finally {
    try {
      fs3.rmSync(rawPath, { force: true });
    } catch {
    }
  }
}
async function extractPoster(loopFile, posterPath, ffmpegPath) {
  const ffmpeg = ffmpegPath ?? (await checkFfmpeg()).path;
  if (!ffmpeg)
    throw new SceneImportError("ffmpeg not found");
  fs3.mkdirSync(path5.dirname(path5.resolve(posterPath)), { recursive: true });
  await execFileP(ffmpeg, [
    "-y",
    "-loglevel",
    "error",
    "-ss",
    "1",
    // skip the crossfade's darkest opening moment
    "-i",
    loopFile,
    "-frames:v",
    "1",
    "-update",
    "1",
    "-q:v",
    "2",
    posterPath
  ], { timeout: 6e4 });
}

export {
  getInstallGuide,
  MissingDependencyError,
  SceneImportError,
  resolveSceneInput,
  DEFAULT_SCENE_OPTIONS,
  importScene,
  extractPoster
};
