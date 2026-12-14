import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configFile, ensureExperimentalGate, loadConfig, saveConfig, updateConfig } from "../src/core/launch.js";

const mode = process.argv[2];
const child = mode === "increment" || mode === "crash";
const sandbox = child ? process.argv[3] : fs.mkdtempSync(path.join(os.tmpdir(), "zb-t50-"));
assert.equal(path.dirname(sandbox), path.resolve(os.tmpdir()));
assert.match(path.basename(sandbox), /^zb-t50-[a-zA-Z0-9]+$/);
delete process.env.BEAUTIFY_TARGET;
process.env.ZCODE_BEAUTIFY_DATA_DIR = sandbox;
process.env.WORKBUDDY_BEAUTIFY_DATA_DIR = sandbox;
const file = path.join(sandbox, "config.json");
const lock = file + ".lock";
assert.equal(configFile(), file);
const rounds = 12;

function runWorker(operation: "crash" | "increment"): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = fork(fileURLToPath(import.meta.url), [operation, sandbox], {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      timeout: 15_000,
    });
    worker.once("error", reject);
    worker.once("exit", (code, signal) => {
      if (code === (operation === "crash" ? 42 : 0)) resolve();
      else reject(new Error(`Unexpected ${operation} worker exit ${code ?? signal}`));
    });
  });
}

if (child) {
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (let round = 0; round < rounds; round++) {
    updateConfig((stored) => {
      if (mode === "crash") process.exit(42);
      Atomics.wait(sleeper, 0, 0, 2);
      return { ...stored, port: (stored.port ?? 0) + 1 };
    });
  }
} else {
  try {
    assert.equal(ensureExperimentalGate().experimental, undefined);
    assert.equal(fs.existsSync(file), false);
    saveConfig({ wallpaperPath: "legacy" });
    assert.equal(ensureExperimentalGate().experimental?.migrated, true);
    updateConfig((stored) => ({ ...stored, experimental: { enabled: false } }));
    assert.equal(ensureExperimentalGate().experimental?.enabled, false);
    fs.unlinkSync(file);
    assert.deepEqual(updateConfig((stored) => ({ ...stored, port: 9000 })), { port: 9000 });
    saveConfig({ apiPort: 9876 });
    assert.deepEqual(loadConfig(), { apiPort: 9876 });
    const oldTemp = file + ".tmp";
    fs.writeFileSync(oldTemp, "unrelated");
    const updated = updateConfig((stored) => ({ ...stored, port: 9000 }));
    assert.deepEqual(updated, { apiPort: 9876, port: 9000 });
    assert.deepEqual(loadConfig(), updated);
    assert.equal(fs.readFileSync(oldTemp, "utf8"), "unrelated");
    fs.unlinkSync(oldTemp);
    assert.throws(() => updateConfig(() => { throw new Error("rejected"); }), /rejected/);
    assert.equal(fs.existsSync(lock), false);
    assert.deepEqual(loadConfig(), updated);
    const malformed = "{bad json";
    fs.writeFileSync(file, malformed);
    assert.throws(() => updateConfig(() => ({})), SyntaxError);
    assert.equal(fs.readFileSync(file, "utf8"), malformed);
    saveConfig(updated);
    console.log("ok  atomic replacement, callback rollback and malformed input");

    const stale = new Date(Date.now() - 60_000);
    fs.mkdirSync(lock);
    const active = path.join(lock, `${process.pid}-${randomUUID()}.tmp`);
    fs.writeFileSync(active, "");
    fs.utimesSync(lock, stale, stale);
    const cpuBefore = process.cpuUsage();
    const started = performance.now();
    let called = false;
    assert.throws(() => updateConfig(() => {
      called = true;
      return {};
    }), /Timed out waiting for configuration lock/);
    const elapsed = performance.now() - started;
    const cpu = process.cpuUsage(cpuBefore);
    assert.equal(called, false);
    assert.equal(fs.existsSync(active), true);
    assert.deepEqual(loadConfig(), updated);
    fs.unlinkSync(active);
    fs.rmdirSync(lock);
    console.log(`ok  live lock preserved; wait ${elapsed.toFixed(1)}ms, process CPU ${((cpu.user + cpu.system) / 1000).toFixed(1)}ms`);

    fs.writeFileSync(lock, "");
    fs.utimesSync(lock, stale, stale);
    saveConfig(updated);
    assert.equal(fs.existsSync(lock), false);
    fs.mkdirSync(lock);
    fs.utimesSync(lock, stale, stale);
    saveConfig(updated);
    assert.equal(fs.existsSync(lock), false);
    await runWorker("crash");
    assert.equal(fs.existsSync(lock), true);
    assert.deepEqual(loadConfig(), updated);
    const workers = 4;
    await Promise.all(Array.from({ length: workers }, () => runWorker("increment")));
    assert.deepEqual(loadConfig(), { apiPort: 9876, port: 9000 + workers * rounds });
    assert.deepEqual(fs.readdirSync(sandbox), ["config.json"]);
    console.log(`ok  stale locks and crashed owner recovered, ${workers * rounds} concurrent increments persisted`);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
}
