# codex-beautify

给 Codex 桌面版设置图片或视频壁纸、自动配色和聊天样式。本包由 [zcode-beautify-for-wallpaper-engine](https://github.com/Mc-GrowlR/zcode-beautify-for-wallpaper-engine) 单独构建，沿用 MIT 许可。版本号与源项目一致，更新内容见 [更新记录](CHANGES.md)。

## 在 Windows 上安装与启动

建议使用 Node.js 24 LTS，最低 22.12.0。下载分发包后解压，保留整个目录。已包含打包后的 CLI、MCP 和 WASM，日常运行无需安装 npm 依赖。

1. 将 ZIP 解压到长期保留的位置，双击 `Install-Codex-Beautify.cmd`。安装程序在桌面创建「Codex 美化版」，遇到同名冲突不会覆盖。原图标和 MCP 授权不变。
2. 默认不启动，非交互安装也不会自动启动。若要立即使用，请保存工作，自行完全退出普通模式的 Codex（包括系统托盘），在安装提示中输入 `y`。安装程序会运行 `start` 并等待面板确认。也可跳过，稍后双击「Codex 美化版」。安装程序不会强制结束进程。
3. 打开聊天窗口，点击 🎨 或按 **Alt+B**。改动保存在用户目录下的 `.codex-beautify`。

从源码安装时，Windows 上 `npm run install:codex -- --dest <parent>` 复制文件后会执行同样的桌面快捷方式安装和检查。加 `--files-only` 可仅复制文件。也可直接双击 `Start-Codex-Beautify.cmd` 或在插件目录执行 `node dist/cli.js start`。删除专用快捷方式即可移除入口。

### 确认面板是否生效

安装时自动运行 `node dist/cli.js doctor`，只读检查本包版本、服务来源、调试窗口和面板。可在安装目录运行同一命令复查。退出码 `0` 表示本包已确认面板，`2` 表示待启动或面板未确认，`1` 表示冲突或出错。

旧版服务不支持确认、服务来自另一安装目录或端口不符时，无法确认本包已生效。请保留用户设置，退出已识别的旧美化服务，再从「Codex 美化版」启动。请勿终止不明进程。

启动器会在回环地址开启 **9444** 调试端口和 **9445** 设置服务。CDP 没有身份验证，本机其他进程也能操作这个窗口。只在可信设备上使用，不要转发端口。设置 API 除健康检查外要求每次启动生成的令牌。要停用，执行 `node dist/cli.js disable`，然后完全退出 Codex，从原入口打开，这一步会关闭调试端口。

## 常用命令

```powershell
# 在此目录执行
node dist/cli.js start
node dist/cli.js status
node dist/cli.js apply "D:\Pictures\wallpaper.jpg" --dim 30 --blur 4 --fit smart
node dist/cli.js colors --prism --prism-palette obsidian
node dist/cli.js colors --no-prism
node dist/cli.js apply-scene "D:\Videos\loop.mp4"
node dist/cli.js reset
node dist/cli.js disable
```

- `launch` 仅启动带调试端口的客户端，`serve --detach` 仅启动面板服务。组合命令 `start` 可复用与本包匹配的服务。需要排查问题时可前台运行 `serve`。
- `reset` 清除已应用的主题和壁纸，面板仍在。面板支持恢复备份。彻底清除聊天样式并停止服务请用 `disable`。
- Windows 会查找 Microsoft Store 的 OpenAI.Codex 包并识别 `app\ChatGPT.exe` 和旧版 `app\Codex.exe`。若安装在其他位置，在启动前设置 `$env:CODEX_EXE_PATH` 为**桌面版**完整路径。请勿指向命令行程序。
- 若旧包提示 `error: spawn EPERM`，请解压新版完整目录后再运行脚本。商店版 `ChatGPT.exe` 通过包专属的 `chatgpt-desktop.exe` 启动，无需更改 `WindowsApps` 权限。若错误中列出了这个别名，请在 Windows 的“设置 → 应用 → 高级应用设置 → 应用执行别名”中检查它是否已启用。若错误中列出 `beautify service`，请根据提示检查对应的 Node.js 路径。
- `CODEX_BEAUTIFY_DATA_DIR` 可指定独立数据目录。此包固定用于 Codex 桌面版，不能通过 `--target` 或 `BEAUTIFY_TARGET` 切换客户端。

## 功能和限制

- 静态壁纸支持封面、完整显示、智能取景、模糊、压暗、侧栏遮罩及日夜设置。支持 Monet 明暗主题和 Prism 固定配色。聊天区支持气泡预设及自定义 CSS、列宽、拖拽调宽、屏外消息优化、输入框透明度及活动图标。
- 支持视频、媒体库、轮播与缓存管理。视频转码需 ffmpeg 和 ffprobe。Wallpaper Engine 场景需要 Windows、Wallpaper Engine 和 ffmpeg，首次导入会启动渲染和录制。WebGL2 与粒子效果为可选项，受显卡和客户端策略影响，默认使用原生播放。
- Codex 只连接匹配的桌面主页面。面板经 CDP 绑定访问本机服务，静态壁纸可内嵌，视频和缩略图使用客户端的本地媒体协议。保留原有内容安全策略。
- 暂不提供 ZCode 专属会话数据库悬停卡、标题引用与目标标记、项目会话分页、侧栏任务状态图标和耗时去小数。Codex 不会访问 ZCode 的会话数据库。启动补丁、启动项修复与上游自动更新均未对 Codex 开启。
- macOS 路径识别继承自上游，可设置 `CODEX_APP_PATH`，未实机测试。Linux 不会把同名 CLI 当作桌面客户端。

## MCP

`.codex-plugin/plugin.json`、`.mcp.json` 和 `skills/` 提供插件入口与使用说明。也可单独将 MCP 服务配置成 `node`，参数为 `dist/mcp/server.js` 的绝对路径。默认关闭 MCP 的自动注入，调用 `enable_experimental` 或执行 `node dist/cli.js enable` 后可使用设置工具。只启动项目不会自动登记到个人 Codex 配置。
