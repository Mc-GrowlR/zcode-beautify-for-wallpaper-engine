// Bundles the compiled CLI and MCP server so the repo can be installed
// without npm install. Run via `npm run bundle`.
//
// The CLI stays a single file: serve and one-shot commands execute most of the
// core graph anyway. The MCP entry is split: the plugin host starts one MCP
// process per chat session, and an idle session never needs the wallpaper
// pipeline (jimp / Monet / CDP). Splitting keeps those modules in lazy chunks
// so idle sessions do not each carry the full bundle.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  legalComments: "inline",
  allowOverwrite: true,
  // CJS deps (jimp's gifwrap) call require("fs") at runtime; the ESM output
  // needs a real require bound to this module's URL.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
};

// Clear stale lazy chunks BEFORE bundling. The post-build clean deliberately
// preserves this directory (it holds the freshly emitted chunks), so without
// this pass every historical hash stays on disk and the release zip carries
// one full copy of each — v6.5.1 inflated from 1.9 MB to 4.4 MB on five
// duplicate jimp chunks. tsc never writes here, so wiping it is safe.
fs.rmSync(path.resolve("dist/mcp/chunks"), { recursive: true, force: true });

await build({
  ...common,
  entryPoints: ["dist/cli.js"],
  outfile: "dist/cli.js",
});

await build({
  ...common,
  entryPoints: ["dist/mcp/server.js"],
  outdir: "dist/mcp",
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
});

// Remove the tsc intermediates the bundles were built from, so dist/ holds
// exactly the shippable files (they regenerate on the next build).
const keepFiles = new Set([
  path.resolve("dist/cli.js"),
  path.resolve("dist/mcp/server.js"),
]);
const keepDir = path.resolve("dist/mcp/chunks");
const keepWasmDir = path.resolve("dist/wasm");
function clean(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.resolve(dir, entry.name);
    if (keepFiles.has(full) || full === keepDir || full === keepWasmDir) continue;
    if (entry.isDirectory()) clean(full);
    else fs.rmSync(full);
  }
  if (fs.readdirSync(dir).length === 0 && dir !== path.resolve("dist")) fs.rmdirSync(dir);
}
clean("dist");

console.log("bundle written to dist/cli.js and dist/mcp/server.js (+ lazy chunks)");
