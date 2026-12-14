#!/usr/bin/env node
/**
 * zcode-beautify CLI
 *
 *   launch   Start ZCode with the CDP debug port enabled (required once).
 *   apply    Set a wallpaper + Monet-derived colors, injecting into the running app.
 *   colors   Re-apply Monet colors only (no wallpaper change).
 *   reset    Restore ZCode's default appearance.
 *   watch    Keep re-injecting: survives ZCode restarts while this process lives.
 *   serve    Watch mode + settings panel + local control API.
 *   enable   Opt in to the experimental CDP injection (off by default).
 *   disable  Opt out again and roll the launch entries back.
 */

import fs from "node:fs";
import path from "node:path";
import { applyToZCode, type BeautifyConfig } from "./core/inject.js";
import type { ApplyOptions } from "./core/session.js";
import { configFile, readStoredConfig, ensureExperimentalGate, experimentalEnabled, launchApp, loadConfig, dataDir, spawnDetached } from "./core/launch.js";
import { applyWallpaper, resetAppearance } from "./core/session.js";
import { PRISM_PRESETS, type PrismConfig } from "./core/prism.js";
import type { WallpaperRenderConfig, WallpaperEffectsConfig } from "./core/wallpaperRender.js";
import { builtHost, isTargetId, serviceName, setTarget, target } from "./core/target.js";

function usage(): string {
  const app = target();
  return `${serviceName()} <command> [options]

Global:
  --target <id>                  ${builtHost ?? "zcode | workbuddy | codex | auto"}

Commands:
${app.id === "codex" ? `  doctor [--port N] [--api-port M] Check the installed service, desktop connection and panel (read-only)
  enable                         Opt in and start the service with unauthenticated loopback CDP.
  disable                        Clear the theme and stop the service.` : `  enable                         Opt in to the experimental CDP injection
                                 (off by default): records consent, adds
                                 --remote-debugging-port to the app's launch
                                 entries and starts the local service. The CDP
                                 port binds 127.0.0.1 but is unauthenticated.
  disable [--keep-launchers]     Opt out and roll back: clears the injected
                                 theme (incl. the renderer's cached copy),
                                 stops the service, and strips the flag from
                                 the launch entries again (--keep-launchers
                                 leaves the flag in place).`}
  start                          Launch or attach and start the settings panel
  launch [--port N]              Start the client with --remote-debugging-port=N
  apply <image> [options]        Set wallpaper and adapt colors
    --blur <px>                  Blur the wallpaper (default 0)
    --dim <0-100>                Darken the wallpaper (default 25)
    --sidebar-dim <0-100>        Extra-darken the left sidebar (default 0)
    --fit <mode>                 cover | contain | smart (default cover)
    --no-monet                   Keep the client's original colors
    --prism                      Enable the Prism fixed-palette theme (ZCode)
    --no-prism                   Disable Prism, restoring wallpaper/Monet look
    --prism-palette <name>       obsidian | warm | crystal | alabaster
    --prism-accent <name>        follow | cobalt | iris | amber | mono
    --prism-corner <name>        sharp | balanced | soft
    --prism-motion <name>        off | subtle | standard | ultra
    --prism-preset <name>        ultra | focus | eco (scene preset; only its
                                 own fields change, explicit flags win)
    --port <N>                   CDP port (default ${app.cdpPort})
    --render-engine <mode>       native | auto | webgl2 (default native)
    --render-preset <name>       quality | balanced | eco | custom
    --render-scale <n>           1 | 0.75 | 0.5 (WebGL2 work precision)
    --render-fps <n>             0 (unlimited) | 60 | 30 | 24 (draw cap)
    --particles <on|off>         Interactive particle effect (default off)
    --particle-count <n>         100..20000 (default 1000)
    --particle-backend <mode>    auto | wasm | js (default auto)
    --particle-debug             Low-frequency diagnostics on the panel
  apply-scene <pkg-or-dir> [options]
                                 Import a Wallpaper Engine scene wallpaper,
                                 render it to a seamless loop and apply it.
                                 Accepts the same flags as 'apply'. Requires
                                 Wallpaper Engine + ffmpeg 5+; a running
                                 'serve' is needed for motion (otherwise the
                                 poster frame is applied).
  colors [--port N] [--prism*]    Re-apply stored theme without wallpaper change
  reset [--port N]               Remove wallpaper and color overrides
  status [--port N]              Show CDP reachability and renderer targets
  watch [--port N]               Watch mode: re-inject whenever the app (re)starts
  serve [--port N] [--api-port M] [--detach]
                                 Watch mode + settings panel + local API (default API port ${app.apiPort})
                                 --detach runs it in the background, outliving this shell
${app.id === "codex" ? "  Codex leaves client files and shortcuts unchanged." : `  repair-launchers [--port N] [--dry-run] [--remove]
                                 Add --remote-debugging-port to the app's launch
                                 entries (shortcuts, deep-link handler) missing it;
                                 --remove strips the flag from every entry instead
${app.id === "zcode" ? `  overlay install|remove|status|finalize
                                 Startup overlay: patch app.asar so the loader
                                 opens the CDP port and starts serve at every app
                                 start, independent of plugin-manager settings
                                 and launch-shortcut flags. install writes the
                                 experimental gate consent unless --no-enable.
                                 While ZCode runs the patched asar is staged and
                                 applied automatically after a full quit.
    --asar <path>                Override resources/app.asar (tests/custom dirs)
    --plugin-root <dir>          Plugin folder carrying runtime/ and dist/
    --no-enable                  Do not touch the experimental gate (auto-heal)
    --keep-experimental          remove only strips the overlay, leaves the gate
    --dry-run                    Report what would change; write nothing
    --json                       Machine-readable status/result` : ""}`}
`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let requested: string | undefined;
  for (let index = 0; index < args.length;) {
    const arg = args[index];
    if (arg !== "--target" && !arg.startsWith("--target=")) {
      index++;
      continue;
    }
    const value = arg === "--target" ? args[index + 1] : arg.slice("--target=".length);
    if (requested !== undefined || (!isTargetId(value) && value !== "auto") || (builtHost && value !== builtHost && value !== "auto")) {
      console.error(`Invalid --target "${value}" (expected ${builtHost ?? "zcode | workbuddy | codex | auto"})`);
      process.exitCode = 1;
      return;
    }
    requested = value;
    args.splice(index, arg === "--target" ? 2 : 1);
  }
  const [cmd, ...rest] = args;
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : undefined;
  };
  const has = (name: string): boolean => rest.includes(name);
  /** Prism flags → partial config (merged over the stored object downstream). */
  const prismPatch = (): Partial<PrismConfig> | undefined => {
    const patch: Record<string, unknown> = {};
    const preset = flag("--prism-preset");
    if (preset) {
      if (!(preset in PRISM_PRESETS)) {
        console.error(`unknown --prism-preset "${preset}" (expected ${Object.keys(PRISM_PRESETS).join(" | ")})`);
        process.exitCode = 1;
        return undefined;
      }
      Object.assign(patch, PRISM_PRESETS[preset as keyof typeof PRISM_PRESETS]);
    }
    if (has("--prism")) patch.enabled = true;
    if (has("--no-prism")) patch.enabled = false;
    for (const [flagName, key] of [
      ["--prism-palette", "palette"],
      ["--prism-accent", "accentTone"],
      ["--prism-corner", "cornerStyle"],
      ["--prism-motion", "motionLevel"],
    ] as const) {
      const v = flag(flagName);
      if (v !== undefined) patch[key] = v;
    }
    return Object.keys(patch).length ? (patch as Partial<PrismConfig>) : undefined;
  };

  /** 动态壁纸渲染 flags → partial config (native/auto/webgl2 + preset). */
  const renderPatch = (): Partial<WallpaperRenderConfig> | undefined => {
    const patch: Partial<WallpaperRenderConfig> = {};
    const engine = flag("--render-engine");
    if (engine === "native" || engine === "auto" || engine === "webgl2") patch.engine = engine;
    const preset = flag("--render-preset");
    if (preset === "quality" || preset === "balanced" || preset === "eco" || preset === "custom") patch.preset = preset;
    const scale = Number(flag("--render-scale"));
    if (scale === 1 || scale === 0.75 || scale === 0.5) patch.scale = scale;
    const fps = Number(flag("--render-fps"));
    if (fps === 0 || fps === 60 || fps === 30 || fps === 24) patch.maxFps = fps;
    return Object.keys(patch).length ? patch : undefined;
  };

  /** 互动粒子 flags → partial config. */
  const effectsPatch = (): Partial<WallpaperEffectsConfig> | undefined => {
    const patch: Partial<WallpaperEffectsConfig> = {};
    const on = flag("--particles");
    if (on === "on" || on === "1" || on === "true") patch.enabled = 1;
    if (on === "off" || on === "0" || on === "false") patch.enabled = 0;
    const count = Number(flag("--particle-count"));
    if (Number.isFinite(count) && count >= 100 && count <= 20000) patch.count = Math.round(count);
    const backend = flag("--particle-backend");
    if (backend === "auto" || backend === "wasm" || backend === "js") patch.backend = backend;
    if (has("--particle-debug")) patch.debug = 1;
    return Object.keys(patch).length ? patch : undefined;
  };

  // Resolve the target before anything touches dataDir() / tokens / ports.
  const app = setTarget(requested);
  if (cmd === "doctor") {
    try {
      if (app.id !== "codex") throw new Error("doctor is only available for Codex Desktop.");
      const config = readStoredConfig(configFile());
      const { diagnoseCodex } = await import("./core/codexInstallation.js");
      process.exitCode = await diagnoseCodex(Number(flag("--port") ?? config.port ?? app.cdpPort),
        Number(flag("--api-port") ?? config.apiPort ?? app.apiPort));
    } catch (error) {
      console.error(error instanceof SyntaxError ? "配置文件格式错误，未修改原文件。" : (error as Error).message);
      process.exitCode = 1;
    }
    return;
  }
  if ((cmd === "overlay" && app.id !== "zcode") || (cmd === "repair-launchers" && app.id === "codex")) {
    console.error(`${cmd} is unavailable for ${app.appName}. Use ${serviceName()} launch.`);
    process.exitCode = 1;
    return;
  }
  // --port wins; otherwise the stored setting, then the target default. The
  // MCP bootstrap spawns `serve` with only --api-port, so ignoring the saved
  // port here silently redirected every custom-port install to 9222.
  const port = Number(flag("--port") ?? loadConfig().port ?? app.cdpPort);

  // One-time gate migration for pre-0.6.0 configs: a config with real prior
  // use inherits enabled=true (marked `migrated`); fresh installs stay off.
  ensureExperimentalGate();
  // CLI commands are explicit user actions, so they run even while the gate
  // is closed — but say so, or "works once, never survives a restart" would
  // read like a bug.
  const gateNotice = (): void => {
    if (!experimentalEnabled()) {
      console.log(
        "note: experimental CDP injection is disabled — this works right now, but the " +
          "service will not auto-start and launch entries are not kept repaired. " +
          "`" + serviceName() + " enable` opts in; see the README security notes."
      );
    }
  };

  try {
    switch (cmd) {
      case "enable": {
        const { enableExperimental, spawnServeDetached } = await import("./core/experimental.js");
        const r = await enableExperimental();
        const report = r.launchers;
        if (report && !report.error) {
          for (const f of report.fixes.filter((x) => x.status === "updated")) console.log(`launch entry updated: ${f.path}`);
          const failedFixes = report.fixes.filter((x) => x.status === "failed");
          if (failedFixes.length > 0) {
            console.log("some launch entries need one elevated run to update:");
            for (const f of failedFixes) console.log(`  - ${f.path} (${f.reason})`);
          }
        } else if (report?.error) {
          console.log(`launcher check failed: ${report.error}`);
        }
        spawnServeDetached(r.apiPort, process.argv[1]);
        console.log(`Experimental CDP injection enabled (consent recorded). CDP port ${r.port} (127.0.0.1, unauthenticated).`);
        if (app.id === "codex") {
          console.log("请保存工作并完全退出 Codex，再从「Codex 美化版」或 node dist/cli.js start 启动。");
          break;
        }
        console.log(
          `If ${app.appName} is running without the debug port, fully quit it (including any tray icon) and start it again from a shortcut.`
        );
        console.log("`zcode-beautify disable` rolls everything back, including the flag in the launch entries.");
        break;
      }
      case "disable": {
        const { disableExperimental } = await import("./core/experimental.js");
        const r = await disableExperimental({ cleanLaunchers: !has("--keep-launchers") });
        if (r.teardown.via === "service") {
          console.log("Service stopped; injected theme cleared (including the renderer's cached copy).");
        } else if (r.teardown.via === "cdp" && r.teardown.windows > 0) {
          console.log(`Injected theme cleared over CDP in ${r.teardown.windows} window(s).`);
        } else {
          console.log("No running client found — nothing injected to clear.");
        }
        if (r.launchers) {
          if (r.launchers.error) console.log(`launcher cleanup failed: ${r.launchers.error}`);
          else for (const f of r.launchers.fixes.filter((x) => x.status === "updated")) console.log(`launch entry cleaned: ${f.path}`);
        }
        console.log("Experimental mode disabled. Fully quit and restart the client to finish on the stock look.");
        break;
      }
      case "start":
      case "launch": {
        const codex = cmd === "start" && app.id === "codex" ? await import("./core/codexInstallation.js") : undefined;
        const apiPort = Number(flag("--api-port") ?? loadConfig().apiPort ?? app.apiPort);
        if (codex) await codex.codexService(port, apiPort);
        const r = await launchApp(port, app);
        // Keep every launch path (start menu, taskbar, deep links…) able to
        // reach CDP: repair any entry of this app that lacks the flag.
        const { repairLaunchers } = await import("./core/launchers.js");
        const report = await repairLaunchers({ port });
        if (report.error) {
          console.log(`launcher check failed: ${report.error}`);
        } else {
          for (const f of report.fixes.filter((x) => x.status === "updated")) console.log(`launch entry updated: ${f.path}`);
          const failedFixes = report.fixes.filter((x) => x.status === "failed");
          if (failedFixes.length > 0) {
            console.log(`some launch entries need one elevated run to update:`);
            for (const f of failedFixes) console.log(`  - ${f.path} (${f.reason})`);
          }
        }
        if (r.started) {
          console.log(`${app.appName} started with CDP on port ${port}.`);
        } else if (r.reason === "running-without-cdp") {
          console.error(
            app.id === "codex" ? `Codex 正在普通模式运行，调试端口 ${port} 未开启。请保存工作并完全退出（含托盘），再从「Codex 美化版」启动。` :
            `A ${app.appName} instance is already running without the debug port, so the single-instance lock ` +
              `would immediately close the new process's CDP port.\n` +
              `Quit ${app.appName} completely (including any tray icon), then run \`${serviceName()} launch\` again.`
          );
          process.exitCode = 1;
        } else {
          console.log(`${app.appName} already reachable on port ${port}.`);
        }
        if (cmd === "start" && r.reason !== "running-without-cdp") {
          if (codex) {
            if (await codex.codexService(port, apiPort) === undefined) await startServeDetached(port, apiPort);
            if (!process.exitCode) await codex.waitForCodexPanel(port, apiPort);
            break;
          }
          const { existingServePid } = await import("./core/server.js");
          if (await existingServePid(apiPort) === undefined) await startServeDetached(port, apiPort);
          else {
            const health = await fetch("http://127.0.0.1:" + apiPort + "/api/health", { signal: AbortSignal.timeout(2000) });
            const info = await health.json() as { cdpPort: number };
            if (info.cdpPort !== port) throw new Error("Service is attached to another CDP port.");
            console.log("Beautify service already running.");
          }
        }
        break;
      }
      case "apply": {
        gateNotice();
        const image = rest.find((a) => !a.startsWith("--"));
        if (!image) {
          console.error(usage());
          process.exitCode = 1;
          return;
        }
        const { windows } = await applyWallpaper(image, {
          port,
          blur: Number(flag("--blur") ?? 0),
          dim: Number(flag("--dim") ?? 25),
          sidebarDim: Number(flag("--sidebar-dim") ?? 0),
          monet: !has("--no-monet"),
          fit: flag("--fit") as ApplyOptions["fit"],
          prism: prismPatch(),
          wallpaperRender: renderPatch(),
          wallpaperEffects: effectsPatch(),
        });
        console.log(`Applied wallpaper + theme to ${windows} window(s).`);
        break;
      }
      case "apply-scene": {
        gateNotice();
        const scenePath = rest.find((a) => !a.startsWith("--"));
        if (!scenePath) {
          console.error(usage());
          process.exitCode = 1;
          return;
        }
        const { applySceneWallpaper } = await import("./core/session.js");
        const { windows, served, scene } = await applySceneWallpaper(scenePath, {
          port,
          blur: Number(flag("--blur") ?? 0),
          dim: Number(flag("--dim") ?? 25),
          sidebarDim: Number(flag("--sidebar-dim") ?? 0),
          monet: !has("--no-monet"),
          fit: flag("--fit") as ApplyOptions["fit"],
          prism: prismPatch(),
          wallpaperRender: renderPatch(),
          wallpaperEffects: effectsPatch(),
          onProgress: (stage, detail) => console.log(`  [${stage}]${detail ? ` ${detail}` : ""}`),
        });
        console.log(`Scene ${scene.fromCache ? "loaded from cache" : "imported"} (${scene.hash.slice(0, 8)}) and applied to ${windows} window(s).`);
        if (!served) {
          console.log("Motion requires the serve media endpoint: run `" + serviceName() + " serve --detach`, then `" + serviceName() + " colors`.");
        }
        break;
      }
      case "colors": {
        gateNotice();
        const { applyColorsOnly } = await import("./core/session.js");
        const windows = await applyColorsOnly({ port, prism: prismPatch(), wallpaperRender: renderPatch(), wallpaperEffects: effectsPatch() });
        console.log(`Re-applied theme to ${windows} window(s).`);
        break;
      }
      case "reset": {
        await resetAppearance(port);
        console.log("Appearance reset.");
        break;
      }
      case "status": {
        try {
          const { listTargets, pickRendererTargets } = await import("./core/cdp.js");
          const targets = pickRendererTargets(await listTargets(port));
          console.log(`CDP reachable on port ${port}; ${targets.length} renderer target(s):`);
          if (app.id === "codex" && !targets.length) process.exitCode = 1;
          for (const t of targets) console.log(`  - [${t.id}] ${t.title} ${t.url}`);
        } catch (err) {
          console.log(`CDP not reachable on port ${port}: ${(err as Error).message}`);
          console.log(
            `If ${app.appName} is running, it was probably started from an entry that lacks the debug flag.\n` +
              (app.id === "codex" ? "Quit the desktop app completely, then use Start-Codex-Beautify.cmd or node dist/cli.js start." : `Run \`zcode-beautify repair-launchers\` (add --dry-run to preview) to fix every entry,\n` +
              `then quit ${app.appName} completely and start it from one of the fixed shortcuts.`)
          );
          process.exitCode = 1;
        }
        break;
      }
      case "repair-launchers": {
        const { repairLaunchers } = await import("./core/launchers.js");
        const action = has("--remove") ? ("remove" as const) : ("add" as const);
        const report = await repairLaunchers({ port, action, dryRun: has("--dry-run") });
        if (report.error) {
          console.error(report.error);
          process.exitCode = 1;
          break;
        }
        for (const f of report.fixes) {
          console.log(`[${f.status}] ${f.path}${f.reason ? ` — ${f.reason}` : ""}`);
        }
        const updated = report.fixes.filter((f) => f.status === "updated").length;
        console.log(
          report.dryRun
            ? `${updated} of ${report.fixes.length} entry(ies) would be ${action === "remove" ? "cleaned" : "updated"}.`
            : action === "remove"
              ? `Removed --remote-debugging-port from ${updated} of ${report.fixes.length} entry(ies).`
              : `${updated} of ${report.fixes.length} entry(ies) updated.`
        );
        break;
      }
      case "overlay": {
        const sub = rest.find((a) => !a.startsWith("--")) ?? "status";
        const {
          installOverlay, removeOverlay, overlayStatus, finalizePending, defaultPluginRoot,
        } = await import("./core/overlay.js");
        const json = has("--json");
        if (sub === "install") {
          let pluginRoot: string | undefined;
          try {
            pluginRoot = flag("--plugin-root") ?? defaultPluginRoot();
          } catch (err) {
            console.error(`error: ${(err as Error).message}`);
            process.exitCode = 1;
            break;
          }
          const r = installOverlay({
            asarPath: flag("--asar"),
            pluginRoot,
            dryRun: has("--dry-run"),
            auto: has("--auto"),
          });
          if (json) {
            console.log(JSON.stringify(r, null, 2));
            if (!r.ok) process.exitCode = 1;
            break;
          }
          if (!r.ok) {
            console.error(`error: overlay install failed: ${r.error}`);
            process.exitCode = 1;
            break;
          }
          // The overlay is explicit consent for the same CDP exposure as
          // `enable`; record it and repair launch entries as a belt-and-braces
          // path for clients that ignore the main-process switch.
          if (!has("--no-enable") && !has("--auto") && !has("--dry-run")) {
            try {
              const { enableExperimental, spawnServeDetached } = await import("./core/experimental.js");
              const gate = await enableExperimental();
              const cliJs = process.argv[1] ?? "";
              const requested = /\.(?:c|m)?js$/i.test(cliJs);
              if (requested) spawnServeDetached(gate.apiPort, cliJs);
              console.log(
                `Experimental gate enabled (CDP port ${gate.port}); launch entries repaired` +
                  (requested ? ", service start requested." : ".")
              );
            } catch (err) {
              console.error(`warning: overlay installed but the experimental gate could not be enabled: ${(err as Error).message}`);
            }
          }
          if (r.alreadyInjected) {
            console.log(`Overlay already installed for ${r.asar}; runtime files refreshed.`);
          } else if (r.pending) {
            console.log(
              `Overlay staged for ${r.asar}.\n` +
                `Fully quit ${app.appName} (including the tray icon). The patch is applied automatically after it exits,\n` +
                `and the next start loads it — no shortcut flag is needed anymore.`
            );
          } else {
            console.log(
              `Overlay installed into ${r.asar}.\n` +
                `Fully quit and reopen ${app.appName}: the loader opens the CDP port and starts serve on every start.`
            );
          }
          if (r.runtimeDir) console.log(`Runtime: ${r.runtimeDir}`);
          if (r.warning) console.error(`warning: ${r.warning}`);
          break;
        }
        if (sub === "remove") {
          const r = removeOverlay({ asarPath: flag("--asar"), dryRun: has("--dry-run") });
          if (json) {
            console.log(JSON.stringify(r, null, 2));
            if (!r.ok) process.exitCode = 1;
            break;
          }
          if (!r.ok) {
            console.error(`error: overlay remove failed: ${r.error}`);
            process.exitCode = 1;
            break;
          }
          if (!has("--keep-experimental") && !has("--dry-run")) {
            try {
              const { disableExperimental } = await import("./core/experimental.js");
              const d = await disableExperimental({ cleanLaunchers: true });
              if (d.teardown.via === "service") console.log("Service stopped; injected theme cleared.");
              else if (d.teardown.via === "cdp") console.log(`Injected theme cleared over CDP in ${d.teardown.windows} window(s).`);
              else console.log("No running client found — nothing injected to clear.");
              console.log("Experimental gate disabled and the CDP flag stripped from launch entries.");
            } catch (err) {
              console.error(`warning: overlay removed but the experimental gate could not be disabled: ${(err as Error).message}`);
            }
          }
          if (r.pending) {
            console.log(
              `Overlay removal staged. The opt-out marker is written, so the loader does nothing from now on.\n` +
                `Fully quit ${app.appName}; the strip is applied automatically after it exits.`
            );
          } else if (r.alreadyClean) {
            console.log(`Overlay was not present in ${r.asar}; opt-out marker written.`);
          } else {
            console.log(`Overlay loader line stripped from ${r.asar}. Fully quit and reopen ${app.appName} to finish.`);
          }
          if (r.warning) console.error(`warning: ${r.warning}`);
          break;
        }
        if (sub === "status") {
          const s = overlayStatus({ asarPath: flag("--asar") });
          if (json) {
            console.log(JSON.stringify(s, null, 2));
            break;
          }
          const line = s.current
            ? "installed (loader line points at this install)"
            : s.injected
              ? "installed, but the loader line points at an older runtime path — re-run `overlay install`"
              : "not installed";
          console.log(`${s.app} startup overlay: ${line}`);
          console.log(`  asar:         ${s.asar}${s.asarExists ? "" : " (missing)"}${s.error ? ` — ${s.error}` : ""}`);
          if (s.entryPath) console.log(`  entry:        ${s.entryPath}`);
          console.log(`  opt-out:      ${s.optOut ? "yes (auto-install and loader are suppressed)" : "no"}`);
          console.log(`  experimental: ${s.experimentalEnabled ? "enabled" : "disabled"}`);
          console.log(`  runtime:      ${s.runtimeDir}`);
          console.log(
            `  files:        loader=${s.runtimeFiles.loader ? "ok" : "missing"}, ` +
              `cli=${s.runtimeFiles.cli ? "ok" : "missing"}, monitor=${s.runtimeFiles.monitor ? "ok" : "missing"}`
          );
          if (s.pending) {
            console.log(
              `  pending:      ${s.pending.mode} staged ${new Date(s.pending.createdAt).toISOString()} — ` +
                `applies after ${s.app} fully exits`
            );
          } else {
            console.log("  pending:      none");
          }
          if (s.state) console.log(`  state:        installed=${s.state.installed} lastResult=${s.state.lastResult ?? "?"}`);
          break;
        }
        if (sub === "finalize") {
          const r = finalizePending();
          if (json) {
            console.log(JSON.stringify(r, null, 2));
            if (!r.ok) process.exitCode = 1;
            break;
          }
          if (!r.ok) {
            console.error(`error: ${r.error}`);
            process.exitCode = 1;
          } else if (r.applied) {
            console.log("Pending asar swap applied.");
          } else if (r.pending) {
            console.log(`Pending ${r.pending.mode} is still waiting: fully quit ${app.appName} and retry (the monitor also does this automatically).`);
          } else {
            console.log("No pending overlay swap.");
          }
          break;
        }
        console.error(`unknown overlay subcommand "${sub}" (expected install | remove | status | finalize)`);
        console.log(usage());
        process.exitCode = 1;
        break;
      }
      case "watch": {
        await watch(port);
        break;
      }
      case "serve": {
        gateNotice();
        const apiPort = Number(flag("--api-port") ?? loadConfig().apiPort ?? app.apiPort);
        if (has("--detach")) {
          await startServeDetached(port, apiPort);
          break;
        }
        const { startServe } = await import("./core/server.js");
        await startServe({ cdpPort: port, apiPort });
        break;
      }
      case "help":
      case "--help":
      case "-h":
        console.log(usage());
        break;
      default:
        console.log(usage());
        if (cmd !== undefined) process.exitCode = 1;
    }
  } catch (err) {
    console.error(`error: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}

/**
 * Runs `serve` as a detached process so the settings panel keeps working after
 * the terminal, agent session, or command invocation that started it is gone.
 */
async function startServeDetached(cdpPort: number, apiPort: number): Promise<void> {
  const { existingServePid } = await import("./core/server.js");

  // The child's own duplicate check runs in the background where nobody can see
  // it: probing the port afterwards would find the *existing* service healthy
  // and report a success that never happened. Check before spawning instead.
  const already = await existingServePid(apiPort);
  if (already !== undefined) {
    throw new Error(
      `a beautify service is already running on http://127.0.0.1:${apiPort} (pid ${already}) — ` +
        `open its panel, or stop that process first`
    );
  }

  fs.mkdirSync(dataDir(), { recursive: true });
  const logFile = path.join(dataDir(), "serve.log");
  const out = fs.openSync(logFile, "a");
  try {
    await spawnDetached(
      "beautify service", process.execPath,
      [process.argv[1], "serve", "--target", target().id, "--port", String(cdpPort), "--api-port", String(apiPort)],
      { stdio: ["ignore", out, out] },
    );
  } finally {
    fs.closeSync(out);
  }

  // A detached spawn reports nothing, so confirm the service really came up.
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const res = await fetch(`http://127.0.0.1:${apiPort}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      const body = (await res.json()) as { service?: string; pid?: number; target?: string };
      if (body?.service === serviceName() && (body.target ?? "zcode") === target().id) {
        console.log(`Beautify service running on http://127.0.0.1:${apiPort} (pid ${body.pid}).`);
        console.log(`Log: ${logFile}`);
        return;
      }
    } catch {
      /* not up yet */
    }
  }
  console.error(`serve did not come up within 10s — see ${logFile}`);
  process.exitCode = 1;
}

async function watch(port: number): Promise<void> {
  const { buildPayloadFromConfig } = await import("./core/session.js");
  const { loadConfig } = await import("./core/launch.js");
  const config = {
    ...{ port: target().cdpPort, blur: 0, dim: 25, monet: true, wallpaperVisible: true, fit: "cover" as const },
    ...loadConfig(),
    port,
    fit: loadConfig().fit ?? "cover",
  } as BeautifyConfig;
  const payload = await buildPayloadFromConfig(config);

  let injected = new Set<string>();
  console.log(`watching CDP port ${port} — Ctrl+C to stop`);
  for (;;) {
    try {
      const { listTargets, pickRendererTargets } = await import("./core/cdp.js");
      const targets = pickRendererTargets(await listTargets(port));
      for (const t of targets) {
        if (!injected.has(t.id)) {
          try {
            await applyToZCode(config, payload);
            injected.add(t.id);
            console.log(`injected into "${t.title}" (${t.id})`);
          } catch {
            /* retry next tick */
          }
        }
      }
      const current = new Set(targets.map((t) => t.id));
      injected = new Set([...injected].filter((id) => current.has(id)));
    } catch {
      /* ZCode not up yet; keep polling */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

main();
