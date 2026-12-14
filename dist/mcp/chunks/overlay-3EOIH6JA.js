import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  VERSION,
  dataDir,
  experimentalEnabled,
  loadConfig
} from "./chunk-WKPUPYNZ.js";
import {
  findExecutable,
  target
} from "./chunk-BHZ63V5U.js";
import "./chunk-MWBJPM45.js";
import "./chunk-MPJSK6NC.js";

// dist/core/overlay.js
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
var ALIGN = 4;
var BLOCK = 4 * 1024 * 1024;
var MAX_HEADER = 64 * 1024 * 1024;
var COPY_CHUNK = 4 * 1024 * 1024;
var TMP_SUFFIX = ".beautify.tmp";
var LOCK_STALE_MS = 10 * 6e4;
var PENDING_MAX_AGE_MS = 24 * 60 * 6e4;
function overlayDir() {
  if (target().id !== "zcode")
    throw new Error("The startup overlay requires ZCode.");
  const override = process.env.ZCODE_BEAUTIFY_OVERLAY_DIR?.trim();
  return override ? path.resolve(override) : path.join(dataDir(), "overlay");
}
function overlayPaths() {
  const dir = overlayDir();
  return {
    dir,
    loader: path.join(dir, "overlay-loader.cjs"),
    cli: path.join(dir, "beautify-cli.mjs"),
    monitor: path.join(dir, "overlay-monitor.cjs"),
    state: path.join(dir, "overlay.json"),
    pending: path.join(dir, "overlay-pending.json"),
    optOut: path.join(dir, ".plugin-overlay-optout"),
    log: path.join(dir, "overlay.log"),
    lock: path.join(dir, "overlay-install.lock"),
    autoHealStamp: path.join(dir, "autoheal.stamp")
  };
}
function findAppAsar(app = target()) {
  const envName = app.id === "zcode" ? "ZCODE_BEAUTIFY_ASAR" : "WORKBUDDY_BEAUTIFY_ASAR";
  const override = process.env[envName]?.trim();
  if (override)
    return path.resolve(override);
  const exe = findExecutable(app);
  if (!exe) {
    const hint = process.platform === "darwin" ? `set ${app.macExeEnvVar} to ${app.appName}.app` : `set ${app.exeEnvVars[0]} (or install the client)`;
    throw new Error(`${app.appName} executable not found; ${hint} and retry \u2014 the overlay patches <install dir>/resources/app.asar`);
  }
  const exeDir = path.dirname(exe);
  if (process.platform === "darwin" && app.id === "zcode") {
    return path.resolve(exeDir, "..", "Resources", "app.asar");
  }
  return path.join(exeDir, "resources", "app.asar");
}
function defaultPluginRoot() {
  const env = process.env.ZCODE_BEAUTIFY_PLUGIN_ROOT?.trim();
  if (env && fs.existsSync(path.join(env, "runtime", "overlay-loader.cjs")))
    return path.resolve(env);
  const starts = [];
  if (process.argv[1])
    starts.push(path.dirname(path.resolve(process.argv[1])));
  starts.push(process.cwd());
  for (const start of starts) {
    let dir = start;
    for (let i = 0; i < 8; i++) {
      if (fs.existsSync(path.join(dir, "runtime", "overlay-loader.cjs")))
        return dir;
      const parent = path.dirname(dir);
      if (parent === dir)
        break;
      dir = parent;
    }
  }
  throw new Error("cannot locate the zcode-beautify plugin root (runtime/overlay-loader.cjs missing); pass --plugin-root <dir>");
}
function readExact(fd, length, position) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buf, done, length - done, position + done);
    if (n <= 0)
      throw new Error(`unexpected end of file at byte ${position + done}`);
    done += n;
  }
  return buf;
}
function writeAll(fd, buf) {
  let done = 0;
  while (done < buf.length)
    done += fs.writeSync(fd, buf, done, buf.length - done);
}
function nodeAt(header, filePath) {
  let cur = { files: header.files };
  for (const segment of filePath.split("/").filter(Boolean)) {
    cur = cur?.files?.[segment];
    if (!cur)
      return void 0;
  }
  return cur;
}
function flatten(node, prefix = "") {
  const out = [];
  for (const [name, child] of Object.entries(node.files ?? {})) {
    const p = `${prefix}/${name}`;
    if (child && typeof child === "object" && child.files)
      out.push(...flatten(child, p));
    else
      out.push({ path: p, node: child });
  }
  return out;
}
function readInlineFile(fd, layout, node, read = readExact) {
  if (node.unpacked)
    throw new Error("file is unpacked; not inside app.asar");
  const size = Number(node.size);
  const offset = Number(node.offset);
  if (!Number.isFinite(size) || !Number.isFinite(offset) || size < 0 || offset < 0) {
    throw new Error(`invalid asar file entry (size=${String(node.size)}, offset=${String(node.offset)})`);
  }
  return read(fd, size, layout.dataStart + offset);
}
function readAsarLayout(fd) {
  return parseAsarLayout(fd, readExact);
}
function parseAsarLayout(fd, read) {
  const head = read(fd, 16, 0);
  const prefix = head.readUInt32LE(0);
  const headerSize = head.readUInt32LE(4);
  const stringSize = head.readUInt32LE(8);
  const jsonSize = head.readUInt32LE(12);
  if (prefix !== 4)
    throw new Error(`not an Electron asar (pickle prefix ${prefix})`);
  if (headerSize < 8 || jsonSize === 0 || jsonSize > MAX_HEADER || stringSize < jsonSize + 4) {
    throw new Error(`unsupported asar header (header=${headerSize}, string=${stringSize}, json=${jsonSize})`);
  }
  if (headerSize !== stringSize + 4) {
    throw new Error(`unsupported asar header layout (header=${headerSize}, string=${stringSize})`);
  }
  let header;
  try {
    header = JSON.parse(read(fd, jsonSize, 16).toString("utf8"));
  } catch (err) {
    throw new Error(`cannot parse app.asar header: ${err.message}`);
  }
  if (!header || typeof header !== "object" || !header.files)
    throw new Error("app.asar header has no files map");
  const packageNode = header.files["package.json"];
  if (!packageNode || packageNode.unpacked || packageNode.link) {
    throw new Error("app.asar root package.json is missing or unpacked");
  }
  let pkg;
  try {
    const layout = { header, dataStart: 8 + headerSize, entryPath: "", entryNode: {} };
    pkg = JSON.parse(readInlineFile(fd, layout, packageNode, read).toString("utf8"));
  } catch (err) {
    throw new Error(`cannot read app.asar package.json: ${err.message}`);
  }
  const main = typeof pkg.main === "string" ? pkg.main : "";
  const entryPath = main.replace(/^[.][\\/]+/, "").replace(/^[\\/]+/, "").replace(/\\/g, "/");
  if (!entryPath || entryPath.split("/").includes(".."))
    throw new Error(`app.asar package.json has an invalid main entry: ${main || "(empty)"}`);
  const entryNode = nodeAt(header, entryPath);
  if (!entryNode || entryNode.unpacked || entryNode.link)
    throw new Error(`app.asar main entry ${entryPath} is missing or unpacked`);
  if (typeof entryNode.size !== "number")
    throw new Error(`app.asar main entry ${entryPath} has no size`);
  return { header, dataStart: 8 + headerSize, entryPath, entryNode };
}
function readAsarFile(asarPath, filePath) {
  const fd = fs.openSync(asarPath, "r");
  try {
    const layout = readAsarLayout(fd);
    const node = nodeAt(layout.header, filePath.replace(/^\/+/, "").replace(/\\/g, "/"));
    if (!node)
      throw new Error(`file not found in app.asar: ${filePath}`);
    return readInlineFile(fd, layout, node);
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
    }
  }
}
function overlayInjectionLine(loaderPath) {
  const url = pathToFileURL(loaderPath).href;
  return `
;import(${JSON.stringify(url)}).then(() => null, (e) => console.error("[zcode-beautify] overlay load failed", e));`;
}
var OVERLAY_LINE_RE = /\n?;import\("[^"]*overlay-loader\.cjs"\)\.then\(\(\) => null, \(e\) => console\.error\("\[zcode-beautify\] overlay load failed", e\)\);?/g;
function stripOverlayLine(entry) {
  return entry.toString("utf8").replace(OVERLAY_LINE_RE, "");
}
function hasOverlayLine(entry) {
  OVERLAY_LINE_RE.lastIndex = 0;
  return OVERLAY_LINE_RE.test(entry.toString("utf8"));
}
function inspectLoader(entry, loaderPath) {
  const injected = hasOverlayLine(entry);
  const loaderUrls = [...entry.matchAll(/import\("([^"]*overlay-loader\.cjs)"\)/g)].map((match) => match[1]);
  const wanted = pathToFileURL(path.resolve(loaderPath)).href;
  const current = injected && loaderUrls.length > 0 && loaderUrls.every((url) => url === wanted);
  return { injected, loaderUrls, current };
}
function inspectAsar(asarPath, loaderPath = overlayPaths().loader) {
  const result = { asar: asarPath, exists: false, injected: false, current: false, loaderUrls: [] };
  let fd;
  try {
    fd = fs.openSync(asarPath, "r");
    result.exists = true;
    const layout = readAsarLayout(fd);
    result.entryPath = layout.entryPath;
    result.fileCount = flatten(layout.header).length;
    const entry = readInlineFile(fd, layout, layout.entryNode).toString("utf8");
    Object.assign(result, inspectLoader(entry, loaderPath));
  } catch (err) {
    result.error = err.message;
  } finally {
    if (fd !== void 0) {
      try {
        fs.closeSync(fd);
      } catch {
      }
    }
  }
  return result;
}
var verifiedOverlay;
function matchesOverlayRanges(fd, ranges) {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  for (const { position, length, digest } of ranges) {
    const hash = createHash("sha256");
    let done = 0;
    while (done < length) {
      const count = fs.readSync(fd, buffer, 0, Math.min(length - done, buffer.length), position + done);
      if (count === 0)
        return false;
      hash.update(buffer.subarray(0, count));
      done += count;
    }
    if (!hash.digest().equals(digest))
      return false;
  }
  return true;
}
function overlayIsCurrent(asar, loader) {
  const fd = fs.openSync(asar, "r");
  try {
    const previous = verifiedOverlay;
    if (previous?.asar === asar && previous.loader === loader && matchesOverlayRanges(fd, previous.ranges)) {
      return true;
    }
    verifiedOverlay = void 0;
    const ranges = [];
    const read = (descriptor, length, position) => {
      const bytes = readExact(descriptor, length, position);
      ranges.push({ position, length, digest: createHash("sha256").update(bytes).digest() });
      return bytes;
    };
    const layout = parseAsarLayout(fd, read);
    const entry = readInlineFile(fd, layout, layout.entryNode, read).toString("utf8");
    if (!inspectLoader(entry, loader).current)
      return false;
    verifiedOverlay = { asar, loader, ranges };
    return true;
  } finally {
    fs.closeSync(fd);
  }
}
function integrityFor(data) {
  const blocks = [];
  for (let i = 0; i < data.length; i += BLOCK) {
    blocks.push(createHash("sha256").update(data.subarray(i, Math.min(i + BLOCK, data.length))).digest("hex"));
  }
  return {
    algorithm: "SHA256",
    hash: createHash("sha256").update(data).digest("hex"),
    blockSize: BLOCK,
    blocks
  };
}
function fileStamp(file) {
  const st = fs.statSync(file);
  return { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, dev: st.dev };
}
function sameStamp(a, b) {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino && a.dev === b.dev;
}
function copyRange(src, dst, start, length, buf) {
  let done = 0;
  while (done < length) {
    const want = Math.min(buf.length, length - done);
    const n = fs.readSync(src, buf, 0, want, start + done);
    if (n <= 0)
      throw new Error(`unexpected end of source asar at byte ${start + done}`);
    let written = 0;
    while (written < n)
      written += fs.writeSync(dst, buf, written, n - written);
    done += n;
  }
}
function buildPatchedAsar(srcPath, dstPath, mode, loaderPath) {
  const before = fileStamp(srcPath);
  const src = fs.openSync(srcPath, "r");
  let dst;
  try {
    const layout = readAsarLayout(src);
    const oldEntry = readInlineFile(src, layout, layout.entryNode);
    const stripped = stripOverlayLine(oldEntry);
    const newEntry = Buffer.from(mode === "install" ? stripped + overlayInjectionLine(loaderPath) : stripped, "utf8");
    const header = JSON.parse(JSON.stringify(layout.header));
    const entryNode = nodeAt(header, layout.entryPath);
    if (!entryNode)
      throw new Error(`main entry ${layout.entryPath} vanished from the cloned header`);
    entryNode.size = newEntry.length;
    entryNode.integrity = integrityFor(newEntry);
    const files = flatten(header).filter((f) => !f.node.unpacked && !f.node.link).sort((a, b) => Number(a.node.offset ?? 0) - Number(b.node.offset ?? 0));
    if (files.length === 0)
      throw new Error("app.asar has no inline files");
    let offset = 0;
    const plan = [];
    for (const file of files) {
      const isEntry = file.path === `/${layout.entryPath}`;
      const size = isEntry ? newEntry.length : Number(file.node.size);
      const srcOffset = Number(file.node.offset ?? 0);
      if (!Number.isFinite(size) || size < 0 || !Number.isFinite(srcOffset) || srcOffset < 0) {
        throw new Error(`invalid asar file entry: ${file.path}`);
      }
      file.node.offset = String(offset);
      plan.push({ path: file.path, node: file.node, srcOffset, size, replaced: isEntry ? newEntry : void 0 });
      offset += size;
    }
    const headerJson = Buffer.from(JSON.stringify(header), "utf8");
    const stringSize = Math.ceil((headerJson.length + 4) / ALIGN) * ALIGN;
    const headerSize = stringSize + 4;
    const dataStart = 8 + headerSize;
    const totalBytes = dataStart + offset;
    fs.rmSync(dstPath, { force: true });
    dst = fs.openSync(dstPath, "w");
    const prefix = Buffer.alloc(16);
    prefix.writeUInt32LE(4, 0);
    prefix.writeUInt32LE(headerSize, 4);
    prefix.writeUInt32LE(stringSize, 8);
    prefix.writeUInt32LE(headerJson.length, 12);
    writeAll(dst, prefix);
    writeAll(dst, headerJson);
    const padding = stringSize - headerJson.length - 4;
    if (padding > 0)
      writeAll(dst, Buffer.alloc(padding));
    if (fs.fstatSync(dst).size !== dataStart)
      throw new Error("internal error: asar header padding mismatch");
    const chunk = Buffer.alloc(COPY_CHUNK);
    for (const part of plan) {
      if (part.replaced)
        writeAll(dst, part.replaced);
      else
        copyRange(src, dst, layout.dataStart + part.srcOffset, part.size, chunk);
    }
    if (fs.fstatSync(dst).size !== totalBytes) {
      throw new Error(`internal error: asar length ${fs.fstatSync(dst).size} != expected ${totalBytes}`);
    }
    fs.fsyncSync(dst);
    fs.closeSync(dst);
    dst = void 0;
    const after = fileStamp(srcPath);
    if (!sameStamp(before, after)) {
      fs.rmSync(dstPath, { force: true });
      throw new Error("app.asar changed while it was being read (client update in progress?) \u2014 nothing was replaced");
    }
    const check = inspectAsar(dstPath, loaderPath);
    if (!check.exists || check.error) {
      fs.rmSync(dstPath, { force: true });
      throw new Error(`patched asar failed verification: ${check.error ?? "unreadable"}`);
    }
    if (check.entryPath !== layout.entryPath) {
      fs.rmSync(dstPath, { force: true });
      throw new Error(`patched asar entry changed: ${check.entryPath} != ${layout.entryPath}`);
    }
    if (mode === "install" && !check.current) {
      fs.rmSync(dstPath, { force: true });
      throw new Error("patched asar does not carry the expected loader line \u2014 nothing was replaced");
    }
    if (mode === "remove" && check.injected) {
      fs.rmSync(dstPath, { force: true });
      throw new Error("patched asar still carries a loader line \u2014 nothing was replaced");
    }
    return {
      entryPath: layout.entryPath,
      files: plan.length,
      bytes: totalBytes,
      entryBytes: newEntry.length,
      injected: mode === "install",
      source: { size: before.size, mtimeMs: before.mtimeMs }
    };
  } finally {
    try {
      fs.closeSync(src);
    } catch {
    }
    if (dst !== void 0) {
      try {
        fs.closeSync(dst);
      } catch {
      }
      try {
        fs.rmSync(dstPath, { force: true });
      } catch {
      }
    }
  }
}
function isAppRunning(app = target()) {
  try {
    if (process.platform === "win32") {
      const out2 = execFileSync("tasklist", ["/NH", "/FI", `IMAGENAME eq ${app.exeName}`], {
        encoding: "utf8",
        timeout: 1e4,
        windowsHide: true
      });
      return out2.toLowerCase().includes(app.exeName.toLowerCase());
    }
    const out = execFileSync("pgrep", ["-x", app.exeName.replace(/\.exe$/i, "")], {
      encoding: "utf8",
      timeout: 1e4
    });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}
function readOverlayState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(overlayPaths().state, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function writeOverlayState(patch) {
  const paths = overlayPaths();
  fs.mkdirSync(paths.dir, { recursive: true });
  const previous = readOverlayState();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const next = {
    schema: 1,
    version: VERSION,
    ...previous,
    ...patch,
    installedAt: previous?.installedAt ?? (patch.installed ? now : void 0),
    updatedAt: now
  };
  const tmp = paths.state + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, paths.state);
  return next;
}
function readPending() {
  try {
    const parsed = JSON.parse(fs.readFileSync(overlayPaths().pending, "utf8"));
    return parsed && typeof parsed === "object" && parsed.tmp ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function writePending(info) {
  const paths = overlayPaths();
  fs.mkdirSync(paths.dir, { recursive: true });
  const tmp = paths.pending + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(info, null, 2));
  fs.renameSync(tmp, paths.pending);
}
function cancelPending() {
  const paths = overlayPaths();
  const pending = readPending();
  if (pending) {
    try {
      fs.rmSync(pending.tmp, { force: true });
    } catch {
    }
  }
  try {
    fs.rmSync(paths.pending, { force: true });
  } catch {
  }
}
function copyAtomic(src, dst) {
  const tmp = `${dst}.tmp-${process.pid}`;
  fs.copyFileSync(src, tmp);
  try {
    fs.renameSync(tmp, dst);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
    }
    throw err;
  }
}
function syncRuntime(pluginRoot = defaultPluginRoot()) {
  const paths = overlayPaths();
  const sources = [
    { src: path.join(pluginRoot, "runtime", "overlay-loader.cjs"), dst: paths.loader, label: "overlay-loader.cjs" },
    { src: path.join(pluginRoot, "runtime", "overlay-monitor.cjs"), dst: paths.monitor, label: "overlay-monitor.cjs" },
    { src: path.join(pluginRoot, "dist", "cli.js"), dst: paths.cli, label: "dist/cli.js" }
  ];
  fs.mkdirSync(paths.dir, { recursive: true });
  const copied = [];
  for (const file of sources) {
    if (!fs.existsSync(file.src)) {
      throw new Error(`overlay runtime file missing: ${file.src} \u2014 the plugin package is incomplete (run \`npm run bundle\` before installing)`);
    }
    copyAtomic(file.src, file.dst);
    copied.push(file.label);
  }
  return { dir: paths.dir, loader: paths.loader, cli: paths.cli, monitor: paths.monitor, copied };
}
function sleep(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
    }
  }
}
function withLock(fn) {
  const paths = overlayPaths();
  fs.mkdirSync(paths.dir, { recursive: true });
  let fd = null;
  const deadline = Date.now() + 2500;
  for (; ; ) {
    try {
      fd = fs.openSync(paths.lock, "wx");
      break;
    } catch {
      try {
        const age = Date.now() - fs.statSync(paths.lock).mtimeMs;
        if (age > LOCK_STALE_MS) {
          fs.rmSync(paths.lock, { force: true });
          continue;
        }
      } catch {
      }
      if (Date.now() > deadline) {
        throw new Error(`another overlay install is already running (lock: ${paths.lock})`);
      }
      sleep(100);
    }
  }
  try {
    fs.writeFileSync(fd, String(process.pid));
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
    }
    try {
      fs.rmSync(paths.lock, { force: true });
    } catch {
    }
  }
}
function spawnMonitor() {
  const paths = overlayPaths();
  if (!fs.existsSync(paths.monitor))
    return false;
  try {
    const nodeExe = process.env.ZCODE_BEAUTIFY_NODE?.trim() || process.execPath;
    const child = spawn(nodeExe, [paths.monitor], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      cwd: paths.dir,
      env: { ...process.env }
    });
    child.on("error", () => {
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
function applyBuiltAsar(asar, tmp, mode, entryPath, source) {
  try {
    fs.renameSync(tmp, asar);
    return { applied: true };
  } catch (err) {
    const message = err.message;
    if (!isAppRunning())
      return { applied: false, error: message };
    const pending = {
      schema: 1,
      mode,
      asar,
      tmp,
      source,
      entryPath,
      createdAt: Date.now(),
      version: VERSION
    };
    writePending(pending);
    const monitor = spawnMonitor();
    return { applied: false, pending, error: monitor ? void 0 : "could not start the background swap monitor; after quitting the client run `overlay finalize`" };
  }
}
function installOverlay(options = {}) {
  if (target().id !== "zcode") {
    return {
      ok: false,
      asar: options.asarPath ?? "",
      alreadyInjected: false,
      applied: false,
      pending: false,
      injected: false,
      error: "the startup overlay is currently implemented for ZCode only"
    };
  }
  const paths = overlayPaths();
  if (options.dryRun) {
    let asar;
    try {
      asar = options.asarPath ? path.resolve(options.asarPath) : findAppAsar();
    } catch (err) {
      return { ok: false, asar: options.asarPath ?? "", alreadyInjected: false, applied: false, pending: false, injected: false, error: err.message };
    }
    const inspection = inspectAsar(asar, paths.loader);
    if (!inspection.exists || inspection.error) {
      return {
        ok: false,
        asar,
        alreadyInjected: false,
        applied: false,
        pending: false,
        injected: false,
        error: `cannot read ${asar}: ${inspection.error ?? "file missing"}`
      };
    }
    return {
      ok: true,
      asar,
      entryPath: inspection.entryPath,
      alreadyInjected: inspection.current,
      applied: false,
      pending: false,
      injected: inspection.injected
    };
  }
  fs.mkdirSync(paths.dir, { recursive: true });
  return withLock(() => {
    let asar;
    try {
      asar = options.asarPath ? path.resolve(options.asarPath) : findAppAsar();
    } catch (err) {
      return { ok: false, asar: options.asarPath ?? "", alreadyInjected: false, applied: false, pending: false, injected: false, error: err.message };
    }
    const inspection = inspectAsar(asar, paths.loader);
    if (!inspection.exists || inspection.error) {
      return {
        ok: false,
        asar,
        alreadyInjected: false,
        applied: false,
        pending: false,
        injected: false,
        error: `cannot read ${asar}: ${inspection.error ?? "file missing"}`
      };
    }
    const runtime = syncRuntime(options.pluginRoot);
    try {
      fs.rmSync(paths.optOut, { force: true });
    } catch {
    }
    if (inspection.current) {
      writeOverlayState({
        installed: true,
        asarPath: asar,
        pluginRoot: options.pluginRoot ?? readOverlayState()?.pluginRoot,
        loaderPath: paths.loader,
        lastResult: "already-injected"
      });
      return {
        ok: true,
        asar,
        entryPath: inspection.entryPath,
        runtimeDir: runtime.dir,
        alreadyInjected: true,
        applied: false,
        pending: false,
        injected: true
      };
    }
    cancelPending();
    const tmp = asar + TMP_SUFFIX;
    let stats;
    try {
      stats = buildPatchedAsar(asar, tmp, "install", paths.loader);
    } catch (err) {
      return {
        ok: false,
        asar,
        entryPath: inspection.entryPath,
        runtimeDir: runtime?.dir,
        alreadyInjected: false,
        applied: false,
        pending: false,
        injected: false,
        error: err.message
      };
    }
    const swap = applyBuiltAsar(asar, tmp, "install", stats.entryPath, stats.source);
    if (!swap.applied && !swap.pending) {
      return {
        ok: false,
        asar,
        entryPath: stats.entryPath,
        runtimeDir: runtime?.dir,
        alreadyInjected: false,
        applied: false,
        pending: false,
        injected: false,
        error: `cannot replace app.asar: ${swap.error ?? "unknown error"}`,
        stats
      };
    }
    writeOverlayState({
      installed: true,
      asarPath: asar,
      pluginRoot: options.pluginRoot ?? readOverlayState()?.pluginRoot,
      loaderPath: paths.loader,
      lastResult: swap.applied ? "applied" : "pending"
    });
    return {
      ok: true,
      asar,
      entryPath: stats.entryPath,
      runtimeDir: runtime.dir,
      alreadyInjected: false,
      applied: swap.applied,
      pending: Boolean(swap.pending),
      injected: swap.applied,
      stats,
      warning: swap.pending && swap.error ? swap.error : void 0
    };
  });
}
function removeOverlay(options = {}) {
  const paths = overlayPaths();
  if (options.dryRun) {
    let asar;
    try {
      asar = options.asarPath ? path.resolve(options.asarPath) : findAppAsar();
    } catch (err) {
      return { ok: false, asar: options.asarPath ?? "", injected: false, applied: false, pending: false, alreadyClean: true, optOut: fs.existsSync(paths.optOut), error: err.message };
    }
    const inspection = inspectAsar(asar, paths.loader);
    return {
      ok: true,
      asar,
      entryPath: inspection.entryPath,
      injected: inspection.injected,
      applied: false,
      pending: false,
      alreadyClean: !inspection.injected,
      optOut: fs.existsSync(paths.optOut),
      error: inspection.error
    };
  }
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.optOut, `zcode-beautify overlay uninstalled ${(/* @__PURE__ */ new Date()).toISOString()}
`);
  return withLock(() => {
    let asar;
    try {
      asar = options.asarPath ? path.resolve(options.asarPath) : findAppAsar();
    } catch (err) {
      return { ok: false, asar: options.asarPath ?? "", injected: false, applied: false, pending: false, alreadyClean: true, optOut: true, error: err.message };
    }
    cancelPending();
    const inspection = inspectAsar(asar, paths.loader);
    if (!inspection.exists || inspection.error) {
      writeOverlayState({ installed: false, asarPath: asar, removedAt: (/* @__PURE__ */ new Date()).toISOString(), lastResult: "asar-unreadable" });
      return {
        ok: true,
        asar,
        injected: false,
        applied: false,
        pending: false,
        alreadyClean: true,
        optOut: true,
        error: inspection.error
      };
    }
    if (!inspection.injected) {
      writeOverlayState({ installed: false, asarPath: asar, removedAt: (/* @__PURE__ */ new Date()).toISOString(), lastResult: "already-clean" });
      return { ok: true, asar, entryPath: inspection.entryPath, injected: false, applied: false, pending: false, alreadyClean: true, optOut: true };
    }
    const tmp = asar + TMP_SUFFIX;
    let stats;
    try {
      stats = buildPatchedAsar(asar, tmp, "remove", paths.loader);
    } catch (err) {
      return {
        ok: false,
        asar,
        entryPath: inspection.entryPath,
        injected: true,
        applied: false,
        pending: false,
        alreadyClean: false,
        optOut: true,
        error: err.message
      };
    }
    const swap = applyBuiltAsar(asar, tmp, "remove", stats.entryPath, stats.source);
    if (!swap.applied && !swap.pending) {
      writeOverlayState({ installed: true, asarPath: asar, lastResult: "remove-failed" });
      return {
        ok: false,
        asar,
        entryPath: stats.entryPath,
        injected: true,
        applied: false,
        pending: false,
        alreadyClean: false,
        optOut: true,
        error: `cannot replace app.asar: ${swap.error ?? "unknown error"}`
      };
    }
    writeOverlayState({
      installed: Boolean(swap.pending),
      asarPath: asar,
      removedAt: swap.applied ? (/* @__PURE__ */ new Date()).toISOString() : void 0,
      lastResult: swap.applied ? "removed" : "remove-pending"
    });
    return {
      ok: true,
      asar,
      entryPath: stats.entryPath,
      injected: !swap.applied,
      applied: swap.applied,
      pending: Boolean(swap.pending),
      alreadyClean: false,
      optOut: true,
      warning: swap.pending && swap.error ? swap.error : void 0
    };
  });
}
function finalizePending() {
  const pending = readPending();
  if (!pending)
    return { ok: true, applied: false };
  const paths = overlayPaths();
  return withLock(() => {
    const current = readPending();
    if (!current)
      return { ok: true, applied: false };
    if (!fs.existsSync(current.tmp)) {
      fs.rmSync(paths.pending, { force: true });
      return { ok: false, applied: false, error: "pending package is missing" };
    }
    if (isAppRunning())
      return { ok: true, applied: false, pending: current };
    try {
      const st = fs.statSync(current.asar);
      if (st.size !== current.source.size || Math.abs(st.mtimeMs - current.source.mtimeMs) > 1) {
        fs.rmSync(current.tmp, { force: true });
        fs.rmSync(paths.pending, { force: true });
        return { ok: false, applied: false, error: "app.asar changed after the package was staged; discarded the stale pending package" };
      }
      fs.renameSync(current.tmp, current.asar);
      fs.rmSync(paths.pending, { force: true });
      writeOverlayState({
        installed: current.mode === "install",
        asarPath: current.asar,
        lastResult: current.mode === "install" ? "applied" : "removed",
        removedAt: current.mode === "remove" ? (/* @__PURE__ */ new Date()).toISOString() : void 0
      });
      return { ok: true, applied: true };
    } catch (err) {
      return { ok: false, applied: false, pending: current, error: err.message };
    }
  });
}
function overlayStatus(options = {}) {
  const paths = overlayPaths();
  let asar = "";
  let inspection;
  let asarError;
  try {
    asar = options.asarPath ? path.resolve(options.asarPath) : findAppAsar();
    inspection = inspectAsar(asar, paths.loader);
    asarError = inspection.error;
  } catch (err) {
    asarError = err.message;
  }
  return {
    app: target().appName,
    version: VERSION,
    asar,
    asarExists: Boolean(inspection?.exists),
    entryPath: inspection?.entryPath,
    injected: Boolean(inspection?.injected),
    current: Boolean(inspection?.current),
    loaderUrls: inspection?.loaderUrls ?? [],
    optOut: fs.existsSync(paths.optOut),
    experimentalEnabled: experimentalEnabled(loadConfig()),
    runtimeDir: paths.dir,
    runtimeFiles: {
      loader: fs.existsSync(paths.loader),
      cli: fs.existsSync(paths.cli),
      monitor: fs.existsSync(paths.monitor)
    },
    state: readOverlayState(),
    pending: readPending(),
    error: asarError
  };
}
function autoHealOverlay() {
  if (target().id !== "zcode")
    return;
  try {
    const state = readOverlayState();
    if (!state?.installed)
      return;
    const paths = overlayPaths();
    if (fs.existsSync(paths.optOut))
      return;
    if (!experimentalEnabled(loadConfig()))
      return;
    const pending = readPending();
    if (pending)
      return;
    const asar = state.asarPath && fs.existsSync(state.asarPath) ? state.asarPath : findAppAsar();
    if (overlayIsCurrent(asar, paths.loader))
      return;
    const st = fs.statSync(asar);
    const key = `${VERSION} ${st.size} ${Math.round(st.mtimeMs)}`;
    try {
      const previous = fs.readFileSync(paths.autoHealStamp, "utf8").trim();
      const age = Date.now() - fs.statSync(paths.autoHealStamp).mtimeMs;
      if (previous === key && age < 10 * 6e4)
        return;
    } catch {
    }
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.autoHealStamp, key);
    const root = defaultPluginRoot();
    const cli = path.join(root, "dist", "cli.js");
    if (!fs.existsSync(cli))
      return;
    const child = spawn(process.execPath, [cli, "overlay", "install", "--auto", "--no-enable", "--quiet"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env }
    });
    child.on("error", () => {
    });
    child.unref();
  } catch {
  }
}
var PENDING_DEADLINE_MS = PENDING_MAX_AGE_MS;
export {
  OVERLAY_LINE_RE,
  PENDING_DEADLINE_MS,
  autoHealOverlay,
  buildPatchedAsar,
  defaultPluginRoot,
  finalizePending,
  findAppAsar,
  hasOverlayLine,
  inspectAsar,
  installOverlay,
  isAppRunning,
  overlayDir,
  overlayInjectionLine,
  overlayPaths,
  overlayStatus,
  readAsarFile,
  readAsarLayout,
  readOverlayState,
  readPending,
  removeOverlay,
  stripOverlayLine,
  syncRuntime
};
