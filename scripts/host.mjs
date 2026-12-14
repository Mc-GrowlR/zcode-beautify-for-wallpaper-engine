import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import AdmZip from 'adm-zip';

const root = fileURLToPath(new URL('../', import.meta.url));
const release = path.join(root, 'release');
const hosts = {
  zcode: {
    manifest: '.zcode-plugin/plugin.json',
    shared: ['marketplace.json', 'commands', 'skills', 'runtime', 'INSTALL-FOR-AI.md',
      'README.md', 'README.zh-CN.md', 'CHANGES.md', 'scripts/record-install.mjs', 'docs/monorepo.md'],
  },
  codex: {
    manifest: '.codex-plugin/plugin.json',
    local: ['.mcp.json', 'Install-Codex-Beautify.cmd', 'register-shortcut.mjs', 'Start-Codex-Beautify.cmd',
      'skills', 'README.md', 'CHANGES.md'],
  },
  workbuddy: {
    manifest: '.codebuddy-plugin/plugin.json',
    shared: ['.codebuddy-plugin/marketplace.json', 'CHANGES.md'],
    local: ['commands/beautify.md', 'skills/beautify/SKILL.md', 'README.md'],
  },
};

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function installParent(destination) {
  const parent = path.resolve(process.env.INIT_CWD || process.cwd(), destination);
  let existing = parent;
  while (!fs.lstatSync(existing, { throwIfNoEntry: false })) {
    if (existing === path.dirname(existing)) throw new Error('Invalid --dest: ' + destination);
    existing = path.dirname(existing);
  }
  const actual = path.resolve(fs.realpathSync(existing), path.relative(existing, parent));
  for (const candidate of [parent, actual]) {
    if (candidate === path.parse(candidate).root ||
        (inside(root, candidate) && !inside(path.join(root, 'scratch'), candidate))) {
      throw new Error('Unsafe --dest. Choose a plugin parent outside the repository or under scratch/.');
    }
  }
  return actual;
}

async function bundle(host, output) {
  const common = {
    absWorkingDir: root, bundle: true, platform: 'node', format: 'esm', target: 'node20',
    legalComments: 'inline', define: { __BEAUTIFY_HOST__: JSON.stringify(host) },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  };
  await build({ ...common, entryPoints: ['src/cli.ts'], outfile: path.join(output, 'dist/cli.js') });
  await build({
    ...common, entryPoints: ['src/mcp/server.ts'], outdir: path.join(output, 'dist/mcp'),
    splitting: true, chunkNames: 'chunks/[name]-[hash]',
  });
}

function copyAssets(host, output) {
  const { manifest, shared = [], local = [] } = hosts[host];
  const workspace = path.join(root, 'apps', host);
  function copy(base, relative) {
    fs.cpSync(path.join(base, relative), path.join(output, relative), {
      recursive: true,
      filter(source) {
        if (fs.lstatSync(source).isSymbolicLink()) throw new Error('Unexpected link: ' + source);
        return true;
      },
    });
  }
  copy(host === 'codex' ? workspace : root, manifest);
  for (const relative of ['LICENSE', 'icon.png', 'dist/wasm', ...shared]) copy(root, relative);
  for (const relative of local) copy(workspace, relative);
  for (const file of ['particles-scalar.wasm', 'particles-simd.wasm', 'particles-manifest.json']) {
    fs.accessSync(path.join(output, 'dist/wasm', file));
  }
  const { name, version } = readJson(path.join(output, manifest));
  if (!/^[a-z0-9][a-z0-9-]+$/.test(name ?? '') || !/^\d+\.\d+\.\d+[-+.\w]*$/.test(version ?? '')) {
    throw new Error('Invalid name or version in ' + manifest);
  }
  const { type, license, engines: defaults } = readJson(path.join(root, 'package.json'));
  const { engines = defaults } = readJson(path.join(workspace, 'package.json'));
  const metadata = { name, version, type, license, engines, bin: { [name]: 'dist/cli.js' } };
  fs.writeFileSync(path.join(output, 'package.json'), JSON.stringify(metadata, null, 2) + '\n');
  return metadata;
}

function publish(output, target, installing, backup) {
  const previous = fs.lstatSync(target, { throwIfNoEntry: false });
  if (previous) {
    if (installing || !previous.isDirectory()) throw new Error('Refusing to overwrite existing path: ' + target);
    fs.renameSync(target, backup);
  }
  try {
    fs.renameSync(output, target);
  } catch (error) {
    if (previous) fs.renameSync(backup, target);
    throw error;
  }
  if (previous) fs.rmSync(backup, { recursive: true });
  console.log(target);
}

async function distribute(action, host, parent) {
  fs.mkdirSync(parent, { recursive: true });
  if (fs.lstatSync(parent).isSymbolicLink()) throw new Error('Unsafe output directory: ' + parent);
  const stage = fs.mkdtempSync(path.join(parent, '.' + host + '-'));
  const output = path.join(stage, 'plugin');
  const backup = path.join(stage, 'previous');
  try {
    const { name, version } = copyAssets(host, output);
    const installing = action === 'install';
    const target = path.join(parent, installing ? name : host);
    await bundle(host, output);
    if (action === 'package') {
      const zip = new AdmZip();
      zip.addLocalFolder(output, name);
      fs.writeFileSync(path.join(stage, 'plugin.zip'), zip.toBuffer());
    }
    publish(output, target, installing, backup);
    if (action === 'package') {
      const archive = path.join(parent, host + '-beautify-' + version + '.zip');
      fs.renameSync(path.join(stage, 'plugin.zip'), archive);
      console.log(archive);
    }
    return target;
  } finally {
    if (!fs.existsSync(backup)) fs.rmSync(stage, { recursive: true, force: true });
  }
}

const [action, selected, ...args] = process.argv.slice(2);
const filesOnly = selected === 'codex' && args.length === 3 && args[2] === '--files-only';
if (action === 'install' && Object.hasOwn(hosts, selected) && (args.length === 2 || filesOnly) &&
    args[0] === '--dest' && args[1].trim() && !args[1].startsWith('--')) {
  const directory = await distribute(action, selected, installParent(args[1]));
  if (selected === 'codex' && process.platform === 'win32' && !filesOnly) {
    const { installShortcut } = await import('../apps/codex/register-shortcut.mjs');
    await installShortcut(directory);
  }
} else if (['build', 'package'].includes(action) && !args.length &&
           (selected === 'all' || Object.hasOwn(hosts, selected))) {
  for (const host of selected === 'all' ? Object.keys(hosts) : [selected]) {
    await distribute(action, host, release);
  }
} else {
  throw new Error('Usage: node scripts/host.mjs build|package <zcode|codex|workbuddy|all> or install <host> --dest <parent> [--files-only (codex only)]');
}
