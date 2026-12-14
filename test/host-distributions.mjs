import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const release = path.join(root, 'release');
const hosts = {
  zcode: ['zcode-beautify', '.zcode-plugin', 'CLAUDE_PLUGIN_ROOT'],
  workbuddy: ['zcode-beautify-workbuddy', '.codebuddy-plugin', 'CODEBUDDY_PLUGIN_ROOT'],
  codex: ['codex-beautify', '.codex-plugin', 'CODEX_PLUGIN_ROOT'],
};
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const { version, engines } = json(path.join(root, 'package.json'));

function files(directory) {
  return fs.readdirSync(directory, { recursive: true })
    .filter(relative => fs.statSync(path.join(directory, relative)).isFile())
    .map(relative => relative.split(path.sep).join('/')).sort();
}

function install(host, destination, rejection) {
  const args = ['scripts/host.mjs', 'install', host, '--dest', destination];
  if (host === 'codex') args.push('--files-only');
  const result = spawnSync(process.execPath, args,
    { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (rejection) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, rejection);
  } else assert.equal(result.status, 0, result.stderr);
}

async function checkShortcut(plugin, temporary) {
  const { registerShortcut, verifyInstallation } = await import(pathToFileURL(path.join(plugin, 'register-shortcut.mjs')).href);
  const mockRoot = path.join(temporary, '插件 & 测试 ! (临时)');
  for (const [doctor, answer, start, expected] of [
    [0, 'y', null, 0], [1, 'y', null, 1], [2, null, null, 0], [2, '', null, 0],
    [2, 'n', null, 0], [2, 'y', 0, 0], [2, 'Y', 1, 1],
  ]) {
    const commands = [];
    const messages = [];
    let prompts = 0;
    const code = await verifyInstallation(mockRoot, {
      interactive: answer !== null,
      ask() { prompts++; return answer; },
      log(message) { messages.push(message); },
      run(node, args, options) {
        assert.equal(node, process.execPath);
        assert.deepEqual(args, [path.resolve(mockRoot, 'dist', 'cli.js'), args[1], '--target', 'codex']);
        assert.equal(options.shell, false);
        assert.equal(options.stdio, 'inherit');
        commands.push(args[1]);
        return { status: args[1] === 'doctor' ? doctor : start };
      },
    });
    assert.equal(code, expected);
    assert.equal(prompts, Number(doctor === 2 && answer !== null));
    assert.deepEqual(commands, start === null ? ['doctor'] : ['doctor', 'start']);
    if (doctor === 2 && start === null) assert.match(messages.join(' '), /尚未完成运行验证/);
  }
  const desktop = path.resolve(temporary, '模拟 桌面 & 测试');
  fs.mkdirSync(desktop);
  if (process.platform !== 'win32') {
    assert.throws(() => registerShortcut(plugin, desktop), /Windows/);
    assert.deepEqual(fs.readdirSync(desktop), []);
    return;
  }
  const missing = path.join(temporary, '缺少 启动器');
  fs.mkdirSync(missing);
  assert.throws(() => registerShortcut(missing, desktop), /Missing launcher/);
  assert.deepEqual(fs.readdirSync(desktop), []);
  const filename = 'Codex 美化版.lnk';
  const shortcut = path.join(desktop, filename);
  assert.equal(registerShortcut(plugin, desktop), shortcut);
  const bytes = fs.readFileSync(shortcut);
  assert.ok(bytes.length > 0);
  fs.utimesSync(shortcut, 1000000000, 1000000000);
  const modified = fs.statSync(shortcut).mtimeMs;
  assert.equal(registerShortcut(plugin, desktop), shortcut);
  assert.equal(fs.statSync(shortcut).mtimeMs, modified);
  assert.deepEqual(fs.readFileSync(shortcut), bytes);
  const launcher = 'Start-Codex-Beautify.cmd';
  fs.copyFileSync(path.join(plugin, launcher), path.join(missing, launcher));
  assert.throws(() => registerShortcut(missing, desktop));
  assert.deepEqual(fs.readFileSync(shortcut), bytes);
  assert.equal(fs.statSync(shortcut).mtimeMs, modified);
  assert.deepEqual(fs.readdirSync(desktop), [filename]);
}

async function check(host, temporary) {
  const [name, folder, variable] = hosts[host];
  const directory = path.join(release, host);
  const resolve = relative => path.join(directory, relative);
  const archive = path.join(release, host + '-beautify-' + version + '.zip');
  assert.ok(fs.existsSync(archive), 'Run npm run package:all first. Missing ' + archive);
  const metadata = json(resolve('package.json'));
  const manifest = json(resolve(folder + '/plugin.json'));
  for (const descriptor of [metadata, manifest]) {
    assert.equal(descriptor.name, name);
    assert.equal(descriptor.version, version);
  }
  assert.equal(metadata.type, 'module');
  assert.deepEqual(metadata.engines, host === 'codex' ? { node: '>=22.12.0' } : engines);
  if (host === 'zcode') fs.accessSync(resolve('docs/monorepo.md'));
  assert.equal(metadata.bin[name], 'dist/cli.js');
  assert.ok(!metadata.dependencies);
  for (const [, other] of Object.values(hosts)) assert.equal(fs.existsSync(resolve(other)), other === folder);
  const servers = host === 'codex' ? json(resolve(manifest.mcpServers)).mcpServers : manifest.mcpServers;
  const server = servers[host === 'codex' ? name : 'zcode-beautify'];
  assert.equal(server.command, 'node');
  assert.equal(server.args.at(-1), '$' + '{' + variable + '}/dist/mcp/server.js');
  if (host !== 'zcode') assert.equal(server.env.BEAUTIFY_TARGET, host);
  if (host !== 'codex') {
    const market = json(resolve(host === 'zcode' ? 'marketplace.json' : folder + '/marketplace.json'));
    assert.equal(market.metadata?.version ?? market.version, version);
    assert.equal(market.plugins[0].name, name);
    assert.equal(market.plugins[0].version, version);
    assert.equal(market.plugins[0].source, './');
    fs.accessSync(resolve('commands/beautify.md'));
  } else {
    fs.accessSync(resolve('Start-Codex-Beautify.cmd'));
    fs.accessSync(resolve('skills/bubble/SKILL.md'));
  }
  for (const file of ['LICENSE', 'icon.png', 'README.md', 'CHANGES.md', 'skills/beautify/SKILL.md']) fs.accessSync(resolve(file));
  for (const entry of ['dist/cli.js', 'dist/mcp/server.js']) {
    const result = spawnSync(process.execPath, ['--check', resolve(entry)], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
  }
  const source = fs.readFileSync(resolve('dist/mcp/server.js'), 'utf8');
  const home = fs.mkdtempSync(path.join(temporary, host + '-home-'));
  const env = {
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    ZCODE_BEAUTIFY_DATA_DIR: home, CODEX_BEAUTIFY_DATA_DIR: home, WORKBUDDY_BEAUTIFY_DATA_DIR: home,
  };
  for (const other of Object.keys(hosts).filter(candidate => candidate !== host)) {
    const result = spawnSync(process.execPath, [resolve('dist/cli.js'), 'status', '--target', other],
      { cwd: home, env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes('Invalid --target "' + other + '" (expected ' + host + ')'), result.stderr);
  }
  const client = new Client({ name: 'host-check', version });
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve('dist/mcp/server.js')], cwd: home, env });
  try {
    await client.connect(transport, { timeout: 10000 });
    assert.equal(client.getServerVersion()?.name, host === 'codex' ? name : 'zcode-beautify');
  } finally {
    await client.close();
  }
  const imports = [...source.matchAll(/import\(["']\.\/(chunks\/[^"']+\.js)["']\)/g)];
  assert.ok(imports.length, 'Missing lazy imports for ' + host);
  for (const [, chunk] of imports) fs.accessSync(resolve('dist/mcp/' + chunk));
  for (const file of ['particles-manifest.json', 'particles-scalar.wasm', 'particles-simd.wasm']) {
    const bytes = fs.readFileSync(resolve('dist/wasm/' + file));
    assert.ok(bytes.equals(fs.readFileSync(path.join(root, 'dist/wasm', file))));
    if (file.endsWith('.wasm')) assert.ok(WebAssembly.validate(bytes));
  }
  const expected = files(directory);
  for (const entry of ['Install-Codex-Beautify.cmd', 'register-shortcut.mjs']) {
    assert.equal(expected.includes(entry), host === 'codex', host + ': ' + entry);
  }
  const zip = new AdmZip(archive);
  const entries = zip.getEntries().filter(entry => !entry.isDirectory);
  assert.deepEqual(entries.map(entry => entry.entryName).sort(), expected.map(file => name + '/' + file));
  const parent = path.join(temporary, host === 'codex' ? 'Codex 插件 & 测试' : host + ' plugins');
  const plugin = path.join(parent, name);
  install(host, parent);
  assert.deepEqual(fs.readdirSync(parent), [name]);
  assert.deepEqual(files(plugin), expected);
  for (const file of expected) {
    const bytes = fs.readFileSync(resolve(file));
    assert.ok(zip.readFile(name + '/' + file).equals(bytes), file);
    assert.ok(fs.readFileSync(path.join(plugin, file)).equals(bytes), file);
  }
  if (host === 'codex') await checkShortcut(plugin, temporary);
  const marker = path.join(plugin, 'preserve.txt');
  fs.writeFileSync(marker, 'keep');
  install(host, parent, /Refusing to overwrite/);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'keep');
  console.log(host + ' distribution verified');
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'beautify-hosts-'));
try {
  for (const host of Object.keys(hosts)) await check(host, temporary);
  install('all', temporary, /Usage/);
  install('unknown', temporary, /Usage/);
  install('codex', path.join(root, 'src'), /Unsafe --dest/);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
