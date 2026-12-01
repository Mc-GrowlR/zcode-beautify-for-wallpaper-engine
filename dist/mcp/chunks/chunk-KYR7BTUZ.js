import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  target
} from "./chunk-XDXOEJP4.js";

// dist/version.js
var VERSION = "6.5.0";

// dist/core/launch.js
import { execFile, spawn } from "node:child_process";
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
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") {
      try {
        fs.copyFileSync(configFile(), configFile() + `.corrupt-${Date.now().toString(36)}`);
      } catch {
      }
    }
    return {};
  }
}
function withConfigLock(fn) {
  const lock = configFile() + ".lock";
  fs.mkdirSync(dataDir(), { recursive: true });
  const deadline = Date.now() + 1500;
  let fd = null;
  for (; ; ) {
    try {
      fd = fs.openSync(lock, "wx");
      break;
    } catch {
      try {
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        if (age > 5e3) {
          fs.rmSync(lock, { force: true });
          continue;
        }
      } catch {
      }
      if (Date.now() > deadline)
        return fn();
      const waitMs = Date.now();
      while (Date.now() - waitMs < 20) {
      }
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
    }
    try {
      fs.rmSync(lock, { force: true });
    } catch {
    }
  }
}
function saveConfig(config) {
  fs.mkdirSync(dataDir(), { recursive: true });
  withConfigLock(() => {
    const file = configFile();
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
    fs.renameSync(tmp, file);
  });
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
  if (cfg.experimental)
    return cfg;
  const used = PRIOR_USE_KEYS.some((k) => cfg[k] !== void 0);
  if (!used)
    return cfg;
  const migrated = {
    ...cfg,
    experimental: { enabled: true, migrated: true, consentVersion: VERSION }
  };
  try {
    saveConfig(migrated);
  } catch {
    return cfg;
  }
  return migrated;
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
