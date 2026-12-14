import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { VERSION } from "../version.js";
import { listTargets, pickRendererTargets } from "./cdp.js";

export function installationId(cliPath = process.argv[1]): string {
  const resolved = realpathSync.native(cliPath);
  return createHash("sha256").update(process.platform === "win32" ? resolved.toLowerCase() : resolved).digest("hex");
}

function connectionRefused(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (error as NodeJS.ErrnoException).code === "ECONNREFUSED" || connectionRefused(error.cause);
}

function checkPorts(port: number, apiPort: number): void {
  if (port === apiPort || ![port, apiPort].every(value => Number.isInteger(value) && value >= 1 && value <= 65535)) {
    throw new Error("调试和设置服务必须使用不同的有效端口（1–65535）。");
  }
}

export async function codexService(port: number, apiPort: number): Promise<number | undefined> {
  checkPorts(port, apiPort);
  let health;
  try {
    const response = await fetch(`http://127.0.0.1:${apiPort}/api/health`, {
      signal: AbortSignal.timeout(1500), redirect: "error",
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    health = await response.json();
  } catch (error) {
    if (connectionRefused(error)) return undefined;
    throw new Error(`设置端口 ${apiPort} 无法通过健康检查，请检查端口占用。`);
  }
  if (health?.service !== "codex-beautify" || health.target !== "codex" || health.ok !== true ||
      !Number.isSafeInteger(health.pid) || health.pid < 1) {
    throw new Error(`端口 ${apiPort} 不是可用的 Codex 美化服务，请检查端口设置，不要终止不明进程。`);
  }
  const retry = "请先退出已确认的旧美化服务，再从「Codex 美化版」启动。";
  if (health.cdpPort !== port || health.apiPort !== apiPort) {
    throw new Error(`服务端口不符，应为调试 ${port}、设置 ${apiPort}。请核对配置。`);
  }
  if (health.version !== VERSION) throw new Error(`运行中的服务与本包 v${VERSION} 版本不同。${retry}`);
  if (!health.installationId) throw new Error(`旧版服务无法确认面板状态（PID ${health.pid}）。${retry}`);
  if (health.installationId !== installationId()) throw new Error(`服务来自另一安装目录（PID ${health.pid}）。${retry}`);
  if (!Number.isSafeInteger(health.panelCount) || health.panelCount < 0) throw new Error("服务未返回有效的面板状态。");
  return health.panelCount;
}

async function rendererCount(port: number): Promise<number | undefined> {
  try {
    return pickRendererTargets(await listTargets(port)).length;
  } catch (error) {
    if (connectionRefused(error)) return undefined;
    throw new Error(`调试端口 ${port} 无法返回有效的窗口列表，请检查端口占用。`);
  }
}

export async function diagnoseCodex(port: number, apiPort: number): Promise<0 | 1 | 2> {
  checkPorts(port, apiPort);
  console.log(`Codex 美化 v${VERSION} · 调试 ${port} · 设置 ${apiPort}`);
  const [windows, panels] = await Promise.allSettled([rendererCount(port), codexService(port, apiPort)]);
  if (panels.status === "rejected") console.error(panels.reason.message);
  else console.log(panels.value === undefined ? "美化服务：未启动。" : "美化服务：版本和安装目录匹配。");
  if (windows.status === "rejected") console.error(windows.reason.message);
  else if (windows.value === undefined) {
    console.log(`调试端口 ${port} 未开启。若 Codex 正在普通模式运行，请保存工作、完全退出（含托盘），再用「Codex 美化版」启动。`);
  } else if (!windows.value) {
    console.log("调试端口存在，但未找到 Codex 主窗口。请打开聊天窗口后重试。");
  } else {
    console.log(`调试连接：已发现 ${windows.value} 个 Codex 主窗口。`);
  }
  if (windows.status === "rejected" || panels.status === "rejected") return 1;
  if (windows.value && panels.value) {
    console.log(`已确认 ${panels.value} 个窗口加载了本包面板。按 Alt+B 打开设置。`);
    return 0;
  }
  if (windows.value) console.log("尚未确认面板。请运行 node dist/cli.js start。");
  return 2;
}

export async function waitForCodexPanel(port: number, apiPort: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const panels = await codexService(port, apiPort);
    if (panels && await rendererCount(port)) {
      console.log(`已确认 ${panels} 个窗口加载了本包面板。按 Alt+B 打开设置。`);
      return;
    }
    await delay(500);
  }
  throw new Error("等待面板确认超时。请打开 Codex 主窗口，再运行 node dist/cli.js doctor 检查。");
}
