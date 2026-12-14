import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = { cwd: root, stdio: 'inherit', windowsHide: true };
const artifacts = ['dist/cli.js', 'dist/mcp/server.js', '.mcp.json'];
if (artifacts.some(file => !fs.existsSync(path.join(root, 'release/codex', file)))) {
  const build = process.env.npm_execpath
    ? [process.env.npm_execpath, 'run', 'build:codex']
    : ['scripts/host.mjs', 'build', 'codex'];
  execFileSync(process.execPath, build, options);
}

const tests = ['t48-codex-target.ts', 't49-codex-theme.ts', 't50-codex-service.ts', 't51-codex-render.ts', 't53-mcp.mjs', 't54-installation.ts'];
if (process.argv.includes('--chromium')) tests.push('t52-chromium.ts');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'beautify-codex-tests-'));
try {
  for (const test of tests) {
    const env = { ...process.env, BEAUTIFY_TARGET: 'codex' };
    for (const host of ['CODEX', 'ZCODE', 'WORKBUDDY']) {
      env[host + '_BEAUTIFY_DATA_DIR'] = path.join(temp, test, host);
    }
    execFileSync(process.execPath, ['--import', 'tsx', 'test/codex/' + test], { ...options, env });
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
