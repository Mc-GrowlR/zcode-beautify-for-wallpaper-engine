import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installationId, waitForCodexPanel } from "../../src/core/codexInstallation.js";
import { setTarget } from "../../src/core/target.js";
import { VERSION } from "../../src/version.js";

const cli = fileURLToPath(new URL("../../release/codex/dist/cli.js", import.meta.url));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "codex-doctor-"));
const config = path.join(temporary, "config.json");
const legacy = JSON.stringify({ wallpaperPath: path.join(temporary, "old.png"), dim: 32 });
const env = {
  ...process.env, HOME: temporary, USERPROFILE: temporary, APPDATA: temporary, LOCALAPPDATA: temporary,
  CODEX_BEAUTIFY_DATA_DIR: temporary, ZCODE_BEAUTIFY_DATA_DIR: temporary, WORKBUDDY_BEAUTIFY_DATA_DIR: temporary,
};
const servers: http.Server[] = [];
async function fixture(route: string, payload: () => unknown) {
  const server = http.createServer((request, response) => {
    const body = request.url === route ? payload() : undefined;
    if (body === undefined) return response.destroy();
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

try {
  fs.writeFileSync(config, legacy);
  let pages: object[] | undefined;
  let health: object | undefined;
  const cdpPort = await fixture("/json/list", () => pages);
  let pendingChecks = 0;
  const apiPort = await fixture("/api/health", () => {
    if (pendingChecks > 0) {
      pendingChecks--;
      return { ...health, panelCount: 0 };
    }
    return health;
  });
  const renderer = {
    id: "private-renderer", type: "page", title: "private-conversation", url: "app://-/index.html?private-query",
    webSocketDebuggerUrl: "ws://127.0.0.1:" + cdpPort + "/devtools/page/private-renderer",
  };
  const valid = {
    ok: true, service: "codex-beautify", target: "codex", pid: process.pid, version: VERSION,
    cdpPort, apiPort, installationId: installationId(cli), panelCount: 1,
  };
  async function doctor(expected: number, scenario: string, debug = cdpPort, service = apiPort) {
    const args = [cli, "doctor", "--port", String(debug), "--api-port", String(service)];
    const result = await new Promise<{ code: unknown; output: string }>(resolve => {
      execFile(process.execPath, args, { cwd: temporary, env, windowsHide: true, timeout: 15000 },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr }));
    });
    assert.doesNotMatch(result.output, /private-conversation|private-query|private-renderer|ws:\/\/|app:\/\//i, scenario);
    assert.equal(result.code, expected, scenario + "\n" + result.output);
    assert.equal(fs.readFileSync(config, "utf8"), legacy, scenario);
    return result.output;
  }
  const unusedDebug = await fixture("/json/list", () => []);
  const unusedService = await fixture("/api/health", () => ({}));
  await Promise.all(servers.splice(2).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  await doctor(2, "both endpoints unavailable", unusedDebug, unusedService);
  pages = [renderer];
  await doctor(2, "service unavailable", cdpPort, unusedService);
  await doctor(1, "service port occupied by an unresponsive process");
  health = { ...valid, cdpPort: unusedDebug };
  await doctor(2, "CDP unavailable even with a running service", unusedDebug);
  health = { ...valid, installationId: undefined, cdpPort: unusedDebug };
  const combined = await doctor(1, "legacy service and missing debug port", unusedDebug);
  assert.match(combined, /旧版服务/);
  assert.match(combined, /调试端口 \d+ 未开启/);
  health = valid;
  pages = undefined;
  await doctor(1, "broken CDP response");
  pages = [];
  await doctor(2, "no renderer");
  pages = [renderer];
  await doctor(0, "matching installation and active panel");
  health = { ...valid, panelCount: 0 };
  await doctor(2, "panel pending");
  for (const mismatch of [
    { version: "0.0.0" }, { installationId: installationId(config) },
    { installationId: undefined }, { apiPort: cdpPort }, { cdpPort: apiPort },
    { service: "another-service" }, { target: "zcode" }, { panelCount: -1 }, { panelCount: undefined },
  ]) {
    health = { ...valid, ...mismatch };
    await doctor(1, "mismatch: " + Object.keys(mismatch)[0]);
  }
  setTarget("codex");
  health = { ...valid, installationId: installationId() };
  pendingChecks = 2;
  await waitForCodexPanel(cdpPort, apiPort);
  assert.equal(pendingChecks, 0);
  health = { ...valid, installationId: installationId(config) };
  await assert.rejects(waitForCodexPanel(cdpPort, apiPort), /另一安装目录/);
  console.log("ok  Codex doctor checks installation, ports and panel without migrating config or printing session details");
} finally {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
}
