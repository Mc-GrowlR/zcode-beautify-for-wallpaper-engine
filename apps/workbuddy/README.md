# WorkBuddy 壁纸与配色

解压完整分发包并保留隐藏目录 `.codebuddy-plugin`。建议使用 Node.js 24 LTS，最低 22.12.0。保存工作并完全退出 WorkBuddy 后，在插件目录运行以下命令。无需安装 npm 依赖。复制文件不会自动注册插件。

~~~powershell
node dist/cli.js start
node dist/cli.js status
node dist/cli.js apply "D:\Pictures\wallpaper.jpg"
node dist/cli.js reset
~~~

`start` 会启动或连接 WorkBuddy 并启动设置服务，也可能更新当前用户的快捷方式和深链。`launch` 单独使用时不会启动设置服务。调试端口允许本机其他进程控制窗口，仅在可信设备使用，勿转发端口。结束后完全退出并从原入口重新打开。

通过插件加载后可用 /beautify 指定图片路径。实验性注入需要用户明确授权。详见[命令说明](commands/beautify.md)和[技能说明](skills/beautify/SKILL.md)。[共享更新记录](CHANGES.md)也包含 ZCode 专属功能。
