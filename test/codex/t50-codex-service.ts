import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import type { CdpConnection } from "../../src/core/cdp.js";
import { attachCodexPanel, codexPanelTransport, PANEL_BINDING } from "../../src/core/codexBridge.js";
import { repairLaunchers } from "../../src/core/launchers.js";
import { setTarget } from "../../src/core/target.js";
import { VERSION } from "../../src/version.js";

const root = fileURLToPath(new URL("../../release/codex/", import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "codex-beautify-t50-"));
const data = path.join(tmp, "codex");
const foreign = path.join(tmp, "other");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  USERPROFILE: tmp,
  HOME: tmp,
  CODEX_BEAUTIFY_DATA_DIR: data,
  ZCODE_BEAUTIFY_DATA_DIR: foreign,
  WORKBUDDY_BEAUTIFY_DATA_DIR: foreign,
  ZCODE_BEAUTIFY_SKIP_LAUNCHERS: "1",
  CODEX_BEAUTIFY_SKIP_LAUNCHERS: "1",
};
delete env.BEAUTIFY_TARGET;

async function listen(server: http.Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

let probes = 0;
let firstInstallationId: string | undefined;
const cdp = http.createServer((req, res) => {
  if (req.url === "/json/list") probes++;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end("[]");
});

async function panelBridge(port: number, token: string) {
  let onBinding!: (event: object) => Promise<void>;
  let replies = 0;
  let runtimeEnabled = false;
  const page = vm.createContext({
    TOKEN: token, window: {}, Response, URL, clearTimeout,
    setTimeout: (callback: () => void) => setTimeout(callback, 5_000),
  });
  const conn = {
    on(event: string, handler: typeof onBinding) {
      assert.equal(event, "Runtime.bindingCalled");
      onBinding = handler;
    },
    async send(method: string, params: Record<string, unknown>) {
      if (method === "Runtime.enable") {
        runtimeEnabled = true;
      } else if (method === "Runtime.addBinding") {
        assert.ok(runtimeEnabled);
        assert.equal(params.name, PANEL_BINDING);
        page.window[PANEL_BINDING] = (payload: string) => onBinding({
          name: PANEL_BINDING, executionContextId: 73, payload,
        });
      } else {
        assert.equal(method, "Runtime.evaluate");
        assert.equal(params.contextId, 73);
        vm.runInContext(String(params.expression), page);
        replies++;
      }
    },
  };
  await attachCodexPanel(conn as unknown as CdpConnection, port, token);
  vm.runInContext(codexPanelTransport(data), page);
  await page.window[PANEL_BINDING](JSON.stringify({
    token: "wrong", id: 1, method: "GET", path: "/api/config",
  }));
  assert.equal(replies, 0);
  const post = await page.codexRequest("/api/config", { method: "POST", body: JSON.stringify({ dim: 34 }) });
  assert.equal(post.status, 200);
  const get = await page.codexRequest("/api/config", { method: "GET" });
  assert.equal((await get.json()).dim, 34);
  assert.equal(replies, 2);
  console.log("ok  injected panel transport via simulated CDP and live control API");
}

async function runService(cdpPort: number, previousToken?: string) {
  const reservation = http.createServer();
  const apiPort = await listen(reservation);
  reservation.close();
  await once(reservation, "close");
  const base = `http://127.0.0.1:${apiPort}`;
  const child = spawn(process.execPath, [
    "dist/cli.js", "serve", "--port", String(cdpPort), "--api-port", String(apiPort),
  ], { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { log += chunk.toString(); });
  const request = (route: string, token?: string, body?: object) => fetch(base + route, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Beautify-Token": token ?? "" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  try {
    const deadline = Date.now() + 30_000;
    let health;
    while (Date.now() < deadline && child.exitCode === null) {
      try {
        const response = await fetch(base + "/api/health", { signal: AbortSignal.timeout(1_000) });
        if (response.ok) {
          health = await response.json();
          break;
        }
      } catch {  }
      await sleep(100);
    }
    assert.ok(health, "service did not start");
    assert.equal(health.pid, child.pid);
    assert.equal(health.service, "codex-beautify");
    assert.equal(health.target, "codex");
    assert.equal(health.version, VERSION);
    assert.equal(health.apiPort, apiPort);
    assert.equal(health.cdpPort, cdpPort);
    assert.equal(health.panelCount, 0);
    assert.equal(typeof health.installationId, "string");
    assert.ok(health.installationId.length > 0 && !/[\\/]/.test(health.installationId));
    if (previousToken) assert.equal(health.installationId, firstInstallationId);
    else firstInstallationId = health.installationId;
    const token = fs.readFileSync(path.join(data, "serve.token"), "utf8").trim();
    assert.ok(token.length >= 16);
    assert.ok(!JSON.stringify(health).includes(token));
    assert.equal((await fetch(base + "/api/config")).status, 401);
    assert.equal((await request("/api/config", previousToken ?? "wrong", { dim: 99 })).status, 401);
    const api = async (route: string, body?: object) => {
      const response = await request(route, token, body);
      assert.equal(response.status, 200, route);
      return response.json();
    };
    const initial = await api("/api/config");
    assert.equal(initial.cdpPort, cdpPort);
    const wallpaper = path.join(data, "test.png");
    if (!previousToken) {
      assert.equal(initial.monet, true);
      assert.equal(initial.wallpaperSet, false);
      for (const route of ["/api/session-preview?session=test", "/api/goal-sessions", "/api/update-check"]) {
        assert.equal((await request(route, token)).status, 404, route);
      }
      console.log("ok  Codex service identity, port isolation, API auth and legacy session isolation");
      await panelBridge(apiPort, token);
      assert.equal((await api("/api/health")).panelCount, 0);
      await api("/api/config", {
        dim: 37, bubbleLook: { preset: "glass", tint: 123 }, chatLook: { chatDim: 17 },
      });
      const config = await api("/api/config");
      assert.equal(config.dim, 37);
      assert.equal(config.bubbleLook.preset, "glass");
      assert.equal(config.bubbleLook.tint, 100);
      assert.equal(config.chatLook.chatDim, 17);
      const stored = JSON.parse(fs.readFileSync(path.join(data, "config.json"), "utf8"));
      assert.equal(stored.dim, 37);
      assert.equal(stored.port ?? 9444, 9444, "runtime port leaked into persisted config");
      const bytes = fs.readFileSync(path.join(root, "icon.png"));
      const uploaded = await api("/api/wallpaper", {
        name: "test.png", dataUri: "data:image/png;base64," + bytes.toString("base64"),
      });
      assert.equal(uploaded.wallpaperPath, wallpaper);
      assert.equal(uploaded.wallpaperSet, true);
      assert.equal((await fetch(base + "/media/lib/test.png")).status, 401);
      const media = await fetch(base + "/media/lib/test.png?t=" + token);
      assert.equal(media.status, 200);
      assert.ok(Buffer.from(await media.arrayBuffer()).equals(bytes));
      const { colors } = await api("/api/palette");
      assert.ok(colors.length && colors.every((color: string) => /^#[\da-f]{6}$/i.test(color)));
      await api("/api/config", { themeColor: "#336699" });
      assert.equal((await api("/api/palette")).pinned, "#336699");
      await api("/api/reset", {});
      assert.equal((await api("/api/config")).wallpaperSet, false);
      assert.equal((await api("/api/restore", {})).wallpaperPath, wallpaper);
      console.log("ok  settings, upload, protected media, palette, pinning, reset and restore");
    } else {
      assert.ok(token !== previousToken);
      assert.equal(initial.dim, 37);
      assert.equal(initial.wallpaperPath, wallpaper);
      assert.equal(initial.themeColor, "#336699");
      console.log("ok  settings survive restart and previous token is rejected");
    }
    const stopped = await api("/api/experimental/disable", {});
    assert.equal(stopped.ok, true);
    assert.equal(stopped.purged, 0);
    assert.deepEqual(stopped.launchers?.fixes ?? [], []);
    if (child.exitCode === null) await once(child, "exit", { signal: AbortSignal.timeout(5_000) });
    assert.equal(child.exitCode, 0);
    assert.equal(fs.existsSync(foreign), false);
    return token;
  } catch (error) {
    console.error(log.slice(-1000));
    throw error;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit", { signal: AbortSignal.timeout(5_000) });
    }
  }
}

try {
  const port = await listen(cdp);
  const token = await runService(port);
  await runService(port, token);
  assert.ok(probes > 0, "service never checked the sandbox CDP endpoint");
  assert.equal(setTarget("codex").id, "codex");
  const report = await repairLaunchers({ port, dryRun: true });
  assert.equal(report.supported, false);
  assert.deepEqual(report.fixes, []);
  console.log("ok  clean exit and launcher isolation");
} finally {
  cdp.close();
  cdp.closeAllConnections();
  fs.rmSync(tmp, { force: true, recursive: true, maxRetries: 3 });
}
