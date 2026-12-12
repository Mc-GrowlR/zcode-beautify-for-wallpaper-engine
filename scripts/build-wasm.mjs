// Builds the Rust particle kernel for wasm32-unknown-unknown twice: scalar and
// simd128. Outputs dist/wasm/particles-{scalar,simd}.wasm plus a manifest with
// sizes and SHA-256 so a packaged install can be verified without Rust.
//
// Run via `npm run build:wasm`. Requires: rustup target add wasm32-unknown-unknown
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const manifest = path.join(root, "wasm", "particles", "Cargo.toml");
const outDir = path.join(root, "dist", "wasm");
const crateWasm = path.join("wasm32-unknown-unknown", "release", "zcode_particle_kernel.wasm");

function build(name, targetDir, features, rustflags) {
  const args = [
    "build",
    "--manifest-path", manifest,
    "--target", "wasm32-unknown-unknown",
    "--release",
    "--target-dir", path.join(root, "wasm", "particles", targetDir),
  ];
  if (features) args.push("--features", features);
  execFileSync("cargo", args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, RUSTFLAGS: rustflags },
  });
  const src = path.join(root, "wasm", "particles", targetDir, crateWasm);
  const dest = path.join(outDir, `particles-${name}.wasm`);
  fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(src, dest);
  return dest;
}

try {
  execFileSync("rustc", ["--version"], { stdio: "ignore" });
  execFileSync("cargo", ["--version"], { stdio: "ignore" });
} catch {
  console.error("Rust toolchain not found. Install rustup + `rustup target add wasm32-unknown-unknown`.");
  process.exit(1);
}

const scalar = build("scalar", "target-scalar", "", "-C target-feature=-simd128");
const simd = build("simd", "target-simd", "simd", "-C target-feature=+simd128");

const manifestOut = {
  version: 1,
  source: "wasm/particles (Rust, crate-type cdylib)",
  exports: ["zb_capacity", "zb_init", "zb_resize", "zb_step", "zb_output_ptr", "zb_output_len", "zb_dispose"],
  files: [scalar, simd].map((file) => {
    const bytes = fs.readFileSync(file);
    return {
      file: path.basename(file),
      bytes: bytes.length,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      imports: WebAssembly.Module.imports(new WebAssembly.Module(bytes)).map((i) => `${i.module}.${i.name}`),
    };
  }),
  // SIMD is optional at runtime: the worker instantiates this build first and
  // falls back to the scalar module on any validation/instantiation failure.
  simdFeature: true,
};
fs.writeFileSync(path.join(outDir, "particles-manifest.json"), JSON.stringify(manifestOut, null, 2));
for (const f of manifestOut.files) console.log(`dist/wasm/${f.file}: ${f.bytes} bytes sha256=${f.sha256.slice(0, 16)}… imports=${f.imports.length}`);
console.log(`manifest: dist/wasm/particles-manifest.json`);
