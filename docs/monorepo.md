# 三宿主 Monorepo 使用指南

在源码仓库根目录操作。开发推荐使用最新的 Node.js 24 LTS 和 npm。测试依赖 jsdom，在 Node.js 24 系列中需要 24.15.0 或更高版本。首次开发先运行 `npm ci`。

运行发布包也推荐使用 Node.js 24 LTS，最低要求为 22.12.0，因为 CDP 连接依赖内置 WebSocket。解压时保留整个插件目录，无需安装源码依赖。

## 选择宿主

| 宿主 | 命令后缀 | 安装子目录及 ZIP 顶层目录 | 默认 CDP / API | 默认数据目录 |
| --- | --- | --- | --- | --- |
| ZCode | zcode | zcode-beautify | 9222 / 9223 | ~/.zcode/cli/plugins/data/zcode-beautify |
| Codex 桌面版 | codex | codex-beautify | 9444 / 9445 | ~/.codex-beautify |
| WorkBuddy | workbuddy | zcode-beautify-workbuddy | 9333 / 9334 | ~/.workbuddy/plugins/data/zcode-beautify |

独立包的 CLI 和 MCP 在构建时固定宿主。设置 `BEAUTIFY_TARGET` 不会切换独立包，CLI 会拒绝指定其他宿主的 `--target`。自定义端口和数据目录时，请为每个宿主分配独立的值。

## 构建、打包与按需安装

按需选择一行运行。构建会刷新 `release/<host>/`，包含插件清单、CLI、MCP 和 WASM 等运行资源。

```sh
npm run build:zcode
npm run build:codex
npm run build:workbuddy
npm run build:all
```

打包会重新构建，并生成 `release/<host>-beautify-<version>.zip`。版本和安装子目录名来自各自清单。以版本 6.5.3 为例，WorkBuddy 生成 `release/workbuddy-beautify-6.5.3.zip`。

```sh
npm run package:zcode
npm run package:codex
npm run package:workbuddy
npm run package:all
```

安装命令直接从源码构建所选宿主。给 `--dest` 传入**父目录**，脚本会在其中新建上表所列子目录。可以使用仓库外的目录，或在仓库内使用 `scratch/` 做演练。含空格的路径请加引号。

```sh
npm run install:zcode -- --dest ./scratch/plugins
npm run install:codex -- --dest ./scratch/plugins
npm run install:workbuddy -- --dest ./scratch/plugins
```

例如第二条生成 `scratch/plugins/codex-beautify/`。已有同名路径时安装会停止，试用新版本可换一个父目录。安装默认不启动宿主、不修改客户端安装文件，也不自动加载插件。

**Windows 版 Codex**　将 ZIP 解压到长期保留的位置，双击 `Install-Codex-Beautify.cmd`。安装程序在桌面创建「Codex 美化版」，遇到同名冲突不会覆盖。原图标和 MCP 授权不变。Windows 上 `npm run install:codex -- --dest <parent>` 复制文件后会执行同样的桌面快捷方式安装和检查。加 `--files-only` 可仅复制文件。

默认不启动，非交互安装也不会自动启动。若要立即使用，请保存工作，自行完全退出普通模式的 Codex（包括系统托盘），在安装提示中输入 `y`。安装程序会运行 `start` 并等待面板确认。也可跳过，稍后双击「Codex 美化版」。安装程序不会强制结束进程。

安装时自动运行 `node dist/cli.js doctor`，只读检查本包版本、服务来源、调试窗口和面板。可在安装目录运行同一命令复查。退出码 `0` 表示本包已确认面板，`2` 表示待启动或面板未确认，`1` 表示冲突或出错。

旧版服务不支持确认、服务来自另一安装目录或端口不符时，无法确认本包已生效。请保留用户设置，退出已识别的旧美化服务，再从「Codex 美化版」启动。请勿终止不明进程。

## 运行

在生成的插件目录中运行 `node dist/cli.js --help` 查看可用命令。准备好启动客户端时，保存工作并完全退出未开调试端口的实例，然后运行 `node dist/cli.js start`。CDP 调试端口没有身份验证，仅在可信设备上使用，勿转发端口。

- ZCode 包含 `.zcode-plugin/plugin.json`、市场清单及启动 overlay。仅 ZCode 提供 overlay 命令。
- Codex 使用 `.codex-plugin/plugin.json` 和 `.mcp.json`。Windows 用户请先保存工作并完全退出 Codex，再双击「Codex 美化版」。效果与 `Start-Codex-Beautify.cmd` 或 `node dist/cli.js start` 相同。本机默认使用 CDP 9444 和设置服务 9445，仅在可信设备使用。
- WorkBuddy 使用 `.codebuddy-plugin/plugin.json` 和专用命令、技能。保留原数据目录及启动项修复功能。

## 开发与测试

`apps/zcode`、`apps/codex`、`apps/workbuddy` 是 npm 工作区。三端共享 `src/` 中的实现，宿主定义位于 `src/core/target.ts`。查看 `scripts/host.mjs` 可核对清单来源和资源复制范围。

```sh
npx tsc --noEmit
npm test
npm run package:all
npm run test:codex
npm run test:hosts
```

先做类型检查和原有回归测试，再构建三端发布包并运行 Codex 专项测试和宿主分发检查。`test:hosts` 需要三端的发布目录及 ZIP 文件。

原有 `npm run build`、`npm run dev`、`npm run bundle` 和 `npm run package` 仍可用。未指定构建宿主时保留默认 ZCode 和原 WorkBuddy 选择逻辑，自动检测不会因安装了 Codex 而选中它。

## 维护者发布流程

三端共用一个版本号。升级时将下列字段统一为不带 v 的 X.Y.Z，再检查更新记录和各端安装说明。

| 文件 | 字段 |
| --- | --- |
| `package.json` | `version` |
| `package-lock.json` | `version`、`packages[""].version` |
| `src/version.ts` | `VERSION` |
| `.zcode-plugin/plugin.json`、`apps/codex/.codex-plugin/plugin.json`、`.codebuddy-plugin/plugin.json` | 各自的 `version` |
| `marketplace.json` | `version`、`plugins[0].version` |
| `.codebuddy-plugin/marketplace.json` | `metadata.version`、`plugins[0].version` |

### 标签前检查

在仓库根目录用最新的 Node.js 24 LTS 运行以下命令，把示例标签替换为待发布版本。

```sh
npm ci
npm run release:check -- v6.5.3
npx tsc --noEmit
npm run release:prepare
npm run test:release
```

`release:prepare` 校验版本并依次运行 `package:all`、`test:hosts`、`test:codex`。Codex 测试通过临时数据目录隔离配置，使用 `release/codex/` 内的 CLI、MCP 和图标。默认不运行需要浏览器的 T52。保留构建目录直到测试结束。

### 手动演练

工作流进入默认分支后，在 GitHub 的 Actions → Release → Run workflow 选择待验分支。下载该次运行的 `release-vX.Y.Z-尝试次数` artifact，解压后检查下列六个文件。手动运行只上传演练附件，即使选择标签也不会创建 GitHub Release。

- `zcode-beautify-X.Y.Z.zip`
- `codex-beautify-X.Y.Z.zip`
- `workbuddy-beautify-X.Y.Z.zip`
- `skill-pack-vX.Y.Z.zip`（开发者技能包）
- `SHA256SUMS.txt`（四个 ZIP 的摘要）
- `README.md`（由 `scripts/release.mjs` 生成的安装说明，同时用作 GitHub Release 正文）

在解压目录用 Git Bash 或 Linux 执行 `sha256sum -c SHA256SUMS.txt`，确认四项全部通过。核对每个安装包的顶层目录、隐藏清单及 README。旧版本 ZIP 不会进入本次附件。

### 正式发布与失败恢复

确认待发布提交已推送并通过演练，且远端没有同名标签或 Release。以下命令会触发正式发布，请替换示例版本并确认 HEAD 为已验收的提交。

```sh
git tag -a v6.5.3 -m "v6.5.3"
git push origin refs/tags/v6.5.3
```

仅新建并推送匹配版本的标签会触发发布。Windows 构建任务只有仓库读取权限。独立的 Ubuntu 发布任务下载同次运行的附件，按标签重算四个 SHA-256，核对远端标签后创建 Release。发布完成后核对正文和六个附件。

- 网络或运行器临时故障时，先查看 Releases 和草稿。确认没有同名记录且标签未变，再从原标签运行重试失败任务。附件过期时重跑整个标签工作流。
- 若已生成草稿或部分附件，先核对提交、附件及摘要。工作流不会覆盖已有版本。需要更改源码、版本或已发布内容时，修复后使用新的版本号和标签，保留原标签。
