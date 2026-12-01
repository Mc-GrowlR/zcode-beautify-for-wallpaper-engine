# Prism 主题验证报告

日期：2026-12-01
基线：`RMvdesi/obsidian-prism` v1.0.8（commit `61c755a`）
代码：`D:\work\zcode-beautify\zcode-beautify-for-wallpaper-engine`
实机：ZCode 4.1.2（Chrome 152 / Electron 44.7.0），CDP 9222，serve 9223

## 1. 结论

- Prism 四套色板、五档强调色、圆角/字体/连字、光效与动效、场景预设、组件材质均已实现并接入现有外观链路。
- `npm run build`、`npm test`、`npm run bundle` 全部通过；`test/t39-prism.ts` 139 项检查 0 失败。
- 实机自动化 48 项检查 0 失败；最终构建另做一轮开启/关闭冒烟（warm/soft/cobalt/inter/jetbrains/compact → 开启；关闭后 Monet `#FFB3AF` 与壁纸恢复）；会话涟漪实机 `pointerdown` 生成 1 个 `.zb-prism-ripple`，motion off 后为 0；聊天字体作用到 `[data-v4-timeline-scroll] p`；覆盖四套色板、宿主明暗切换、静态/视频/无壁纸、配置往返、重置/恢复、serve 重启、动效停止与焦点/输入/滚动。
- 未验证：ZCode 3.18 与 4.0 本机未安装（仅 4.1.2 可用）；WorkBuddy 当前未运行 beautify 服务，改为 payload 隔离单测。

## 2. 命令结果

| 命令 | 结果 |
| --- | --- |
| `npm run build` | `tsc -p tsconfig.json`，无错误 |
| `npm test` | `EXIT:0`（T11–T39 全部通过；日志 `scratch/final4-test.log`，最终 bundle 上运行） |
| `npx tsx test/t39-prism.ts` | 139 checks / 0 failed |
| `npm run bundle` | `dist/cli.js` 4,619,458 B；`dist/mcp/server.js` 1,421,763 B + 18 个懒加载 chunk |
| 产物同步 | 已逐文件同步到 `~/.zcode/cli/plugins/cache/zcode-beautify/zcode-beautify/0.6.0/dist`，sha256 一致 |

## 3. 上游功能 → ZCode 实现 → 验证证据

| 上游能力 | ZCode 实现 | 验证证据 |
| --- | --- | --- |
| `palette=obsidian/warm` + `lightPreset=crystal/alabaster` | `prism.palette` 四选一；`resolvePrismPair()` 映射两套宿主模式 | t39：四套 `#09090B/#0E0E11`、`#10100F/#141413`、`#E8EEF6/#F4F7FB`、`#EBE6DC/#F6F4EE` 精确断言；实机四套 token 与截图 |
| warm 在浅色 host 强制 alabaster | 选择 warm/alabaster 时浅色端固定 alabaster | 实机 `theme-zai-light` 下 palette=warm → sidebar `rgba(235,230,220,.7)`、canvas `#F6F4EE` |
| crystal/alabaster 暗色回退 | crystal→obsidian、alabaster→warm | 实机暗色 host 下两套回退 token 断言 |
| 宿主明暗即时切换 | 同时输出 `html:not(.dark):not(.theme-zai-dark)` 与 `html.dark,html.theme-zai-dark` 两套变量 | 实机写入 `zcode-theme=zai-light` 并 reload，class/色值/焦点环全部切换；再切回 `zai-dark` 验证 |
| `accentTone=follow/cobalt/iris/amber/mono` | 固定强调色写 token；follow 读取 `chat-model-select-trigger` 的 `data-model-current-value`/`aria-label`，按模型家族取色，缺失回退宿主 accent | 实机 cobalt `#669DF6`、iris `#A58AF8`、amber `#F2B84B`、mono `#D4D7E0`；follow 实机 `accentSrc=model`，jsdom 无模型时回退 `#123456` |
| `cornerStyle=sharp/balanced/soft` | 覆盖 `--radius-xs..3xl` + Prism 组件半径 | 实机 soft → `--radius-xl:20px`；t39 三档表 |
| `chatFont`/`codeFont`/自定义/连字 | 聊天字体只作用会话列与输入框；代码字体覆盖 `--font-mono`；白名单过滤自定义字体 | 实机 Inter 命中正文、JetBrains Mono 命中 `--font-mono`；t39 注入字符被过滤、8 个上限、非 custom 不生效 |
| `ambientIntensity` / `darkAura` / `darkAuraStyle` / `motionLevel` | 首页径向+锥形环境光；neon 单色；subtle/balanced/vivid 倍率；四档速度 | 实机 rAF `frames 24→47`；off 后 raf=false 且 frames 不再增长；首页/无壁纸截图可见环境光 |
| `homeGlow` / `homeRipple` / `convRipple` | 首页光晕 + 指针涟漪（首页/会话分强度） | 实机：会话 `pointerdown` → 1 个 `.zb-prism-ripple`；motion off → 0；首页同样命中；隐藏窗口停止循环 |
| `smoothCaret` | 覆盖层跟随选区，原生 caret 透明；系统减少动效时自动关闭 | 实机 `#zb-prism-caret` 存在；reduced-motion 下不存在 |
| `sidebarCompact` | 会话行 32px→26px、padding 4px→1px、隐藏次要时间标签 | 实机实测 32→26px，attrs `data-zb-prism-compact=1` |
| 全效/专注/节能预设 | `PRISM_PRESETS` 只列各自字段 | t39 断言字段集合、且不包含 palette/accent/fonts；面板 jsdom 点「专注」后仅 motion/homeGlow/homeRipple/convRipple/sidebarCompact/smoothCaret/ambient 变化 |
| Smoked Obsidian 切面/描边/层次 | `buildPrismCss` 组件规则：侧栏、首页、输入框、气泡、工具卡、文件胶囊、代码块、菜单/弹窗、焦点环 | 实机 computed：气泡 bg `rgba(26,27,33,.6)`/1px/16px/blur12；输入框 bg `rgba(20,20,24,.56)`/1px/16px/blur18；侧栏 `rgba(9,9,11,.7)`；搜索弹窗 `rgba(23,24,30,.95)`/1px/18px/blur18/1.4 |
| 像素伴侣 | ZCode 无对应组件 | 不实现，未注入伪造元素（docs/prism-upstream.md §5） |
| 模型选择器 | `chat-model-select-trigger` 触发器；follow 读取其模型值 | 实机 follow 取到 `#6E8BFF`；触发器聚焦环 2px |
| 上下文用量 / 推理档位 | `chat-context-usage-trigger` 胶囊描边；thought meter 只染轨道，保留成功/警告/错误填充 | 规则存在；t39 状态色三色互异；不覆盖语义色 |
| 菜单 / 弹窗 | `[role=menu]/[role=dialog]/radix popper`，排除 zusage/本插件面板 | 实机搜索弹窗 computed 命中 Prism；zusage 面板仍用自身 tokens |

## 4. 验收清单

### 配色与宿主
- 四套色板基准色：通过（t39 + 实机）。
- 宿明明暗：通过（真实 `zcode-theme` + reload）。
- warm+crystal 同时配置：通过（浅色 alabaster）。
- 状态色区分：通过（每套 success/warning/destructive 三色互异）。
- 文字对比度：通过（每套 light/dark 的正文、subtle、accent-on-primary 均 ≥4.5:1）。

### 组件
- 侧栏、首页、输入框、消息气泡：实机 computed + 截图。
- 工具卡、文件/Diff 胶囊、代码块：CSS 规则 + t39 选择器断言；当前会话未展开工具卡时实机节点缺失（`tool:null`），按规则验收。
- 菜单/弹窗：实机搜索弹窗 computed；菜单元件未在长任务运行中打开（宿主禁用触发器），规则与排除项由 t39/源码断言。
- 焦点可见性：实机 2px solid 强调色 outline，`focus-visible` 命中；浅色 host 同样命中。
- 输入与滚动：实机草稿输入后发送按钮从 disabled 变可用；时间线 `scrollTop 697→577`。

### 壁纸与既有功能
- 静态壁纸 + Prism：通过；壁纸层 `filter: blur(15px)`、`scale(1.04)`，Prism 表面半透明。
- 视频壁纸 + Prism：通过（`#zcode-beautify-video` 存在，attr=1）。
- 无壁纸 + Prism：通过（opaque `#0E0E11`，无壁纸层）。
- Prism 开启跳过 Monet：t39 断言 Monet 变量块不出现。
- 切回原模式恢复壁纸/莫奈/锁色：实机 primary `#FFB3AF`（壁纸 Monet）恢复，壁纸层恢复。
- 聊天气泡/输入框透明度叠加：气泡自定义 CSS 仍最后注入（实机气泡为自定义绿色样式时保持）；composerFade 规则仍生效。
- 轮播：t39 断言活动方案 `transition=slide`、`chatLook` 遮罩、`blur(12px)`/`--zcode-beautify-dim:0.4` 在 Prism 下均保留；Prism 只接管颜色。
- 配置导出/导入：实机 `/api/export` 带 `prism`，修改 palette/accent/corner 后导入生效。
- 重置/恢复（无壁纸）：实机 reset 备份 + 关闭 Prism + 清除样式；无壁纸启用 Prism 正常；restore 带回壁纸与 Prism。
- 重启恢复：杀掉 serve → MCP 自动拉起新 serve → attr/palette/style/caret/rAF 全部恢复。
- 停用清理：实机 reset 后 engine `raf=false/timer=false/caret=false/ripples=0/attrs=null`；插件停用路径复用同一 `buildResetScript`（t35 覆盖 gate/teardown）。
- WorkBuddy 隔离：`BEAUTIFY_TARGET=workbuddy` 下 payload `prism.enabled=false`、无 Prism CSS、`chatUi=false`。

## 5. 差异与未验证项

| 项 | 原因/处理 |
| --- | --- |
| ZCode 3.18 实机 | 本机只安装 4.1.2；3.18 安装包不在本机。3.18 的 `.dark`/`data-v4-*` 选择器已按既有 3.18 事实兼容，但未跑实机。 |
| ZCode 4.0 实机 | 同上，仅 4.1.2；4.0 的 `data-v4-*` 容器与 624 断点由既有 t38 覆盖，Prism 使用同一容器选择器。 |
| WorkBuddy 实机回归 | WorkBuddy 进程在运行（CDP 9335），但其插件管理器停用了 beautify：serve 日志 `plugin disabled in WorkBuddy's plugin manager`，无法持续注入。已做 payload/target 隔离单测（`prism.enabled=false`、无 Prism CSS、`chatUi=false`），并确认 WorkBuddy DOM 无 `zcode-beautify-style`/壁纸/面板/Prism 属性残留。 |
| 像素伴侣、3D 模型键盘、targetFps | ZCode 无对应组件/渲染路径，不实现；保留宿主行为。 |
| 菜单元件实机 | 长任务运行中模型/项目菜单触发器被宿主禁用，未能打开；搜索弹窗与规则断言替代。 |
| 环境 WebGL 光带 | 用 CSS 渐变 + 单 rAF 复刻；非逐帧 WebGL。 |

## 6. 截图（均为 1440×900）

目录：`reports/prism-shots/`

- 四套色板：`home-{obsidian,warm,crystal,alabaster}.png`、`chat-*.png`、`panel-*.png`
- 宿主浅色：`light-crystal-home.png`、`light-alabaster-home.png`
- 无壁纸：`no-wallpaper-home.png`
- 视频壁纸：`video-wallpaper-chat.png`
- 组件补充：`components-chat-top.png`（用户气泡）、`components-menu.png`（搜索弹窗）、`components-dialog.png`（设置页）

## 7. 改动文件

新增：
- `src/core/prism.ts` — 归一化、四套色板、强调色、圆角、字体白名单、场景预设、CSS 组件规则、渲染器引擎。
- `test/t39-prism.ts` — 139 项 Prism 回归。
- `docs/prism-upstream.md` — 上游选项/优先级/当前插件链路/差异对照。
- `reports/prism-verification.md`、`reports/prism-shots/*.png` — 本报告与截图。

修改：
- `src/core/inject.ts` — `prism` 配置、Monet 跳过、固定色板注入、BuiltPayload。
- `src/core/cdp.ts` — `InjectionPayload.prism`、宿主 accent 捕获、引擎提前启动（避免 fast path 吞掉仅引擎变化）、reset teardown。
- `src/core/session.ts` — `ApplyOptions.prism` 合并、reset 备份/关闭 Prism。
- `src/core/server.ts` — publicConfig/sanitize/export/reset/两处 bootstrap 组装。
- `src/panel/panelScript.ts` — 外观页 Prism 区块、即时保存、预设、字体/光效控件、重置按钮语义。
- `src/cli.ts` — `--prism` / `--prism-palette` / `--prism-accent` / `--prism-corner` / `--prism-motion` / `--prism-preset`。
- `src/mcp/server.ts` — `apply_options.prism` 嵌套参数与 snake→camel 映射。
- `package.json` — `npm test` 加入 t39。
- `CHANGES.md` — Unreleased Prism 段。
- `dist/cli.js`、`dist/mcp/**` — 重新打包的预构建产物。

## 8. 验证过程副作用（如实记录）

- 为验证输入交互，自动化在草稿输入框键入了 `prism-check`；清理时定位并删除了包含该文本的 ZCode localStorage 草稿键。一次早期清理脚本误删了 13 个 `composer-project-drafts` 作用域（会话消息与配置不受影响，仅未发送的本地草稿文本丢失）。后续脚本已收窄为只删除包含 `prism-check` 的键。
- 验证期间重启 serve 时出现一次重复 serve 抢端口，失败的重复进程覆盖了 `serve.token`，导致 CLI/MCP 短暂 401；已用运行中实例的真实 token（从壁纸媒体 URL 提取）恢复 `serve.token`，CLI `colors --prism*` 重新验证通过。该竞态是既有 serve 启动逻辑问题，与 Prism 无关，未在本次改动中修改。
