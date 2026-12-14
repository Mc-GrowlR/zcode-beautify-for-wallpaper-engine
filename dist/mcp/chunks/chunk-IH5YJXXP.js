import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  VERSION,
  dataDir,
  ensureExperimentalGate,
  loadConfig,
  saveConfig
} from "./chunk-WKPUPYNZ.js";
import {
  fallbackCdpPorts,
  serviceName,
  target
} from "./chunk-BHZ63V5U.js";

// dist/core/experimental.js
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
function spawnServeDetached(apiPort, cliJs) {
  fetch(`http://127.0.0.1:${apiPort}/api/health`, { signal: AbortSignal.timeout(1500) }).then((r) => {
    if (!r.ok)
      throw new Error("unhealthy");
    return r.json();
  }).then((body) => {
    const h = body;
    if (h?.service !== serviceName() || (h.target ?? "zcode") !== target().id) {
      throw new Error("foreign service");
    }
  }).catch(() => {
    try {
      const childEnv = { ...process.env, BEAUTIFY_TARGET: target().id };
      spawn(process.execPath, [cliJs, "serve", "--detach", "--api-port", String(apiPort)], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: childEnv
      }).unref();
    } catch {
    }
  });
}
async function enableExperimental() {
  const cfg = ensureExperimentalGate();
  cfg.experimental = {
    enabled: true,
    consentedAt: (/* @__PURE__ */ new Date()).toISOString(),
    consentVersion: VERSION
  };
  saveConfig(cfg);
  const port = cfg.port ?? target().cdpPort;
  const apiPort = cfg.apiPort ?? target().apiPort;
  const { repairLaunchers } = await import("./launchers-32FLYE64.js");
  const launchers = await repairLaunchers({ port });
  return { enabled: true, port, apiPort, launchers };
}
async function teardownLive() {
  const cfg = loadConfig();
  const port = cfg.port ?? target().cdpPort;
  try {
    const tokenFile = path.join(dataDir(), "serve.token");
    if (existsSync(tokenFile)) {
      const token = readFileSync(tokenFile, "utf8").trim();
      const apiPort = cfg.apiPort ?? target().apiPort;
      const res = await fetch(`http://127.0.0.1:${apiPort}/api/experimental/disable`, {
        method: "POST",
        headers: { "X-Beautify-Token": token },
        signal: AbortSignal.timeout(6e3)
      });
      if (res.ok)
        return { via: "service", windows: 0 };
    }
  } catch {
  }
  try {
    const { resetZCode } = await import("./inject-ROK7DIIW.js");
    for (const candidate of [port, ...fallbackCdpPorts()]) {
      try {
        const windows = await resetZCode(candidate, { disable: true });
        if (windows > 0)
          return { via: "cdp", windows };
      } catch {
      }
    }
    return { via: "none", windows: 0 };
  } catch {
    return { via: "none", windows: 0 };
  }
}
function markExperimentalDisabled() {
  const cfg = loadConfig();
  const port = cfg.port ?? target().cdpPort;
  const apiPort = cfg.apiPort ?? target().apiPort;
  cfg.experimental = { enabled: false };
  saveConfig(cfg);
  return { port, apiPort };
}
async function cleanupLaunchEntries(port) {
  const { repairLaunchers } = await import("./launchers-32FLYE64.js");
  return repairLaunchers({ port, action: "remove" });
}
async function disableExperimental(opts = {}) {
  const gate = markExperimentalDisabled();
  const teardown = await teardownLive();
  const launchers = opts.cleanLaunchers ?? true ? await cleanupLaunchEntries(gate.port) : void 0;
  return { enabled: false, ...gate, launchers, teardown };
}

export {
  spawnServeDetached,
  enableExperimental,
  markExperimentalDisabled,
  cleanupLaunchEntries,
  disableExperimental
};
