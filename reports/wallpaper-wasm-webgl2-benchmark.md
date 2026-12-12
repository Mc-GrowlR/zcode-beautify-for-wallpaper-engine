# Rust/WASM + WebGL2 + Web Worker 动态壁纸 — 开发与基准报告

日期：2026-12-11
参考提交：`054bbc7`（v6.5.1；本轮改动未提交，工作区修改）
结论：**视频播放没有退化；WebGL2 仍无可测的模糊收益（与上一轮一致）；WASM 相对 JS Worker 显著降低粒子计算耗时（10000 粒子 5 轮中位约 2.8×），但没有带来可测的交互帧率提升。** 完整 5 对 × 30 秒协议、20 次切换计时与 30 分钟 soak 均已执行；soak 全程 P95 16.7–16.8 ms、无回退/DOM 泄漏。 因此互动粒子保持**默认关闭、手动试验**，`auto` 渲染仍走原生；普通视频不加载 WASM、不启动 Worker。

## 1. 环境与方法

| 项目 | 值 |
| --- | --- |
| 宿主 | Windows 10.0.19045 x64，AMD Ryzen 5 5600（12 线程），32 GB |
| 测试宿主 | 独立 Edge `Edg/158.0.4370.61`（一次性 profile + 随机 CDP/媒体端口）；**非 ZCode 内 Electron 实测**；30 分钟 soak 用 headless 模式（合成 GPU，仅作稳定性结论） |
| GPU | NVIDIA GeForce RTX 2060，ANGLE D3D11（NVIDIA 驱动） |
| 窗口 / DPR / 刷新率 | 1584×861 CSS、DPR 1、实测 16.7 ms/帧（60 Hz） |
| 素材 | ffmpeg testsrc2 1920×1080：30 fps / 60 fps，各 10 s H.264 |
| 固定条件 | 模糊 24 px、精度 75%、帧率不限、压暗 25%、Prism 关闭、轮播/昼夜/悬停关闭 |
| 负载 | idle / scroll / stream（10 次/秒追加）/ input（5 字/秒）；完整协议每轮 5 s 预热 + 每负载 30 s |
| 粒子 | 固定种子 `0x51ed270b`、相同指针回放（16 ms 一次的正弦轨迹）、相同绘制代码；1000 与 10000 两档 |
| 轮次 | 完整协议：B/C 与 D/E/F/G 各 **5 轮 × 30 秒**，奇偶轮反转顺序；1000 粒子另做 1 轮 × 10 秒筛选 |
| 长跑/切换 | 30 分钟 soak（headless、10000 粒子 SIMD、每 10 s 采样）；20 次壁纸切换逐次计时 |

主指标沿用同负载交互帧间隔 P95，收益线 ≥10% 且 ≥4 对方向一致；完整协议每项比较共 5 轮 × 4 负载 = **20 对**。原始聚合见 `test/out/wasm-webgl2/full-protocol-summary.json`。

## 2. 实现与关键修复

1. **首帧与布局（先修复再扩展）**：`drawFrame` 先算尺寸/分配纹理再上传绘制，首帧必有一次 `texSubImage2D` 与绘制；GPU 上限查询移到 `initGL`，层尺寸由 ResizeObserver 缓存，画布/纹理/FBO 只在尺寸变化时重建，高斯权重只在参数变化时重算；每帧不再测量 DOM、检查 FBO 或读回像素。
首帧回归：`t43` 断言首次成功进入 WebGL2 时 `uploads === 1 && frames === 1`（修复前 upload 早于 `allocFor` 会永远提前返回）；`t44` 用缺 rVFC 反例确认回退 native。
2. **Rust 内核**：`wasm/particles`（cdylib，wasm32-unknown-unknown）。导出 `zb_init/zb_step/zb_resize/zb_output_ptr/zb_output_len/zb_dispose/zb_capacity`；SoA 输出 `[x|y|intensity]` 连续存放；标量版与 `+simd128` 版分别构建，SIMD 4 粒子一组、尾部标量；`test/t46` 对拍两版与 TypeScript 参考实现，最大误差 **1.79e-7**，并验证确定性、边界、clamp、确定性输出长度。
3. **Worker**：`src/core/particleWorker.ts`，Blob Worker 中实例化 WASM；`auto` 按 SIMD→标量→JS 降级，显式后端失败报 `wasm-load-failed` 不静默切换；双缓冲 + 可转移 ArrayBuffer，WASM 线性内存不转移；主线程最多一个在途任务，按会话代号+序号丢弃过期结果。
4. **调度与绘制**：固定 1/60 s 步进，每显示帧最多补 2 步；粒子使用独立透明 WebGL2 画布 `#zcode-beautify-fx`（视频画布之上、压暗 `::after` 之下），粒子更新只清屏/画点，不重绘视频或模糊通道；隐藏立即停算，恢复不追帧。
5. **回退**：Worker 被 CSP 拒绝、初始化 5 s 超时、单步 2 s 超时、WASM 加载/实例化失败、着色器/上传/绘制失败、FX 画布上下文丢失 → 只关闭粒子，保留 WebGL2；模糊为 0 且无剩余特效 → 回原生并锁定，直到用户改动设置。不重试风暴、不放宽 CSP、不依赖 SharedArrayBuffer。

## 3. 基线复测（默认播放无退化）

1080p60、模糊 24 px、10 秒筛选：

| 组 | 引擎 | idle P95 | scroll P95 | stream P95 | input P95 | 丢帧率 |
| --- | --- | --- | --- | --- | --- | --- |
| S 静态 | native | 16.8 | 16.8 | 16.7 | 16.7 | 缺测 |
| A 原生无模糊 | native | 16.8 | 16.8 | 16.7 | 16.7 | 0.3% |
| B 原生 CSS 模糊 | native | 16.8 | 16.8 | 16.8 | 16.7 | 0.3% |
| C WebGL2 模糊 | webgl2 | 16.7 | 16.8 | 16.8 | 16.8 | 0% |

与上一轮（同机同素材）的 A/B/C 16.7–16.8 ms 完全一致：**改造没有给普通视频/模糊视频带来帧间隔退化**。WebGL2 相对 CSS 模糊在本机仍无可测收益（60 Hz 封顶）。

## 4. 完整配对协议（5 对 × 30 秒，交替次序）

每组 5 s 预热 + 4 个负载各 30 s；B/C 与 D/E/F/G 各做 5 轮，奇偶轮反转顺序（B/C：B→C、C→B、B→C、C→B、B→C；粒子：D→E→F→G、G→F→E→D、再正向/反向/正向）。所有轮次在同一台机器、同一素材（1080p60、模糊 24 px、10000 粒子、种子与指针回放固定）上串行完成。原始轮次：`bench-*-bc-r1..r5.json`、`bench-*-fx-r1a..r5b.json`；聚合：`full-protocol-summary.json`；切换：`switches-*-switches-20.json`；长跑：`soak-*-soak-30min.json`；资源采样：`resource-sample.json`。

### 4.1 B ↔ C（CSS 模糊 vs WebGL2 模糊）

| 组 | 引擎 | idle P95 | scroll P95 | stream P95 | input P95 | 丢帧率 |
| --- | --- | --- | --- | --- | --- | --- |
| B | native（CSS blur） | 16.8 | 16.8 | 16.8 | 16.8 | 0.2% |
| C | webgl2（同等模糊） | 16.8 | 16.8 | 16.8 | 16.8 | 0.1% |

20 对（5 轮 × 4 负载）P95 改善：**中位数 0.0%，1/20 为正，范围 −0.6%…+0.6%，无 >5% 退化**。按负载中位数均为 0.0%。结论：本机 60 Hz 封顶，WebGL2 模糊仍无可测帧率收益，也未退化。

### 4.2 D / E / F / G（10000 粒子，5 轮）

| 组 | 后端 | scroll P95（5 轮中位） | 内核耗时/步（5 轮中位） | Worker 往返 | 初始化 | 丢帧率 |
| --- | --- | --- | --- | --- | --- | --- |
| D | 主线程 JS | 16.8 | 0.197 ms | – | – | 0.1% |
| E | JS Worker | 16.8 | 0.178 ms | 1.001 ms | 40 ms | 0.1% |
| F | 标量 WASM Worker | 16.8 | 0.151 ms | 0.851 ms | 26 ms | 0.1% |
| G | SIMD WASM Worker | 16.8 | 0.064 ms | 1.003 ms | 53 ms | 0.1% |

20 对 P95 改善（每比较 5 轮 × 4 负载）：

| 比较 | 中位数 | 正向对数 | 范围 | >5% 退化 |
| --- | --- | --- | --- | --- |
| D→E（线程迁移） | 0.0% | 1/20 | −0.6%…+0.6% | 无 |
| E→F（标量 WASM） | 0.0% | 4/20 | 0.0%…+0.6% | 无 |
| F→G（SIMD） | 0.0% | 6/20 | −0.6%…+0.6% | 无 |

**交互帧率仍无可测收益**（未达到 10% 收益线）。计算侧：SIMD 相对 JS Worker 快 **2.78×**（0.178→0.064 ms），相对标量 WASM 快 **2.36×**；绝对值远低于 16.7 ms 帧预算。Worker 往返约 0.85–1.0 ms。

### 4.3 1000 粒子筛选（1080p30，1 轮）

| 组 | 后端 | idle P95 | scroll P95 | stream P95 | input P95 | 内核耗时/步 | Worker 往返 | 步数/10 s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D | 主线程 JS | 16.8 | 16.8 | 16.8 | 16.7 | 0.015 ms | – | 603 |
| E | JS Worker | 16.8 | 16.8 | 16.8 | 16.8 | 0.020 ms | 0.058 ms | 604 |
| F | 标量 WASM Worker | 16.8 | 16.7 | 16.8 | 16.8 | 0.024 ms | 0.048 ms | 603 |
| G | SIMD WASM Worker | 16.8 | 16.8 | 16.7 | 16.8 | 0.013 ms | 0.040 ms | 603 |

配对 D→E 0.0%（0/4）、E→F 0.0%（1/4）、F→G 0.0%（1/4）；全部未过门槛。

### 4.4 启动、切换、隐藏与故障演练

| 检查 | 结果 |
| --- | --- |
| 首次启动 → 后端就绪 | Worker+WASM 初始化 9–52 ms（包内实测 48–52 ms，含 fetch/实例化） |
| 默认关闭（真实浏览器） | 开启特效前不 fetch 任何 WASM、不建 `#zcode-beautify-fx`、状态 `off`；关闭后再次注入也不新增 WASM 请求 |
| 通用页「WASM 混合渲染」总闸 | **默认开启**；关闭后 payload 为 `master-off`：强制原生、不启动 Worker、不加载 WASM，外观/粒子设置保留，重新开启恢复（`t42` 配置/导出、`t45` 两皮肤面板断言） |
| 20 次视频切换（实机计时） | 20/20 成功；P50 **714.7 ms**、P95 **746.3 ms**（含 650 ms 切换过渡），最小 564.9 / 最大 747.2 ms；结束时 1 个 live 视频 + 1 个退役元素、GL/FX 画布各 1、粒子 ready；Worker 不因换源重启 |
| 30 分钟循环（soak） | headless、10000 粒子、SIMD、每 10 s 采样 **180 次**：P95 全程 **16.7–16.8 ms**，draw 59–60 fps，视频丢帧 0–1/10 s；JS 堆（Chromium 粗粒度 `performance.memory`）2.4 → 1.9 MB（无增长，量化误差 ±1 MB）；**0 次回退、0 次 DOM 泄漏**（始终 1 视频 + 1 GL + 1 FX）；Worker 步数稳定 ~602/10 s |
| 隐藏 / 恢复 | 隐藏期间 step 消息不再增加；恢复后继续（不追暂停帧）；`t47` 断言 |
| 双缓冲与过期结果 | 每个 step 缓冲被回收；旧 session 结果被丢弃并回收；`t47` 断言 |
| Worker 被阻断（CSP） | 特效 `failed/worker-blocked`；模糊 >0 时 WebGL2 继续，模糊=0 时回原生 |
| 初始化超时（5 s） | `worker-timeout-init`，终止 Worker，保留 WebGL2 |
| 单步超时（2 s） | `worker-timeout-step`，终止 Worker，保留 WebGL2 |
| SIMD 缺失/404（auto） | 自动回标量 WASM；两版 WASM 都失败回 JS Worker |
| 强制 SIMD 失败 | `wasm-load-failed` 明确上报，不静默切换，WebGL2 保留 |
| 粒子画布上下文丢失 | `particle-context-lost` 只关闭粒子，视频继续 |
| 重置 / 多窗口 | Worker 终止、FX 画布/程序/缓冲/监听清除、重复重置不抛错；两窗口 Worker 互不影响 |
| 产物 | plugin zip 1,990,390 B；`particles-scalar.wasm` 17,082 B、`particles-simd.wasm` 18,766 B（SHA-256 见 `dist/wasm/particles-manifest.json`） |
| 打包隔离 | 解压到临时目录的 plugin zip：serve 启动、WASM 路由 200 + `application/wasm` + SHA-256 与清单一致、注入后实际后端 `wasm-simd`、粒子计算/绘制、关闭特效保留 WebGL2 |

### 4.5 进程资源采样（G 组，10000 粒子，44 s）

| 指标 | 值 |
| --- | --- |
| Edge 进程树 | 15 个进程（浏览器/GPU/渲染/Utility） |
| CPU | 24 CPU-秒 / 44 s = **4.55% 整机（12 线程）**，约 0.55 个核 |
| 进程工作集 | 196–823 MB（含浏览器自身开销，非仅壁纸） |
| GPU 利用率（Edge 进程树合计） | 平均 **22.1%**、峰值 **28.4%**（Windows `GPU Engine` 计数器，多引擎求和） |
| GPU 3D 引擎利用率 | 平均 **11.5%**、峰值 **15.6%** |
| 驱动显存（Edge 进程树 Dedicated Usage） | 峰值 **203.8 MB** |
| GL 纹理估算（仅壁纸引擎） | 源纹理 + 2×工作纹理 = **14.4 MB**（`texBytes`） |
| 实际绘制率 | 60 fps（drawFps） |

注：资源采样用 PowerShell `Get-Counter`（每 2 s 目标间隔，实际因计数器开销约 6 s/次，44 s 共 7 个点），统计的是整个 Edge 进程树，无法把某一项归因到“壁纸/粒子/聊天 UI”；GPU 计数器为整机共享实例的进程归属值。

## 5. 三个问题的直接回答

1. **普通视频有没有额外负担？**
   **没有可测负担。** 默认 `wallpaperRender.engine=native` 且粒子关闭：不创建 Worker、不 fetch WASM（`t47` 显式断言 0 个 Worker），A/B 组帧间隔与改造前一致（16.7–16.8 ms）；视频仍只有一个解码器、一次上传/帧。WebGL2 与粒子都需要显式启用。

2. **WebGL2 是否改善了模糊视频播放？**
   **本机没有。** S/A/B/C 的 P95 全部 16.7–16.8 ms（60 Hz 封顶），与上一轮一致；模糊强度/颜色/构图对齐但帧率无可测差异。弱 GPU/高分屏需按报告末尾命令复测，**尚未验证**。

3. **相同粒子工作量下，WASM 相对 JavaScript Worker 是否值得启用？**
   **分两面：**
   - 交互帧率：**没有收益**（1000/10000 粒子；10000 粒子 5 轮 × 4 负载共 20 对，P95 中位数 0.0%，正向最多 6/20，未过 10% 收益线），因此不能宣称“更流畅”。
   - 计算负载：10000 粒子、5 轮中位数 **SIMD WASM 0.064 ms/步 vs JS Worker 0.178 ms/步（约 2.78×）**，标量 WASM 0.151 ms（约 1.18×）。若目标设备粒子数更高、CPU 更弱，WASM/SIMD 有明确的 CPU 余量价值；但本轮证据只支持“降低计算耗时”，不支持“提升交互帧率”。当前默认关闭、作为手动特效；`auto` 计算后端会在设备上优先 SIMD。

## 6. 未验证 / 剩余限制

1. **第二类硬件**（核显/另一张 GPU/另一台机器）：本机只有 RTX 2060；`auto` 渲染仍要求 ≥2 类硬件通过才可开放，当前保持关闭。
2. **真实 ZCode Electron 宿主**内的帧率/CPU：本轮为独立 Edge；打包产物已在隔离 Edge 中验证注入、WASM 路由、粒子与关闭回退。
3. **资源归因与长时内存曲线**：已采样 Edge 进程树 CPU（44 s：4.55% 整机、0.55 核）、工作集（196–823 MB）、GPU 合计 22.1%/3D 11.5%、驱动显存峰值 203.8 MB、GL 纹理 14.4 MB；但无法把占用归因到单个功能，且 30 分钟进程内存时序未按秒采样（仅 JS 堆粗粒度）。
4. **headed 30 分钟长跑**：soak 使用 headless（合成 GPU），只用于长期稳定性/泄漏结论；真实显示器上的长跑需复测。
5. **粒子画质主观评审**（形状/亮度/与壁纸配色观感）与 Windows 合成器黑闪的人眼/录像复核；自动化只能验证四角色值/边缘/黑边/通道方向。
6. **1000 粒子的完整 5×30 协议**：本轮 1000 粒子只做 1 轮 × 10 秒筛选；10000 粒子已做完整 5×30。

## 7. 复现命令

```powershell
npm run build:wasm
npm run bench:wallpaper -- --self-test

# 基线
npm run bench:wallpaper -- --media <1080p60.mp4> --groups S,A,B,C --blur 24 --seconds 10 --warmup 3 --out test/out/wasm-webgl2 --label baseline

# 粒子链（1000 / 10000）
npm run bench:wallpaper -- --media <1080p30.mp4> --groups D,E,F,G --fx-particles 1000 --blur 24 --seconds 10 --warmup 3 --out test/out/wasm-webgl2 --label p1000
npm run bench:wallpaper -- --media <1080p60.mp4> --groups D,E,F,G --fx-particles 10000 --blur 24 --seconds 30 --warmup 5 --rounds 5 --out test/out/wasm-webgl2 --label p10000-full

npm run bundle
npm test
npm run package
git diff --check
git status --short
```

原始逐轮数据：`test/out/wasm-webgl2/bench-*.json`（含环境、每组原始帧间隔、粒子步数/耗时/往返、配对与回退原因）；五轮聚合 `full-protocol-summary.json`；切换计时 `switches-*.json`；长跑 `soak-*.json`。不含令牌、完整媒体 URL 或用户路径。
