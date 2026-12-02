/**
 * T40 PLATFORM COMPAT: the platform branches that make the plugin work off
 * Windows, exercised on every platform by injecting the platform instead of
 * reading process.platform. No fs access beyond os.homedir(), no child
 * processes, no network.
 *
 * Run: npx tsx test/t40-platform-compat.ts   (also part of: npm test)
 */
import os from "node:os";
import path from "node:path";
import { openFolderCommand } from "../src/core/exec.js";
import { ffmpegSearchDirs, getInstallGuide } from "../src/core/dependencyCheck.js";
import { detectWallpaperType, hasVideoExtension } from "../src/core/wallpaperType.js";
import { TARGETS, executableCandidates } from "../src/core/target.js";
import { appSpawnEnv } from "../src/core/launch.js";

let failed = 0;
function check(label: string, cond: boolean, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
}
function same(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}
/** Sets one env var for the duration of `fn` (undefined = unset). */
function withEnv(name: string, value: string | undefined, fn: () => void): void {
  const prev = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env[name];
    else process.env[name] = prev;
  }
}

// --- open library folder (panel F6) --------------------------------------------
check("open-folder: explorer on Windows", same(openFolderCommand("C:\\lib", "win32"), ["explorer", ["C:\\lib"]]));
check("open-folder: open on macOS", same(openFolderCommand("/Users/a/lib", "darwin"), ["open", ["/Users/a/lib"]]));
check("open-folder: xdg-open on Linux", same(openFolderCommand("/home/a/lib", "linux"), ["xdg-open", ["/home/a/lib"]]));

// --- ffmpeg lookup ---------------------------------------------------------------
// PATH strings are built with the delimiter of the injected platform, never
// the host's: the function must split a Windows PATH correctly on macOS too.
const winDirs = ffmpegSearchDirs("C:\\bin;C:\\tools", "win32");
check("ffmpeg: PATH entries kept verbatim on Windows", same(winDirs, ["C:\\bin", "C:\\tools"]), winDirs.join(" | "));
const macDirs = ffmpegSearchDirs(":/usr/bin:/opt/homebrew/bin", "darwin");
check(
  "ffmpeg: macOS appends both Homebrew prefixes after PATH, empty entries dropped",
  same(macDirs, ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"]),
  macDirs.join(" | ")
);
const linuxDirs = ffmpegSearchDirs("/usr/local/bin:/usr/bin:/usr/local/bin", "linux");
check("ffmpeg: Linux scans PATH only, duplicates dropped", same(linuxDirs, ["/usr/local/bin", "/usr/bin"]), linuxDirs.join(" | "));
check(
  "ffmpeg: macOS without a PATH still probes the Homebrew prefixes",
  same(ffmpegSearchDirs(undefined, "darwin"), ["/opt/homebrew/bin", "/usr/local/bin"])
);

// --- install guide by platform --------------------------------------------------
const winGuide = getInstallGuide(["ffmpeg"], "win32");
check("guide: Windows keeps the winget instructions", winGuide.includes("winget install Gyan.FFmpeg") && winGuide.includes("ffmpeg.exe") && !winGuide.includes("brew"));
const macGuide = getInstallGuide(["ffmpeg"], "darwin");
check("guide: macOS suggests Homebrew", macGuide.includes("brew install ffmpeg") && macGuide.includes("ZCODE_BEAUTIFY_FFMPEG") && !macGuide.includes("winget"));
const linuxGuide = getInstallGuide(["ffmpeg"], "linux");
check("guide: Linux suggests the distro package manager", linuxGuide.includes("包管理器") && !linuxGuide.includes("winget") && !linuxGuide.includes("brew"));
check("guide: nothing missing -> empty", getInstallGuide([], "darwin") === "");
check("guide: Wallpaper Engine section is platform-independent", getInstallGuide(["we"], "darwin").includes("Wallpaper Engine 未检测到"));

// --- client discovery on macOS --------------------------------------------------
const zcode = TARGETS.zcode;
// path.join, not a template: the candidate builder uses the host separators
// when the platform is injected, so the expectation must too (Windows host).
const inApplications = (app: string) => path.join("/Applications", `${app}.app`, "Contents", "MacOS", app);
const inUserApplications = (app: string) => path.join(os.homedir(), "Applications", `${app}.app`, "Contents", "MacOS", app);
withEnv("ZCODE_APP_PATH", undefined, () => {
  const c = executableCandidates(zcode, "darwin");
  check("macOS: /Applications first, then ~/Applications", same(c, [inApplications("ZCode"), inUserApplications("ZCode")]), c.join(" | "));
});
withEnv("ZCODE_APP_PATH", "/Volumes/Tools/ZCode.app", () => {
  const c = executableCandidates(zcode, "darwin");
  check("macOS: ZCODE_APP_PATH pointing at a .app bundle resolves the executable inside", c[0] === path.join("/Volumes/Tools/ZCode.app", "Contents", "MacOS", "ZCode"), c[0]);
  check("macOS: the defaults still follow an override", same(c.slice(1), [inApplications("ZCode"), inUserApplications("ZCode")]), c.slice(1).join(" | "));
});
withEnv("ZCODE_APP_PATH", "/opt/zcode-bin/ZCode", () => {
  const c = executableCandidates(zcode, "darwin");
  check("macOS: ZCODE_APP_PATH pointing at the executable is used as is", c[0] === "/opt/zcode-bin/ZCode", c[0]);
});
withEnv("WORKBUDDY_APP_PATH", undefined, () => {
  check("macOS: WorkBuddy default", executableCandidates(TARGETS.workbuddy, "darwin")[0] === inApplications("WorkBuddy"));
});
withEnv("ZCODE_APP_PATH", "/ignored/on/linux/ZCode.app", () => {
  check("Linux: the macOS override is not consulted", same(executableCandidates(zcode, "linux"), ["/usr/bin/zcode", "/opt/ZCode/zcode"]));
  check("Windows: the macOS override is not consulted", !executableCandidates(zcode, "win32").some((p) => p.includes("ignored")));
});

// --- environment of a launched client -------------------------------------------
const input: NodeJS.ProcessEnv = { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1", ZCODE_BEAUTIFY_DATA_DIR: "/tmp/x" };
const env = appSpawnEnv(input);
check("launch env: ELECTRON_RUN_AS_NODE is dropped", env.ELECTRON_RUN_AS_NODE === undefined);
check("launch env: everything else is kept", env.PATH === "/usr/bin" && env.ZCODE_BEAUTIFY_DATA_DIR === "/tmp/x");
check("launch env: the input object is not mutated", input.ELECTRON_RUN_AS_NODE === "1");

// --- video wallpaper containers --------------------------------------------------
for (const ext of ["mp4", "webm", "mov", "m4v"]) {
  check(`video: .${ext} recognized without touching the fs`, detectWallpaperType(`/no/such/dir/clip.${ext}`) === "video" && hasVideoExtension(`CLIP.${ext.toUpperCase()}`));
}
check("video: other extensions stay unknown", !hasVideoExtension("clip.mkv") && detectWallpaperType("/no/such/dir/clip.mkv") === "unknown");

console.log(failed ? `\nT40: ${failed} check(s) FAILED` : "\nT40: all checks passed");
process.exit(failed ? 1 : 0);
