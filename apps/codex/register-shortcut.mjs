import { execFileSync, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$desktop = $env:BEAUTIFY_DESKTOP
if (!$desktop) { $desktop = [Environment]::GetFolderPath('DesktopDirectory') }
if (![IO.Directory]::Exists($desktop)) { throw 'Desktop directory not found' }
$destination = [IO.Path]::Combine($desktop, 'Codex 美化版.lnk')
$shell = New-Object -ComObject WScript.Shell
function Confirm-Shortcut([string]$file) {
  if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -or ![IO.File]::Exists($file)) {
    throw 'Invalid shortcut file'
  }
  $saved = $shell.CreateShortcut($file)
  if ($saved.TargetPath -ne $env:BEAUTIFY_LAUNCHER -or $saved.Arguments -or
      $saved.WorkingDirectory -ne $env:BEAUTIFY_ROOT -or $saved.Description -cne $env:BEAUTIFY_DESCRIPTION) {
    throw 'Shortcut verification failed. Refusing to overwrite an existing shortcut.'
  }
}
if (![IO.File]::Exists($destination)) {
  $temporary = [IO.Path]::Combine($desktop, [Guid]::NewGuid().ToString() + '.lnk')
  try {
    $shortcut = $shell.CreateShortcut($temporary)
    $shortcut.TargetPath = $env:BEAUTIFY_LAUNCHER
    $shortcut.WorkingDirectory = $env:BEAUTIFY_ROOT
    $shortcut.Description = $env:BEAUTIFY_DESCRIPTION
    $shortcut.Save()
    Confirm-Shortcut $temporary
    [IO.File]::Move($temporary, $destination)
  } finally {
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
  }
}
Confirm-Shortcut $destination
[Console]::Write($destination)
`;

export function registerShortcut(pluginRoot, desktopDirectory) {
  if (process.platform !== 'win32') throw new Error('Desktop shortcuts require Windows');
  if (desktopDirectory !== undefined && !path.isAbsolute(desktopDirectory)) {
    throw new Error('Expected an absolute desktop directory');
  }
  const root = realpathSync.native(pluginRoot);
  const launcher = path.join(root, 'Start-Codex-Beautify.cmd');
  if (!statSync(launcher, { throwIfNoEntry: false })?.isFile()) throw new Error('Missing launcher: ' + launcher);
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 15000,
    env: {
      ...process.env,
      BEAUTIFY_ROOT: root,
      BEAUTIFY_LAUNCHER: launcher,
      BEAUTIFY_DESKTOP: desktopDirectory === undefined ? '' : path.resolve(desktopDirectory),
      BEAUTIFY_DESCRIPTION: 'Codex 美化版，仅手动启动时开启本机调试。',
    },
  });
  if (!path.isAbsolute(result) || !statSync(result).isFile()) throw new Error('Shortcut verification failed');
  return result;
}

function askStart() {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    terminal.once('close', () => resolve(''));
    terminal.question('已退出普通模式，确认现在以调试模式启动并验证面板？[y/N] ', answer => {
      resolve(answer);
      terminal.close();
    });
  });
}

export async function verifyInstallation(pluginRoot, {
  run = spawnSync, ask = askStart, interactive = process.stdin.isTTY && process.stdout.isTTY, log = console.log,
} = {}) {
  const cli = path.resolve(pluginRoot, 'dist', 'cli.js');
  function invoke(command) {
    const result = run(process.execPath, [cli, command, '--target', 'codex'], { shell: false, stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 1;
  }
  const status = invoke('doctor');
  if (status !== 2) return status;
  log('请保存工作并自行完全退出普通模式的 Codex。手动调试启动会开启本机调试端口，仅在可信设备上使用。');
  if (interactive && (await ask()).trim().toLowerCase() === 'y') return invoke('start');
  log('快捷方式已安装，尚未完成运行验证。稍后可双击「Codex 美化版」启动。');
  return 0;
}

export async function installShortcut(pluginRoot) {
  try {
    const cli = path.join(pluginRoot, 'dist', 'cli.js');
    if (!statSync(cli, { throwIfNoEntry: false })?.isFile()) throw new Error('Missing CLI: ' + cli);
    const shortcut = registerShortcut(pluginRoot);
    console.log('已注册桌面入口：' + shortcut);
  } catch (error) {
    console.error('桌面入口注册失败：' + (error.stderr?.trim() || error.message));
    console.error('原有文件已保留。解决问题后可重试：' + path.join(pluginRoot, 'Install-Codex-Beautify.cmd'));
    process.exitCode = 1;
    return;
  }
  try {
    process.exitCode = await verifyInstallation(pluginRoot);
    if (process.exitCode) console.error('运行验证失败，快捷方式已保留。请按上方提示处理后重试。');
  } catch (error) {
    console.error('无法完成运行验证：' + error.message);
    process.exitCode = 1;
  }
}

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.relative(process.argv[1], modulePath) === '') {
  await installShortcut(path.dirname(modulePath));
}
