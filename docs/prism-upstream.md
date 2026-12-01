# Prism 主题：上游 v1.0.8 对照与 ZCode 映射

基线：`RMvdesi/obsidian-prism` 标签 `v1.0.8`（commit `61c755a`）。
对照文件：`README.md`、`style.css`、`settings-panel.js`、`src/config/schema.cjs`、
`src/runtime/font-customizer.js`、`ui-runtime.js`。

上游是 Antigravity / agy 的注入式主题，本仓库是面向 ZCode 的 MIT 插件；下面
只移植**视觉与行为规则**，CSS 选择器、DOM 适配和动效引擎均为本仓库重写，不复制
上游 GPL-3.0 代码或素材。

## 1. 上游选项、默认值与生效条件

| 上游字段 | 取值 / 默认 | 生效条件与视觉效果 | ZCode 落点 |
| --- | --- | --- | --- |
| `palette` | `host` / `obsidian` / `warm` / `claude`（旧值，映射 warm）；默认 `obsidian` | `obsidian`、`warm` 决定**暗色端**二十余个 `--background/--sidebar/--card/--foreground/--primary/...` 变量；`host` 不套固定色板，只做透明与组件修饰。`claude` 是旧值，读取时归一到 `warm` | `prism.palette` 的 `obsidian` / `warm`；`host` 不提供（Prism 关闭即宿主原样），旧值 `claude` 读取时归一 |
| `lightPreset` | `crystal` / `alabaster`；默认 `crystal` | **只影响浅色 host**，且只对 `palette=obsidian` 有可见效果。`warm` 在浅色 host 强制走 alabaster（见 §2） | 由用户选的单一 Prism 色板推导：obsidian/crystal→crystal，warm/alabaster→alabaster |
| `darkAuraStyle` | `prism` / `neon`；默认 `prism` | 暗色光晕形状：`prism` 为多色棱镜光带，`neon` 为单色霓虹 | `prism.darkAuraStyle` |
| `motionLevel` | `off` / `subtle` / `standard` / `ultra`；默认 `ultra` | 全局动效档位；`off` 还会停掉涟漪/光晕等循环 | `prism.motionLevel` |
| `performanceMode` | `balanced` / `performance` / `quality` / `auto`(旧)/`eco`(旧)；默认 `balanced` | 上游性能/画质取舍 | 不移植：ZCode 插件已有大会话流畅模式等独立开关；Prism 仅提供 `motionLevel` |
| `ignoreReducedMotion` | 布尔；默认 `false` | 忽略系统 `prefers-reduced-motion` | `prism.ignoreReducedMotion` |
| `targetFps` | `60/120/180/native`；默认 `180` | 上游 canvas 动效帧率 | 不移植：ZCode 的 Prism 动效为 CSS + 单个 rAF 光晕漂移，无独立帧率目标 |
| `accentTone` | `follow` / `cobalt` / `iris` / `amber` / `mono`；默认 `follow` | 覆盖 `--primary/--link/--ag-cs-accent` 及焦点/图表色；`follow` 跟随当前模型（上游内部按模型 glyph 解析，缺失走色板默认） | `prism.accentTone`；`follow` 读取 ZCode `chat-model-select-trigger` 的 `data-model-current-value` / `aria-label`，按模型家族取色，读不到时回退宿主 `--color-primary` |
| `cornerStyle` | `sharp` / `balanced` / `soft`；默认 `balanced` | 覆盖 `--ag-cs-r-*` 与 `--nux-radius-*`：2/4/6、4/6/10、6/10/14（组件另有 md/lg/xl/2xl 档） | `prism.cornerStyle` → ZCode `--radius-xs/sm/md/lg/xl/2xl/3xl` + Prism 组件半径 |
| `chatFont` | `default` / `system-sans` / `noto-sans` / `inter` / `harmony` / `custom`；默认 `default` | 只作用于会话正文与输入框，保护代码块与图标字体 | `prism.chatFont`，作用于 `[data-v4-timeline-content-column]` / `[data-v4-composer-dock-content]` / 首页草稿列 |
| `chatFontCustom` | 字符串 ≤160；默认空 | `chatFont=custom` 时的字体族列表；上游严格白名单防 CSS 注入 | `prism.chatFontCustom`，同一白名单策略 |
| `codeFont` | `default` / `jetbrains` / `cascadia` / `sfmono` / `custom`；默认 `default` | 覆盖 `--font-mono` / `--editor-font-family` | `prism.codeFont` → ZCode `--font-mono` |
| `codeFontCustom` | 字符串 ≤160；默认空 | `codeFont=custom` 时生效 | `prism.codeFontCustom` |
| `codeLigatures` | 布尔；默认 `false` | 开启时换连字字体栈并启用 `liga/calt` | `prism.codeLigatures` |
| `ambientIntensity` | `0/35/70/100`；默认 `100` | 首页环境光强度百分比 | `prism.ambientIntensity` 数字 0/35/70/100 |
| `darkAura` | `subtle` / `balanced` / `vivid`；默认 `balanced` | 暗色光晕浓度 | `prism.darkAura` |
| `homeGlow` | 布尔；默认 `true` | 首页地平线光晕 | `prism.homeGlow` |
| `homeRipple` | 布尔；默认 `true` | 首页涟漪 | `prism.homeRipple`（ZCode 落地为指针按下涟漪 + 光晕漂移） |
| `convRipple` | `off` / `subtle` / `medium` / `full`；默认 `off` | 会话区涟漪强度 | `prism.convRipple` |
| `smoothCaret` | 布尔；默认 `true` | 平滑光标 | `prism.smoothCaret`（ZCode 用覆盖层跟随选区，原生 `caret-color` 隐藏） |
| `sidebarCompact` | 布尔；默认 `false` | 侧栏紧凑模式 | `prism.sidebarCompact` |
| `homeLayout` | `studio` / `classic` / `off`；默认 `studio` | 上游首页布局重排 | 不移植：ZCode 首页结构与 Antigravity 不同，Prism 只做光晕/涟漪，不改布局 |
| `sidebarRestyle` / `sidebarNavFold` / `projectPartitions` | 默认 on / off / off | 侧栏结构重排 | 不移植：ZCode 侧栏已有自己的虚拟项目列表 |
| `mascot` | `crab/...`；默认 `crab` | 像素伴侣 | ZCode 无对应组件，保留宿主行为（见 §5） |
| `periodicModelPicker` | 默认 `standard` | 模型选择器 3D 键盘 | ZCode 有模型选择器但无 3D 变体；Prism 只修饰现有触发器 |
| `telemetryModule` / `effortSliderModule` | 默认 `auto` | 上下文用量、推理档位面板 | ZCode 有 `chat-context-usage-trigger` 与 `composer-thought-meter`；Prism 只做强调色修饰 |

### 场景预设（上游 `SCENE_PRESETS`）

| 预设 | 上游字段 |
| --- | --- |
| Full Visuals / 全效 (`ultra`) | `motionLevel=ultra`、`targetFps=180`、`homeRipple=true`、`homeGlow=true`、`mascot=crab`、`sidebarCompact=false`、`smoothCaret=true`、`ambientIntensity=100` |
| Deep Focus / 专注 (`focus`) | `motionLevel=subtle`、`targetFps=120`、`homeRipple=false`、`homeGlow=false`、`convRipple=off`、`mascot=off`、`sidebarCompact=true`、`smoothCaret=true`、`ambientIntensity=35` |
| Silent Eco / 节能 (`eco`) | `motionLevel=off`、`targetFps=60`、`homeRipple=false`、`homeGlow=false`、`convRipple=off`、`mascot=off`、`sidebarCompact=false`、`smoothCaret=false`、`ambientIntensity=0` |

ZCode 侧保留同名字段并去掉无落点的 `targetFps`/`mascot`：预设只写它定义过的键，
其余设置不动。

## 2. 宿主明暗、palette、lightPreset 的优先级（源码结论）

`style.css` 的级联顺序（行号为 v1.0.8）：

1. `html[data-ag-cs-palette="obsidian"]` 下：
   - `:not([theme=light]), [theme=dark]` → Obsidian Dark（L30-41）；
   - `:not([data-ag-cs-light-preset="alabaster"])[theme=light]` → Daylight Crystal（L42-53）。
2. `html[data-ag-cs-palette="warm"]` 下：
   - 暗色 → Warm Charcoal（L55-75）；
   - **没有 warm 的浅色块**。
3. `:is([palette="warm"], [palette="obsidian"][lightPreset="alabaster"])[theme="light"]`
   → Warm Alabaster（L77-100）。

由此：

- `palette=obsidian` + `lightPreset=crystal`：暗=Obsidian Dark，浅=Daylight Crystal。
- `palette=obsidian` + `lightPreset=alabaster`：暗=Obsidian Dark，浅=Warm Alabaster。
- `palette=warm` + `lightPreset=crystal`（同时配置）：暗=Warm Charcoal，
  **浅=Warm Alabaster**；`crystal` 被 warm 覆盖，不生效。
- `palette=warm` + `lightPreset=alabaster`：暗=Warm Charcoal，浅=Warm Alabaster。
- `palette=host`：不套固定色板；`lightPreset` 也没有 host 专用规则，实际无可见作用。

ZCode 只暴露四张色板卡，内部按下表推导，等价于上游的合法组合：

| 选择 | 暗色 host | 浅色 host |
| --- | --- | --- |
| Obsidian Dark | obsidian | crystal |
| Warm Charcoal | warm | alabaster（上游 warm 强制） |
| Daylight Crystal | obsidian（暗色回退） | crystal |
| Warm Alabaster | warm（暗色回退） | alabaster |

宿主明暗由 ZCode 的 `html.dark` / `html.theme-zai-dark` 决定；Prism 同时输出
`:root` 浅色块和 `.dark` 深色块，宿主切换 class 时 CSS 变量即时生效，无需重新注入。

## 3. 当前插件外观链路（Prism 接入前）

- **壁纸取色 / 锁色**：`loadWallpaper`（`monet.ts`）用 MD3 从壁纸提取 `Theme`；
  `themeColor` 非空时直接以它生成 Theme（锁色）。`buildPayload` 在 `monet` 为真时
  把 Theme 映射成 `--color-*`；`monet` 为假时只注入透明层。
- **壁纸透显**：`wallpaperVisible` 决定是否创建壁纸层并把表层变量调成半透明；
  `dim`/`blur`/`fit`/`sidebarDim` 由壁纸层 CSS 消费。
- **轮播**：`rotation` 由 serve 的定时器驱动 `apply`；切换壁纸会重新 `buildPayload`。
- **聊天气泡**：`bubbleLook` 经 `applyBubbleLook` 注入独立 `<style>`，选择器
  `[data-v4-user-input-bubble]`，默认 preset 不改样式。
- **输入框透明度**：`chatLook.composerFade` 由 `applyChatLook` 注入独立样式，
  用 `color-mix` 把 `--color-input` 的 alpha 改写。
- **外观面板**：`外观` tab 的 `pushConfig` 防抖 POST `/api/config`；serve 的
  `sanitize` 归一后 `saveConfig` + `pushConfigToSessions`（重注册 bootstrap）。
- **配置导入导出**：`/api/export` 导出 blur/dim/monet/暴露字段；`/api/import-config`
  走 `sanitize` 合并。
- **恢复默认**：`/api/reset` 把壁纸字段清空并把原配置写入 backup；`/api/restore`
  读回备份。无壁纸时旧实现不写 backup。
- **重启恢复**：配置持久化在 data dir 的 `config.json`；MCP bootstrap/serve
  重新注入。面板还有 localStorage 的 CSS 兜底自愈（仅在 serve 不可用时）。

### Prism 与现有功能同时开启的规则

| 组合 | 规则 |
| --- | --- |
| Prism + 壁纸取色 | Prism 开启时**跳过 Monet**，固定色板负责配色；壁纸层仍按 `wallpaperVisible` 显示 |
| Prism + 锁色 `themeColor` | 锁色不参与 Prism 配色；配置字段原样保留，关闭 Prism 后恢复原效果 |
| Prism + 壁纸透明/模糊/压暗/会话遮罩 | 壁纸层、`dim`、`blur`、`sidebarDim`、`chatLook` 遮罩继续生效；Prism 只决定 UI 颜色与组件材质 |
| Prism + 轮播 | 轮播继续换壁纸，但不再重新取色；Prism 色板不随壁纸变化 |
| Prism + 聊天气泡 | 气泡预设/自定义 CSS 仍最后注入，优先于 Prism 的气泡材质；预设为原生时显示 Prism 材质 |
| Prism + 输入框透明度 | `composerFade` 最后注入，按自身规则改写 `--color-input` 的透明度 |
| Prism + 侧栏压暗 | `sidebarDim` 仍是叠在 Prism 侧栏底色上的黑色纱层，叠加变暗 |
| Prism + 昼夜护眼 | `dim/blur` 仍由昼夜计划切换 |
| Prism 关闭 | 壁纸、Monet、锁色、气泡等字段未被改写，原设置立即恢复 |
| WorkBuddy | Prism 面板隐藏，`buildPayload` 强制停用 Prism，仅保留原有 WorkBuddy 外观链路 |

## 4. 组件映射（Smoked Obsidian 视觉语言）

| 上游视觉 | ZCode 组件 / 选择器 | 实现 |
| --- | --- | --- |
| 侧栏深色底 + 细描边 | `#sidebar` | 色板 sidebar 半透明底 + 1px 描边 + 内高光；选中行左侧强调条 |
| 首页地平线光晕 | `[data-session-id="draft"]` | 双径向渐变 + Prism 光晕漂移（可关） |
| 输入框玻璃面 | `[data-testid="v4-composer"] [data-composer-layout]` | `--color-input` + 1px 边框 + inset specular + 外阴影 + focus ring |
| 用户气泡切面 | `[data-v4-user-input-bubble]` | `--color-user-message-bubble` + 1px 强调描边 + 非对称圆角 + inset 高光 |
| 工具卡 | `[data-testid^="chat-tool-call-block"]` | 卡片表面 + 描边 + 圆角 + 内高光 |
| 文件变更条 / Diff 标签 | `[data-testid="composer-status-row"] button`、`--color-diff-*` | 胶囊描边 + 成功/错误语义色 |
| 代码块 / 行内代码 | `pre` / `code`、`--color-markdown-inline-code` | 石墨底 + 描边 + 圆角；`--font-mono` 跟随代码字体 |
| 菜单 / 弹窗 | `[role="menu"]`、`[role="dialog"]`、Radix popper | 半透明 popover + 16px blur + 描边 + inset 高光 + 大阴影（排除 zusage / 本插件面板） |
| 焦点环 | `#root` 内可聚焦控件 | 2px 强调色 outline + 2px offset |

## 5. 无法一一对应的上游能力

| 上游 | ZCode 现状 | 处理 |
| --- | --- | --- |
| 像素伴侣（mascot、canvas 角色） | 无对应组件 | 不实现；不注入任何伪造元素 |
| 3D 键盘模型选择器 | 只有 `chat-model-select-trigger` 文本触发器 | 不实现 3D；修饰触发器并读取模型值供 `accentTone=follow` |
| 遥测/上下文面板 | `chat-context-usage-trigger`（百分比）与 `composer-thought-meter` | 只做强调色/胶囊修饰，保留原有语义色 |
| 推理档位滑杆 | 档位文本并入模型触发器（如「最高」） | 不新增控件；触发器聚焦/悬停时给出 Prism 焦点样式 |
| 首页 studio/classic 布局 | ZCode 草稿首页结构固定 | 不重排布局，只做光晕/涟漪 |
| 环境 WebGL 光带 | ZCode 渲染器无对应 canvas | 用 CSS 径向/锥形渐变 + 单个 rAF 漂移复刻观感；`motionLevel=off` 或窗口隐藏时停止 rAF |

## 6. 验证口径

见仓库根目录 `reports/prism-verification.md`（实机结果、截图与命令输出索引）。
