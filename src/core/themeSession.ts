import { randomUUID } from "node:crypto";
import { bubbleSelectors, buildBootstrapScript, forRenderer, type CdpConnection, type InjectionPayload } from "./cdp.js";
import { rewriteCustomBubbleCss } from "./bubbleRecipes.js";
import type { BuiltPayload } from "./inject.js";

export interface ThemeSession {
  conn: Pick<CdpConnection, "send">;
  runtimeId?: string;
  themeScriptId?: string;
  epoch?: string;
  revision?: number;
}

export function boundedSend<Result>(response: Promise<Result>, ms = 8000): Promise<Result> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("CDP send timed out")), ms);
  });
  return Promise.race([response, deadline]).finally(() => clearTimeout(timer));
}

function buildRuntime(payload: InjectionPayload, epoch: string): string {
  const body = buildBootstrapScript(payload, true);
  return `(() => {
    let latest = 0;
    window.__zbThemeRuntime = function(epoch, revision, snapshot) {
      if (epoch !== ${JSON.stringify(epoch)} || revision < latest) return false;
      if (revision === latest) return true;
      ${body}
      latest = revision;
      return true;
    };
  })()`;
}

async function register(session: ThemeSession, source: string): Promise<string> {
  const result = await boundedSend(session.conn.send("Page.addScriptToEvaluateOnNewDocument", { source: forRenderer(source) }));
  if (!result?.identifier) throw new Error("Missing theme registration identifier");
  return result.identifier;
}

async function remove(session: ThemeSession, identifier: string) {
  await boundedSend(session.conn.send("Page.removeScriptToEvaluateOnNewDocument", { identifier }), 5000);
}

export async function evaluateChecked(session: ThemeSession, expression: string) {
  const result = await boundedSend(session.conn.send("Runtime.evaluate", { expression: forRenderer(expression), returnByValue: true }));
  if (result?.exceptionDetails) throw new Error(`Renderer script failed: ${result.exceptionDetails.text ?? "exception"}`);
  return result?.result?.value;
}

export async function clearTheme(session: ThemeSession) {
  if (session.themeScriptId) await remove(session, session.themeScriptId);
  session.themeScriptId = undefined;
  if (session.runtimeId) await remove(session, session.runtimeId);
  session.runtimeId = undefined;
  session.epoch = undefined;
  session.revision = undefined;
}

export function themeSnapshot(payload: BuiltPayload) {
  const { bubble, bubbleRow } = bubbleSelectors();
  const { taskSpinnerLook, focusX, focusY, componentLook, ...appearance } = payload;
  return {
    ...appearance,
    spinnerLook: taskSpinnerLook,
    customCss: rewriteCustomBubbleCss(payload.bubbleLook?.customCss ?? "", bubble, bubbleRow),
  };
}

export async function publishTheme(session: ThemeSession, snapshot: ReturnType<typeof themeSnapshot>) {
  const epoch = session.epoch ?? randomUUID();
  const revision = (session.revision ?? 0) + 1;
  const source = `window.__zbThemeRuntime?.(${JSON.stringify(epoch)},${revision},${JSON.stringify(snapshot)})`;
  const installing = !session.runtimeId;
  const runtime = installing ? buildRuntime(snapshot, epoch) : "";
  if (installing) session.runtimeId = await register(session, runtime);
  const previous = session.themeScriptId;
  let next: string | undefined;
  try {
    next = await register(session, source);
    let confirmed = await evaluateChecked(session, runtime ? `${runtime};${source}` : source);
    if (confirmed !== true && !installing) {
      confirmed = await evaluateChecked(session, `${buildRuntime(snapshot, epoch)};${source}`);
    }
    if (confirmed !== true) throw new Error("Renderer rejected theme snapshot");
    if (previous) await remove(session, previous);
    session.epoch = epoch;
    session.revision = revision;
    session.themeScriptId = next;
    return Buffer.byteLength(runtime) + Buffer.byteLength(source);
  } catch (error) {
    if (next) await remove(session, next).catch(() => {});
    if (installing) await clearTheme(session).catch(() => {});
    throw error;
  }
}
