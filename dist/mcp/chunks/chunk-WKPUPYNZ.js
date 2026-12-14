import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  target
} from "./chunk-BHZ63V5U.js";

// dist/version.js
var VERSION = "6.5.3";

// dist/core/launch.js
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
function dataDir() {
  const t = target();
  for (const name of t.dataDirEnvVars) {
    const v = process.env[name];
    if (v && v.trim())
      return v.trim();
  }
  return t.defaultDataDir();
}
function configFile() {
  return path.join(dataDir(), "config.json");
}
function readStoredConfig(file) {
  try {
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
      throw new Error(`Expected a configuration object in ${file}`);
    }
    return stored;
  } catch (error) {
    if (error.code === "ENOENT")
      return {};
    throw error;
  }
}
function loadConfig() {
  const file = configFile();
  try {
    return readStoredConfig(file);
  } catch {
    try {
      fs.copyFileSync(file, file + `.corrupt-${Date.now().toString(36)}`);
    } catch {
    }
    return {};
  }
}
var CONFIG_LOCK_WAIT_MS = 1500;
var CONFIG_ORPHAN_MS = 5e3;
function recoverConfigLock(lock) {
  try {
    const status = fs.lstatSync(lock);
    const stale = Date.now() - status.mtimeMs > CONFIG_ORPHAN_MS;
    if (status.isFile() && stale && status.size === 0) {
      fs.unlinkSync(lock);
      return;
    }
    if (!status.isDirectory())
      return;
    const owners = fs.readdirSync(lock);
    if (!owners.length && stale)
      fs.rmdirSync(lock);
    for (const owner of owners) {
      const match = /^(\d+)-[a-f0-9-]{36}\.tmp$/.exec(owner);
      if (!match)
        continue;
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if (error.code !== "ESRCH")
          continue;
        fs.unlinkSync(path.join(lock, owner));
        fs.rmdirSync(lock);
      }
    }
  } catch (error) {
    const code = error.code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EISDIR")
      throw error;
  }
}
function writeConfig(produce) {
  const file = configFile();
  const lock = file + ".lock";
  const owner = `${process.pid}-${randomUUID()}.tmp`;
  const staged = path.join(lock, owner);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = performance.now() + CONFIG_LOCK_WAIT_MS;
  let sleeper;
  for (; ; ) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST")
        throw error;
      const left = deadline - performance.now();
      if (left <= 0)
        throw new Error(`Timed out waiting for configuration lock: ${lock}`);
      recoverConfigLock(lock);
      sleeper ??= new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(sleeper, 0, 0, Math.min(20, left));
    }
  }
  let stagedExists = false;
  try {
    fs.writeFileSync(staged, "", { flag: "wx", mode: 384 });
    stagedExists = true;
    const owners = fs.readdirSync(lock);
    if (owners.length !== 1 || owners[0] !== owner)
      throw new Error("Configuration lock ownership changed");
    const config = produce(file);
    fs.writeFileSync(staged, JSON.stringify(config, null, 2), { flag: "r+" });
    fs.renameSync(staged, file);
    stagedExists = false;
    return config;
  } finally {
    if (stagedExists) {
      try {
        fs.unlinkSync(staged);
      } catch {
      }
    }
    try {
      fs.rmdirSync(lock);
    } catch {
    }
  }
}
function updateConfig(update) {
  return writeConfig((file) => update(readStoredConfig(file)));
}
function saveConfig(config) {
  writeConfig(() => config);
}
var PRIOR_USE_KEYS = [
  "wallpaperPath",
  "sceneHash",
  "sceneVideoUrl",
  "rotation",
  "themeColor",
  "chatLook",
  "bubbleLook",
  "taskSpinnerLook",
  "dayNight"
];
function experimentalEnabled(cfg = loadConfig()) {
  return cfg.experimental?.enabled === true;
}
function ensureExperimentalGate() {
  const cfg = loadConfig();
  const needsMigration = (stored) => !stored.experimental && PRIOR_USE_KEYS.some((key) => stored[key] !== void 0);
  if (!needsMigration(cfg))
    return cfg;
  try {
    return updateConfig((stored) => {
      if (!needsMigration(stored))
        return stored;
      return { ...stored, experimental: { enabled: true, migrated: true, consentVersion: VERSION } };
    });
  } catch {
    return cfg;
  }
}
var execFileAsync = promisify(execFile);

export {
  VERSION,
  dataDir,
  loadConfig,
  saveConfig,
  experimentalEnabled,
  ensureExperimentalGate
};
