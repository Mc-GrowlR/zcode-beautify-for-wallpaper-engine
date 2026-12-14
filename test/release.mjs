import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { check, finish } from '../scripts/release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = check(root);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'beautify-release-'));
const resolve = file => path.join(temp, file);
const output = file => resolve('release/' + file);
try {
  const inputs = ['package.json', 'package-lock.json', 'src/version.ts', '.zcode-plugin/plugin.json',
    '.codebuddy-plugin/plugin.json', 'apps/codex/.codex-plugin/plugin.json', 'marketplace.json', '.codebuddy-plugin/marketplace.json'];
  for (const file of inputs) fs.cpSync(path.join(root, file), resolve(file));
  assert.equal(check(temp, 'v' + version), version);
  for (const tag of ['', version, 'v' + version + '-rc', 'v' + version + '0']) assert.throws(() => check(temp, tag), /Expected tag/);
  for (const file of inputs) {
    const content = fs.readFileSync(resolve(file), 'utf8');
    const fields = {
      'package-lock.json': [['version'], ['packages', '', 'version']],
      'marketplace.json': [['version'], ['plugins', 0, 'version']],
      '.codebuddy-plugin/marketplace.json': [['metadata', 'version'], ['plugins', 0, 'version']],
    };
    for (const keys of fields[file] ?? [['version']]) {
      if (file.endsWith('.json')) {
        const document = JSON.parse(content);
        const owner = keys.slice(0, -1).reduce((object, key) => object[key], document);
        owner[keys.at(-1)] = 'invalid';
        fs.writeFileSync(resolve(file), JSON.stringify(document));
      } else {
        fs.writeFileSync(resolve(file), 'export const VERSION = "invalid";');
      }
      assert.throws(() => check(temp), error => error.message.includes(file));
    }
    fs.writeFileSync(resolve(file), content);
  }
  fs.mkdirSync(resolve('release'));
  fs.cpSync(path.join(root, 'skill-pack'), resolve('skill-pack'), { recursive: true });
  fs.writeFileSync(output('old.zip'), 'ignore');
  const hosts = ['zcode', 'codex', 'workbuddy'].map(host => host + '-beautify-' + version + '.zip');
  for (const file of hosts) {
    await assert.rejects(finish(temp, version), error => error.code === 'ENOENT' && error.path === output(file));
    fs.writeFileSync(output(file), file);
  }
  await finish(temp, version);
  const skill = 'skill-pack-v' + version + '.zip';
  const zip = new AdmZip(output(skill));
  assert.ok(zip.readFile('skill-pack/SKILL.md').equals(fs.readFileSync(resolve('skill-pack/SKILL.md'))));
  const notes = fs.readFileSync(output('README.md'), 'utf8');
  for (const phrase of ['Node.js 24 LTS', '22.12.0', 'WebSocket', 'OpenAI.Codex', 'ChatGPT.exe',
    'zcode-beautify/', 'codex-beautify/', 'zcode-beautify-workbuddy/', 'Get-FileHash', 'SHA256SUMS.txt',
    'Install-Codex-Beautify.cmd', 'Codex 美化版', '9444', '9445',
    'node dist/cli.js doctor', '同名冲突不会覆盖', '非交互安装也不会自动启动', '输入 `y`', '等待面板确认',
    '`0` 表示本包已确认面板', '`2` 表示待启动或面板未确认', '`1` 表示冲突或出错',
    '旧版服务不支持确认', '另一安装目录', '端口不符', '请勿终止不明进程',
    'node dist/cli.js start', 'Start-Codex-Beautify.cmd', 'node dist/cli.js disable', '用户启动项', '可信设备']) {
    assert.ok(notes.includes(phrase), phrase);
  }
  assert.doesNotMatch(notes, /node dist\/cli\.js (status|launch)/);
  const expected = [...hosts, skill].map(file => {
    assert.ok(notes.includes(file));
    return createHash('sha256').update(fs.readFileSync(output(file))).digest('hex') + ' *' + file;
  });
  assert.deepEqual(fs.readFileSync(output('SHA256SUMS.txt'), 'utf8').trimEnd().split('\n'), expected);
  console.log('Release checks passed');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
