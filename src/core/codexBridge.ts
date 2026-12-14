import path from "node:path";
import { pathToFileURL } from "node:url";
import type { CdpConnection } from "./cdp.js";

export function codexFileUrl(file: string): string {
  const url = pathToFileURL(path.resolve(file));
  if (url.host) throw new Error("Codex media must be on a local drive");
  return "app://fs/@fs" + url.pathname.replace(/['()]/g, character => "%" + character.charCodeAt(0).toString(16));
}

export const PANEL_BINDING = "__codexBeautifyRequest";
export const codexPanelProbe = `Boolean(document.querySelector("#zcode-beautify-panel-root #zb-fab") && typeof window.${PANEL_BINDING} === "function" && typeof window.__codexBeautifyReply === "function")`;

export async function attachCodexPanel(conn: CdpConnection, port: number, token: string) {
  if (!token) throw new Error("Panel token is missing");
  const origin = "http://127.0.0.1:" + port;
  conn.on("Runtime.bindingCalled", async ({name, payload, executionContextId}) => {
    if (name !== PANEL_BINDING || typeof payload !== "string" || payload.length > 48 * 1024 * 1024) return;
    let request;
    try { request = JSON.parse(payload); } catch { return; }
    if (!request || request.token !== token || !Number.isSafeInteger(request.id) ||
        !["GET", "POST"].includes(request.method) || typeof request.path !== "string" ||
        !/^\/api\/[a-z0-9/-]+(?:\?[^#]*)?$/i.test(request.path) ||
        (request.body != null && typeof request.body !== "string")) return;
    let status = 503, text = "";
    try {
      const response = await fetch(origin + request.path, {
        method: request.method, redirect: "error", signal: AbortSignal.timeout(120000),
        headers: { "X-Beautify-Token": token, "Content-Type": "application/json" },
        body: request.method === "POST" ? request.body : undefined,
      });
      status = response.status;
      text = await response.text();
    } catch { }
    await conn.send("Runtime.evaluate", {
      contextId: executionContextId,
      expression: "window.__codexBeautifyReply?.(" + JSON.stringify([request.id, status, text]) + ")",
    }).catch(() => {});
  });
  await conn.send("Runtime.enable");
  await conn.send("Runtime.addBinding", { name: PANEL_BINDING });
}

export function codexPanelTransport(dir: string): string {
  return `
  var cbRoot = ${JSON.stringify(codexFileUrl(dir))};
  var cbPending = new Map();
  var cbSeq = 0;
  window.__codexBeautifyReply = function(reply) {
    var done = cbPending.get(reply[0]);
    if (done) done(new Response(reply[2], {status: reply[1]}));
  };
  function codexRequest(path, opts) {
    return new Promise(function(resolve,reject) {
      var id = ++cbSeq;
      var timeout = setTimeout(function(){ cbPending.delete(id); reject(Error('Panel timed out')); }, 125000);
      cbPending.set(id, function(response){ clearTimeout(timeout); cbPending.delete(id); resolve(response); });
      try {
        window.__codexBeautifyRequest(JSON.stringify({id:id,token:TOKEN,path:path,method:opts.method || 'GET',body:opts.body}));
      } catch (error) { clearTimeout(timeout); cbPending.delete(id); reject(error); }
    });
  }
  function codexMedia(url) {
    if (!url || url.startsWith('app://fs/@fs/')) return url;
    var bits = new URL(url).pathname.split('/');
    if (bits[1] !== 'media' || bits.length !== 4) return '';
    var name = bits[3];
    if (bits[2] === 'lib') return cbRoot + '/' + name;
    if (bits[2] === 'scene' || bits[2] === 'poster') {
      return cbRoot + '/scenes/' + name.split('.')[0] + (bits[2] === 'scene' ? '/loop.mp4' : '/poster.jpg');
    }
    return '';
  }`;
}
