import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  target
} from "./chunk-BHZ63V5U.js";
import "./chunk-MWBJPM45.js";
import "./chunk-MPJSK6NC.js";

// dist/core/launchers.js
import { execFile } from "node:child_process";
import { promisify } from "node:util";
var execFileAsync = promisify(execFile);
var DEFAULT_REGISTRY_KEYS = [
  "HKCU:\\Software\\Classes\\zcode\\shell\\open\\command",
  "HKCU:\\Software\\Classes\\Directory\\shell\\ZCode.OpenInZCode\\command",
  "HKCU:\\Software\\Classes\\Drive\\shell\\ZCode.OpenInZCode\\command"
];
function psScript(port, dryRun, registryKeys = DEFAULT_REGISTRY_KEYS, shortcutMatch = "*ZCode.exe", exeName = "ZCode.exe", action = "add") {
  return `
$ErrorActionPreference = 'Continue'
# Without this, Chinese Windows error strings come back as mojibake through
# Node's UTF-8 stdout decoding.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$port = ${port}
$dryRun = $${dryRun ? "true" : "false"}
$mode = '${action}'
$flag = ' --remote-debugging-port=' + $port
$exeMatch = '${shortcutMatch.replace(/'/g, "''")}'
$exeName = '${exeName.replace(/'/g, "''")}'
$results = New-Object System.Collections.ArrayList

function Add-Result($kind, $p, $before, $after, $status, $reason) {
  [void]$results.Add([pscustomobject]@{
    kind = $kind; path = $p; before = $before; after = $after
    status = $status; reason = $reason
  })
}

# Strip any --remote-debugging-port=<digits> (any port, not just $port) and
# the whitespace before it, so "app.exe --remote-debugging-port=9222" becomes
# "app.exe" and quoted command strings stay intact.
function Remove-Flag([string]$s) {
  return ($s -replace '\\s*--remote-debugging-port=\\d+', '').Trim()
}

# --- shortcuts -------------------------------------------------------------
$dirs = @(
  (Join-Path $env:USERPROFILE 'Desktop'),
  $(if ($env:OneDrive) { Join-Path $env:OneDrive 'Desktop' }),
  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'),
  # Pinned taskbar shortcuts are plain .lnk files; start-menu search and most
  # third-party launchers (Flow Launcher, PowerToys Run, \u2026) index the Start Menu
  # copy, but users who pin the app read this one.
  (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'),
  (Join-Path $env:PUBLIC 'Desktop'),
  (Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs')
)

$lnks = @()
foreach ($d in $dirs) {
  if ($d -and (Test-Path -LiteralPath $d)) {
    $lnks += @(Get-ChildItem -LiteralPath $d -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue)
  }
}

$wsh = New-Object -ComObject WScript.Shell
foreach ($item in $lnks) {
  try { $sc = $wsh.CreateShortcut($item.FullName) } catch { continue }
  $target = [string]$sc.TargetPath
  if ($target -notlike $exeMatch) { continue }

  $before = [string]$sc.Arguments
  if ($mode -eq 'add') {
    if ($before -match 'remote-debugging-port') {
      Add-Result 'shortcut' $item.FullName $before $before 'already-ok' $null
      continue
    }
    $after = ($before.Trim() + $flag).Trim()
  } else {
    if ($before -notmatch 'remote-debugging-port') {
      Add-Result 'shortcut' $item.FullName $before $before 'already-ok' $null
      continue
    }
    $after = Remove-Flag $before
  }
  if ($dryRun) {
    Add-Result 'shortcut' $item.FullName $before $after 'updated' 'dry-run'
    continue
  }
  try {
    $sc.Arguments = $after
    $sc.Save()
    Add-Result 'shortcut' $item.FullName $before $after 'updated' $null
  } catch {
    Add-Result 'shortcut' $item.FullName $before $after 'failed' $_.Exception.Message
  }
}

# --- HKCU protocol / shell handlers ----------------------------------------
$keys = @(${registryKeys.map((k) => `'${k.replace(/'/g, "''")}'`).join(",")})

foreach ($k in $keys) {
  if (-not (Test-Path -LiteralPath $k)) { continue }
  try {
    $key = Get-Item -LiteralPath $k
    $before = [string]$key.GetValue('')
    if ($before -notmatch [regex]::Escape($exeName)) { continue }
    if ($mode -eq 'add') {
      if ($before -match 'remote-debugging-port') {
        Add-Result 'registry' $k $before $before 'already-ok' $null
        continue
      }
      # Insert the flag directly after the executable token, keeping any
      # placeholders ("%1") and quoting untouched.
      $after = $before -replace '^(\\s*("[^"]+"|\\S+))', ('$1' + $flag)
    } else {
      if ($before -notmatch 'remote-debugging-port') {
        Add-Result 'registry' $k $before $before 'already-ok' $null
        continue
      }
      $after = Remove-Flag $before
    }
    if ($dryRun) {
      Add-Result 'registry' $k $before $after 'updated' 'dry-run'
      continue
    }
    try {
      # Get-Item hands back a read-only handle, so the default value can only be
      # changed through a .NET key opened with write access.
      $sub = $k -replace '^HKCU:\\\\', ''
      $writable = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($sub, $true)
      if (-not $writable) { throw 'cannot open the key for writing' }
      $writable.SetValue('', $after, [Microsoft.Win32.RegistryValueKind]::String)
      $writable.Close()
      Add-Result 'registry' $k $before $after 'updated' $null
    } catch {
      Add-Result 'registry' $k $before $after 'failed' $_.Exception.Message
    }
  } catch {
    Add-Result 'registry' $k '' '' 'failed' $_.Exception.Message
  }
}

@($results) | ConvertTo-Json -Depth 4 -Compress
`;
}
async function repairLaunchers(opts) {
  const dryRun = opts.dryRun ?? false;
  if (target().id === "codex")
    return { supported: false, dryRun, fixes: [] };
  const action = opts.action ?? "add";
  if (process.platform !== "win32") {
    return {
      supported: false,
      dryRun,
      fixes: [],
      error: "launcher repair is only implemented for Windows; on other platforms edit your app shortcut manually"
    };
  }
  const app = target();
  const keys = opts.registryKeys ?? app.launcher.registryKeys;
  const encoded = Buffer.from(psScript(opts.port, dryRun, keys, app.launcher.shortcutMatch, app.exeName, action), "utf16le").toString("base64");
  try {
    const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { maxBuffer: 8 * 1024 * 1024, timeout: 12e4, windowsHide: true });
    const trimmed = stdout.trim();
    if (!trimmed)
      return { supported: true, dryRun, fixes: [] };
    const raw = JSON.parse(trimmed);
    const list = Array.isArray(raw) ? raw : [raw];
    return {
      supported: true,
      dryRun,
      fixes: list.map((r) => ({
        kind: r.kind === "registry" ? "registry" : "shortcut",
        path: r.path,
        before: r.before,
        after: r.after,
        status: r.status === "updated" || r.status === "already-ok" ? r.status : "failed",
        reason: r.reason ?? void 0
      }))
    };
  } catch (err) {
    return { supported: true, dryRun, fixes: [], error: err.message };
  }
}
export {
  DEFAULT_REGISTRY_KEYS,
  psScript,
  repairLaunchers
};
