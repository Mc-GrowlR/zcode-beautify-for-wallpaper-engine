import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {CdpConnection, listTargets} from "../../src/core/cdp.js";

const edge=process.env.CHROMIUM_EXE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
assert.ok(fs.existsSync(edge),"Set CHROMIUM_EXE to a Chromium-based browser");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"codex-beautify-browser-"));
const data=path.join(tmp,"config"), profile=path.join(tmp,"browser");
const fixture=path.join(tmp,"webview","index.html");
fs.mkdirSync(path.dirname(fixture)); fs.mkdirSync(data);
fs.writeFileSync(fixture,`<!DOCTYPE html><html data-theme="dark" data-codex-window-type="electron">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: app:; style-src 'unsafe-inline'; connect-src 'none'">
<style>body{font:16px sans-serif}.thread-scroll-container{height:50vh} [data-user-message-bubble]{width:250px}</style>
<body><div id="root"><main data-app-shell-frame><aside class="app-shell-left-panel"></aside>
<div class="thread-scroll-container"><div data-turn-key="sample"><div data-user-message-bubble>Hello</div></div></div>
<div role="status" data-shimmer-visibility-root><span data-activity-icon-slot></span><span data-activity-text-slot>Working</span></div>
<div data-codex-composer-root><div data-composer-body>Prompt</div></div></main></div></body></html>`);
const config=path.join(data,"config.json");
fs.writeFileSync(config,JSON.stringify({wallpaperPath:path.resolve("icon.png"),dim:28,monet:true,wallpaperVisible:true,
 bubbleLook:{preset:"glass",radius:17},chatLook:{widthCapRem:56,composerFade:60},chatLoadLook:{mode:"classic"}}));
let log="";
const browser=spawn(edge,["--headless=new","--disable-extensions","--no-first-run","--disable-background-networking",
  "--no-default-browser-check","--remote-debugging-port=0","--user-data-dir="+profile,pathToFileURL(fixture).href],
  {windowsHide:true,stdio:"ignore"});
let service, conn:CdpConnection|undefined;
async function until<T>(poll:()=>T|Promise<T>, label:string):Promise<T> {
  const deadline=Date.now()+20000;
  let reason;
  do { try {const value=await poll(); if(value)return value;} catch(error){reason=error;} await delay(150); }while(Date.now()<deadline);
  throw Error(label+": "+(reason||"timeout")+" "+log.slice(-1000));
}
try{
  const port=await until(()=>parseInt(fs.readFileSync(path.join(profile,"DevToolsActivePort"),"utf8")),"browser");
  const page=await until(async()=> (await listTargets(port)).find(target=>target.url===pathToFileURL(fixture).href),"fixture");
  conn=await CdpConnection.connect(page!.webSocketDebuggerUrl!);
  const run=async(expression:string)=>{
    const result=await conn!.send("Runtime.evaluate",{expression,returnByValue:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  const listener=net.createServer();listener.listen(0,"127.0.0.1");await once(listener,"listening");
  const api=(listener.address() as net.AddressInfo).port;listener.close();await once(listener,"close");
  service=spawn(process.execPath,["release/codex/dist/cli.js","serve","--target","codex","--port",String(port),"--api-port",String(api)],
    {env:{...process.env,CODEX_BEAUTIFY_DATA_DIR:data,BEAUTIFY_TIMING:"1"},windowsHide:true,stdio:["ignore","pipe","pipe"]});
  for(const io of [service.stdout,service.stderr])io.on("data",chunk=>log+=String(chunk));
  const cli=(...args:string[])=>execFileSync(process.execPath,["release/codex/dist/cli.js",...args,"--target","codex","--port",String(port),"--api-port",String(api)],
    {env:{...process.env,CODEX_BEAUTIFY_DATA_DIR:data},timeout:15000,windowsHide:true,encoding:"utf8"});
  const ready=()=>run("!!document.querySelector('#zb-fab') && !!document.querySelector('#zcode-beautify-wallpaper')");
  await until(ready,"injection");
  assert.ok(await run("getComputedStyle(document.getElementById('zcode-beautify-wallpaper')).backgroundImage.includes('data:image/')"));
  assert.match(cli("start"), /已确认 [1-9]\d* 个窗口加载了本包面板/);
  const color=()=>run("getComputedStyle(document.documentElement).getPropertyValue('--color-token-text-primary')");
  const dark=await color();assert.ok(dark);
  await run("document.documentElement.dataset.theme='light'");
  assert.notEqual(await color(),dark);
  assert.equal(await run("getComputedStyle(document.querySelector('[data-user-message-bubble]')).borderTopLeftRadius"),"17px");
  assert.equal(await run("document.querySelectorAll('.zcode-beautify-ld-dot').length"),9);
  assert.equal(await run("getComputedStyle(document.querySelector('[data-composer-body]')).backgroundColor.endsWith('0.4)')"),true);
  await run("document.getElementById('zb-fab').click()");
  await until(()=>run("document.getElementById('zb-dim').value==='28'"),"read panel state");
  await run("var el=document.getElementById('zb-dim');el.value='37';el.dispatchEvent(new Event('input',{bubbles:true}))");
  await until(()=>JSON.parse(fs.readFileSync(config,"utf8")).dim===37,"save panel state");
  await conn.send("Page.reload");await delay(700);
  await until(ready,"re-injection");
  await run("document.getElementById('zb-fab').click()");
  await until(()=>run("document.getElementById('zb-dim').value==='37'"),"reload panel state");
  fs.writeFileSync(config,JSON.stringify({...JSON.parse(fs.readFileSync(config,"utf8")),apiPort:api,port}));
  cli("colors","--prism","--prism-palette","obsidian");
  await conn.send("Page.reload");await delay(650);
  await until(()=>run("document.getElementById('zcode-beautify-style')?.textContent.includes('--color-token-text-primary:var(--color-foreground)')"),"saved Prism registration");
  cli("reset");
  assert.equal(await run("!!document.getElementById('zcode-beautify-wallpaper')"),false);
  const res=await fetch("http://127.0.0.1:"+api+"/api/experimental/disable",{method:"POST",
    headers:{"X-Beautify-Token":fs.readFileSync(path.join(data,"serve.token"),"utf8").trim()}});
  assert.ok(res.ok);await until(async()=>!(await ready()),"disable");
  assert.equal(await run("document.querySelectorAll('[id^=zcode-beautify-]').length"),0);
  console.log("T52 passed: Chromium, strict CSP, CDP, computed styles, panel, reload, teardown");
}finally{
  if(service && service.exitCode==null)service.kill();
  if(conn)await conn.send("Browser.close").catch(()=>{});
  await delay(900);
  if(browser.exitCode==null)browser.kill();
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:300});
}
