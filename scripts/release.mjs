import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifests = ['.zcode-plugin/plugin.json', 'apps/codex/.codex-plugin/plugin.json', '.codebuddy-plugin/plugin.json'];

export function check(directory, tag) {
  const read = file => fs.readFileSync(path.join(directory, file), 'utf8');
  const json = file => JSON.parse(read(file));
  const { version } = json('package.json');
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid package.json version');
  if (tag !== undefined && tag !== 'v' + version) throw new Error('Expected tag v' + version);
  const verify = (field, actual) => {
    if (actual !== version) throw new Error(field + ' expected ' + version + ', got ' + actual);
  };
  const lock = json('package-lock.json');
  verify('package-lock.json', lock.version);
  verify('package-lock.json packages[""]', lock.packages?.['']?.version);
  verify('src/version.ts', read('src/version.ts').match(/^export const VERSION\s*=\s*["']([^"']+)["']/m)?.[1]);
  for (const file of manifests) verify(file, json(file).version);
  for (const file of ['marketplace.json', '.codebuddy-plugin/marketplace.json']) {
    const market = json(file);
    verify(file, file === 'marketplace.json' ? market.version : market.metadata?.version);
    verify(file + ' plugins[0]', market.plugins?.[0]?.version);
  }
  return version;
}

export async function finish(directory, version) {
  const { default: AdmZip } = await import('adm-zip');
  const output = path.join(directory, 'release');
  const archives = ['zcode', 'codex', 'workbuddy'].map(host => host + '-beautify-' + version + '.zip');
  const skill = 'skill-pack-v' + version + '.zip';
  const zip = new AdmZip();
  zip.addLocalFolder(path.join(directory, 'skill-pack'), 'skill-pack');
  if (!zip.getEntry('skill-pack/SKILL.md')) throw new Error('Missing skill-pack/SKILL.md');
  const notes = [
    '## 桌面客户端安装指南 v' + version,
    '',
    '[查看本版更新记录](https://github.com/Mc-GrowlR/zcode-beautify-for-wallpaper-engine/blob/v' + version + '/CHANGES.md)',
    '',
    '推荐 Node.js 24 LTS。请使用 22.12.0 或更新版本，以支持全局 WebSocket。',
    '只下载对应客户端的 ZIP 和同版 `SHA256SUMS.txt`。不要选择 Source code 源码包或技能包。',
    '',
    '| 客户端 | 下载文件 | 解压后的顶层目录 |',
    '| --- | --- | --- |',
    '| ZCode | `' + archives[0] + '` | `zcode-beautify/` |',
    '| Codex Desktop | `' + archives[1] + '` | `codex-beautify/` |',
    '| WorkBuddy | `' + archives[2] + '` | `zcode-beautify-workbuddy/` |',
    '',
    'Windows 商店版 Codex Desktop 对应 `OpenAI.Codex` 中的 `ChatGPT.exe`，不适用于 Codex CLI。',
    '`' + skill + '` 是通用开发技能包，不是第四个宿主安装包。',
    '',
    '### 校验下载文件',
    '',
    '在下载目录打开 PowerShell，将示例文件名换成所选 ZIP。若校验失败，请停止安装。',
    '',
    '```powershell',
    '$file = "' + archives[0] + '"',
    '$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash',
    'if ((Get-Content SHA256SUMS.txt) -notcontains "$hash *$file") { throw "SHA-256 mismatch" }',
    '```',
    '',
    '若已下载全部四个 ZIP，可在 Git Bash 或 Linux 执行 `sha256sum -c SHA256SUMS.txt`。',
    '',
    '### 启动与停用',
    '',
    '解压到用户可写目录，保留隐藏文件和目录结构。无需 npm install，解压不会自动注册插件。',
    '手动启动前请保存工作并完全退出对应客户端。调试端口允许本机其他进程控制窗口，请仅在可信设备上使用。ZCode 和 WorkBuddy 的 start 可能修改用户启动项。',
    '',
    '进入表中对应的插件目录，执行 `node dist/cli.js start`。',
    '',
    '**Windows 版 Codex**　将 ZIP 解压到长期保留的位置，双击 `Install-Codex-Beautify.cmd`。安装程序在桌面创建「Codex 美化版」，遇到同名冲突不会覆盖。原图标和 MCP 授权不变。',
    '',
    '默认不启动，非交互安装也不会自动启动。若要立即使用，请保存工作，自行完全退出普通模式的 Codex（包括系统托盘），在安装提示中输入 `y`。安装程序会运行 `start` 并等待面板确认。也可跳过，稍后双击「Codex 美化版」。安装程序不会强制结束进程。',
    '',
    '安装时自动运行 `node dist/cli.js doctor`，只读检查本包版本、服务来源、调试窗口和面板。可在安装目录运行同一命令复查。退出码 `0` 表示本包已确认面板，`2` 表示待启动或面板未确认，`1` 表示冲突或出错。',
    '',
    '旧版服务不支持确认、服务来自另一安装目录或端口不符时，无法确认本包已生效。请保留用户设置，退出已识别的旧美化服务，再从「Codex 美化版」启动。请勿终止不明进程。',
    '',
    '手动启动也可用 `Start-Codex-Beautify.cmd` 或 `node dist/cli.js start`。本机默认使用 CDP 9444 和设置服务 9445，仅在可信设备使用。',
    '',
    '要停用，请在同一目录执行 `node dist/cli.js disable`，然后完全退出客户端，从原入口重新打开。',
    '',
  ].join('\n');
  const stage = fs.mkdtempSync(path.join(output, '.release-'));
  try {
    fs.writeFileSync(path.join(stage, skill), zip.toBuffer());
    const sums = [...archives, skill].map(file => {
      const archive = path.join(file === skill ? stage : output, file);
      if (!fs.lstatSync(archive).isFile()) throw new Error('Invalid archive ' + file);
      return createHash('sha256').update(fs.readFileSync(archive)).digest('hex') + ' *' + file;
    });
    fs.writeFileSync(path.join(stage, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
    fs.writeFileSync(path.join(stage, 'README.md'), notes);
    for (const file of [skill, 'SHA256SUMS.txt', 'README.md']) {
      fs.renameSync(path.join(stage, file), path.join(output, file));
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, tag, ...extra] = process.argv.slice(2);
  if (!['check', 'prepare'].includes(action) || extra.length) throw new Error('Usage: release.mjs check|prepare [vX.Y.Z]');
  const version = check(root, tag);
  console.log('Validated v' + version);
  if (action === 'prepare') {
    for (const script of ['package:all', 'test:hosts', 'test:codex']) {
      execFileSync(process.execPath, [process.env.npm_execpath, 'run', script], { cwd: root, stdio: 'inherit' });
    }
    await finish(root, version);
    console.log('Prepared release/ for v' + version);
  }
}
