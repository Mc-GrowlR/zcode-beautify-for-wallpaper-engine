import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Jimp } from "jimp";
import { buildPayload, DEFAULT_CONFIG, type BeautifyConfig } from "../src/core/inject.js";
import { loadWallpaper } from "../src/core/monet.js";
import { getAssets } from "../src/core/server.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "zb-t49-"));
const library = path.join(root, "library");
const cache = path.join(library, "assets");
const scene = path.join(library, "scenes", "01234567");
const poster = path.join(scene, "poster.jpg");
const loop = path.join(scene, "loop.mp4");
const image = path.join(library, "image.png");
const external = path.join(root, "image.png");
const thumb = path.join(library, "thumbs", "image.png.jpg");
const originalHome = process.env.ZCODE_BEAUTIFY_DATA_DIR;
process.env.ZCODE_BEAUTIFY_DATA_DIR = library;
const originalRead = Jimp.read;
const originalBuffer = Jimp.prototype.getBuffer;
let reads = 0;
let encodes = 0;

function cacheFile(source: string): string {
  const key = crypto.createHash("sha1").update(path.resolve(source).toLowerCase()).digest("hex");
  return path.join(cache, key + ".json");
}

async function readWrittenCache(source: string, expectInline = false) {
  const file = cacheFile(source);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (fs.existsSync(file)) {
      const record = JSON.parse(fs.readFileSync(file, "utf8"));
      if (record.mtimeMs === fs.statSync(source).mtimeMs && Boolean(record.assets.dataUri) === expectInline) return record;
    }
    await delay(10);
  }
  throw new Error(`Asset cache was not written: ${path.basename(source)}`);
}

try {
  for (const directory of [scene, cache, path.dirname(thumb)]) fs.mkdirSync(directory, { recursive: true });
  const red = new Jimp({ width: 16, height: 12, color: 0xcc2233ff });
  const blue = new Jimp({ width: 16, height: 12, color: 0x2233ccff });
  await red.write(image as `${string}.png`);
  await red.write(thumb as `${string}.jpg`);
  await red.write(poster as `${string}.jpg`);
  fs.copyFileSync(image, external);
  fs.writeFileSync(loop, "loop");
  const blueJpeg = await blue.getBuffer("image/jpeg");
  const full = await loadWallpaper(poster);
  assert.match(full.dataUri!, /^data:image\/jpeg;base64,/);

  Jimp.read = async function (...args: Parameters<typeof originalRead>) {
    reads++;
    return originalRead.apply(Jimp, args);
  };
  Jimp.prototype.getBuffer = function (...args: Parameters<typeof originalBuffer>) {
    encodes++;
    return originalBuffer.apply(this, args);
  };

  const video: BeautifyConfig = {
    ...DEFAULT_CONFIG, wallpaperPath: loop, mediaType: "video", sceneHash: "01234567",
    sceneVideoUrl: "http://127.0.0.1:9333/media/scene/01234567.mp4", fit: "smart",
  };
  const [plain, pinned, duplicate] = await Promise.all([
    getAssets(video), getAssets({ ...video, themeColor: "#123456" }), getAssets(video),
  ]);
  assert.ok(plain && pinned);
  assert.equal(reads, 1);
  assert.equal(encodes, 0);
  assert.equal(plain, duplicate);
  assert.equal(plain.dataUri, undefined);
  assert.deepEqual(plain.focus, full.focus);
  assert.equal(plain.sourceArgb, full.sourceArgb);
  assert.equal(pinned.theme.source, 0xff123456);
  assert.equal(plain.theme.source, full.sourceArgb);
  assert.deepEqual(buildPayload(video, plain), buildPayload(video, full));
  const saved = await readWrittenCache(poster);
  assert.equal(saved.assets.dataUri, undefined);
  assert.equal(saved.sourcePath, poster);
  fs.utimesSync(loop, 1, 1);
  assert.equal(await getAssets(video), plain);
  assert.equal(reads, 1);
  fs.writeFileSync(poster, blueJpeg);
  fs.utimesSync(poster, 2, 2);
  const changed = await getAssets(video);
  assert.ok(changed);
  assert.notEqual(changed.sourceArgb, plain.sourceArgb);
  assert.equal(reads, 2);
  assert.equal((await readWrittenCache(poster)).assets.sourceArgb, changed.sourceArgb);
  fs.unlinkSync(poster);
  assert.equal(await getAssets(video), undefined);

  const local = { ...DEFAULT_CONFIG, wallpaperPath: image };
  const metadata = await getAssets(local);
  assert.ok(metadata);
  assert.equal(encodes, 0);
  assert.equal(metadata.dataUri, undefined);
  assert.match(buildPayload(local, metadata, "token").wallpaperDataUri!, /\/media\/lib\/image\.png\?t=token$/);
  assert.equal((await readWrittenCache(image)).assets.dataUri, undefined);

  const outside = { ...DEFAULT_CONFIG, wallpaperPath: external };
  const hidden = await getAssets({ ...outside, wallpaperVisible: false });
  assert.ok(hidden);
  assert.equal(encodes, 0);
  await readWrittenCache(external);
  const inline = await getAssets(outside);
  assert.ok(inline?.dataUri);
  assert.equal(encodes, 1);
  assert.equal(inline.theme, hidden.theme);
  assert.equal(inline.focus, hidden.focus);
  assert.equal((await readWrittenCache(external, true)).assets.dataUri, inline.dataUri);
  assert.equal(buildPayload(outside, inline).wallpaperDataUri, inline.dataUri);

  const legacy = path.join(root, "legacy.png");
  fs.copyFileSync(image, legacy);
  const { size, mtimeMs } = fs.statSync(legacy);
  fs.writeFileSync(cacheFile(legacy), JSON.stringify({
    schema: 3, sourcePath: legacy, mtimeMs, size,
    assets: { sourceArgb: full.sourceArgb, focus: full.focus, dataUri: full.dataUri },
  }));
  const beforeLegacy = reads;
  assert.equal((await getAssets({ ...outside, wallpaperPath: legacy }))?.dataUri, full.dataUri);
  assert.equal(reads, beforeLegacy);
  assert.equal(encodes, 1);
  console.log("t49: streamed assets, poster invalidation, shared decoding, pins, inline fallback and legacy cache passed");
} finally {
  Jimp.read = originalRead;
  Jimp.prototype.getBuffer = originalBuffer;
  if (originalHome === undefined) delete process.env.ZCODE_BEAUTIFY_DATA_DIR;
  else process.env.ZCODE_BEAUTIFY_DATA_DIR = originalHome;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
