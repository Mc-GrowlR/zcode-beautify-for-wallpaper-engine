import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);

// dist/core/wallpaperType.js
import fs from "node:fs";
import path from "node:path";
var IMAGE_EXTENSIONS = /* @__PURE__ */ new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp"]);
var VIDEO_EXTENSIONS = /* @__PURE__ */ new Set([".mp4", ".webm", ".mov", ".m4v"]);
var SCENE_ENTRY_EXTENSIONS = /* @__PURE__ */ new Set([".pkg", ".json"]);
function hasVideoExtension(name) {
  return VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase());
}
function detectWallpaperType(input) {
  const ext = path.extname(input).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext))
    return "image";
  if (VIDEO_EXTENSIONS.has(ext))
    return "video";
  if (ext === ".pkg")
    return "scene";
  let stat;
  try {
    stat = fs.statSync(input);
  } catch {
    return "unknown";
  }
  if (!stat.isDirectory())
    return "unknown";
  return detectDirectoryType(input);
}
function detectDirectoryType(dir) {
  const project = readProjectJson(path.join(dir, "project.json"));
  const declared = typeof project?.type === "string" ? project.type.toLowerCase() : "";
  if (declared === "scene" || declared === "video" || declared === "web") {
    return declared;
  }
  const entryExt = path.extname(typeof project?.file === "string" ? project.file : "").toLowerCase();
  if (SCENE_ENTRY_EXTENSIONS.has(entryExt))
    return "scene";
  if (VIDEO_EXTENSIONS.has(entryExt))
    return "video";
  if (entryExt === ".html" || entryExt === ".htm")
    return "web";
  return detectFromDirectoryContents(dir);
}
function readProjectJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}
function detectFromDirectoryContents(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return "unknown";
  }
  let nested = [];
  if (entries.some((e) => e.toLowerCase() === "files")) {
    try {
      nested = fs.readdirSync(path.join(dir, "files")).map((e) => path.join("files", e));
    } catch {
    }
  }
  for (const name of [...entries, ...nested]) {
    const lower = name.toLowerCase();
    const ext = path.extname(lower);
    if (lower === "scene.pkg" || lower === "scene.json")
      return "scene";
    if (ext === ".html" || ext === ".htm")
      return "web";
    if (VIDEO_EXTENSIONS.has(ext))
      return "video";
  }
  return "unknown";
}

export {
  hasVideoExtension,
  detectWallpaperType
};
