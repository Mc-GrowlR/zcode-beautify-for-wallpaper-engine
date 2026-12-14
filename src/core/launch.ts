/**
 * Config persistence + app launcher.
 *
 * Production Electron builds have no built-in CDP port, so the launcher starts
 * the target app (ZCode or WorkBuddy) with --remote-debugging-port. These apps
 * enforce a single instance via requestSingleInstanceLock, so we detect an
 * already-running instance first.
 */

import { execFile, spawn, type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { codexWindowsLaunchPath } from "./codexWindows.js";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { executableCandidates, findExecutable, serviceName, target, type AppTarget } from "./target.js";
import { VERSION } from "../version.js";

export interface StoredConfig extends Partial<Omit<import("./inject.js").BeautifyConfig, "port">> {
  port?: number;
}

/** Data dir for the active target; env override wins (plugin host sets it). */
export function dataDir(): string {
  const t = target();
  for (const name of t.dataDirEnvVars) {
    const v = process.env[name];
    if (v && v.trim()) return v.trim();
  }
  return t.defaultDataDir();
}

export function configFile(): string {
  return path.join(dataDir(), "config.json");
}

export function readStoredConfig(file: string): StoredConfig {
  try {
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
      throw new Error(`Expected a configuration object in ${file}`);
    }
    return stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export function loadConfig(): StoredConfig {
  const file = configFile();
  try {
    return readStoredConfig(file);
  } catch {
    // A PARSE error (not "file missing") means the stored config is corrupt:
    // quarantine it so the next save does not silently cement the wipe, and
    // the user's settings stay recoverable.
    try {
      fs.copyFileSync(file, file + `.corrupt-${Date.now().toString(36)}`);
    } catch {
      /* best effort */
    }
    return {};
  }
}

const CONFIG_LOCK_WAIT_MS = 1500;
const CONFIG_ORPHAN_MS = 5000;

function recoverConfigLock(lock: string): void {
  try {
    const status = fs.lstatSync(lock);
    const stale = Date.now() - status.mtimeMs > CONFIG_ORPHAN_MS;
    if (status.isFile() && stale && status.size === 0) {
      fs.unlinkSync(lock);
      return;
    }
    if (!status.isDirectory()) return;
    const owners = fs.readdirSync(lock);
    if (!owners.length && stale) fs.rmdirSync(lock);
    for (const owner of owners) {
      const match = /^(\d+)-[a-f0-9-]{36}\.tmp$/.exec(owner);
      if (!match) continue;
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
        fs.unlinkSync(path.join(lock, owner));
        fs.rmdirSync(lock);
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EISDIR") throw error;
  }
}

function writeConfig(produce: (file: string) => StoredConfig): StoredConfig {
  const file = configFile();
  const lock = file + ".lock";
  const owner = `${process.pid}-${randomUUID()}.tmp`;
  const staged = path.join(lock, owner);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = performance.now() + CONFIG_LOCK_WAIT_MS;
  let sleeper: Int32Array | undefined;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const left = deadline - performance.now();
      if (left <= 0) throw new Error(`Timed out waiting for configuration lock: ${lock}`);
      recoverConfigLock(lock);
      sleeper ??= new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(sleeper, 0, 0, Math.min(20, left));
    }
  }
  let stagedExists = false;
  try {
    fs.writeFileSync(staged, "", { flag: "wx", mode: 0o600 });
    stagedExists = true;
    const owners = fs.readdirSync(lock);
    if (owners.length !== 1 || owners[0] !== owner) throw new Error("Configuration lock ownership changed");
    const config = produce(file);
    fs.writeFileSync(staged, JSON.stringify(config, null, 2), { flag: "r+" });
    fs.renameSync(staged, file);
    stagedExists = false;
    return config;
  } finally {
    if (stagedExists) {
      try { fs.unlinkSync(staged); } catch {}
    }
    try { fs.rmdirSync(lock); } catch {}
  }
}

export function updateConfig(update: (stored: StoredConfig) => StoredConfig): StoredConfig {
  return writeConfig((file) => update(readStoredConfig(file)));
}

export function saveConfig(config: StoredConfig): void {
  writeConfig(() => config);
}

/** Config keys whose presence proves the plugin was really used before the
 *  opt-in gate existed (≤0.5.x); a config without any of them is fresh. */
const PRIOR_USE_KEYS = [
  "wallpaperPath",
  "sceneHash",
  "sceneVideoUrl",
  "rotation",
  "themeColor",
  "chatLook",
  "bubbleLook",
  "taskSpinnerLook",
  "dayNight",
] as const;

/** True when the experimental CDP injection is explicitly enabled. */
export function experimentalEnabled(cfg: StoredConfig = loadConfig()): boolean {
  return cfg.experimental?.enabled === true;
}

/**
 * One-time migration for installs that predate the opt-in gate: a config
 * proving real prior use is flipped to enabled with a `migrated` marker (so
 * the panel can disclose that this was inherited, not consented), because
 * silently disabling a wallpaper the user already had running would be a
 * worse surprise than inheriting the old behavior. Fresh installs stay off
 * and no file is written. Idempotent — after the first write the key exists
 * and every later call is a no-op read.
 */
export function ensureExperimentalGate(): StoredConfig {
  const cfg = loadConfig();
  const needsMigration = (stored: StoredConfig) => !stored.experimental && PRIOR_USE_KEYS.some((key) => stored[key] !== undefined);
  if (!needsMigration(cfg)) return cfg;
  try {
    return updateConfig((stored) => {
      if (!needsMigration(stored)) return stored;
      return { ...stored, experimental: { enabled: true, migrated: true, consentVersion: VERSION } };
    });
  } catch {
    return cfg; // unwritable store: run disabled rather than half-enabled
  }
}

export function findAppExecutable(t: AppTarget = target()): string | undefined {
  return findExecutable(t);
}

/** @deprecated kept for callers written against the ZCode-only API. */
export const findZcodeExecutable = findAppExecutable;

const execFileAsync = promisify(execFile);

/**
 * Detects a live instance of the target app. A running instance without the
 * debug port triggers the Electron single-instance lock: a newly spawned app
 * binds the CDP port, forwards its args to the existing instance, then exits —
 * closing the port again. Launching must refuse upfront instead of racing.
 */
export async function isAppProcessRunning(t: AppTarget = target()): Promise<boolean> {
  try {
    if (process.platform === "win32") {
      if (t.id === "codex") return (await import("./codexWindows.js")).isCodexDesktopRunning();
      const { stdout } = await execFileAsync("tasklist", ["/NH", "/FI", `IMAGENAME eq ${t.exeName}`]);
      return stdout.toLowerCase().includes(t.exeName.toLowerCase());
    }
    const name = t.exeName.replace(/\.exe$/i, "");
    const { stdout } = await execFileAsync("pgrep", ["-x", name]);
    return stdout.trim().length > 0;
  } catch {
    return false; // pgrep exits non-zero when no process matches
  }
}

/** @deprecated kept for callers written against the ZCode-only API. */
export const isZcodeProcessRunning = isAppProcessRunning;

/**
 * Environment for a freshly spawned target app. ELECTRON_RUN_AS_NODE is
 * dropped: when this CLI itself runs as the Node runtime bundled with an
 * Electron app (a plugin host starts it that way), the inherited flag makes
 * the launched client come up as a plain Node process — no window, no CDP
 * port. Exported for tests.
 */
export function appSpawnEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  delete out.ELECTRON_RUN_AS_NODE;
  return out;
}

export async function spawnDetached(stage: string, exe: string, args: string[], options: SpawnOptions) {
  try {
    const child = spawn(exe, args, { ...options, detached: true, windowsHide: true });
    await once(child, "spawn");
    child.unref();
    return child;
  } catch (cause) {
    const err = cause as NodeJS.ErrnoException;
    const code = err.code && !err.message.includes(err.code) ? ` (${err.code})` : "";
    const hint = /\\chatgpt-desktop\.exe$/i.test(exe)
      ? " Check chatgpt-desktop.exe in Windows Settings > Apps > Advanced app settings > App execution aliases."
      : "";
    throw new Error(`Failed to start ${stage} [${exe}]${code}: ${err.message}.${hint}`, { cause });
  }
}

export interface LaunchResult {
  started: boolean;
  reason?: string;
}

/**
 * Starts the target app with the CDP port enabled. If a CDP endpoint is
 * already reachable we are done; if an instance runs *without* CDP, the
 * single-instance lock blocks us and the user must restart it themselves.
 */
export async function launchApp(port: number, t: AppTarget = target()): Promise<LaunchResult> {
  // Deferred: the MCP bootstrap imports this module for config/gate helpers on
  // every session start, and cdp.ts is a large module it never touches unless
  // it actually launches the app.
  const { listTargets, pickRendererTargets } = await import("./cdp.js");
  const existing = await listTargets(port).catch(() => null);
  if (existing) {
    if (t.id === "codex" && !pickRendererTargets(existing, t).length) {
      throw new Error("CDP port " + port + " has no Codex desktop renderer.");
    }
    return { started: false, reason: "already-running-with-cdp" };
  }

  const exe = findAppExecutable(t);
  if (!exe) {
    // macOS takes a .app bundle (or the executable inside it), not an install dir.
    const hint = process.platform === "darwin"
      ? `set ${t.macExeEnvVar} to ${t.appName}.app`
      : `set ${t.exeEnvVars[0]} (or the install dir)`;
    const manual = executableCandidates(t).slice(0, 3).join(", ");
    throw new Error(`${t.appName} executable not found; ${hint} and retry. Looked in: ${manual}`);
  }

  if (await isAppProcessRunning(t)) {
    return { started: false, reason: "running-without-cdp" };
  }

  // Beyond the CDP port: occlusion / background throttling switches keep
  // wallpaper transitions and timers alive while the window is unfocused.
  const entry = process.platform === "win32" && t.id === "codex" ? codexWindowsLaunchPath(exe) : exe;
  const child = await spawnDetached(
    `${t.appName} desktop`, entry, [`--remote-debugging-port=${port}`, ...t.launchArgs],
    { stdio: "ignore", env: appSpawnEnv() },
  );

  // Wait for the CDP endpoint to come up.
  let up = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const pages = await listTargets(port);
      if (t.id === "codex" && !pickRendererTargets(pages, t).length) continue;
      up = true;
      break;
    } catch {
      /* keep waiting */
    }
  }
  if (!up) {
    // Never leave the orphan we spawned: without the port it is unusable to
    // us, and its single-instance lock blocks every later launch attempt.
    try {
      if (t.id !== "codex") child.kill();
    } catch {
      /* already gone */
    }
    throw new Error(
      `${t.appName} was started but no CDP endpoint appeared. Another instance may already be running without the debug port — quit ${t.appName} completely and run \`${serviceName(t)} launch\` again.`
    );
  }

  // Confirm the endpoint stays up: a second instance racing the single-instance
  // lock binds the port briefly and then quits, which would look like success.
  await new Promise((r) => setTimeout(r, 2000));
  try {
    await listTargets(port);
  } catch {
    throw new Error(
      "CDP came up but closed again immediately — a running instance took over via the single-instance lock. Quit the app completely and run `" + serviceName(t) + " launch` again."
    );
  }
  return { started: true };
}

/** @deprecated kept for callers written against the ZCode-only API. */
export const launchZcode = launchApp;
