---
name: beautify
description: 为 WorkBuddy 桌面版设置图片壁纸、调整配色或恢复默认外观。
---

在插件目录执行命令并显式指定 --target workbuddy。先检查 status，确认用户提供的本地图片路径和需求。请参阅[使用说明](../../README.md)中的调试端口风险和启动步骤。不得自动终止客户端或更改安装文件。

经用户明确授权后，通过 WorkBuddy 插件的 set_background 设置图片和压暗、模糊参数。如 MCP 提示未开启实验功能，先征得同意再调用 enable_experimental。用户想恢复默认外观时运行 node dist/cli.js reset --target workbuddy。报告执行结果和未解决的问题。
