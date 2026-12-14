# Codex Desktop 移植版

本地移植日期 2026-12-12。新增 Codex 默认目标、Windows 桌面版查找、聊天与主题适配、本地媒体和面板通信、独立启动器。下方为上游版本历史，功能差异见 [使用说明](README.md)。

# CHANGES.md — 动态壁纸（Wallpaper Engine 场景 / 视频壁纸）支持

> 基于 fork 上游 0.2.1（27d8699）。所有改动均为增量，静态壁纸原有链路保持不变。
> 0.3.0：场景壁纸 + 视频壁纸（.mp4/.webm 直接导入）+ 循环冻结看门狗 + ZCode 启动自动拉起 serve。
> 0.4.0：定时播放（多方案轮播）、WE 壁纸库浏览器、导入管线稳定性大修、面板三标签与界面遮罩（见下）。
> 0.4.1：移植上游 0.3.3 启动项修复器（launchers.ts）——注册表处理器、递归扫描、dry-run（见下）。
> 0.4.2：聊天气泡样式（聊天气泡预设/染色/圆角/宽度/对齐）。
> 0.4.3：气泡样式编辑器 + 我的样式库 + 预览修复（sandbox=allow-same-origin）。
> 0.4.4：`/bubble` 指令——自然语言增改气泡样式；MCP 开放自定义 CSS。
> 0.4.5：消息流宽度——聊天区可调对话列宽（档位/自定义），公式化注入保持随窗口缩放。
> 0.4.6：自定义宽度改按钮模式（修复编辑器被 4s 心跳自动收起）+ 新增三档窄宽度 + 安装记录写入器（防 Windows 路径转义事故）。
> 0.4.7：大会话流畅模式——消息行屏外跳过渲染（content-visibility），大上下文会话打开与滚动更省。**6.2.0 生命周期重做（v2）**：旧引擎只加不减的跳过标记在 ZCode 3.18 v4 上出过"部分区域不渲染"事故——跳过时烘烤的 contain-intrinsic-size 在**仍在流式增长的行**上过期，被 v4 虚拟化器当真高度读取，实测总高单次滚动内 86762↔10346 八倍震荡。v2 三条守门：**流式进行中（chat-loading 存在）冻结一切新标记**、**最后一行（下轮增长位）永不标记**、**行回到视口附近即解除标记并清掉占位值**——只对静态行烘烤真实高度，虚拟化器读到的占位值永远是真话；实机验证完结大会话远屏行标记生效且总高稳定、滚回自动解除、流式会话零标记。
> 0.4.8：运行中图标——会话列表左侧"正在对话"转圈标志可换为图片 / GIF 动图；侧边栏压暗——左侧会话栏可单独加深；关于页检查更新——对照 GitHub Releases 一键查询新版本。
> 0.4.9：耗时秒数去小数——对话下方"工作中"耗时的秒数不再显示小数位（53.4 秒 → 53 秒）；作者信息改为 fork 维护者 Mc-GrowlR（关于页/插件元数据，上游溯源保留）。
> 0.5.0：双客户端——同一套引擎现在也支持 WorkBuddy（`--target` 选择目标、端口隔离 9333/9334、`--wb-*` 配色映射、启动屏探针；聊天增强仅 ZCode）。
> 0.5.1：两侧拖拽调宽——对话列左右边缘的隐形竖条，悬停现形、拖动调宽（参考 DeepSeek 聊天页的拖拽边条交互）；关于页更新日志——「插件信息」新增 📄 按钮，弹窗内直接阅读本文件并自动定位到当前版本。
> 0.6.0：实验性 CDP 注入改为显式 opt-in（默认关闭）——新装不拉服务、不写启动项，注入工具只返回指引；新增可回滚启动项剥离（repair-launchers --remove / disable）与完整的恢复文档。
> 6.1.0：组件精修（WorkBuddy 专属）——新增「组件」页，把分析出的写死容器（侧栏 / 输入框 / 菜单栏）与通用组件圆角、`--cr-*` 令牌桥接变成可调项；版本号改走 6.1.x 第三位递增。
> 6.1.1：ZCode 3.18 适配 + 三个新功能——壁纸取色令牌桥接补 3.18 改名的 `--color-hover`；会话底部加载图标可换（旧版 3×3 波浪 / 自定义图片）；聊天输入框透明度；壁纸库图片列表随面板剩余空间自适应高度。
> 6.1.2：输入框透明度语义修正（0 = 不透明实底，旧"0=原生"因 3.18 令牌自带半透明而名不副实）+ 面板下拉框全面重做（自绘弹层替换 OS 原生样式）。
> 6.1.3：旧版波浪图标按 zai-org/ZCode 上游源码忠实重写（9 真实 DOM 点 + 原 keyframes，替换 6.1.1 的渐变模拟——后者渲染又暗又糊）。
> 6.1.4：修复波浪不动——点规则上的 !important 会压过 CSS 动画（作者 !important > 动画,且 !important 简写清零 animation-delay）,去掉后波浪真正跑起来。
> 6.3.0：会话列表分页——左侧项目卡会话列表的"初始展开条数 / 每次加载条数"可配置（原生硬编码 5/+5），并新增原生没有的「收起」按钮一键折回初始条数（面板「聊天 → 会话列表分页」+ MCP `list_initial` / `list_step` / `list_collapse`）；设置按钮自定义——右下角悬浮球可换图片/GIF 并调大小（面板「通用 → 设置按钮」+ MCP `fab`）。
> 6.3.1：会话列表分页新增「显示总数」——「显示更多」旁显示该列表的会话总数（共 N 条，默认开启；面板开关 + MCP `list_show_total`）。
> 6.3.2：显示总数指示排版修正——计数改辅助字号 12px 并禁止换行（继承正文字号时在窄侧栏列里偏大且「共 162 条」折行）；旧代工具条上已存在的计数节点也会被刷成新样式。
> 6.3.3：计数语义修正（用户实测反馈）——「显示更多」旁的数字改为**还有多少条未显示**：随每次展开递减、全部显示后自动消失（原实现显示固定总数，点击后不变，被当成了 bug）；面板文案同步改「显示剩余」。
> 6.3.4：收起按钮新增子选项「一次性收回」（默认是）——否时每点一次收起按「每次加载」的条数逐步收回，收到初始条数后按钮消失（面板「聊天 → 会话列表分页」，随收起开关显隐；MCP `list_collapse_all`）。
> 6.3.5：修复下拉选项偶尔「点开就消失」（用户实测反馈）——「滚动即关闭」监听原本响应全页面任意滚动（ZCode 聊天区流式输出/悬停卡会自行滚动），现只响应面板内部滚动；设置里所有选项选择器（填充方式等）同受益。
> 6.3.6：标题引用与 goal 标记（默认开）——侧栏会话标题自动取自首条消息，其中的 `[文件](./路径)` 原本原样露出 Markdown；现按气泡同款规则转成「扩展名图标 + 文件名」胶囊，目录 / 技能 / 会话 / 插件 / 命令引用同样转换；`/goal` 启动的会话即使生成标题丢掉了命令，也会在标题前补回 goal 胶囊（面板「聊天 → 标题引用与 goal 标记」+ MCP `chat_title_cites`）。同期修复插件停用后仍生效：插件管理器停用会停掉已脱离的 serve，面板「停用并清理启动项」现在真正落盘 gate 并剥离启动项。
> 6.4.0：启动 overlay——`/install-overlay` / `/uninstall-overlay`。把一行 loader 写入 ZCode 的 app.asar 主入口：启动时强制打开 CDP 端口并拉起 serve，不再依赖插件管理器设置或快捷方式参数；ZCode 更新覆盖 app.asar 后会自动补丁（首次需显式安装）。
> 6.4.1：标题引用支持被 ZCode 截断的链接——首条消息生成的标题在 60 字符处硬截断（含省略号），`[$技能](C:\...\SKILL.md)` 可能丢掉右括号而继续露出 Markdown；现在末尾的截断链接仍按同款语法渲染成技能/文件胶囊，悬停显示还原转义后的部分路径并补 `…`，`...` 省略号保留在标题里；关闭开关仍逐字恢复原文。同时并入 ZCode 4.0 对话列宽拖曳修复（三处 `data-v4-*` 列、624 断点、grip 聚焦 pane、pct 持久化）。
> 6.4.2：修复会话列表分页「显示更多」字号偶尔变大、位置贴左边（用户实测反馈）——列表总条数不足一页（原生「显示更多」从未挂载）或工具条在原生按钮退役后重建时，工具条按钮是没有任何样式类的裸 `<button>`：既继承列表容器的 16px（比旁边 12px 的「还有 1 条」明显偏大），又丢掉了原生按钮的 `ml-8.5` 左缩进（34px）；现在裸按钮按 ZCode 原生 ghost 按钮的 `--text-ui-base`（14px）、`--color-foreground-subtlest` 令牌与 8.5 档缩进统一排版，旧代工具条上的同类按钮就地补标重刷，无需重载页面。
> 6.2.0：气泡工坊（Bubble Studio）——ZCode 3.16+ 的 MCP Apps 交互页：改气泡样式后对话内直接展开画廊，预览/试穿/微调/保存配方；侧栏常驻入口 + 三个新 MCP 工具。会话概览悬停卡——鼠标停在侧边栏会话行约 0.3 秒即弹出该会话的全部提问列表（按用户参考图样式：无头部纯列表、右对齐、行尾短横线、最新一条白色加粗），开启期间替换官方的工作区悬停卡。
> 6.5.0：Prism 主题——以 RMvdesi/obsidian-prism v1.0.8 为视觉基线，在「外观」页新增四套固定色板（Obsidian Dark / Warm Charcoal / Daylight Crystal / Warm Alabaster，自动跟随宿主明暗与上游 warm→alabaster 联动）、五档强调色（跟随模型 / 钴蓝 / 鸢尾紫 / 琥珀 / 石墨）、三档圆角、聊天与代码字体独立选择 + 自定义字体 + 代码连字、环境光/暗色光晕/动效档位/首页光晕与涟漪/会话涟漪/平滑光标/侧栏紧凑、全效/专注/节能场景预设；Smoked Obsidian 切面描边覆盖侧栏、首页、输入框、消息气泡、工具卡、文件/Diff 标签、代码块、菜单与弹窗。Prism 开启时固定色板接管配色、Monet 暂停但壁纸层与压暗/模糊/遮罩继续工作，关闭即恢复原壁纸/莫奈/锁色设置；配置导入导出、重置/恢复、CLI（`--prism*`）与 MCP `apply_options.prism` 共用同一校验与合并规则。同批加入「通用 → 面板外观 → 面板风格」：插件设置面板可在经典（改版前蓝紫磨砂玻璃）与新版（墨绿卡片式）之间即时切换，选择存 localStorage 并跨窗口同步；对话左侧轮次刻度的悬停标题预览重做（400px/34px 行、匹配轮次高亮、键盘可开卡与跳转、完整标题气泡），工具调用卡与展开后的命令/输出外框统一为 12/10/8px 三级层级并补齐内边距。
> 6.5.1：动态壁纸播放优化（可见性生命周期、同源外观复用、blur=0 去滤镜层）+ 设置面板二级目录/切换动画/下拉宽度修复 + 文件树吸顶遮底 + Prism 深色气泡 + macOS 兼容修复。
> 6.5.2：可选 WebGL2 动态壁纸渲染器 + Rust/WASM 互动粒子（Web Worker、独立粒子画布、SIMD/标量/JS 分级回退）+ 通用「WASM 混合渲染」总闸（默认开启，关闭即强制原生且不加载 Worker/WASM）+ 完整 5 对基准/长跑/打包。

## 6.5.3 — 三端独立安装包与 Codex 启动检查

- **按客户端安装**：ZCode、Codex Desktop 和 WorkBuddy 各自提供独立 ZIP。下载对应的安装包后，可用同版 `SHA256SUMS.txt` 核对 SHA-256。
- **Codex Windows 启动器**：运行 `Install-Codex-Beautify.cmd` 创建「Codex 美化版」专用快捷方式，保留原入口。安装器会运行 `doctor` 检查面板状态并提示下一步。需要启动时，请先保存工作并退出普通模式，再确认启动。
- **设置面板**：修复滑块只有圆点、轨道不可见的问题。新版和经典皮肤都保留零值底轨，并用主题色标出已滑过的部分。

## 6.5.2 — 可选 WebGL2 渲染器 + Rust/WASM 互动粒子（默认原生）

### Rust/WASM 互动粒子 + Worker

- **新增 Rust 粒子内核**（`wasm/particles/`，`crate-type = cdylib`，目标 `wasm32-unknown-unknown`）：确定性 xorshift 初始化、归一化坐标、指针吸引/排斥、阻尼/旋流/速度、边缘回绕重生；导出 `zb_init/zb_step/zb_resize/zb_output_ptr/zb_output_len/zb_dispose/zb_capacity`，SoA 输出 `[x…|y…|intensity…]`，状态与输出缓冲区由内核拥有、预分配复用，无逐粒子跨语言调用。`scripts/build-wasm.mjs` 分别以 `-simd128`/`+simd128` 构建标量与 SIMD 两版并写入 `dist/wasm/` 与 SHA-256 清单；SIMD 版按 4 粒子批量计算、尾部标量处理。`test/t46-wasm-kernel.ts` 用固定种子对拍两个 WASM 版本与 TypeScript 参考实现（最大误差 1.79e-7）。
- **Worker 计算链路**（`src/core/particleWorker.ts`）：专用 Worker 内按需实例化 WASM；`auto` 先试 SIMD、失败回标量、再回 JS Worker，显式后端失败不静默降级；只接收时间步/粒子数/种子/指针/参数；WASM 输出复制到 JS 双缓冲后以可转移 ArrayBuffer 回传（绝不转移 WASM 线性内存），主线程用会话代号 + 序号丢弃过期结果，在途任务最多一个；关闭特效即终止 Worker、回收资源。
- **独立粒子画布**：`#zcode-beautify-fx` 透明 WebGL2 画布叠在视频画布之上（压暗遮罩之下），只清屏/绘制 point sprites，视频画面与模糊通道不会因粒子更新而重绘；顶点缓冲复用，固定 1/60 s 步进、每帧最多补算 2 步，隐藏立即停算，恢复不追帧。
- **设置与回退**：新增 `wallpaperEffects {enabled,count,backend,debug}`（默认关闭；count 100–20000；backend auto/wasm/js）。关闭时**不加载 WASM、不启动 Worker**。面板「外观 → 动态壁纸渲染 → 互动粒子」提供开关、数量、后端、诊断与实际后端/耗时/步数/回退原因；「恢复原生」与离线恢复保持可用。Worker 被 CSP 拒绝、初始化 5 s 超时、单步 2 s 超时、WASM 加载/实例化失败、画布上下文丢失、上传/绘制失败都会关闭特效并保留 WebGL2；若模糊为 0 且无剩余特效则回原生（本窗口锁定，改设置后可重试）。配置经 `/api/config`、导入导出、CLI（`--particles/--particle-count/--particle-backend/--particle-debug`）与直连应用共用校验与字段级合并。
- **通用设置总闸**：新增「WASM 混合渲染」开关，**默认开启**；关闭后 `buildPayload` 强制原生（`master-off`），不启动 Worker、不加载 WASM，兼容原有外观/粒子设置并在重新打开后恢复；配置经 `/api/config`、导入导出、CLI/直连持久化。
- **打包**：`dist/wasm/particles-{scalar,simd}.wasm + particles-manifest.json` 随 plugin zip 发布，serve 新增仅允许固定文件名的 `/media/wasm/*` 路由（application/wasm + CORS + 令牌）；`bundle` 保留 `dist/wasm`，`package` 缺 WASM 时直接失败。已在解压到临时目录的发行包外验证：serve 启动、WASM 路由 200/哈希一致、注入后实际后端 wasm-simd、粒子计算与绘制、关闭特效保留 WebGL2。
- **测试与实测**：新增 `t46`（WASM ABI/尾部/确定性/对拍）与 `t47`（配置与三态、默认不建 Worker、首帧/双画布、步进与回收、过期结果、Worker 阻断/初始化与步进超时、SIMD 降级链、隐藏停算、20 次切源单 Worker、多窗口隔离、重置清理），均串入 `npm test`。基准新增 D（主线程 TS）/E（JS Worker）/F（标量 WASM）/G（SIMD WASM）粒子组：完整 **5 对 × 30 秒**（B/C 与 D/E/F/G，20 对/项，交替次序）下 UI P95 全部 16.7–16.8 ms、输入 P95 ≤16.8 ms、丢帧约 0.1%，四项比较的 P95 改善中位数均为 0.0%；10000 粒子 5 轮内核耗时中位 D 0.197 ms、E 0.178 ms、F 0.151 ms、G 0.064 ms（SIMD 约 2.8× 于 JS Worker），交互帧率仍无可测收益。20 次切换 P50 715 ms/P95 746 ms（含 650 ms 过渡），结束后 1 视频 + 1 GL + 1 FX、Worker 不重启；30 分钟 headless soak 180 次采样 P95 16.7–16.8 ms、0 回退/0 DOM 泄漏、JS 堆无增长。结论与复现见 `reports/wallpaper-wasm-webgl2-benchmark.md`；混合模式保持手动试验、默认关闭。

### WebGL2 动态壁纸渲染（试验）

- **新增可选渲染器**：`src/core/wallpaperRender.ts`（配置/预设/适用性判定）+ `src/core/wallpaperWebgl.ts`（自包含注入脚本）。它只接管**有背景模糊的动态壁纸**的绘制：仍复用原来的唯一 `<video>` 解码、音量、循环与进度，在壁纸层内叠一块 `#zcode-beautify-gl` 画布（鼠标穿透、位于压暗遮罩下），用「cover 裁剪+降采样 → 横向高斯 → 纵向高斯」双通道算出与 CSS `blur(px)` 同半径的模糊；首帧成功后才隐藏原生画面并停用父层 CSS 滤镜/缩放，失败则先恢复原生再释放 GL 资源。
- **默认与开关**：`wallpaperRender.engine` 默认 `native`。`webgl2` 是手动试用的实验项；`auto` 在配对基准达标前一律按原生执行。面板「外观 → 动态壁纸渲染」提供引擎 / 画质预设（画质优先 100% 不限帧、均衡 75% 不限帧、节能 50% 且 ≤30fps）/ 精度 / 帧率 / 实际模式与回退原因 / 「恢复原生」按钮（服务离线也能在本窗口立即恢复）。原生模式禁用精度与限帧。配置经 `/api/config`、导入导出与 CLI/MCP 直连共用同一套字段级合并与校验。
- **生命周期**：`PLAY_VER` 升至 3；`crossOrigin=anonymous` 只在新视频设置 `src` 前写入（旧视频保持原生并提示下次加载生效）；外观推送同步更新着色器参数并复用纹理重绘；显示/隐藏沿用 `zbSyncPlayback`；视频互切时先把画面交还原生（旧元素继续播放）再预热，promote 后由新元素重新接管；换源/切静态/重置先停调度再释放回调、ResizeObserver、计时器、程序、纹理、帧缓冲、VAO 与画布。使用 `requestVideoFrameCallback`（每窗口至多一个回调）按截止时刻累加限帧（跳过过期周期、不追帧）；画布完全覆盖视频时 rVFC 会被合成器降频（实测 60 fps 素材只剩约 43 绘/秒），因此另有 rAF 绘制泵：用 `presentedFrames` 增量学习真实媒体帧周期，饥饿时才接管并按媒体帧索引严格递增上传，30/60 fps 恢复为 30/60 绘/秒且每帧至多上传一次；隐藏/缓冲/主动跳帧不计入 2 秒输出超时；`WEBGL_lose_context`/上下文丢失、着色器或帧缓冲失败、上传异常、64 MiB 显存预算超限等都会记录一次原因码并锁定到手动重试或下次加载。
- **测试**：新增 `t42-render-config`（缺省/非法值/单项合并/预设/导出导入/真实 serve API）、`t43-render-lifecycle`（20 次注入仅 1 视频/画布/回调、同源外观复用、隐藏恢复、换源、10 次 200ms 过渡切换、DPR 变化、重置幂等、多窗口隔离）、`t44-render-fallback`（缺 rVFC、着色器/上传/预算/2 秒冻结/上下文丢失、失败锁与重试、视频源失败显示缓存封面）、`t45-render-panel`（两套皮肤、0–24px 模糊预览不叠加双重模糊、昼夜刷新、回包乱序、离线恢复、旧响应不覆盖）；均串入 `npm test`。
- **基准工具**：`npm run bench:wallpaper -- --self-test` / `--media <video>`。自建随机本地端口与一次性浏览器配置，显式 `--cdp` 或自启隔离浏览器，绝不自动连接客户端窗口；按 S/A/B/C/D 分组采集帧间隔 P50/P95/P99、长帧比例、输入到下次绘制延迟、长任务、`getVideoPlaybackQuality` 丢帧增量与引擎绘制/上传/跳帧计数，输出到 `test/out/webgl2/`。结论记录在 `reports/wallpaper-webgl2-benchmark.md`（本机 60Hz 封顶，暂无可重复收益；auto 保持关闭）。

## 6.5.1 — 动态壁纸播放优化 · 面板二级目录 · 文件树/Prism 修复 · macOS 兼容

### 动态壁纸播放优化

- **问题（性能采样反馈）**：动态壁纸在窗口隐藏/最小化后仍继续解码；看门狗对冻结的媒体时钟每 4 秒 `load()` 一次（反复重建解码器 + 重新拉流）；模糊/压暗/主题等纯外观调整也会重建 `<video>`（进度归零，并在 650ms 过渡里同时解码两路）；`filter: blur(0px)` 即使模糊为 0 也强制整层离屏滤镜。采样用的场景素材是 1920×1222@72fps，显示侧 60Hz 下约 17% 视频帧被丢弃。
- **修复**：注入脚本新增 `PLAY_VER` 播放控制器（`zbInstallLifecycle` / `zbSyncPlayback` / `zbStartWatchdog` / `zbStopWatchdog`）——只在「存在未退役的壁纸 `<video>` 且 `document.visibilityState !== hidden`」时播放；`visibilitychange` / `pageshow` / `focus` 统一走同一个同步点，**失焦不暂停**（仅最小化/隐藏暂停），回前台只恢复当前 `id` 实例；看门狗只在应播放时挂载，冻结时钟的恢复 `load()` 限频为 30 秒一次；切静态壁纸/关闭时暂停、清 `src`、`load()` 释放解码器、清过渡定时器与看门狗，重置外观同样清理。完整应用时若当前 `<video>` 的 `src` 与新 payload 一致（纯外观推送），复用原元素并只换样式表，保留 `currentTime` 与解码会话；图片→视频过渡在预热期间保留旧图（不提前清背景，避免黑闪）。`buildPayload` 在模糊为 0 时输出 `filter: none; transform: none`，让视频直接合成、不再走离屏滤镜。
- **测试**：新增 `test/t41-playback-lifecycle.ts`（jsdom + 媒体桩）覆盖外观推送复用/进度保留、隐藏暂停、失焦不唤醒、回到前台只恢复当前实例、看门狗限频、换源退役旧解码器、切静态/空态/重置清理；串入 `npm test`。在 ZCode 4.2.0 实机上注入优化版验证通过（同一元素/进度保留、隐藏停表、连切无多余实例、静态/空态/重置无残留）。
- **实测口径**：同一会话、同一素材，A=静态封面、B=原版视频、C=优化版视频，各 3 轮交错；本机（Windows / ZCode 4.2.0 / 1920×1080 级窗口）A/B/C 的空闲与滚动帧间隔 P95 均为 16.8ms（60Hz 封顶），C 相对 B 无可见收益，30% 目标在该机无可用空间（B 本身未退化）；长任务 0、LoAF 0–3/5s。视频解码掉帧仍在（72fps 素材在 60Hz 上约 17%）。GPU 计数与“流式输出”独立工作负载未采集/未隔离，相关结论待低配机器或有流式负载的实机复测。

### 文件树吸顶遮底
- **问题**：文件树吸顶的文件夹行依赖宿主 `bg-background` 不透明遮底；所有主题路径都会把 `--color-background` 透明化让壁纸透出，虚拟列表里被压住的那一行便从吸顶标题后透出来，看起来像重影/叠字。
- **修复**：在吸顶包装层重新合成面板底色——三层叠加把有效不透明度从约 0.7 提到约 0.99；有壁纸时面板色再与黑色按 4:1 混合（MD3 浅色中性色比压暗后的壁纸更亮，裸色会读成一条亮带）；`section[data-testid="workspace-file-tree-panel"] div.sticky:has([data-testid^="workspace-file-tree-row-"])` 限定只作用于文件树。

### Prism 深色气泡
- **问题**：深色宿主下原生气泡与卡片几乎同值，气泡溶进对话背景。
- **修复**：深色模式的用户气泡改为 `primary 15% + cardSelected 80%` 的混合，仍属 Prism 的 elevation 体系但与聊天背景明显分层；浅色模式保持原 `bubble 60%` 不变。

### 设置面板
- **二级目录**：点击左侧分类时，按当前页自己的分组标题实时生成目录（不硬编码标题），并在该分类下方展开；目录点击只滚动右侧内容区（侧栏滚动位置不动），末段分组按需增加内容区底部 padding 以保证能滚到顶部；窄窗口自动改为横向换行；`MutationObserver` 跟随分组改名/隐藏/恢复。开关在「通用 → 展开二级目录」（默认开，`localStorage: zcode-beautify:subnav-expand`，跨窗口同步）。
- **分类切换动画**：旧页淡出、新页淡入（180ms）；`prefers-reduced-motion` 下降级为 110ms 纯淡入淡出，不再直接跳变；快速连续切换会先收掉上一段动画，旧页在过渡期间不可交互。
- **下拉宽度**：`.zb-ctrl` 的宽度下限原为带百分比的 `min()`（百分比不计入父级 flex 固有宽度），控件会按按钮文字收缩，把下拉框和旁边的「自定义…」挤出设置行；改为具体长度 `var(--zb-dd-width, 96px)`。
- **单滚区**：`#zb-view` 只负责布局，`#zb-body` 作为唯一滚动容器（`scrollbar-gutter: stable`），侧栏与内容区互不抢滚动。
- **测试**：`test/t11-panel-ui.ts` 新增二级目录（挂载位置、分组顺序、点击滚动、改名/隐藏同步、开关持久化）、切换动画（旧页保留到动画结束、快速切换清理）、下拉具体宽度等断言；`t12` / `t23` / `t39` 同步契约更新。

### 打包
- **问题**：bundle 的构建后清理刻意保留 `dist/mcp/chunks`（要保住刚生成的分块），历史 hash 分块因此逐次累积；本次打包一度带入 5 份 3.35MB 的 jimp 分块，插件 zip 从约 1.9MB 涨到 4.4MB。
- **修复**：bundle 前先清空 `dist/mcp/chunks`；tsc 不写该目录，esbuild 会重新生成所需分块，发布 zip 回到单份。

### macOS 兼容修复

- **问题（macOS 实测）**：README 标称支持 macOS，但有几处实际不可用——ffmpeg 只用 Windows 的 `where` 查找，装了也永远报「未检测到」，视频壁纸无法导入；面板「打开目录」写死 `explorer`，在 macOS 上 `spawn` 失败后抛出未处理的 `error` 事件，直接让 serve 退出；ZCode 装在 `~/Applications` 或自定义位置时 `launch` 找不到，报错却让用户设置 Windows 的 `ZCODE_WINDOWS_APP_INSTALL_DIR`；QuickTime 视频（iPhone 录像的 `.mov` / `.m4v`）被判为未知类型拒收。
- **修复**：非 Windows 平台直接扫描 `PATH` 查找 ffmpeg，macOS 额外探测 `/opt/homebrew/bin` 与 `/usr/local/bin`（从 Dock 启动的应用不继承终端 PATH），安装指引按平台给出 `brew install ffmpeg`；「打开目录」按平台调用 `explorer` / `open` / `xdg-open` 并监听 `error`；macOS 上新增 `ZCODE_APP_PATH` / `WORKBUDDY_APP_PATH`（指向 `.app` 或其内部可执行文件），并补查 `~/Applications`，找不到时的报错改为提示对应平台的变量名；视频壁纸新增 `.mov` / `.m4v`；`launch` 启动客户端前剔除环境里的 `ELECTRON_RUN_AS_NODE`（CLI 以 Electron 内置 Node 运行时会继承该变量，客户端会被当成纯 Node 进程启动）。Windows 分支的行为与文案逐字不变。
- **测试**：新增 `test/t40-platform-compat.ts`（注入平台参数覆盖打开目录命令、ffmpeg 查找目录、按平台的安装指引、macOS 客户端候选路径、启动环境、视频扩展名），串入 `npm test`；`t1` 增加 `.mov` / `.m4v` 用例；`t13` / `t20` / `t35` 的进程清理改为跨平台——Windows 仍用 `taskkill /T /F`，其它平台按进程组结束，修复每跑一轮 `npm test` 遗留 serve 进程的问题。macOS 上 `npm test` 全部通过；Windows 分支未在 macOS 上运行，只做了逐行核对。

## 6.5.0 — Prism 主题 · 面板双皮肤 · 轮次标题预览

### Prism 主题

- **四套固定色板**：Obsidian Dark（侧栏 `#09090B` / 画布 `#0E0E11`）、Warm Charcoal（`#10100F` / `#141413`）、Daylight Crystal（`#E8EEF6` / `#F4F7FB`）、Warm Alabaster（`#EBE6DC` / `#F6F4EE`），完整覆盖文字、边框、浮层、悬停、选中与焦点；同时输出浅色与 `.dark` 两套块，宿主切换明暗即时生效。上游联动规则：warm 在浅色端强制 alabaster；crystal/alabaster 在暗色端分别回退 obsidian/warm。
- **外观选项**：强调色（跟随模型 / 钴蓝 / 鸢尾紫 / 琥珀 / 石墨，跟随模型读取 ZCode 模型触发器，缺失回退宿主 `--color-primary`）、三档圆角、聊天/代码字体独立选择与自定义字体白名单、代码连字、环境光强度、暗色光晕风格与浓度、四档动效、首页光晕/涟漪、会话涟漪、平滑光标、侧栏紧凑、忽略系统减少动态效果；全效/专注/节能预设只改自己定义的字段。
- **组件材质**：Smoked Obsidian 半透明切面 + 1px 描边 + inset 高光覆盖侧栏、首页草稿、输入框、用户气泡、工具卡、文件变更/Diff 胶囊、代码块、菜单/弹窗与焦点环。
- **工具调用留白**：宿主的工具调用外层是无内边距的 `w-full` 包装，Prism 卡片背景紧贴摘要文字，展开后的命令正文也顶到卡片边缘；现给 `[data-testid^="chat-tool-call-block"]` 加 `padding: 6px 12px` + `box-sizing: border-box`，折叠摘要与展开输出都留出呼吸空间。
- **工具调用内层外框**：展开详情由「execute-detail 面板 → 命令/输出 pre」三层嵌套，内层 pre 原本 0 内边距且圆角 12 比外层还大。现在 detail 收敛到 10px 圆角 + 10/12 内边距；命令框与输出框改由宿主的裁剪/滚动容器承担外框（8px 圆角、命令 6/12、输出 8/12 内边距），内层 pre 透明化；输出框固定 120px 高并去掉底部渐隐遮罩，滚动条本身就是“还有内容”的提示。三层外框从外到内依次 12 / 10 / 8px，文字不再贴边。
- **输入框焦点条**：Prism 的全局 `:focus-visible` 描边会在 composer 输入框内部再画一圈主题色，看起来像输入区被颜色条包住；现在 `[data-testid="v4-composer-input"]` 与 composer 内的 `contenteditable`/`textarea` 豁免该描边，整卡自身的 focus 边框保留。
- **与既有外观的规则**：Prism 开启时跳过 Monet 取色，壁纸层、`dim`/`blur`/`sidebarDim`/会话遮罩与轮播继续工作；锁色、气泡预设、输入框透明度仍按各自优先级叠加；关闭 Prism 不改写这些字段，原效果立即恢复。
- **接入**：面板「外观 → Prism 主题」即时预览/自动保存；`/api/config`、`/api/export`、`/api/import-config`、`/api/reset`、`/api/restore` 全部走 `normalizePrism` 校验与合并；重置会备份 Prism-only 外观（无壁纸也可恢复）；CLI `--prism` / `--prism-palette` / `--prism-accent` / `--prism-corner` / `--prism-motion` / `--prism-preset`；MCP `apply_options.prism`。
- **运行时**：新增 `window.__zbPrismEngine`，负责跟随模型强调色、首页光晕 rAF、指针涟漪与平滑光标；`motionLevel=off`、系统减少动态效果或窗口隐藏时停止唯一的光晕循环，停用/重置时销毁全部监听器、定时器、覆盖层与 `data-zb-prism-*` 属性。WorkBuddy 强制停用 Prism 并隐藏面板入口。
- **测试**：`test/t39-prism.ts`（归一化/别名/字体白名单、四套色板基准色、强调色与状态色区分、壁纸/无壁纸 alpha、Monet 跳过与恢复、引擎循环停止/模型回退/销毁、面板 POST 与预设只改自身字段）；`npm test` 集成该用例。

### 面板风格切换

- **通用 → 面板外观**：新增「面板风格」切换（经典 / 新版）。经典完整还原改版前的蓝紫磨砂玻璃面板（侧栏 Beautify 品牌、emoji 导航图标、原版开关/滑杆/下拉/卡片、底部状态栏），新版沿用当前墨绿卡片式面板；切换即时生效，仅影响本插件设置面板，不改壁纸、Prism 或宿主外观。
- **实现**：面板脚本同时注入两份样式表，经典皮肤是叠在新版之上的覆盖层，通过 `<style media>` 即时开关，不重建 DOM、不丢焦点/滚动/打开中的下拉。导航图标、折叠箭头、侧栏品牌、页头与页脚用共存标记按皮肤显隐；窄窗口媒体查询在经典表末尾重新声明，避免被层叠顺序吃掉。
- **持久化**：选择存 `localStorage`（`zcode-beautify:panel-style`），与标签页/折叠状态同级；多窗口共享同一存储区，切换通过 `storage` 事件同步到其他窗口已打开的面板。
- **测试**：`test/t11-panel-ui.ts` 新增静态契约（第二样式表、双图标、切换控件）与行为用例（默认新版、切换/回切、localStorage 持久化、跨窗口 storage 同步、状态栏提示）。

### 轮次标题预览改版

- **触发范围**：对话左侧轮次刻度（`v4-turn-navigator-item-*`）打开的悬停卡改用新皮肤，侧栏会话行的悬停卡保持原样；通过卡片上的 `zbc-hov-turn` 类限定新版布局与样式，不重做共享逻辑。
- **视觉**：无头部紧凑列表，约 400px（`min(400px, 100vw - 16px)`），行高 34px；浮层背景/正文/强调色全部走宿主 popover 令牌，配 1px 细边与柔和阴影，浅色、深色与高反差壁纸下都可读；超长中文、命令与路径单行省略。
- **轮次匹配**：用刻度的 `data-turn-id` 匹配列表项的 `mid`，匹配行显示 3px 窄色条 + 淡底色并滚动到可见窗口中央；同一会话内移到另一枚刻度时卡片不重建、不重新请求，标记随刻度更新；匹配不到时沿用默认（最新在底部）滚动位置。最新一条 600 字重，悬停用淡底色、键盘焦点用 accent 描边，两套反馈独立。
- **键盘**：Tab 到刻度即可打开卡片（仅键盘 modality，鼠标聚焦不抢焦点），匹配行自动取得焦点；标题行是 tab 停靠点，Enter/Space 复用点击跳转，跳转后卡片保持打开；聚焦被截断的标题时在上方/下方浮出完整标题气泡（宽度/高度受限，滚动时跟随）。
- **交互保持**：点击/键盘跳转沿用原有 turn tick 机制与跨会话落地自愈；Esc、点击外部关闭、从刻度移入卡片的 180ms 宽限不变；列表旧→新排列，`sessionHoverMax` 控制可见高度（34px/行），历史轮次卡内滚动。加载/空列表/服务不可用提示保留。
- **定位**：优先在刻度右侧，空间不足翻到左侧并夹在视口内；数据加载完成、窗口缩放、锚点移动后重新校正位置，卡片与滚动区都不越出视口。
- **测试**：`test/t30-session-hover.ts` 新增同会话刻度切换、匹配行高亮与滚动、点击/Enter 跳转后卡片保留、Tab 聚焦打开与匹配行聚焦、侧栏开关、原生提示恢复、左右翻转/窄窗夹取/锚点移动重定位。

## 6.4.2 — 会话列表分页「显示更多」字号修复

- **问题（用户实测反馈）**：项目卡列表有时「显示更多」字体明显变大，而且贴在侧栏最左边，典型场景是列表只剩 1 条（如 4 条会话、初始显示 3 条）。实机 DOM 取证：工具条的「显示更多」「收起」是从原生按钮 `cloneNode` 来的，类名（`text-ui-base`、`ml-8.5` 等）保证 14px 字号和 34px 左缩进；但当列表总条数不超过首页条数时原生按钮从未挂载，或工具条在 render-ahead 把原生按钮消耗掉之后才重建，克隆模板为空，只能退回裸 `<button>`——没有类名，既继承列表容器的 16px（旁边的「还有 1 条」是 12px，显得格外大），又没有左边距（原生克隆按钮实测 `margin-left: 34px`，兜底按钮是 0）。
- **修复**：给无模板的兜底按钮打 `data-zb-list-fallback="1"`，并在分页样式表里用 ZCode 的令牌统一排版：`font-size: var(--text-ui-base, 14px)`、`color: var(--color-foreground-subtlest)`、悬停提亮到 `--color-foreground`，缩进与原生 `ml-8.5` 等价（`margin-left: calc(var(--spacing, 0.25rem) * 8.5)`，实测 34px），并补 `line-height: 1.5` / 透明背景 / 零内边距 / `cursor: pointer`，与原生 ghost 按钮（实机 14px / 21px 行高）一致。旧代工具条上的裸按钮在扫描时就地补标，升级后无需重载页面即可恢复。
- **顺带**：「收起」按钮克隆 MORE 时不再连带继承 `data-zb-list-more` 标记（两个按钮各归各的标记）。
- **测试**：`test/t32-list-paging.ts` 新增 C8（4 条会话、原生按钮从未挂载、仅剩 1 条场景：兜底按钮带标记、样式表命中字号与缩进、计数与 MORE 同显、末条展开后计数消失）与 C6 旧代工具条补标断言；`npm test` 全绿。
- **其它**：`LIST_PAGING_VER` 升到 `9`，已在页面上的旧代分页引擎会重新应用并补齐标记；版本号 6.4.2。

## 6.4.1 — 标题引用截断修复 + ZCode 4.0 对话列宽拖曳修复

- **问题（用户实测反馈）**：用 `使用 [$shentu-tool-script](C:\Users\…\SKILL.md) 修改配置` 作为首条消息，侧栏标题仍露出 Markdown 和本地路径。实测 ZCode 的 `session.title`（`title_source=first_input`）在 **60 字符**处硬截断并追加 `...`，落库值就是 `使用 [$shentu-tool-script](C:\\Users\\Administrator\\.zcode...`——右括号已被截掉，且 Windows 分隔符按 Markdown 转义成了双反斜杠。原实现只匹配完整的 `[label](dest)`，所以该标题没有被转换；标题节点本身是正常处理的（同列表里的完整文件引用都有胶囊）。
- **修复**：把同一套 mention 语法（`zbTcLinkPart`）复用到标题末尾的截断链接（`TC_LINK_CUT`）。被截断的链接只要标签是 `$技能` 或目标仍像本地路径（盘符 / `file://` / 绝对或相对路径），就按原规则渲染成技能或文件胶囊；`...` 视为 ZCode 的省略号而不是路径，继续显示在胶囊之后。悬停提示把双反斜杠还原为单反斜杠，并补 `…` 表示路径不完整。完整链接、Web 链接、目录等原有分支保持不变；技能胶囊沿用现有 `TC_SVG.skill` 图标、`--color-skill-node-foreground` 颜色和 `Shentu Tool Script` 名称格式。
- **开关**：仍由「标题引用与 goal 标记」控制（默认开）；关闭后逐字恢复 ZCode 原始标题（含被截断的 Markdown）。
- **ZCode 4.0 对话列宽拖曳修复（并入本版）**：4.0 把历史 / 实时 / 输入框三处列改成 `data-v4-*` 容器，旧的 `[class*="conversation:max-w-"]` 只能命中 3.x，导致 4.0 里拖拽调宽不生效。修复：`CHAT_LOOK_VER='5'`，仅聊天配置变化也走快路径并强制重挂 grips；预设与拖拽公式同时作用于 `[data-v4-timeline-content-column]` + `[data-v4-composer-dock-content]`（`:not` 排除 3.x 同名类），624px 容器断点下宽度用 `min(100%,…)`，内层 `.chat-composer-region` 解除 `max-w-2xl`；grip 定位改为聚焦 pane 的 `[data-v4-timeline-scroll]`，空会话回落到 composer dock；拖拽同时写 `--zb-chat-w` / `--zb-chat-width-pct` / `--zb-chat-inset`，按 8px 量化步进并禁用 transition，双击复位到档位，`gripCleanup` 存槽供 reset 调用。实机：预设 84rem/12rem inset → 784px、96rem/0 → 1536px、拖右 → 1488px（92.08%）、拖左 → 1584px（98.02%）、双击复位、1280 视口 84.16% → 821px、窄窗 500/700/760/1000 无溢出、<624 手柄隐藏；3.x 规则保留。
- **测试**：`test/t34-title-cites.ts` 新增截断标题回归（实际 60 字符 DOM 文本、复现输入、文件 + 技能混排、截断文件链接、截断扩展名、完整技能链接、React 标题更新、关闭后原文恢复）；`test/t38-zcode4.ts` C1–C13 重写（三列 pane 夹具 + 自造 rect）覆盖 4.0 列宽拖曳，`test/t24-drag-resize.ts` 断言 `data-zb-ver === "5"`；`npm test` 全绿。
- **其它**：`TC_VER` 升到 `5`，确保已在页面上的旧代引擎重新渲染（含截断链接的扩展名图标修复）；版本号 6.4.1。

## 6.4.0（续）— ZCode 4.0 适配与启动性能

- **ZCode 4.0 启动屏探针（用户报告「启动时壁纸盖在加载画面上」）**：4.0 的 `<body>` 在启动阶段没有 `zcode-startup*` 类，只有全屏 `#loading`，React 就绪后才加 `zcode-startup-ready`；旧探针只认 3.18 的 body 类，于是 4.0 被误判为已就绪，壁纸/面板提前约 0.44–0.50 s 画在启动画面上。新增 `core/startupProbe.ts` 统一三套探针（3.18 body 类 / 4.0 `#loading` / WorkBuddy skeleton），bootstrap 与面板共用；等待期检查合并到 32 ms 一次，避免 React 挂载时的 mutation 风暴反复 `getComputedStyle`；启动屏 15 s 未清则兜底挂载；body 尚未创建时先 arm waiter 而不是抛错。
- **startupMO 生命周期**：等待期间再次注入会替换 `pendingBootstrap`/`pendingPanel`（新代覆盖旧代，避免旧 serve 的闭包在 ready 后挂旧样式）；停用/重置脚本会断开 `startupMO`/`panelMO`、清 `pending*` 与检查定时器，并置 `window.__zcodeBeautify.disabled`，因此「等待就绪时停用」不会在 ready 后复活；重复 eval 保持 1 份壁纸/style/panel-root，`Page.reload` 重放仍恰好 1 份。
- **聊天列宽 4.0**：4.0 把 4xl/6xl 两档合并为 `@min-[624px]/conversation:max-w-xl`。新增 624px 容器档，并把拖拽/查询改用版本无关的 `[class*="conversation:max-w-"]`；3.18 的 864/1280 档保留。
- **serve 健康接口不再等 CDP**：原实现先 `await resolveCdpPort()` 再 `listen`，CDP 端口「接受连接但不响应」时 `/api/health` 要等满 3 s 探测超时（实测 3243 ms）。现在先 bind API，再后台解析内置 9229 回退；实测 236 ms。
- **自适应注入轮询**：固定 `POLL_MS=1500` 使窗口出现后最多等 1.5 s 才注入（late 场景实测 p90 1794 ms）。改为 150 ms 快轮询，所有 renderer 已持有 session 后回落 1500 ms；无目标 30 s 后回落避免空转。`Page.enable` 与 panel registration 加 4/8 s 超时，快轮询撞到尚未响应的 page target 不会卡死 poll。
- **壁纸 Monet 磁盘缓存**：每个 serve 进程原本都要 jimp 解码壁纸再提色（89 KB PNG 实测约 235–378 ms，4K 更久）。新增 `assets/<sha1>.json`（按壁纸路径 + mtime + size 失效，Theme 用缓存的 source ARGB 重建，避免 JSON 丢掉 `TonalPalette.tone()`），异步写入、LRU 12 份；缓存命中 `assetsMs` 378 → **14–16 ms**，late 注入 374 → **54 ms**。
- **设置面板首开**：FAB 点击原本同步执行 `activateSavedTab()` + `beat(true)` + `getBoundingClientRect()`（强制整面板布局），实测 90 ms。现在先切 `hidden`，双 rAF 后刷新/救回越界面板；首开 warm 311 → **96 ms**，同步 handler 0 ms，首帧绘制 89 ms（面板 `backdrop-filter` 保持原视觉）。
- **MCP 握手**：`bootstrapServe()` 从 module load 移到 `initialized` 之后（gate-off 仍在 module load 快速记日志拒绝）；host/gate/launcher/overlay 自愈不再挡 initialize。gate-on 握手 255 → **222 ms**（p90 360 → 238）。
- **4.0 兼容性核对**：CDP 主窗口 URL（`restoreSession=true`）、更新窗口排除、plugin-sandbox/resource-manager 排除；主题 `--color-*` 令牌实测生效；manifest `ui.surfaces` schema、`${CLAUDE_PLUGIN_ROOT}`/`${ZCODE_PLUGIN_DATA}`、MCP 协议 2025-11-25、Bubble Studio `ui://…` 资源；任务行/标题副本/输入框/侧栏锚点、会话分页、会话概览悬停卡、goal 标记；4.0 session/message/part（sequence）/session_target（summary_title）只读结构。
- **overlay 修复**：`overlay status --asar <path>` 之前忽略该参数（总是看真实 app.asar），现在真正使用指定路径；t37 增加「模拟客户端更新覆盖 asar → auto-heal 重新补丁 → remove 后 opt-out 阻止再次补丁」与 status --asar 断言。
- **测试**：新增 t38（4.0 启动探针/等待停用/重放幂等/列宽/manifest+surfaces/目标识别/session DB）；扩展 t37；全套 `npm test` 通过。性能数据与复现命令见 `reports/zcode4-startup-2026-11-23.md`。

## 6.4.0 — 启动 overlay：ZCode 更新 / 插件设置被清除后仍能自启

- **问题（用户实测反馈「更新之后插件不会启动」）**：ZCode 更新器会整体替换 `resources/app.asar` 并重建开始菜单快捷方式，重建后的快捷方式不再带 `--remote-debugging-port`；更新器又以 `--updated` 自行重启，正式打包版不会打开调试端口。beautify 原有的自启链依赖 ① 插件管理器 enabledPlugins 拉起 MCP → ② MCP bootstrap 在实验性 gate 开启时拉起 serve → ③ 客户端带 CDP 端口。更新/设置被清除时链上任意一环断掉，serve 就不存在，壁纸和面板都不出现；launchers 自愈只能修下一次从快捷方式启动的入口，救不了已经运行、没有调试端口的实例。本机实测：更新后桌面/开始菜单快捷方式参数为空、`experimental.enabled=false`、9223 无服务；当前进程的 9229 端口来自另一个已装 overlay 的插件（zusage）。
- **两个新命令**：
  - `/install-overlay` → `node <plugin-root>/dist/cli.js overlay install`
  - `/uninstall-overlay` → `node <plugin-root>/dist/cli.js overlay remove`
  - 另有 `overlay status` / `overlay finalize` 供诊断与手动收尾。
- **实现（参考 zcode-token-usage-statusbar）**：在 app.asar 的 `out/main/index.js` 尾部追加一行 `import("file:///…/overlay/overlay-loader.cjs")`（入口是 ESM，动态 import 兼容）。loader 在主进程 `app.ready` 之前运行：若启动命令没有 `--remote-debugging-port` 就补上（默认 9222），并探测/拉起 serve；随后完全复用现有 CDP 注入管线。loader 还读插件管理器开关（显式 false 不启动）与 `.plugin-overlay-optout`（卸载后静默），配置被清除/缺失时按未禁用处理——这正是本功能要覆盖的场景。
- **Windows 运行中替换**：命令本身在 ZCode 会话里运行，app.asar 被占用，无法原地替换。安装器把重建后的 asar 暂存为 `app.asar.beautify.tmp`，写 `overlay-pending.json` 并拉起脱离的 monitor；ZCode 完全退出（含托盘）后 monitor 原子 rename 放入。源 asar 的 size/mtime 在替换前复核，更新期间产生的过期暂存包会被丢弃。卸载同理；opt-out 标记立即生效，即使替换尚未完成，下次启动 loader 也不会动作。
- **更新后自动补丁**：首次显式安装会写 `overlay.json`（installed=true）。之后 ZCode 更新覆盖 app.asar、loader 行消失时，MCP bootstrap 检测到并拉起脱离的 `overlay install --auto --no-enable`，重新暂存补丁（按插件版本 + asar size/mtime 限频 10 分钟，避免多会话并发）。即使插件设置被清除、快捷方式参数丢失，只要插件文件仍在且宿主没有显式停用，下一次启动即可恢复。
- **安全与回滚**：overlay 只在显式执行 `/install-overlay`（或之前安装过）时写入；会修改客户端 `app.asar`（与 zusage 同类做法，可能触发杀软误报），并打开 127.0.0.1 上无鉴权的 CDP 端口。`/uninstall-overlay` 只剥离本插件自己的 loader 行（不恢复备份、不会把客户端降级到旧版本），同时写 opt-out、停 serve、清注入、关闭实验 gate 并剥离启动项 flag；壁纸等个人设置保留。
- **CLI**：`overlay install [--asar <path>] [--plugin-root <dir>] [--no-enable] [--dry-run] [--json]`、`overlay remove [--keep-experimental]`、`overlay status [--json]`、`overlay finalize`。安装器默认同时做 `enableExperimental()`（记录同意 + 修启动项 + 请求拉起 serve），`--no-enable` 供自动补丁路径使用。
- **测试**：新增 t37——合成 asar 的解析/重建（entry 注入、去重、剥离、其它文件字节与 package.json 保留、entry integrity 重算、旧路径行替换、非 asar 拒绝）、稳定运行目录同步（loader/monitor/CLI 副本、loader 的 opt-out/宿主 gate/Electron-as-Node 回退）、真实 install→idempotent→dry-run→remove→reinstall 状态机、命令文档与 MCP autoHeal 接线；全套 npm test 通过。

## 6.3.6 — 标题文件引用（标题不再露出 Markdown 原文）

- **问题（用户实测反馈）**：会话标题由 ZCode 从首条消息自动生成，消息里的文件引用会原样保留 `[穿戴引导表单.lua](./script/form/穿戴引导表单.lua)` 这样的 Markdown；消息气泡有解析器会渲染成「图标 + 文件名」胶囊，而侧栏标题（`TaskTitleOverflowText`）是纯文本组件，于是标题里露出未解析的引用原文。
- **实现**：bootstrap 新增标题引擎，按气泡同款文法（上游 `mentions/mentionMarkdown.ts`）解析每个 `[data-task-title-copy]`：文件/目录引用渲染为 material-icons 扩展名图标 + 文件名胶囊（复用气泡的 `--color-file-node-foreground` 等 token，Monet 换主题自动跟随；悬停胶囊显示真实路径），技能 / 会话 / 插件 / 子代理 / 命令 / 元素引用同样转成对应颜色与图标的胶囊，网页链接只保留标题文字。标题的文本节点**不搬家**（React 对直接子文本节点持有引用，移动会在其更新/卸载时抛 `removeChild`）——把文本置空并记住原文，React 每次改写 `nodeValue` 都由观察器接住重新渲染；关闭开关即把原文写回、移除胶囊层，重置脚本与「关于页还原」同样会还原标题。
- **配置**：`chatLook.titleCites`（0/1，normalize 默认 1——存量配置不含此键，升级即开启）；面板「聊天 → 标题引用与 goal 标记」开关，MCP `apply_options` 新增 `chat_title_cites`（布尔，部分合并语义）；serve sanitize / publicConfig 经 `normalizeChatLook` 透传。
- **goal 标记（用户实测反馈）**：用 `/goal` 启动的会话，ZCode 生成的标题会丢掉命令（objective「测试」→ 标题只有「测试」），侧栏从此看不出它是 goal 会话。serve 新增 `GET /api/goal-sessions`（token 与 media 同源，只读本机 session db 的 `session_target` 表，降级返回 503 不抛错）；bootstrap 按侧栏 `data-testid` 里的 session id 给这类标题前置同款 goal 胶囊（悬停显示 `goal · 状态 · 目标摘要`）。已经以 `/goal …` 原文作标题的旧会话不会重复加标记；新建 goal 会话在侧栏出现后约 2 秒补标（未知行触发一次延迟重取），另有 15 秒轮询覆盖「会话中途才开始 goal」的情况；开关随本项总开关，关闭即恢复纯标题。
- 测试：新增 t34——normalize/payload 矩阵、jsdom 真实 bootstrap 行为（安装即转换 / React `nodeValue` 更新重渲染 / 纯文本标题零改动 / 侧栏新增行 childList 转换 / 跑马灯副本同步转换 / 目录+技能+命令+网页链接类型 / 关闭恢复原文并断开观察器 / 重置脚本还原 / goal 会话前置标记与不重复标记 / 新 goal 会话延迟补标）、真实 SQLite 的 goal 映射读取与降级，全套 npm test exit=0。
- **排版（用户实测反馈）**：会话列表分页的从属项统一改为**从属行**——「自定分页」下的「初始展开 / 每次加载」与「收起按钮」下的「一次性收回」都缩进 + 左侧引导线（首个子行走父行底部伸出的竖线、连续子项共用一条竖轨、末项止于行中线并以短横接入），标题降为 11.5px 并压暗、说明降为 10.5px，右侧开关/数字框仍与父行右对齐；显隐逻辑不变（父项关闭即整组隐藏）。
- **插件停用修复（用户实测反馈）**：在 ZCode / WorkBuddy 插件管理器里停用插件后，已注入的壁纸仍在，重启客户端后照旧出现。根因有两层：① serve 是**故意脱离** MCP 的守护进程（会话关闭后主题仍要活着），所以插件管理器停用它收不到任何信号；② 面板「停用并清理启动项」路由只做 live 清注入，`experimental.enabled` 从未落盘（注释写着"gate flip 是调用方的事"，但面板就是直接调用方），下次启动 MCP bootstrap 照常拉起 serve 并补回 CDP flag。
  修法：新增 `core/pluginGate.ts` 读宿主用户配置的 `enabledPlugins`（ZCode `~/.zcode/cli/config.json#plugins.enabledPlugins`、WorkBuddy `~/.workbuddy/settings.json#enabledPlugins`，兼容 `zcode-beautify` / `zcode-beautify-workbuddy` 两个 id；配置缺失/损坏/无条目一律 fail-open）。serve 主循环每 1.5s 检查一次，发现显式 `false` 就清掉所有 held 会话（含渲染器缓存）并退出；MCP bootstrap 在 spawn 前做同一检查，插件已停用时不再拉起 daemon、不再修启动项；已被旧会话拉起的 MCP 进程里，除只读的 `beautify_status` 与清理用的 `disable_experimental` 外，所有工具统一返回「插件已停用」。用户级 false 优先于工作区 true（daemon 是全局单进程）；工作区显式 false 同样生效。停用路由现在自己 `markExperimentalDisabled()` + `cleanupLaunchEntries()`，持久化 gate 并剥离启动项 CDP flag，再退出。
  测试：新增 t35（宿主 gate 矩阵：缺失/损坏/无关条目 fail-open、ZCode 用户级 true/false、WorkBuddy、工作区 false、用户 false 压工作区 true、env 覆盖；真实 serve 子进程宿主停用后自动 teardown 退出；真实端点停用后 `experimental.enabled=false` 落盘并退出；构建后的 MCP stdio 在「用户 false + 工作区 true」下拒绝 `apply_options` 而 `beautify_status` 仍可读），t13/t20/t26 的 serve 沙箱补宿主 gate 隔离。
- **会话概览长会话只显示最新几条修复（用户实测反馈）**：悬停会话行 / 对话区提问刻度时，长会话的概览卡只显示最新 10 条提问，更早的记录完全看不到。根因是两处把"可见行数"误当成"数据上限"：① bootstrap 的 `zbHoverFill` 先 `ps.slice(ps.length - sessionHoverMax)`（默认 10）再渲染，且没有任何"还有 N 条"提示；② serve 的会话库读取器 `MAX_PROMPTS=60` 又先截掉更早的提问（实测 84 条真实提问的会话只剩最新 10 条）。面板/MCP 文案还写着"最多显示/更早的不显示"，与代码一致但与用户预期相反。
  修法：`sessionHoverMax` 改为**卡内可见窗口高度**（按每行约 28px 换算 max-height），不再切数据——所有提问都渲染进可滚动列表，按最新一条自动落底，更早的向上滚动即可查看；服务端 `MAX_PROMPTS` 60 → 1000，超过时 `omitted` 在列表顶部提示"还有 N 条更早的提问未载入"，不再静默丢弃；行节点改用 DocumentFragment 一次挂载，避免长列表逐行 append 触发大量布局；面板「最多显示」改为「可见行数」并说明超出可滚动，MCP `chat_session_hover_max` 描述同步澄清"never a data cap"。
  测试：t30 C1d 重写——max=2 时 3 条提问全部渲染、最新仍加粗、列表窗口高度按 2 行收紧；70 条提问的夹具渲染出全部 70 行且窗口保持约 10 行高可滚动；Part D 新增 70 条真实提问的假库会话，断言读取器返回全部 70 条、`omitted=0`、最早/最新均在（防 `MAX_PROMPTS` 回退成 60）。
- **启用插件后仍不启动修复（用户实测反馈）**：在插件管理器里重新启用插件并重启 ZCode 后，壁纸和面板仍然不出现。原因是插件管理器只控制 MCP/命令/技能是否加载；壁纸注入由独立的实验性 CDP opt-in 控制，而此前点过「停用并清理启动项」已经把 `experimental.enabled` 落成 false 并从快捷方式剥离了 `--remote-debugging-port`。启用插件不会自动重新打开这个安全开关，重启后 ZCode 自然也没有 9222 端口可连，serve 于是永远连不上。
  修法：serve 启动时不再死盯配置端口——`resolveCdpPort` 先试 9222，失败后对 ZCode 探测它**未打包开发版内置的 9229 调试端口**（`packages/desktop/src/main/index.ts` 在 `!app.isPackaged` 时固定打开），命中就直接注入，所以开发版用户 enable 后无需再重启即可看到面板；主循环在 CDP 掉线时会重新解析，ZCode 下次带 9222 启动或切回 9229 都能自动续上。该回退只对目标默认端口生效（`fallbackCdpPorts`；自定义 `--port` 的测试/高级用法不会误连其他活客户端），且仍受实验性 gate 约束。正式打包版没有 9229 时，仍需 `enable_experimental` 修复启动项后完整重启一次。
  本次同时把当前机器的实验 gate 重新打开（记录 consent）并修复了桌面/开始菜单/协议处理器共 5 个启动项；测试：t35 A12/A13 锁定 ZCode 回退端口 [9229] 与 WorkBuddy 无回退，全套 npm test exit=0。
- **插件管理器「关闭→再启用」后仍不启动修复（用户实测反馈）**：在插件设置里把插件关掉再打开后，面板和壁纸没有回来。根因是 ZCode **不会为已存在的会话重新拉起插件的 MCP 进程**：关闭时 serve 已按宿主开关退出；重新打开后没有新的 `bootstrapServe()` 运行，于是没人再启动 serve。另一个隐藏问题是 `cli serve` 只认 `--port`/目标默认值，忽略了配置里保存的端口——MCP 拉起 serve 时只传 `--api-port`，自定义端口会被静默改回 9222。
  修法：① serve 收到宿主关闭后不再立刻退出，而是清掉所有注入并**休眠最多 2 分钟**等待快速反向开关（`ZCODE_BEAUTIFY_HOST_DISABLE_GRACE_MS` 可调），期间保持控制 API 但无任何壁纸/面板；重开则同一个 daemon 原地恢复注入，超时才退出。② MCP 进程新增 5s 宿主复查（`watchHostReenable`）：宿主与实验 gate 都开着且 serve 不健康时重新执行 `bootstrapServe()`，覆盖超过休眠窗口、跨会话/重启的情况；健康探测与 launcher 时间戳保证多会话进程幂等，不会重复拉起或反复扫启动项。③ `cli serve` 现在按 `--port` → 配置 `port` → 目标默认 的顺序解析端口，MCP 的只传 `--api-port` 启动方式也会尊重已保存端口。
  实机验证：同一 serve pid 29168 在宿主 flag 写 false 后输出「waiting up to 2 min for re-enable」并移除 1 个窗口，写回 true 后输出「resuming injection」并重新注入面板/壁纸（panel/FAB/wallpaper 均为 true，health cdpPort=9229）。测试：t35 G1-G5（休眠→原地恢复→超时退出）、H1-H3（运行中的 MCP 在 off→on 后自动拉起 serve，且使用沙箱端口），全套 npm test exit=0。
- **「停用并清理启动项」后壁纸仍在修复（用户实测反馈）**：点击面板停止后服务确实退出了（面板显示离线），但壁纸还留在页面上。根因有三层：① 停用路由只清理 **held** 会话，held 为空/陈旧（页面重载、serve 换代）时等于什么都没清；② 主循环的 poll 每 1.5s 会重新 hold 并注入，而停用路由在清完注入后还要做启动项清理/响应，这段窗口里 poll 可以把壁纸重新画回来再退出；③ 通用 reset 只删样式/壁纸，**故意不删面板本体**，且历史上 `Page.addScriptToEvaluateOnNewDocument` 累积的旧注册会在 reload 时把壁纸重新种回来。
  修法：① 停用路由一开始就置 `shuttingDown`，poll 检测到即永久跳过，杜绝「清完又被画回去」；② 新增 `purgeLiveRenderers()`：对当前 CDP 端口上**每个正在运行的 renderer 新开一条 CDP 连接**，执行停用专用 reset，不再依赖 held 会话；③ 停用 reset 删除所有 `zcode-beautify-*` 节点（壁纸、全部样式、面板/FAB、浮层）、清掉面板定时器与 renderer 缓存，并写入持久 `zcode-beautify:disabled=1`；bootstrap 与面板脚本启动时检查该标记，标记存在就直接 return，杜绝旧注册在新代码下 reload 复活；新版 serve 注入前清标记，正常启用不受影响；④ `resetZCode` 增加 disable 模式并在 CLI/MCP 停用回退时尝试配置端口 + 9229 回退；⑤ `serve.token` 改到「确认独占 API 端口之后」才写盘——多个 MCP 进程同时拉 serve 时，落选进程不能再覆盖在跑服务的 token（否则 CLI/MCP 停用会 401）。
  实机验证：面板点停用（等价 POST）返回 `{cleared:1,purged:1}`，随后 DOM 中 wallpaper/panel/fab/style/插件节点全部为 false、`zcode-beautify:disabled=1`、css/wallpaper 缓存已清，health 9223 DOWN、gate=false，服务日志 `experimental disable — cleared 1 held session(s), purged 1 live renderer(s); stopping`。测试：t27 新增禁用 reset 标记/面板清理与 bootstrap/panel 标记守卫断言；t35 新增 D5b（fresh purge）/D5c（poll 关停闸）静态契约，全套 npm test exit=0。
- **安装记录版本漂移修复**：Route B 升级时若把当前版本文件复制进旧版本缓存目录（记录/目录名 `0.6.0`，`.zcode-plugin/plugin.json` 实为 `6.3.6`），`record-install.mjs` 现在会在写记录前识别**唯一**匹配清单版本的旧目录，先复制到同目录 stage、校验 stage 清单，再原子 rename 到版本命名目录；旧目录保留为备份，其他插件记录与 `installedAt` 不动。`--dry-run` 只打印迁移计划，多候选/目标清单不符一律 fail-closed。测试：新增 t36 20 项回归（漂移 verify/dry-run、原子迁移、幂等、其他记录保留、多候选拒绝），全套 npm test exit=0。

## 6.3.5 — 下拉选项「一点就关」修复

- **问题（用户实测反馈）**：设置里所有带选项的下拉（如「外观 → 填充方式」）点开后偶尔立刻自动关闭，来不及选择。根因是 6.1.2 自绘下拉的「滚动离开即关闭」监听挂在 document 捕获阶段且不过滤滚动来源：ZCode 聊天区在回复流式输出、悬停卡刷新等场景下会自行滚动，任意一次这类页面滚动都会把刚打开的下拉弹层关掉——而面板与弹层都是 `position:fixed`，页面滚动根本不会移动它们。
- **修复**：滚动关闭只响应**面板内部**的滚动（`#zcode-beautify-panel-root` 内，弹层自身的列表滚动除外）——只有这类滚动才会移动锚点按钮；聊天区等外部滚动不再影响已打开的弹层。
- 测试：t11 新增行为断言——点开自绘下拉后，外部容器滚动保持打开、面板主体滚动关闭（jsdom 补 `scrollIntoView` no-op）。

## 6.3.4 — 收起按钮子选项「一次性收回」

- **功能**：「聊天 → 会话列表分页」的「收起按钮」下新增子选项**「一次性收回」**（默认开启，随收起开关显隐）——是：收起一键折回初始条数（原有行为）；否：每点一次收起按「每次加载」的条数逐步收回（10→7→4…），收到初始条数后按钮消失，再展开则按钮回归。
- **实现**：配置 `listPaging.collapseAll`（0/1，normalize 默认 1；`initial=0` 随总开关失效）→ bootstrap 槽位 `listCollapseAll`，收起 handler 按槽位选择 `visible = init`（一次性）或 `visible = max(init, visible − step)`（逐步）；语义读槽位不读闭包（陈旧闭包坑同款防御）。面板「zb-list-collapseall」复选框只在自定分页+收起按钮都开启时显示；MCP `apply_options` 新增 `list_collapse_all`（布尔，部分合并语义）；serve sanitize/publicConfig/组装点经 normalize 透传。分页引擎 LIST_PAGING_VER 6 → 7。
- **顺带修复（部署演练暴露的存量缺陷）**：serve 对页面的全部 CDP evaluate **没有超时**——恰逢页面 reload 的推送会等一个永不返回的响应，把这条连接上所有后续推送（面板/用户的每次配置变更）永久卡死、poll 停摆。现给注入/推送的五处 send 全部加 8s 上限（`boundedSend`），超时即丢弃该会话连接，由下一轮 poll（1.5s 周期）重新注入自愈。
- 测试：t32 增补——normalize 矩阵（缺省=一次性 / 显式 0 逐步 / initial=0 强制关）、payload 透传、C7 行为（slot 发布 / 展开到 10 → 收起 10→7→4 / 到底后按钮隐藏 / MORE 再展开按钮回归）、面板 zb-list-collapseall 接线与推送、MCP `list_collapse_all` 断言、legacy 配置 normalize 补 collapseAll=1；全套 npm test exit=0。

## 6.3.3 — 计数改「还有 N 条」（剩余语义）

- **问题（用户实测反馈）**：6.3.1 把数字实现成了固定**总数**（共 N 条）——点击「显示更多」后数字纹丝不动，用户预期这个数字是**还没显示出来的会话数**（随展开递减），将其当成了 bug。
- **修正**：指示改读 `rows.length − visible`（原生按钮退役后全表挂载，剩余数精确）——初始「还有 31 条」，每点一次「显示更多」递减 step，**全部显示后指示与按钮一起消失**，「收起」后随隐藏行数回涨；新会话进来自动 +1。原生按钮尚在（计数未知）或剩余 0 时保持隐藏，不显示假数。面板开关文案「显示总数」→「显示剩余」；MCP `list_show_total` 字段名不变（描述改为剩余语义），配置键 `showTotal` 不变。分页引擎 LIST_PAGING_VER 5 → 6。
- 测试：t32 C6 改剩余语义断言（初始还有 8 条 / MORE 递减到还有 5 条 / 收起回涨 / 新行 +1 / **满显指示消失（MORE 与数字一起隐）** / 再收起回涨），全套 npm test exit=0。

## 6.3.2 — 显示总数排版修正

- **问题（用户截图实测）**：「共 N 条」计数 span 继承侧栏正文字号，比旁边 ghost 按钮的辅助字号偏大，且没防换行——窄侧栏列里「共 162 条」被折成两行。
- **修复**：计数内联样式改 `font-size:12px`（辅助刻度）+ `white-space:nowrap` + `flex-shrink:0`；工具条**新建**与**旧代补种**两条路径一致，且补种路径对已存在的计数节点也强制刷成当前样式（防跨代残留旧内联值）。分页引擎 LIST_PAGING_VER 4 → 5。
- 测试：t32 补两断言（新建计数 12px/nowrap、补种节点刷样）。版本四处 bump 至 6.3.2。

## 6.3.1 — 会话列表分页「显示总数」

- **功能**：「聊天 → 会话列表分页」新增「显示总数」开关（默认开启）——分页工具条在「显示更多」后面多一枚淡色「共 N 条」指示，一眼看出该列表一共有多少会话（原生按钮只有"显示更多"文案，总数从不落到 DOM）。展开到位后指示仍在（此时只有它可见），新会话进来自动刷新。
- **总数从哪来**：`ProjectTaskRows` 的 `hasMore = ordered.length > limit`——原生按钮还在时 React 只挂了部分行，DOM 上的行数小于总数，任何"数 DOM 行"的方案都会显示假数。唯一诚实通道是把 render-ahead 的目标从「visible」扩为「**到列表末尾**」：开启后首次扫描即把该列表全部会话行程序化点击载入（多余的照旧 inline 隐藏、原生按钮随即永久退役），此时挂载行数 = 真实总数，指示读取的就是这个数。副作用是列表会话行全部预挂载（隐藏行无布局成本），换来的是此后「显示更多」纯 reveal、零点击延迟；原生按钮尚在（guard 上限内没数完，现实中即超大列表）时指示保持隐藏不显示假数。
- **配置**：`listPaging.showTotal`（0/1，normalize 默认 1——存量配置不含此键，升级即视为开启；`initial=0` 时随总开关一起失效）。面板四控件随「自定分页」联动显示，推送补 `showTotal` 字段；MCP `apply_options` 新增 `list_show_total`（布尔，baseConfig 部分合并同款语义——省略保持原值）；serve sanitize/publicConfig/两处组装点经 `normalizeListPaging` 与 `payload.listPaging` 透传，无独立改动；分页引擎 LIST_PAGING_VER 2 → 3（跨代强制重扫）。
- 测试：t32 增补——normalize 矩阵（缺省=开 / 显式 0 生效 / initial=0 强制关）、payload 透传、jsdom 行为（showTotal=on：首次扫描即载满全表、隐藏行数正确、「共 12 条」随全表展开/收起往返与新会话追加而更新、showTotal=off 回归旧行为且原生按钮保留）、面板 zb-list-total 接线、MCP `list_show_total` 静态断言。

## 6.3.0 — 会话列表分页（sidebar list paging）

- **背景**：ZCode 源码 `packages/ui/src/project-sidebar/ProjectTaskRows.tsx` 把项目卡的会话列表硬编码为 `pageSize = chronological ? 20 : 5`——展开只见 5 条、每点一次「显示更多」+5、展开后无法收回（仅置顶区有 showLess）。本功能在 DOM 层重做这套分页：**初始展开条数**与**每次加载条数**都变成可配置（1-100），并提供原生没有的「收起」按钮。
- **实现**：不 patch React——超出的行写 inline `display:none`；需要更多行时**程序化点击原生「显示更多」**（render-ahead，React 自己的 limit 是唯一合法通道，离散点击同步 flush）；工具条按钮克隆原生 ghost 按钮节点（类名随版本走，主题令牌天然一致）。MutationObserver（childList + rAF 去抖 + `closest('[data-testid="virtual-project-tasks"]')` 预过滤，聊天区 100ms 耗时文本更新不触发重扫）在 React 重建（挂载/limit 增长/行替换）后自动重新收敛；全部写操作幂等（值不变不写），无回环。
- **两个关键修复**：① render-ahead 把 React limit 抬过总数后原生按钮永久卸载——此时「收起」会藏行而 MORE 判断 `Boolean(native)` 变假，隐藏行将无入口可展开；改为 `native || 有隐藏行`。② 配置变更后旧 observer 闭包拿着旧 init/step（悬停卡同款陈旧闭包坑）——配置发布到 `__zcodeBeautify.listInit/listStep/listCollapse` 槽位，闭包只读槽位；`initial` 变化还会把已展开列表的 visible 重置回新基线（state.baseInit 比对）。
- **范围与安全**：只接管 `[data-testid="virtual-project-tasks"]` 下的平铺会话列表（ManagedWorktreeCreatingRows 的 py-px 行与其同级、靠"子元素是否 py-px 行"区分，永不分页；置顶/时间线/未读区保持原生）；非 ZCode 目标强制 stock；面板非 ZCode 客户端整个聊天页随官方逻辑移除。
- **配置**：`listPaging.initial`（0 = 关，回原生 5/+5）/ `listPaging.step` / `listPaging.collapse`（收起按钮，默认开）。面板「聊天 → 会话列表分页」三数值 + 两开关即时生效（300ms 防抖，listKey 快路径不重放壁纸转场）；MCP `apply_options` 新增 `list_initial` / `list_step` / `list_collapse`；serve `sanitize` + `publicConfig` + 两处 bootstrap 组装点 + `baseConfig` 部分合并全接线；reset 脚本清理样式/工具条/标记/observer。
- **实机首测两坑（用户报告"还是默认的 5 条"暴露，均已修复 + 回归测试）**：① **发现选择器写死层级**——CollapsibleContent 在折叠/展开一个循环后会挂出额外动画包装层，列表容器从第 3 层掉到第 4 层，`> div > div` 三层选择器匹配到 pl-2 包装层（其容器子 div 被当成"行"打了 data-zb-paging），真容器永远没人管；改为深度无关判定——「直接子元素里有原生按钮」或「全部 div 子元素都是 py-px 行（工具条/空态除外）」才算容器，pl-2 因拥有非 py-px 的容器子 div 天然不合格，并在扫描时自动清除旧代误标（连带恢复被藏的行）；② **跨代早退**——serve 重启换上新代码后，页面上残留的旧一代求值留着完全相同的 css/chat/list 键，新求值在终检全等处早退、修复后的 scan 根本不运行（陈旧闭包坑的变体）；加 LIST_PAGING_VER 构建版本戳——终检与音量快路径都要求戳一致，全量应用与 listKey 快路径写回戳，观察器按 ObsStamp 跨代驱逐重绑（悬停卡 hoverTeardown 同款模式）；戳必须标识构建版本而非求值实例（后者会让同构建的每次推送都全量应用、重放壁纸转场）。
- 测试：t32（normalize / ZCode·WorkBuddy 双目标 payload / jsdom 全生命周期：render-ahead 精确页大小、原生按钮耗尽后 MORE 仍可展开、收起复位、creating 行永不误伤、二次求值换配置走快路径重置基线、initial=0 全清场、**多一层动画包装的深度 4 容器 + 误标恢复、同构建早退保快路径、陈旧戳强制重扫 + 观察器跨代驱逐** / reset / 面板 / serve·MCP·session 接线字符串断言）。

## 6.3.0 — 设置按钮自定义（FAB look）

- **功能**：右下角打开美化面板的悬浮球（默认 🎨 34px 圆球）可在「通用 → 设置按钮」换成自己的图片 / GIF 动图并调整直径（20-64px）。**纯面板侧实现**——FAB 是面板脚本自己的 DOM 节点，由 refresh() 从 /api/config 读 `fabLook` 直接内联样式（图片铺圆球 cover 裁剪、emoji 字号=直径一半），bootstrap 与主题注入完全不经手；图片上传复用 /api/spinner 上传通道（新 slot `"fab"`，落 `spinner/fab.<ext>`，同款 2MB 上限与旧变体清扫），解析走 resolveSpinnerImageRef（/media/spinner 直出带令牌 URL）。
- **三处细节**：① 大小滑条**两种模式下都可见**——否则恢复默认 🎨 后被放大过的球没有入口调回去；② `fabImageUrl` 在**存在 image ref 时就解析**（不 gate 在 image 模式上）——面板本地切模式要能即时上画，等不到 4s 心跳把推送结果带回来；③ 图片 URL 未就绪（serve 掉线/首刷前）保留 🎨 不清空——空黑球观感像坏了；离线重置恢复原生球。
- **面板锚点跟球**（用户实测反馈）：面板打开位置的 `bottom: 60px` 按 34px 原生球写死，调大球后面板底边插进球里——改为 `bottom: var(--zb-fab-panel-bottom, 60px)`，applyFabLook 按球径写变量（18px 球边距 + 直径 + 8px 间隙；34px 时恰好还原 60px）。拖拽过的面板带 inline `right/bottom:auto` 优先于变量、保持用户自选位置；「拉回视口」流程清 inline 后重新锚定、变量重新接管。实机：48px 球 → 球顶与面板底边恰 8px 无重叠，34px 还原 60px。
- **配置**：`fabLook { mode, image, size }`（normalize 镜像 chatLoadLook：image 模式无 ref 降级 default、size 钳 20-64、ref 上限同款）；面板（zb-fab-mode/-pick/-clear/-size 三控件 + 防抖推送）+ MCP `apply_options` 新增 `fab { mode, image_path, size }`（baseConfig 部分合并同款语义）+ serve sanitize/publicConfig。
- 测试：t33（normalize / serve 三处接线 / jsdom 真面板行为：图片铺球、emoji 随直径缩放、滑条即时预览不推送、恢复默认、离线还原 / MCP schema / baseConfig 合并），全套 npm test exit=0；实机 CDP：上传 slot=fab → 挂载即上图、面板切模式即时生效、48px 截图目检（红色圆测试图铺满球面）。

## 6.2.0 — 会话概览悬停卡（侧边栏 session hover preview）

- **交互**：鼠标停在侧边栏任一会话行（`[data-testid^="task-item-"]`，两种列表渲染器通吃）约 300ms，右侧弹出概览卡：该会话你发过的**每条真实提问**逐行列出（旧→新、单行截断、最新一条白色加粗）。卡片样式按用户提供的参考图重做并按 ZCode 布局取镜像——**无头部纯列表**（去掉标题行与"N 条提问·时间"元信息行）；参考应用的列表在右侧所以其内容右贴，ZCode 列表在左侧，故行**左对齐**（短句贴左、长句占满行宽后行尾省略号），每行行首一枚小灰短横线"–"作行标；**动效**——卡片弹出带 6px 上浮淡入（160ms），行悬停无底色色块、改为文字提亮（120ms 过渡）+ 一条**短指示线**（约八成行宽）随鼠标在行间滑动（140ms top 过渡），当前会话最新一条常驻一条**更长的指示线**（满行宽，悬停线短于当前线——与参考一致）；`prefers-reduced-motion` 下全部动效关闭；卡体是扁平近黑的大圆角面板（无描边；底色仍随 Monet 令牌、color-mix 压暗 16%），列表区可独立滚动（自动滚到最新）。**点击任意提问行直接落到那条提问，且点击后卡片保持显示**——预览接口为每条提问带上其源消息 id（db `message.id`），与对话概要标示（turn navigator）tick 的 `data-turn-id` 同源；点击行＝点对应 tick（原生按钮，滚动到该轮次）：当前会话立即滚过去，别的会话先走侧栏行原生 click 打开、tick 条带挂出后再落到该提问——**落点自愈**：刚打开的会话虚拟列表先是估算行高（实测 9702px 的会话首挂仅按估算渲染），首次跳转才触发真实测量，且 ZCode 的"滚动位置记忆恢复"可能迟到数秒、用过期保存位置把跳转拽到未挂载区域（= 点中间标题后主区空白的两个根因）；因此跳转后持续校验 ~10 秒，视口一旦没有内容行就重新点 tick（第二次 scrollToIndex 按真实测量落准，≤4 次），首点前还要求会话内容行已挂载；**点击不再收起卡片**——跳转后卡仍在原处，可继续点其他提问或阅读，正常关闭路径不变（移出卡片/Esc/点击别处）；若跳转后锚点行被重渲染回收（detached），滚动跟随会直接关卡而不是拿全零矩形乱摆位置；悬停行高亮反馈，加载/降级提示行不可点。移出 180ms 宽限后关闭；Esc / 点击 / 侧栏滚动立即关闭；悬停卡片本身可继续阅读不消失。全部 setTimeout 驱动——遮挡窗口里 rAF 归零的老坑不复发；监听一律 **document 捕获阶段**——ZCode 的 React 根会吞掉冒泡阶段的 mouseover/mouseout（实机首版冒泡绑定收不到事件，原生卡能开只因它挂在 React 根上）。
- **数据源**：serve 守护进程新增 `GET /api/session-preview`（?t= 令牌鉴权，CORS 同既有约定），只读打开 ZCode 本机会话库 `~/.zcode/cli/db/db.sqlite`（node:sqlite，Node ≥ 22.5；打不开/库缺失时降级为只显示完整标题的兜底卡）。真实提问的判别规则实测校准：role=user 且 part 无 `synthetic`、消息/部件都无 `runtimeMessage`、无 `visibility:"model-only"`、文本非空——613 行原始 user 消息过滤后恰好 8 条真提问，与官方渲染器的 realUser 口径一致。SQL 先按标记粗筛再 JSON 精判，万级大会话也不拖慢悬停。
- **官方卡替换**：ZCode 3.18 行悬停原生弹出工作区信息卡（`[data-testid="task-row-details"]`，同槽位同延迟，会叠卡）——本功能开启期间将其 `display:none`，关闭即恢复。
- **配置**：`chatLook.sessionHover`（0/1，默认关）+ 两个新档位——`sessionHoverSide`（0/1，默认 1：左侧任务列表的会话标题是否弹卡；关掉后侧栏恢复官方工作区悬停卡、对话区提问刻度条不受影响）与 `sessionHoverMax`（1-60，默认 10：**卡内只列出最新的 N 条提问**——按参考图改为自然收尾的短列表，更早的不进列表、不再是"N 行可见+其余滚动"的长滚动区；最新一条仍加粗垫底，极大 N 时 CSS 上限只作视口保护）。走 chatLook 通道 → 面板「聊天 → 会话概览」开关/数字框即时生效（300ms 防抖推送，不重放壁纸转场）；MCP `apply_options` 新增 `chat_session_hover` / `chat_session_hover_side` / `chat_session_hover_max`；非 ZCode 目标强制 stock。
- **令牌轮换韧性**：serve 重启会换令牌而 css/chat 指纹不变，二次注入会走早退快路径、悬停监听留在旧闭包里拿旧令牌 401——两重修复：端点写进 `window.__zcodeBeautify.previewApi` 槽位（每次求值先刷新，旧监听读槽位拿最新令牌），且早退判等加入 `PREV_API === PREVIEW_API`（令牌变化强制走全量应用，与壁纸 URL 轮换同一语义）。跨代接管按闭包身份（`hoverTeardown !== zbHoverClean` 即驱逐重绑），旧代监听不会复活。
- **实机两坑（用户首测暴露，均已修复 + 回归测试）**：① 面板开关推送走 chat 快路径时，那一代求值在快路径处提前 return、函数区下方的 `var zbHoverCache = {}` 永不执行，但监听器已绑定——悬停必抛 `undefined[id]`、卡片空壳（BUB/RECIPES 同款 var 提升坑第四次复发；状态变量全部上移到快路径之上的初始化区，t30-C6 复现"开→关→开"序列）；② **流式假滚动风暴**——会话输出期间侧边栏列表自己的 overflow 层每秒爆发 ~4 个 scroll 事件（实测 12 秒 47 个，scrollTop 恒 0 根本没滚），任何"滚动即关"的规则都会让 300ms 开卡延迟永远活不完；改为**行矩形比对**——只有真的把悬停行挪动（>2px）的滚动才关卡，风暴实测存活（18 事件下卡片保持打开），t30-C7 双向断言。
- **注入安全**：卡片全部节点用 `textContent` 构建（提问文本是用户数据，永不 innerHTML）；会话 id 从 data-testid 剥前缀后过 `^[A-Za-z0-9_-]{6,96}$` 白名单再进 SQL 参数化查询。
- 测试：t30（normalize / payload 令牌与门控 / jsdom 全行为：延迟开卡、行序与加粗、隐藏官方卡、四种关闭路径、降级兜底、开关清场、跨代重绑 / 夹具 db 读取器全断言 / serve·MCP·面板接线，含早退判等站点与模板反斜杠双写防回归）。

## 6.2.0 — 气泡工坊（Bubble Studio，MCP Apps 交互页）

- **对话内画廊**：`apply_options` 带上 `bubble` 参数且成功应用时，工具结果挂 `_meta.ui.resourceUri`（嵌套 + 扁平双键），ZCode 3.16+ 宿主直接在对话流里展开「气泡工坊」页面；旧宿主不受影响，回落为普通文字卡。
- **画廊页**（`ui://zcode-beautify/bubble-studio.html`，MCP resource，`text/html;profile=mcp-app`）：五个内置预设 + 已保存配方逐卡预览（预览用注入同源的 `--zb-bubble-*` 变量契约与 `.zb-bubble` 友好选择器，逐卡作用域隔离），点卡片选中，滑杆微调着色/圆角/宽度、切换对齐、编辑自定义 CSS，**应用到聊天**经 `apply_options` 即时生效到真实对话区。
- **配方管理**：`save_bubble_recipe`（部分 look 合并覆盖，省略字段保持原值）/ `delete_bubble_recipe` / `bubble_studio_state`（页面数据源）三个新工具；配方持久化在数据目录 `bubble-recipes.json`（上限 50，内置预设不可删）。
- **侧栏常驻入口**：`.zcode-plugin/plugin.json` 新增 `ui.surfaces`（id `bubble-studio`，会话级），插件市场/启动页可打开常驻面板。
- 页面经宿主注入的 `window.zcode` 桥回调 MCP 工具，零外部依赖单文件；widgetState 记住上次选中。
- **顺手修复存量 bug（apply_options 气泡静默失效）**：工具 schema 的 `custom_css`（snake_case）此前被 handler 原样透传进 camelCase 的 `BubbleLookConfig.customCss`——每次"应用成功"都只是把新样式存成没人读的死键，注入层永远用旧值（2026-11-11 实机事故定位：连改两次绿色气泡均无效果，磁盘里 `custom_css` 绿 / `customCss` 蓝并存）。现经 `bubbleLookPatchFromTool` 做键映射（对齐 spinner 的 `image_path→image`）；t31 C9 防回归。
- 测试：t31（清单契约 / 模板卫生 / 存储往返 / 真实 stdio 协议含 `_meta.ui` 断言 / snake→camel 映射）。

## 6.1.4 — 修复波浪图标无动画

- **根因（CSS 级联顺序坑）**：6.1.3 给点的基础规则写了 opacity:.15!important——**作者 !important 声明在级联中排在 CSS 动画之上**，关键帧的 opacity 全被冻结在 .15；且 animation 简写成 !important 后隐含 animation-delay:0s!important，把后面非重要的逐点延迟规则全部清零。九个点于是静止发暗。
- **修复**：点/中心/延迟规则全部去掉 !important（命名空间选择器本无竞争；网格与隐藏原生图形的规则保留）。实机验证：getAnimations() 全部 running、八点延迟 0~0.77s 正确、opacity 实时采样 1.0→0.15 波动。
- 测试：t29 新增级联防回归断言（点规则不得含 !important）。
## 6.1.3 — 旧版波浪图标按上游源码忠实重写

- **根因**：6.1.1 的"旧版波浪"是 @property 渐变层模拟(@radial-gradient 九块 + 注册变量驱动 alpha)——渲染出来又暗又糊、点挤成一团。对照 zai-org/ZCode 上游源码(sync a60ba6a7 的 ChatLoadingPixels + styles.css)发现真身是**九个真实 DOM 元素**各自动画 opacity+transform,而非背景渐变。
- **忠实移植**:13px 3×3 网格(gap 1.3px、圆角 1px、bg-current、色随 --color-foreground);真实 keyframes「0%,100%: opacity .15 / scale(1);35%: opacity 峰值(暗色主题=1,亮色=.75)/ scale(1.08)」、950ms ease-in-out、环序 [0,1,2,5,8,7,6,3] 逐点 110ms 延迟、中心点恒 .07——逐项与上游一致(实机 computed style 校验:dot 动画名/时长/缓动/延迟、网格轨道 3.47px、keyframes 文本全部吻合)。
- **React 重挂韧性**:9 点网格由注入器挂进 [data-chat-loading-icon] 槽位(原生粒子 SVG 隐藏);rAF 合流的 MutationObserver 监听整棵树,React 每轮重建加载行后自动重挂(实机模拟删除→400ms 内重挂 ✓)。切回新版/图片模式、default 模式与 reset 脚本都会清场(网格移除+观察器断开)。
- **顺带修复**:isDark 探测正则在 bootstrap 模板串里被反斜杠转义吃掉(s→s,模板串内反斜杠必须双写的老坑)——修复前亮色峰值 .75 恒生效。
- 测试:t29 重写 classic 断言(jsdom 预置图标槽→9 点 DOM/中心静态/ORBIT 延迟/真实 keyframes 文本/React 清场重挂/default 三重清场/reset 清场)。
## 6.1.2 — 输入框透明度语义修正 + 面板下拉框重做

- **修复：输入框透明度设 0 仍半透明**。根因有两层：① ZCode 3.18 的 `--color-input` 原生就是 `.5` alpha（壁纸桥接也保持），旧语义"0 = 原生"对用户来说就是半透明——0 应当是"不透明"；② 相对色语法 `rgb(from … r g b)` **省略 alpha 时保留源 alpha**（实测 0 档依旧 .5），必须显式 `/ 1` 才能剥掉。重定义语义：**滑杆即唯一事实来源——0 = 不透明实底，100 = 全透明，50 ≈ ZCode 原生观感**（缺省 50，6.1.1 之前的配置观感不变）；`chatlook` 样式元素改为常驻（其余特性全关时仅含 composer 规则）。
- **面板下拉框全面重做**。原生 `<select>` 的弹层列表是 OS 绘制的（系统蓝高亮、黑色箭头贴片），CSS 无法主题化。新增 `zbEnhanceSelect` 增强器：原生 select 隐藏（`display:none`）但保留全部状态与 `change` 事件——所有既有监听器零改动；自绘下拉按钮（深底、聚焦/展开蓝边、SVG 箭头展开时旋转 180°）+ 定位弹层（毛玻璃深底、10px 圆角、阴影、选中项左侧 2px 蓝条 + 高亮底、禁用项灰显、120ms 浮现动画、超高翻折到按钮上方）；键盘可用（Enter/↓ 展开、↑↓ 移动、Enter 选中、Esc 关闭）、外点/滚动/缩放自动关闭；按钮最小宽度按最宽选项 canvas 测量（隐藏页签也能测），`value` 属性钩子 + MutationObserver 保证 4s 心跳回显实时同步按钮文案；弹层挂 `<body>`（面板 `overflow:hidden` 会裁切），重注入时清扫上一代孤儿节点。面板全部 9 个下拉框（消息流宽度 / 填充方式 / 气泡预设 / 运行中图标 / 加载图标 / 轮播特效等）统一生效。

## 6.1.1 — ZCode 3.18 适配 + 会话底部加载图标 / 输入框透明度 / 壁纸库列表高度

> 背景：ZCode 3.18.0 更新后实测（CDP 实机 + 解包对比）——注入引擎、面板、聊天气泡、运行中图标的选择器全部仍然有效；3.16→3.18 的 DOM 变化集中在三处：会话列表行 hover 令牌从 `--color-surface-hover` 改名为 `--color-hover`、会话底部"工作中"行的加载图标从 3×3 像素波浪点阵换成品牌色粒子 SVG、输入框从 textarea 改为 contenteditable（`[data-testid="v4-composer-input"]`，外壳 `[data-composer-layout]` 读 `var(--color-input)`）。

- **3.18 适配（壁纸取色跟随 hover）**：ZCode 3.18 的会话列表行 hover 改用 `--color-hover` 令牌（旧名 `--color-surface-hover` 已不被行使用），壁纸 Monet 桥接在 tokens.ts 同时输出两个名字——旧版客户端不受影响，3.18 行 hover 重新跟随壁纸配色。
- **新配置 `chatLoadLook`（会话底部加载图标）**：3.18 把对话底部"工作中"行首的加载图标换成了品牌色粒子轨道 SVG（`[data-testid="chat-loading"]` 内 `[data-chat-loading-icon]`）。现在可选三种样式：
  - **新版（原生）**：保持 3.18 自带粒子不动。
  - **旧版波浪**：恢复 3.18 之前的 3×3 像素点阵波浪——纯 CSS 重建（九个 radial-gradient 网格 + 八个 `@property` 注册的数字变量驱动逐点脉冲，950ms 周期、110ms 逐点延迟、顺时针 0,1,2,5,8,7,6,3、中心点常暗），颜色跟 `--color-foreground`（即壁纸取色），不注入任何 DOM（React 高频重渲该行，DOM 手术会打架）。
  - **自定义图片**：与运行中图标同一套槽位契约（≤2MB gif/png/webp/jpeg/svg，存 `<dataDir>/spinner/spinner-loading.<ext>`，serve 媒体端点分发），可选保留旋转与 10-28px 尺寸。
  - 快路径：图标样式独立 style 元素（`-load-style`）+ `loadKey` 状态键，切换图标不再重播壁纸过渡动画；WorkBuddy 强制原生（聊天增强仍仅 ZCode）。
- **新配置 `chatLook.composerFade`（输入框透明度）**：0-100 把聊天输入框底色向透明混合——`[data-composer-layout]{background-color:color-mix(in srgb, var(--color-input) calc(100% - var(--zb-composer-fade)*1%), transparent)}`。混合的是**活令牌**：明暗主题与壁纸取色都继续生效，文字、光标、边框、焦点环不受影响。滑杆拖动走 `--zb-composer-fade` 内联变量即时预览（与聊天区遮罩同款机制）。
- **修复：壁纸库·图片列表高度不随收起自适应**。壁纸页的图片卡是页内末块、被 flex 链拉伸填满面板剩余高度，但列表本身钉在"行数偏好"的上限（默认 3 行 ×32px）——把「最近使用 / 壁纸库·动态」收起后，卡片拉高而列表不变，卡片背景在列表下方露出大片空白。现在 `sizeImagesList()` 以面板 body 剩余高度实时计算图片列表的 `max-height`，**行数偏好退化为下限**（空间不够时仍保证你设定的行数）；折叠/展开（含 180ms 折叠动画期间多帧复测）、切页、窗口缩放（ResizeObserver）、列表重渲染都会重算。
- **MCP**：`apply_options` 新增 `chat_loading_icon { mode, image_path, spin, size }` 与 `chat_composer_fade`（部分补丁语义，与气泡/运行中图标一致）；`/api/spinner` 上传端点新增 `slot: "loading"`。
- 测试：t29（normalize 钳制、payload 解析与降级、jsdom 实跑 bootstrap 断言波浪 CSS 的 @property/单条逗号动画/九块渐变/居中常暗、图片模式旋转开关、default 快路径清场、面板 UI 与 serve/MCP 接线、行数下限）；t23 补 chatLoadLook 强制原生与 composerFade 归零断言。

## 6.1.0 — 组件精修（WorkBuddy 专属）

> 背景：对 WorkBuddy 5.9.3 的界面组件做了一轮实测（asar 解包 + 运行中 CDP），确认四套样式体系并存（`--vscode-*` → `--cb-*` → `--wb-*` → `--cr-*`），且若干壳层容器直接写死颜色：`.conversation-list` 与 `.cr-input-container` 是 `rgb(31,31,31)`、输入框边框 `#333`、菜单栏文字 `rgba(228,228,228,.37)`。这些位置改 `--wb-*` 令牌无效，必须点名选择器。6.1.0 把它们收敛成一组显式开关。

- **新配置 `componentLook`（组件精修）**：`enabled` 总开关（默认 false，关闭时零注入）+ 8 个数值项 + 1 个开关：
  - 壳层：`sidebarTone` 侧栏底色浓度（0-100，与 `--wb-bg-secondary` 混合）、`menubarText` 菜单栏文字浓度（20-100）。
  - 输入框：`composerRadius`（8-40，原生 24）、`composerTone` 底色浓度（0-100）、`composerBorder` 描边浓度（0-100）。
  - 消息与工具：`toolRadius` 工具卡圆角（0-20，原生 8）、`syncCrTokens` 把 `--cr-*` 文字/链接/滚动条令牌接到 `--wb-*`（修复"半跟随"色差）。
  - 通用组件：`controlRadius` 控件圆角（覆盖 `--wb-radius-md/lg`，0-20）、`modalRadius` 弹层圆角（覆盖 `--wb-modal-radius`，8-40）。
- **注入实现**（`src/core/componentLook.ts`）：仅在 `target.tokens === "wb"` 且 `enabled` 时追加一段覆盖表，排在令牌块之后；颜色统一走 `color-mix(in srgb, var(--wb-*) N%, transparent)`，跟随明暗主题与壁纸配色，不引入新的固定色。规则带 `!important`——WorkBuddy 的暗色规则常见 `[data-theme=dark] .conversation-list`（0,2,0），只靠顺序不可靠。
- **面板**：新增「组件」页（仅 WorkBuddy 显示，ZCode 直接移除页签与面板），按「壳层 / 输入框 / 消息与工具 / 通用组件」四张卡片排列；总开关关闭时滑杆禁用，数值保留可先调好再开。保存走 `POST /api/config { componentLook }`，与气泡 / 运行中图标相同的 250ms 防抖 + 服务端回灌。
- **版本策略**：自本版起版本号固定为 `6.1.x`——功能/修复只递增第三位（6.1.1、6.1.2…），不再动主次版本号。

## 0.6.0 — 实验性 CDP 注入改为显式 opt-in

> 背景：有用户指出插件把 `--remote-debugging-port=9222` 持久化进启动快捷方式并经 CDP 注入渲染器，绕过插件 UI API，且调试端口让本机任意进程都能控制渲染器。0.6.0 据此把整条 CDP 注入链路收敛到显式 opt-in 之后，并补齐回滚与恢复文档。

- **主开关 `experimental.enabled`（默认 false）**：关闭时插件完全静默——MCP bootstrap 不再拉起 serve、不再自愈启动项；`set_background` / `import_scene_wallpaper` / `apply_options` / `refresh_theme` 返回指引文本而不执行（`beautify_status` / `reset_appearance` / `repair_launchers` 不受限——前者只读，后两者是清理方向）。开启状态记录同意元数据（`consentedAt` + `consentVersion`）。
- **存量迁移（沿用开启）**：首次加载时，配置里已有真实使用痕迹（wallpaperPath / sceneHash / 外观配置等）的老安装自动置为 enabled 并打 `migrated: true` 标记——静默关掉已生效的壁纸是更差的体验；面板「通用」页会如实显示"沿用开启状态（自动迁移，未显式确认）"并提供一键停用。全新安装默认关闭、不写配置。
- **MCP 新工具**：`enable_experimental`（记录同意 → 修复启动项 → 立即拉起服务 → 提示完全重启一次；工具调用本身即用户批准的同意时刻，description 明示 127.0.0.1 无鉴权暴露面）；`disable_experimental { clean_launchers = true }`（服务路由实时清场 → 关开关 → 从启动项剥离 flag；壁纸设置保留，重新开启即恢复）。
- **启动项可回滚**：`repairLaunchers` 新增 `action: "add" | "remove"`——remove 用同一批扫描位置（用户级 .lnk + HKCU 处理器）剥离 `--remote-debugging-port=<任意端口>`（`\s*--remote-debugging-port=\d+` 正则 + Trim，引号与 `%1` 占位符原样保留）；MCP `repair_launchers` 与 CLI `repair-launchers --remove` 透出。flag 只写在能拿回来的地方。
- **完整清场**：`buildResetScript` 现在同时清除渲染器 localStorage 里的 `zcode-beautify:css` / `:wallpaper` 自愈缓存——否则停用后重启客户端，缓存会把外观原样带回来。serve 新增 `POST /api/experimental/disable`（token 门禁）：清全部持有会话（含缓存）→ 停轮播定时器 → 回包后进程退出（关状态下 bootstrap 不会重新拉起）；服务不在时 disable 走直连 CDP 的 resetZCode 兜底。
- **CLI**：新增 `enable` / `disable [--keep-launchers]`；`repair-launchers` 新增 `--remove`。gate 关闭时 apply/apply-scene/colors/serve 仍可用（CLI 是显式动作）但会打印一行提示。
- **面板**：「通用」页新增「实验性 CDP 注入」卡片——状态行（启用/停用 + migrated 提示）、暴露面说明、「停用并清理启动项」按钮（confirm 后走 /api/experimental/disable；服务随后退出、面板离线属预期）。
- **文档**：README（中英）新增「实验性 opt-in（CDP 注入）」一节——开启做什么、127.0.0.1 绑定但无鉴权、恢复/卸载/升级注意（ZCode 更新器重建快捷方式后自愈仅在开启时补回，关闭状态任何东西都不会再写回）；INSTALL-FOR-AI 安装流程改为"先取得显式同意（enable_experimental / cli enable）再持久化 flag"，卸载一节加入必做的启动项回滚并修正"从未修改客户端文件"的表述；skill/命令文档与插件市场描述同步标注实验性与默认关闭。
- 测试：t27（新装默认关、老配置自动迁移、launchers add→remove 沙箱 .lnk/注册表往返、remove 不新增、静态契约：TOOL_NAMES/bootstrap gate/面板卡片）。

## 0.5.1 — 两侧拖拽调宽

> 参考 DeepSeek 聊天页的拖拽边条：对话列左右边缘各有一条隐形竖条，平时完全不可见，鼠标靠近时浮现一条 3px 主题色竖线（`col-resize` 光标），拖动即对称加宽/收窄中间对话列。

- **新配置 `chatLook.dragResize`（两侧拖拽调宽，默认 0=关）**：开启后 bootstrap 挂载两条 9px 定宽命中条（`position:fixed`，`z-index:40`，位于 Tailwind z-50 弹层之下），贴住对话列实时矩形左右边缘——列的位置由「输入框第一个高滚动祖先」+ 对话列类名定位（与 markChatCol 同规则），rAF 合流的 MutationObserver + 滚动容器 ResizeObserver + window resize 三路跟踪，路由切换/侧边栏开合/流式输出期间都保持贴合；非聊天路由（设置页等）自动隐藏。
- **拖拽即公式，不定值**：拖动写两个 px 变量——`--zb-chat-w`（拖拽上限）与 `--zb-chat-inset`（引擎按 `max(16px, 容器内容宽 − W)` 实时派生的两侧留白），注入的两档规则读它们：`max-width:var(--zb-chat-w,档位上限)` + `width:calc(100% - var(--zb-chat-inset,档位留白))`。留白必须随拖拽收窄：固定 24rem 留白会把 1920 窗口的列宽死顶在 `100% − 384px`，拖过去就是死区（实测发现后改为派生）。`calc(100% − inset)` 保留 ZCode 原生的窗口跟随机制（定值宽度缩小窗口必溢出，见 0.4.5 结论），派生留白 ≥16px 保证宽度永不为负；竖条位置每帧从真实 `getBoundingClientRect` 重取，与公式解耦。
- **未拖拽 = 零视觉变化**：两档 fallback 复刻原生（56rem/6rem、72rem/24rem）或当前档位（cap>0 时），开启开关后不拖拽就与原生/档位完全一致；中档规则在前、宽档在后（同特异性后者胜），元素同时携带两个类名时宽档正确接管。
- **持久化与复位（占比机制，参考 DeepSeek 的宽度记忆）**：拖拽宽度按**容器占比**（percent，0-100）存 `localStorage['zcode-beautify:chat-drag-pct']`，每次 sync 从实时容器内容宽重新派生 px——**窗口最大化/还原（以及侧边栏开合、任何容器尺寸变化）时列宽等比缩放跟随**，而不是钉死一个绝对宽度（旧 rem 方案的问题：还原后被顶满、最大化后又显得窄）。**双击竖条**清除占比回档位设置；拖动中 **Esc** 取消本次拖动；拖动对称增宽（1px 指针位移 = 2px 列宽，8px 量化步进），下限 460px，上限 = 容器内容宽 − 16px（两侧各留 16px 呼吸位）；旧 rem key（chat-drag-w）挂载时自动清除。
- **面板**：「聊天」页「聊天区」新增"两侧拖拽调宽"开关（zb-chat-drag），与流畅模式同款 pushChatLook 链路；MCP `apply_options` 新增 `chat_drag_resize` 布尔参数（部分补丁语义）。
- **拖拽性能（用户实测卡顿后修复）**：① 对话列自带 `transition-[width,max-width] duration-150`——每个宽度步都触发 150ms 动画重排、布局永不收敛，拖拽期间（html.zb-grip-active）强制 `transition:none`；② 宽度更新按 8px 指针量化（列宽 16px/步）——动态高度虚拟列表对每次宽度变化全量重测，连续 1px 更新等于每秒 60 次全量重排；③ 拖拽中竖条改**解析式贴边**（拖拽起点列矩形 + 已应用宽度直接推算边缘，零 getBoundingClientRect 强制布局），文档级 MO/RO 在拖拽期间静默（拖拽路径自持定位，回灌风暴全部跳过）；④ 移除拖拽期 `*{cursor:col-resize!important}` 全元素选择器。
- **注入引擎健壮性（实机调试发现）**：① `Page.addScriptToEvaluateOnNewDocument` 每次注入**累积注册且无法反注册**，页面一重载所有历史版本 bootstrap 依次重跑——最老版本先挂载竖条并绑定旧事件代码，后续版本见 id 已存在就跳过。竖条带 `data-zb-ver` 版本标记（GRIP_VER），最新引擎发现旧版竖条即强制重挂重绑；② Chromium 对被遮挡窗口把 rAF 节流到 0——挂载后的首次定位必须同步执行，不能只靠 rAF 合流；③ 竖条位置缓存（gripPos）必须随竖条销毁一起清空，否则重挂载后"已写过"的缓存会永久压制样式写入。
- **输入框塌缩修复（用户实测：拖动时输入框缩成 ~40px 竖条）**：根因是宽度变量被写入 `NaNpx`（多代引擎共享 `window.__zcodeBeautify` 状态、旧代观察器存活所致）——`width:calc(100% - var(--zb-chat-inset))` 遇非法 var 整条声明在计算值阶段失效退回 auto：消息列父容器是块级（auto=撑满，无症状），而**输入框 holder 的父容器是 `flex justify-center` 行（auto=按 min-content 收缩）**，于是只有输入框塌缩。四层防御：`zbGripApply` 硬门禁（非有限 px/NaN contentW 一律拒写）；每次 sync 自愈（存量非有限 var 直接移除）；GRIP_VER 重挂时**全量清场**（zbGripClean 断开旧代观察器/resize 监听/卡死的 drag 状态——卡死的 drag 会永久静默观察器并卡住变量）；pointerdown 先取消残留 drag；外加拖拽期 `min-width:460px` 字面量地板（任何垃圾值都无法再塌缩输入框）。
- **关于页「更新日志」**：插件信息卡新增「更新日志」行与 📄 按钮——弹窗（气泡编辑器同款遮罩卡片）内直接阅读随插件附带的 CHANGES.md，serve 新增 `GET /api/changelog`（token 门禁、按进程缓存一次、从插件根解析 dist/开发两种布局）；面板内置极简渲染器（先整体 HTML 转义再合成标签，h2 版本节/引导 blockquote/列表/粗体/行内码），运行版本所在小节自动打「当前版本」徽标并滚动定位；打包清单（package.mjs）补入 CHANGES.md（此前 zip 安装不含此文件）。
- 测试：t24（normalize 钳制、payload 透传、jsdom 跑真实 bootstrap：挂载/卸载与变量清理、拖拽档位 fallback 复刻档位公式、双击复位、全部关掉时整体退场）；t25 实机 E2E（走真实 /api/config：挂载贴合、合成指针拖拽、近全宽死区验证、Esc 取消、双击复位、面板开关回显、开关卸载）。

## 0.5.0 — 双客户端：WorkBuddy 支持

> 同一套注入引擎现在可以美化 **ZCode** 与 **WorkBuddy** 两个桌面客户端。目标由 `--target` 或 `BEAUTIFY_TARGET` 选择，默认仍是 ZCode（老安装零改动）。

- **目标抽象层 `src/core/target.ts`**：把"哪个客户端"收敛成一份 profile——可执行文件探测（环境变量 → 常规安装路径 → 注册表 App Paths / Uninstall `DisplayIcon` → `reg.exe` 被策略拦截时改用 PowerShell 兜底）、进程名、数据目录、渲染器 URL/标题匹配、更新窗口标记、启动附加参数、侧边栏锚点、启动屏探针、启动项修复范围。`launch.ts` / `inject.ts` / `tokens.ts` / `cdp.ts` / `launchers.ts` / `server.ts` / `mcp` / `cli` 全部改为读 profile。
- **端口隔离**：ZCode 沿用 `9222`（CDP）/ `9223`（控制 API），WorkBuddy 使用 `9333` / `9334`。`/api/health` 新增 `target` 字段，serve 自检与 MCP 自动拉起都校验目标——两个客户端同时开着时，不会把 WorkBuddy 的壁纸注进 ZCode 窗口，也不会共用同一个 serve。
- **WorkBuddy 配色映射（`--wb-*` 设计变量）**：不再套 ZCode 的 `--color-*`，改为覆盖 `--wb-bg-*`（`bg-primary` 透明、`bg-content/secondary/card/elevated/popover/modal` 按壁纸透显分级）、`--wb-color-text-*` / `--wb-text-*`、`--wb-border-*`、`--wb-color-bg-*` 控件底色，并用 MD3 primary 色阶整条重建 `--wb-palette-brand-1..10`——按钮、链接、选中态、焦点环一次性跟随壁纸。选择器用 `html[data-theme=light|dark]` / `html.cb-*`（0,1,1），稳压应用自身 `[data-theme=dark]`（0,1,0），水合重渲染也不会被盖回。
- **WorkBuddy 启动屏**：以 `#sk-overlay` / `#skeleton-root` 可见 + `#root` 空为判据，启动骨架期间不挂壁纸与面板（`startupClean` 语义不变）。
- **聊天区增强仅 ZCode**：气泡、消息流宽度、运行中图标、耗时去小数、队列遮罩绑定 ZCode 的 DOM；WorkBuddy 目标下这些配置被强制归零（避免旧配置注入无效规则），面板隐藏「聊天」页签与"更新界面显示壁纸"开关，文案统一替换为 WorkBuddy。
- **WorkBuddy 插件包**：新增 `.codebuddy-plugin/plugin.json`（`mcpServers` + `skills` + `commands`，`BEAUTIFY_TARGET=workbuddy`）与 `.codebuddy-plugin/marketplace.json`，仓库可直接作为 WorkBuddy 插件市场添加；ZCode 的 `.zcode-plugin/plugin.json` 原样保留，两个清单共存。
- **启动项修复**：`psScript` 的 exe 通配与注册表键改为按目标注入。WorkBuddy 只修快捷方式 + `workbuddy://` 深链，**不碰**其文件类型处理器（`WorkBuddy.image` / `.pdfX` 等），避免破坏"打开方式"。
- **CLI**：新增全局 `--target zcode|workbuddy|auto`，端口默认值、错误提示、`launch`/`status` 文案随目标变化。
- 测试：t23（WorkBuddy payload 变量族、无 ZCode token / 队列规则泄漏、聊天增强归零、bootstrap/面板探针与文案改写、ZCode 侧不回归）。

## 0.4.9

> 定位（官方渲染层逆向）：对话下方运行耗时行 `z5t`（`data-zcode-chat-loading-animate`，3×3 像素加载图标 + "工作中" + 等宽耗时）由格式化函数 `I5t` 生成，秒数硬编码 `toFixed(1)` 一位小数，写入一个 aria-hidden 纯文本 span，每 100ms 由 React 重写。历史/完成态耗时走另一个整秒格式化函数，本就不带小数。

- **新配置 `chatLook.hideElapsedDecimal`（耗时秒数去小数，默认 0=关）**：CSS 摸不到文本中段，bootstrap 的 `applyChatLook` 内安装 MutationObserver 实时改写——安装时全量扫一遍存量行，之后每 100ms 的 React 重写（firstChild.nodeValue 快路径）都会被再改写一次；改写保持单文本子节点形状，与 React 更新路径互相兼容，无小数时不写回（无循环）。关闭即断开观察器，下一个 tick 自动恢复原生显示。中英文格式（"1 时 17 分 53.4 秒" / "1h 17m 53.4s"）都处理；非目标文本的小数（如版本号）不受影响。
- **面板**：「聊天」页「聊天区」新增"耗时秒数去小数"开关（zb-chat-elapsed），与大会话流畅模式同款 pushChatLook 链路；MCP `apply_options` 新增 `chat_hide_elapsed_decimal` 布尔参数（部分补丁语义）。
- 测试：t22（normalize 钳制、payload 透传、jsdom 跑真实 bootstrap：安装扫除/React 式 nodeValue 改写/新挂载行/英文格式/无关文本不动/关闭断开观察器）。
- **作者信息改为 Mc-GrowlR**：关于页「作者」行、`plugin.json`/`marketplace.json`（owner+author）/`package.json` 的作者署名统一改为 fork 维护者 Mc-GrowlR（单一来源 `src/version.ts AUTHOR`）；上游仓库行、LICENSE 版权行等溯源信息保留不动。

## 0.4.8

> 定位（官方源码）：侧栏会话行左侧 16px 前置槽在 `phase=prewarming/running` 时渲染 lucide LoaderIcon（`packages/ui/src/TaskListItem.tsx` 普通列表行 + `project-sidebar/grouped/task-row.tsx` 分组行，两种渲染都锚定 `data-testid^="task-item-"`）。

- **新配置 `taskSpinnerLook`（运行中图标，默认原生）**：`mode`（default=完全不改 / image=换图）+ `image`（绝对路径，构建 payload 时解析为 serve 媒体 URL 或 data URI）+ `spin`（保留原生旋转，GIF 建议关）+ `size`（10-24px，原生 16）。
- **注入端（独立 style 元素 + fast path）**：lucide 图标用 currentColor 描边——`color:transparent` 抹掉原生字形，`background:url(...)` 在同一 svg 上画用户图，普通列表行与分组行一套选择器全覆盖；`spin=false` 时对 wrapper/svg 补 `animation:none`。换图不重放壁纸过渡（spinnerKey fast path，与 chat/bubble 同构）。
- **面板**：「聊天」页新增"运行中图标"区块——原生/自定义图片切换、📁 选图（≤2MB，gif/png/webp/jpeg/svg，经 `/api/spinner` 存入数据目录）、当前图标预览、保留旋转开关、大小滑条、✕ 恢复原生。
- **MCP**：`apply_options` 新增 `spinner`（mode/image_path/spin/size），与 bubble 同款部分补丁合并语义。
- **配套**：`/media/lib` 放行 gif/svg（svg 仅作 background-image 绘制，无脚本执行面）；上传固定名 `spinner.<ext>` 并清理旧变体防陈旧文件残留。
- **侧边栏压暗（新配置 `sidebarDim`，默认 0=关）**：桌面端侧边栏（`#sidebar`，`data-workspace-sidebar-panel`）本身无背景绘制层、壁纸直接透过——注入 `#sidebar { background: rgb(0 0 0 / a) !important }` 即在壁纸与侧栏内容之间叠一层黑纱，自动跟随侧栏宽度拖动、折叠时随 `opacity-0` 淡出。与全局 `dim` 叠加复合（只能更暗）。入口：面板「显示调节 → 画面」滑条（0-80）、MCP `apply_options.sidebar_dim`、CLI `--sidebar-dim`。
- **关于页检查更新**：serve 新增 `GET /api/update-check`——查 fork 的 GitHub Releases 最新 tag 与 `VERSION` 对比（`cmpVersion` 纯函数入 `version.ts`，GitHub API 地址从 `FORK_URL` 派生单一来源；60s 内存缓存对齐未鉴权限流；网络失败降级 `ok:false` 面板显示"检查失败"，404=尚无发布按最新处理）。面板「插件信息」卡顶部新增"版本更新"行：⟳ 检查 → 已是最新 / 发现新版本（同按钮变"打开发布页"，`window.open` 被拦截时降级为复制发布页链接，另有 ⧉ 链接按钮）。
- **修复：运行中图标污染壁纸库**——0.4.8 初版把 spinner.<ext> 写进 dataDir 根目录，而壁纸库（/api/library）扫描的正是根目录全部图片：设置图标后库里多出一张假壁纸，且上传恰好名为 spinner.jpg 的壁纸会反向覆盖图标文件。修复=文件挪入独立 `spinner/` 子目录（上传/清理/引用解析全链跟随，新增 `/media/spinner/` 媒体路径，同款防穿越白名单），serve 启动时自动迁移旧版残留（根目录 spinner.* 挪入 spinner/ 并改写 config 引用，图标无需重传）。
- **完成标志 / 错误标志可换图（taskSpinnerLook 新增 `unreadImage`/`errorImage`）**：ZCode 会话行前置槽四态（error>unread>loading>none）中，完成且有未读回复显示蓝点、出错显示红点——两者现在与"运行中"一样可换图片/GIF，三个槽位互相独立（换完成标志不需要开运行中换图）。注入：普通行锚 `data-unread-indicator`/`data-error-indicator` 属性，分组行锚 Tailwind 圆点类组合（bg-sky-500/bg-destructive+size-1.5，升级 ZCode 改类名时最坏退化回原生圆点）；圆点用"清背景色+拉伸到图标尺寸+画图"替换。上传端点 `/api/spinner` 加 `slot`（running/unread/error，固定名 spinner[-unread|-error].<ext>）；面板"运行中图标"区块新增"完成标志/错误标志"两行（各自预览/选图/✕ 恢复原生）；MCP `apply_options.spinner` 加 `unread_image_path`/`error_image_path`。
- 测试：t16（normalize 钳制、解析四分支、payload 集成、partial 合并、bootstrap 选择器/spin 开关/reset 清理、serve+MCP 接线）、t18（sidebarDim 注入断言）、t19（cmpVersion 矩阵 + serve/面板接线静态断言；t13 冒烟补端点 401/形状断言，真网络两态皆合法）、t20（spinner 隔离：迁移/库无污染/上传仅写 spinner//media 路径/防穿越）、t21（终态槽位：normalize/payload 独立解析/bootstrap 三槽规则与移除门/serve slot 分支/MCP 映射/面板行）。

## 0.4.7

> 依据卡顿分析报告（官方源码逆向 + CPU profile 实证）把官方只用于分享视图的 content-visibility 优化带给主聊天区——但用"逐行量高后再跳过"的安全形式。

- **新配置 `chatLook.perfSmooth`（大会话流畅模式，默认关）**：面板"聊天区"新增开关。开启后注入轻量引擎：滚动/DOM 空闲时对远屏外的消息行（`.history-message` / `group/assistant-turn`）**先量真实高度写入 inline `contain-intrinsic-size`，再开 `content-visibility:auto`**——视口外的行跳过绘制与布局，总高与滚动条保持精确。
- **方案迭代（实测否决了朴素做法）**：先试了全局 CSS（`contain-intrinsic-size:auto 420px`，官方分享视图同款），51MB 会话实测**虚拟化总高从 39493px 失真到 6646px（6 倍）**——动态高度虚拟化器在测量落位前读到占位值，滚动条严重失真，已否决；t12 加了防退化断言。measure-then-skip 引擎实测总高零失真（10341px 与真实一致）。
- **实测（51MB 克隆会话）**：打开→稳定 **3889ms → 2312ms（首轮 -41%）**，含缓存效应的交错复测约 -25%；受控滚动（底部 1/4 固定范围）长帧 1-3/240 帧与关闭时相当，全程滚动可在等长帧率下承载约 3 倍内容高度。
- 测试：t12（归一化/引擎结构断言/全局 CSS 防退化）、t11（开关 POST）。
- 勘误：开发中两次踩模板字符串注释反引号坑（bootstrap 内注释禁止反引号——老教训重犯）。

## 0.4.6

> 修复"自定义…"编辑器过几秒自动关闭；档位补齐窄方向。

- **修复 自定义编辑器自动关闭**：旧版"自定义…"是下拉里的一个 option，点开只是本地 UI——下一个 4s 心跳回显服务端旧值时把它顶掉。改为下拉旁「➕ 自定义…」按钮打开独立编辑行（上限/留白 + ✓ 应用 / ✕ 取消，Enter/Esc 快捷键），编辑期间心跳完全跳过回显；「✓ 应用」才推送，「✕ 取消」不推送。下拉里保留一个 disabled 的"自定义"仅作回显标记（当前值不匹配任何档位时选中）。
- **防半成品泄漏**：推送统一走"服务端宽度真值"变量（档位/应用/心跳更新），编辑器输入框里的半成品数值不再可能随遮罩滑块的推送被带出去。
- **新增三档窄宽度**：很窄 48rem / 窄 56rem / 偏窄 64rem（留白保持原生 24rem，只降上限；1920 窗口对应约 768/896/1024px）。
- 测试：t11 扩展（按钮开编辑器、编辑中心跳不重置不推送、编辑中拖遮罩滑块带服务端宽度而非编辑值、取消不推送、窄档 POST）；并补修一处既有测试脆弱性——"重开面板"测试重启了 4s beat 计时器但只在套件开头冻结过一次，宽度测试拉长时间线后一个心跳落进了气泡预览断言的窗口。
- **新增 `scripts/record-install.mjs`（安装记录写入器，防事故）**：Route B 最后一步往 `installed_plugins.json` 写记录时，手写 Windows 路径会被 JS 字符串转义吃掉反斜杠（`C:\Users\...\0.4.6` → `C:Users...<NUL>.4.6`，`\0` 变 NUL）。ZCode 会据此拼 `<installPath>.transaction.json`，Node 抛 `ERR_INVALID_ARG_VALUE: The argument 'path' ... without null bytes`，实机表现为插件列表现「已安装 0」、每个新会话顶部「初始化失败，暂时无法发送」。脚本改为：读清单 → 合并（保留其它记录与 `installedAt`）→ 校验（绝对路径 / 无 NUL / 目录存在 / `plugin.json` 版本一致）→ 备份 + 临时文件 rename 原子写 → 回读复检；`--dry-run` 只看不写、`--verify` 单独体检（含对其它插件记录的 NUL/相对路径检查，因为一条坏记录会连坐整张表）、未知参数一律拒绝（打错字绝不落进写模式）。`INSTALL-FOR-AI.md` 第 5 步与 `AGENTS.md` 同步改为「必须用脚本 / `installPath` 必须经 JSON 序列化」。

## 0.4.5

> 中间**对话列的宽度**可调；注入的是公式（rem 上限 + `calc(100% − Nrem)` 两侧留白），窗口缩放时与原生同机制跟随，永不溢出、不破坏输入栏。

- **新配置 `chatLook.widthCapRem / widthInsetRem`**（消息流宽度）：上限 0=原生（零注入）；40–120 生效，留白默认 12rem（原生 24rem）。注入按 ZCode 自身的 `@container conversation` 分档：≥1280 档改上限+留白，≥864 档只抬 4xl 上限，<864 完全原生。选择器沿用实测的 `conversation:max-w-6xl/4xl`（消息列×2+输入栏三处同步对齐）。
- **面板"聊天区"新增"消息流宽度"**：原生/宽(84:12)/更宽(90:8)/极限(100:4) 四档 + 自定义（上限/留白两个数字输入），状态回显自动落档或落自定义。
- **MCP `apply_options` 新增 `chat_width_cap_rem` / `chat_width_inset_rem`**；`session.baseConfig` 对 `chatLook` 采用与气泡一致的合并语义（只传想改的字段）。
- **测试**：t11 面板（档位点击 POST、自定义回显、服务端状态落档）、t12 管线（归一化钳制、bootstrap 结构断言——宽度保持公式而非定值）。实机验证：90:8→1440px、84:12→1344px、还原 0→1152px（1920 窗口，三处同步）。

## 0.4.4

> 气泡样式对话化：一句描述即可增改，不再需要打开面板编辑器。

- **新指令 `commands/bubble.md`（`/bubble [描述]`）**：agent 读取当前 `bubbleLook`，把描述映射为预设/圆角/宽度/对齐/染色强度；超出预设能表达的部分（指定颜色、渐变、阴影、边框等）写成 `.zb-bubble`/`.zb-bubble-row` 契约的自定义 CSS 再应用。
- **MCP `apply_options.bubble` 开放 `custom` 预设与 `custom_css` 字段**（≤8000 字符，沿用核心层既有 sanitize → 选择器重写管线）。
- **气泡字段改为合并语义**：`session.baseConfig` 把部分气泡补丁并入已存 look，只传想改的字段（此前省略字段会重置回默认值）。
- McpServer 的 version 改由 `src/version.ts` 单一来源（此前硬编码 0.4.1）。
- **测试**：`t14-bubble-merge.ts`——baseConfig 合并语义（单字段补丁不重置其余）、MCP `apply_options` 接线（只转发已传字段/custom 预设/8000 上限/version 单一来源）、`/bubble` 指令与打包清单契约、marketplace.json 版本同步（本次即抓到它停在 0.4.1 的偏差）；并入 `npm test`。

## 0.4.2

> 会话中**用户发出的消息气泡**可自定义外观；默认预设零注入，与原生完全一致。

- **新配置 `bubbleLook`**（`preset/tint/radius/width/align`）：五个预设——`accent` 主题色染色、`glass` 毛玻璃+背景模糊、`outline` 透明底描边、`flat` 扁平无边框、`default` 原生（移除全部规则）。颜色全部 `color-mix` 引用实时 `--color-*` token，Monet 换主题自动跟随，零硬编码。
- **选择器**：`[data-v4-user-input-bubble]`（v4 专属属性，不依赖 Tailwind 类名哈希）+ `[class~="group/user-row"]`（对齐镜像 2px 尾角）。长消息 120px 折叠等交互行为不动。
- **快路径**：气泡规则独立 style 元素 + `--zb-bubble-*` 变量，预设/滑杆调整不重播壁纸切换动画（与 chatLook 同构的 bubbleKey 比对）。
- **入口**：面板设置新增「聊天气泡」分区（预设下拉 + 染色/圆角/宽度滑杆 + 左右对齐，内联变量实时预览）；MCP `apply_options` 新增 `bubble` 对象字段；serve `/api/config` 接受 `bubbleLook`（sanitize 归一化）。
- **健壮性**：`injectIntoTarget` 现在检查 bootstrap 的 `exceptionDetails`（此前渲染进程抛错会被静默吞掉、applyToZCode 仍报成功）——本次开发中快路径读到未初始化变量的 bug 正是被它掩盖。`buildResetScript` 清理气泡样式元素与 bubbleKey。
- **测试**：`t8-verify-bubble.ts`（静态断言：归一化/payload/bootstrap 规则与快路径/面板/重置）+ `t9-live-bubble.ts`（对运行中 ZCode 实测：挂载/computed/染色生效断言/仅改染色不重建壁纸层/左对齐镜像/还原无残留）。
- **待发送队列**：队列卡片（`[data-testid="v4-queue"]`）底部 28px 空条与输入框顶部圆角重叠；半透明输入框会把整条透成黑带，直接裁掉又会断开两卡片。改为三层 mask——底部整条裁切 + 左右两个 16px 径向补片，只保留输入框两个上圆角外侧的角缺口：队列像卡套一样包住圆角，既无黑带也无断口。圆角/重叠量以 `--zb-queue-radius`、`--zb-queue-overlap` 暴露，便于 ZCode 改版后调整。

## 0.4.1

> 移植上游 Logocceai/zcode-beautify 0.3.3（4099c2d）的 launcher repair，替换并删除 fork 自有的 `src/core/shortcuts.ts`。合并两者之长：

- **新增 `src/core/launchers.ts`**：单个 PowerShell 脚本完成全部扫描与修复（原来每个快捷方式起一个进程）。
  - 覆盖面扩大：任意深度递归扫描；按 `.lnk` **目标**匹配 ZCode.exe（改名/中文命名不再漏）；新增 **HKCU 注册表启动项**修复——`zcode://` 协议处理器与资源管理器右键菜单（Directory/Drive 的 `ZCode.OpenInZCode`），插入位置在 exe 之后、保留 `%1` 与引号。
  - 保留 fork 优势：**OneDrive 桌面重定向**目录照扫；MCP bootstrap **每次启动自愈**（上游仅 CDP 不可达时修；而 ZCode 更新器会重建开始菜单快捷方式且不带参数——每次自愈正好对冲）。
  - 新增 `repair-launchers [--dry-run]` CLI 子命令与 `repair_launchers` MCP 工具（结构化报告：updated / already-ok / failed+原因；机器级条目只报告不修改）。
  - PowerShell 输出强制 UTF-8，中文 Windows 报错不再乱码。
- **测试**：`test/t-launchers-verify.ts` —— 28 项检查全部沙箱化（临时目录伪装 USERPROFILE/APPDATA/PUBLIC/ProgramData/OneDrive + 一次性 HKCU 测试键），不触碰真实快捷方式与 ZCode 注册表处理器；覆盖递归/中文名/OneDrive/任务栏/公共桌面/幂等/dry-run/`%1` 保留。

## 0.4.0

> 相对 0.3.1 共 82 个提交；静态壁纸与 0.3.x 既有链路保持兼容。配套 Release 附预构建 zip。

### 定时播放（多方案轮播）

- 面板「定时播放」标签：多个命名播放方案（新建/改名/两段式删除即存）；每方案独立的模式（**顺序 / 随机不连播同张 / 每日定点**）、条目与**切换特效**（fade/slide/zoom/blur/none，方案级生效）。
- 条目引用壁纸库场景（hash）或图片（路径）；壁纸下拉带缩略图并预选当前壁纸；「启用」开关即时生效；「▶ 播放」一键保存并从第一张开始；「⏭」立即切下一张。
- 支持**恢复播放位置**（resumeIndex）与**按时段生效**（每方案时间窗口，支持跨夜）；**手动切换壁纸自动暂停轮播**，重新启用时从上次位置继续。
- API：`GET/POST /api/rotation`（坏条目静默剔除、上限 20 条、时长 ≥10s）、`POST /api/rotation-next`；serve 重启后启用中的轮播自动续播。

### Wallpaper Engine 壁纸库浏览器

- 面板内浏览本机 WE 壁纸：创意工坊（`steamapps/workshop/content/431960`）与自建项目（`myprojects`），多 Steam 库扫描（含注册表 SteamPath）；**类型 / 文件夹两种视图**（文件夹视图与 WE 内部分组一致：root 只显示文件夹卡、进入后平铺、← 返回）、3 列网格、搜索、**多选批量导入**（串行队列 + 进度）、已导入角标、显示 WE 真实标题。
- 悬停预览按"各自素材优先"取最佳活媒介：视频壁纸播自己的源片；场景按需**真渲染预览**（640×360 小样，永久缓存）；其余显示 WE 自带预览图/封面；预览按自然比例定位、不越出视口。

### 导入管线（稳定性大修）

- **根因修复**：传给 WE 的必须是 `.pkg` **文件**而非壁纸目录（本机 WE 对目录输入永久黑窗）——管线自动解析并传文件。
- **黑帧门禁**：发布前检测成片亮度，黑帧永不入库（删临时件 + 明确报错）；黑帧自动重试/重开窗，最多三轮；开窗前还有窗口预检。
- **后台录制**：PrintWindow 客户区捕获（`PW_CLIENTONLY|PW_RENDERFULLCONTENT`）——渲染窗口沉底、被 ZCode 完全遮挡也能录到正确画面；帧序列 BMP→PNG（体积 ~1/10）；无任何置顶/z-order 技巧；不重启 WE 核心；settle 8s。
- 批量导入显示"第 i/N 个"；新增**录制分辨率**设置（跟随壁纸 / 1080p / 720p / 自定义）。
- 导入不再触碰用户的 WE 界面：检测到 UI 开启时明确报错并指引先关闭。
- **修复中文路径导入失败**（面板文件对话框强制 UTF-8 输出，ACP-936 系统）；`POST /api/import-scene` 支持 `maxSeconds`(5..60) 规避低内存机器 60s 循环 OOM；`/api/config` 暴露 `wallpaperPath`（仅 image 模式）供面板预选当前壁纸。

### 面板与外观

- 三标签页（**壁纸 / 定时播放 / 设置**）+ 卡片化布局；每卡独立折叠并记忆；悬停大图预览；缩略图壁纸选择器（每组独立 5 行滚动窗）；定时播放列表滚动窗。
- 设置页：显示调节（模糊 / 压暗 / 取景 cover·contain·smart / 图片缓动 Ken Burns）、**聊天界面分区遮罩**（整体压暗 / 上下端渐变蒙版 / 白纱）、昼夜护眼、显示壁纸开关、每库显示行数（3-20）、录制分辨率、配置导出/导入、最近使用 + 历史记录（20 条）。
- 启动画面选项（等 ZCode 启动完成再显示壁纸）；**ZCode 更新窗口默认保持原样**，可在设置中改为"更新界面显示壁纸"（无面板）。

### 稳定性与安全

- 控制 API 与媒体端点 **token 鉴权**（每次启动随机 token，媒体走 `?t=`）；配置**原子写入**（磁盘满不损坏旧配置）；所有子进程 `windowsHide`；导入可取消（AbortController）；并发导入唯一临时名；场景缓存 LRU 10GB。
- **切换黑闪修复**（视频合成器黑块 / 缩略图闪烁）；**8K 图片切换 5s → 13ms**（ffmpeg 预生成取色缩略图 + `/media/lib` URL 缓存 + 素材 LRU）。
- 特效偶发"像直接切换"修复：`launch` 自动禁用 Chromium 遮挡判定；媒体流错误不再崩 serve。

## 0.3.1

- **快捷方式 CDP 标志自动持久化**：新增 `src/core/shortcuts.ts`，扫描桌面（含一层子文件夹、OneDrive 重定向）、用户/全局开始菜单、任务栏固定区的 `ZCode*.lnk`，自动补 `--remote-debugging-port`；接入 `launch` 命令与 MCP bootstrap（每次 ZCode 启动自愈）。上游同名提交只有文档，此为实现。
- **serve 数据目录统一**：MCP 启动的 serve 不再继承插件级 `ZCODE_BEAUTIFY_DATA_DIR`（`<plugin>@<marketplace>` 目录），手动/自动启动共用默认数据目录——修复"重启后面板壁纸库为空"。
- **壁纸库重命名/删除**：场景条目改名存 `name.json` 附属文件（不影响缓存身份），两段式删除，正在使用的条目拒绝删除；库列表不再按 `wallpaper*` 前缀过滤（修复"重命名后图片消失"）。
- **子进程不再弹终端窗**：统一 `windowsHide`（`src/core/exec.ts` 共享 helper，替换 5 处重复包装器）。

## 功能概述

- 支持导入 Wallpaper Engine **场景壁纸**（`.pkg` 或含 `project.json` 的工坊目录）：
  WE 专属窗口渲染 → ffmpeg ddagrab 录制 → 交叉淡化无缝循环 → 本地缓存 → 注入 `<video>` 动态背景。
- 静态图片壁纸流程、面板、CLI、MCP 行为不变；场景壁纸复用同一注入层（增量字段）。

## 新增模块（src/core/）

| 文件 | 职责 |
|---|---|
| `wallpaperType.ts` | 输入类型检测（image/scene/video/web/unknown），覆盖真实工坊目录的多种 project.json 布局（含无 type/file 字段、资产在 files/ 子目录的情况） |
| `dependencyCheck.ts` | WE 检测（运行进程 → 注册表 → libraryfolders.vdf → 多盘扫描 → PATH）；ffmpeg 检测（PATH 或 `ZCODE_BEAUTIFY_FFMPEG` 环境变量覆盖，版本 ≥5.0 校验，ddagrab 需要）；安装引导文案 |
| `weLauncher.ts` | WE 专属窗口开关：`-control openWallpaper -playInWindow`；窗口等待/定位（EnumWindows 精确匹配 + SetWindowPos，实测客户区）；关闭走 `-control closeWallpaper`（spawn 句柄不可靠，仅诊断用） |
| `recorder.ts` | ddagrab 捕获（置顶窗口 → `hwdownload,format=bgra → crop → scale` → libx264）；blackdetect/signalstats 黑屏自检 |
| `loopProcessor.ts` | 无缝循环：`crossfade(尾部淡出, 开头淡入) ++ 主体` 构造，首尾帧严格相等（SSIM 实测 0.999996）；`-movflags +faststart -an` |
| `cacheManager.ts` | 内容寻址缓存（MD5 of 内容/清单 + opts），`~/.zcode/cli/plugins/data/zcode-beautify/scenes/<hash>/loop.mp4`；LRU（mtime 记账，NTFS atime 默认禁用不可依赖）10GB 上限 |
| `media.ts` | serve 模式媒体端点实现（HTTP Range 206，全区间/后缀/开区间） |
| `scenePipeline.ts` | 端到端流水线 importScene()：detect → deps → cache → open → record → loop → poster → save → LRU；每步 onProgress |

## 修改文件

- `src/core/cdp.ts`：`InjectionPayload` 新增 `videoSrc`；bootstrap 脚本支持 `<video>` 层（autoplay/loop/muted/playsinline，`document.hidden` 暂停/恢复，视频跳过 localStorage 持久化）；reset 清理 video 状态。**图片路径行为不变。**
- `src/core/inject.ts`：`BeautifyConfig` 新增 `sceneVideoUrl / mediaType / sceneHash / apiPort`；`buildPayload` 支持 video 源；新增 `buildInjectScript` 便捷封装。
- `src/core/session.ts`：`applyWallpaper` 自动识别场景输入并路由到新 `applySceneWallpaper`；`buildPayloadFromConfig` 视频分支（Monet 取色来自 poster.jpg，视频走 http 流）。图片应用逻辑等价重构（baseConfig 提取）。
- `src/core/scenePipeline.ts`：`resolveSceneInput` 接受 `.pkg`、壁纸目录、或目录内任意文件（文件对话框场景下向上查找 project.json）。
- `src/core/server.ts`：新增 `POST /api/pick-scene`（原生文件对话框，供面板「选择并导入」使用）、`POST /api/import-scene`（后台任务）、`GET /api/import-status`、`GET /api/library`（image/scene 分组）、`POST /api/apply-wallpaper`（按 hash 或 path）、`GET /media/scene/<hash>.mp4`（Range）；注入会话透传 videoSrc。
- `src/panel/panelScript.ts`：新增场景导入（「选择并导入…」按钮调起原生文件选择器 + 路径输入 + 进度条 + 失败依赖引导「已安装，重试」）、壁纸库分组列表。原有滑杆/开关不变。
- `src/cli.ts`：新增 `apply-scene` 子命令。
- `src/mcp/server.ts`：新增 `import_scene_wallpaper` 工具；`set_background` 自动识别场景输入；导出 `TOOL_NAMES` 注册表。
- `commands/beautify.md`：支持「导入场景壁纸」意图与依赖引导说明。
- `package.json`：devDependencies 增加 `tsx`（验证脚本运行器；构建产物不含）。

## 关键技术事实（详见 docs/spike-notes.md）

- crop 必须在 `hwdownload` 之后（d3d11 帧上 crop 被静默忽略）。
- ddagrab 抓合成屏幕：录制期间必须把 WE 窗口置顶。
- WE `-playInWindow` 窗口标题=参数值，但窗口归属已运行实例，关闭必须走控制命令。
- 原任务包的淡化滤镜链会丢弃 overlay 帧（overlay 随主输入结束），已替换为数学上首尾相等的构造。
- 渲染器 video 走 http://127.0.0.1 流（file:/// 不可靠、data URI 超配额）。

## 回滚方式

- 单文件独立，`git revert` 或按上表删除新增文件、还原修改文件即可。
- 缓存数据在 `~/.zcode/cli/plugins/data/zcode-beautify/scenes/`，删除该目录即完全清除动态壁纸缓存。
- 新增配置字段（mediaType/sceneHash/apiPort/sceneVideoUrl）均为可选，旧配置文件无需迁移。

## 验证

各任务验证脚本位于 `test/t*-verify.ts`（`npx tsx test/tX-verify.ts` 运行）。
T3/T4/T8 需要本机装有 Wallpaper Engine 与 ffmpeg（或设置 `ZCODE_BEAUTIFY_FFMPEG`）。
