# AGENTS.md — VibeHarness

> 请阅读日报: docs\daily_reports
 并且 注意国际化

## 项目是什么

VibeHarness 是一个基于 Electron 的桌面 AI 编程工作区，使用 React 19、Vite、TypeScript 和 Bun。它由可复用 Agent 微内核/SDK、产品级 Agent Kernel、本地 BFF 服务和桌面客户端组成。产品与界面始终使用 **VibeHarness** 品牌；MewoCode 仅作为用户指定的体验与功能对标参考，不要把其名称或品牌带入产品界面。

## 硬性存储空间约束（优先保护系统盘与 C 盘）

- **任何构建、测试、安装依赖、下载、解压、缓存或临时文件操作，都必须避免耗尽存储空间，尤其是 Windows 的 C 盘。** 开始可能产生较大文件的操作前，先检查 C 盘和目标工作区所在卷的可用空间；预计操作后必须至少保留 1 GiB 可用空间。
- 项目构建产物写入工作区的 `build/`（当前工作区在 E 盘）。大型临时文件、测试产物和可控缓存优先留在工作区所在卷，并限制体积、避免重复副本；不要为了任务把大型产物或缓存写入用户配置目录或系统临时目录。
- 不下载或安装完成任务不需要的大型依赖、模型、浏览器、运行时或测试素材。复用已有资源，优先流式处理和有界缓存；确认不再需要的本轮临时产物后，只清理本轮创建且可明确识别的文件。
- **不得通过删除用户数据、会话、项目文件或既有缓存来腾空间。** 若目标卷不能保留 1 GiB 余量，先停止会继续写入的操作并改用更省空间的方案。

## 开始工作前：先读，再改

- 不要根据单个文件、截图或目录名形成片面判断。先读根目录 `README.md`、`CONTRIBUTING.md`、`docs/ARCHITECTURE.md`，再查看目标模块的入口、相邻实现、类型/接口、测试和调用方；跨层工作时追踪完整链路。
- 按现有目录布局、命名、分层、错误处理、测试和 UI 组件风格实现；优先复用已有抽象，不要另造平行体系。改动前后都检查相关源码，避免只模仿表面或破坏既有约定。
- 用户要求对标 MewoCode 的交互体验。桌面端目标是尽可能高保真地对齐其可见 UI、布局、组件组织、动画、操作方式与工作流（包括可编辑工作流界面）；同时确保功能真正接通本项目的 BFF 和 Agent Kernel。仅使用用户提供或获准使用的参考材料，不假设仓库里存在可用的参考源码；不能访问时应说明并基于可见材料实现。
- 对标不意味着改换产品身份：所有名称、文案和资产应属于 VibeHarness。不要将对标描述误写为本项目已实现或已验证的能力。

## 架构与目录边界

- `src/packages/`：通用、可复用的微内核契约和实现（system、model、tool、context、loop、runtime、sdk 等）。保持领域无关与单向依赖，不放具体厂商协议或产品 UI。
- `src/kernel/`：VibeHarness 的产品级 Agent 运行时、策略、工具、Provider、子 Agent 编排等。
- `src/server/`：本地 loopback HTTP/SSE BFF 与宿主适配；负责把桌面请求接到 Agent Runtime 及会话、审批等服务，不把核心 Agent Loop/上下文策略搬进 BFF。
- `src/client/desktop/`：Electron 主进程、Preload 和 React/Vite 桌面 UI。桌面体验是当前 UI 实现范围；mobile 暂不实现。
- `test/`、各模块内测试、`scripts/`、`docs/`：分别查看现有组织方式后再增补。测试尽量贴近实现，并补足跨层集成覆盖。
- 新增 server 代码遵循现有 TypeScript BFF 范式，保持目录职责清楚、命名一致、接口契约明确；不要绕过现有分层。
- **严禁把编译、打包或生成产物写入 `src/` 及其子目录**；使用配置的输出目录（通常为 `build/`），并留意源码洁净度检查。

## Kernel 修改门槛

- 默认不修改 `src/kernel/` 或 `src/packages/`。先尝试通过 Desktop/BFF 现有接口完成需求。
- 只有当需求确实无法通过现有接口实现，且改动能形成可复用模块、符合内核规范与依赖边界时，才考虑扩展/修改 Kernel 或 packages；“为了方便某个 UI”本身不足以成为理由。
- 修改前后检查依赖方向、契约兼容性和测试；符合上述条件而改动 Kernel/packages 时，必须在 `.codex/decisions/` 写明动机、替代方案与影响。其他涉及核心契约、跨层接口或重要行为的调整，也按 `CONTRIBUTING.md` 建议在 `.codex/decisions/` 记录简明 ADR。该条件满足时允许进行必要的内核演进。

## Agent、工具与工作流

- 子 Agent 工作流编排属于产品范围。子 Agent 的模型应继承父 Agent 的模型选择，除非现有明确设置或用户要求另有规定；保持父子任务、审批、事件和结果关联完整。
- 工作流编辑 UI 应按对标目标支持可视化编辑，并与实际运行语义一致，不能只做静态展示。
- 工具契约、实现和暴露方式应一致。需要了解工具能力时先用 `Spec` 检查；通过 `Enhance` 做可控改进时，应限于该工具支持的结构化变更，并验证结果，不要绕过权限或审批。
- 尊重工具的只读/写入/执行边界和审批要求。不要泄露密钥或凭据，不要把本地缓存、会话数据、参考源码、日志或构建产物纳入提交。

## 验证与交付

- 安装依赖：`bun install`。项目 `packageManager` 固定为 `bun@1.4.3`，贡献文档建议使用 Bun `>=1.4.3`；`package.json` 的 engines 下限目前是 `>=1.4.0`。
- 开发启动：`bun run dev`。
- 完整构建与源码洁净度检查：`bun run build`。
- 类型检查（含测试）：`bun run check:types`。
- 全量测试：`bun run test`；按需运行相关目录的 `bun test <path>`。
- 桌面 UI 或平台行为变更还应做可行的手动交互验证；说明未能验证的部分。提交前查看 `git diff`，确认改动范围、测试结果和无意生成物。
- 适当拆分提交并遵循 Conventional Commits；只有在用户/当前工作流授权且环境允许时才执行 commit 或 push，不要擅自发布。

## 指令优先级

遵守系统、开发者和当前工作流指令；再遵守用户当前请求；本文件与相关目录中更具体的 `AGENTS.md`/项目文档作为项目指导。遇到冲突或重要歧义，优先安全、可逆的做法，并在可能显著改变结果时先询问用户。

YOU NEED TO READ AGENTS.md  EVERY TIME ! SO THAT YOU'LL KNOW WHAT TO DO NEXT, BUGS WILL BE REPORT IN IT !!!!!!!!!!

YOU NEED TO READ AGENTS.md  EVERY TIME ! SO THAT YOU'LL KNOW WHAT TO DO NEXT, BUGS WILL BE REPORT IN IT !!!!!!!!!!

YOU NEED TO READ AGENTS.md  EVERY TIME ! SO THAT YOU'LL KNOW WHAT TO DO NEXT, BUGS WILL BE REPORT IN IT !!!!!!!!!!

YOU NEED TO THIS AGENTS.md  EVERY TIME ! SO THAT YOU'LL KNOW WHAT TO DO NEXT, BUGS WILL BE REPORT IN IT !!!!!!!!!!

## 持续维护记录

- `.codex/` 是本机工作记录，受 `.gitignore` 保护。不要使用 `git add -f`。`1c5bf17` 已从 `main` 当前树移除所有已跟踪的 `.codex` 文件并保留本地副本。旧提交历史仍包含这些文件，未经用户明确授权不要重写 `main` 历史或 force-push。
- 脚本迁移后入口位于 `scripts/build/`、`scripts/check/`、`scripts/package/`、`scripts/runtimes/` 和 `scripts/test/`。迁移引用已检查，Read 测试 63 项、脚本测试 19 项、文档链接检查通过。每次迁移后仍需检查 `package.json`、文档和 GitHub Actions 的入口。
- 尚未完成的产品目标包括端到端核验多模态 Read、主动上传和 `@` 文件引用；图片预览缩放已实现直接滚轮/快捷键/拖拽平移，仍需桌面交互验证。不要因局部测试通过就宣称整个目标完成。
- `1c5bf17` 的 Windows、Linux 和 macOS CI 已通过。每次推送后都要核验最新 `main` 的 CI 结果。
- 工作区仍有未提交的 Monaco 编辑器改动。先检查改动目的和相关测试，再决定是否提交，不能顺手混入无关更改。

## 本地测试记录与 GitHub 边界

- `.codex/` 是本地工作区记录目录，保持 Git 忽略状态。禁止强制添加、提交或上传 `.codex/decisions/` 中的内容到 GitHub。
- 只做测试任务时不得修改产品实现。发现缺陷后，在本文件追加简明复现步骤、期望行为、实际行为和测试证据，供实现代理处理。
- 2026-12-29 本地验收：后续 `bun run test` 完成 13 批、0 失败，跨平台环境跳过项为 8 项，构建与类型检查通过。旧日志的总通过数口径不一致，因此不再重复记录未经统一核对的总数。脚本测试 19 项通过，项目文档链接检查覆盖 10 个文档文件且通过。
- 同次构建的 Vite 告警指出多个压缩 chunk 超过 500 kB。产物探针测得 `ts.worker` 为 6.96 MB，`workspaceExtendedOfficeEditor` 为 4.08 MB。快速压缩估算中，gzip level 1 分别为 2.18 MB 与 2.02 MB，Brotli quality 3 分别为 1.43 MB 与 1.46 MB。这些结果不是构建失败，但暴露了编辑器加载体积风险。
- 2026-12-29 Workspace 图片预览缩放：普通滚轮之前只滚动视口，放大需要 Ctrl/Command 滚轮或工具栏按钮，容易被误认为缩放锁定。现改为指针位置锚定的普通滚轮缩放，补充键盘 `+` / `-` / `0` / `1`、滚动设备单位归一、1%–1600% 限幅和拖拽平移状态反馈。缩放单测 2 项通过，`bun run check:types`（包含构建和源码洁净度）通过；尚未做桌面交互手测。
- 2026-12-29 主动上传磁盘余量：附件会保存在所选工作区的 `.vibeharness/attachments/`，原有 512 MiB 单文件上限无法避免连续上传耗尽工作区所在盘。现在上传前用 `statfs` 检查目标盘容量，并为系统保留 1 GiB；容量不足或无法确认容量时拒绝上传。附件与工作区路由定向测试 16 项通过，`bun run check:types` 通过。实现未新增依赖、缓存或后台清理任务。
- 2026-12-29 Read 图像格式缺口：工作区文件类型已识别 AVIF、BMP、ICO、TIFF，但 Read 的视觉路由未覆盖它们；Electron `nativeImage` 跨平台保证范围仅 PNG/JPEG，原 TIFF 在本地 canvas 路径会报 Unsupported image type。期望这些格式进入视觉读取并在宿主不支持时可控转换，实际之前会被当作二进制文本或 TIFF 读取失败。已补扩展名路由、签名验证和模型兼容转换，并以按需 UTIF 解码器覆盖 TIFF 本地回退。当前 TIFF 读取首个 IFD，源文件上限 16 MiB、图像像素上限 40 MP。定向 Read 测试 68 项通过，完整 `bun run test` 的 13 批全部通过；构建和类型检查通过，Vite 仍报告既有大 chunk 警告。

## 持续 TypeScript 验收记录

- 2026-12-29 再次执行 `bun run test`，13/13 批次完成，0 失败；跨 Linux、macOS、Windows 原生沙箱的跳过项符合当前 Windows 运行环境。完整构建、源码洁净检查和测试 TS 检查通过。后续对 smoke 测试文件的诊断调整通过 `tsc -p tsconfig.tests.json` 与 `bun run check:types`。
- Provider 桌面 smoke 通过 OpenAI 无效 refresh token、OAuth 浏览器桥接、模型目录刷新与断连，以及 Google、Anthropic、DeepSeek 的连接/目录/断连。OAuth 测试夹具此前把 ID token `aud` 写死为 smoke client，现按授权交换请求的 `client_id` 生成；产品校验行为保持不变。
- 桌面 smoke 已覆盖并通过会话创建/切换/删除/重启、响应式输入区、工作区侧栏对话管理、插件市场、Git 暂存/工作区/提交差异与分支创建切换、工作流编辑/撤销/重做/过期响应、审批/子 Agent 权限、工具媒体和二维码预览。测试选择器已按当前 UI 结构更新，避免将陈旧选择器误报为产品缺陷。
- 记忆写入桌面 smoke 断言应基于 `VIBEHARNESS_HOME`，本测试将其设为隔离 profile 的 `data` 目录，因此记忆位于 `data/.vibeharness/memory/`，不是 profile 的 `home/`。修正测试路径后，记忆原子写入和索引检查通过。
- **Inspector 速度曲线测试假阳性已排除**：`bun test/desktop/desktopSmoke.ts --media --inspector` 的首版测试只程序化点击隐藏侧栏里的“起始页”标签，没有先打开 Inspector。后端已有 2 条有效速度记录，组件文本有“2 次模型调用”，但 Inspector/Home/speed 元素的矩形宽高全为 0，SVG 未挂载。修正测试为先点“切换检查器”并等待曲线容器有宽度后，桌面 smoke 通过，速度点与二维码预览都正常。没有证据表明当前存在产品速度曲线缺陷。
- 2026-12-29 后续定向复测：Workspace 目录经 `bun ./scripts/test/runTests.ts src/client/desktop/Workspace` 运行 13 个源码测试文件，43 项通过、0 失败；ReadTool、ReadMany、附件路由、表格视觉和 ReadState 共 7 个源码测试文件，45 项通过、0 失败。`tsc -p tsconfig.tests.json` 通过。Desktop composer smoke 通过；审批 smoke 首次因测试没有处理“启用完全访问”的安全确认框而超时，并非产品拒绝权限。补充测试步骤，在确认框出现后显式确认，再运行 `bun test/desktop/desktopSmoke.ts --approvals`，父/子 Agent 权限、确认与拒绝、记忆写入和工具媒体检查均通过。测试 helper 中重复的 approvals 条件判断已删除。
- 同次复测 `bun ./scripts/test/runTests.ts test/scripts`，19 项测试、8 个文件全部通过；其中脚本测试的隔离目录发现、打包配置、源码产物检测和文档链接覆盖正常。
- 历史全量日志 `build/logs/test-latest.log` 记录过两类非稳定问题：token replay metadata 测试曾得到 66,769 而预期 14，SSE watcher 测试丢失临时模块文件；随后单进程 Bun v1.4.3 因 OOM 崩溃，峰值 RSS 约 2.48 GiB。之后的分批全量日志无失败；本轮再以项目 runner 单独复测 token budget 与 SSE watcher，8 项全部通过。当前未复现产品缺陷。全量测试继续使用 `scripts/test/runTests.ts` 的有界串行分批，避免单进程内存累积。
- Composer smoke 曾有一次在打印断言通过后超过 45 秒未退出，且当时没有对应的 Electron 子进程；该进程由本轮中止，立即复跑约 10 秒正常结束。当前 profile 数量未增加，尚不能复现或定位根因，先作为测试运行器偶发卡住观察，不记为产品缺陷。
- **目录级 Bun 测试发现范围注意事项**：直接运行 `bun test src/client/desktop/Workspace` 会递归把 `build/sae83` 和 `build/ui-check/staged-*` 中的生成副本也当作测试，导致同一套测试被执行三次（125 pass、0 fail、37 files）。项目的 `scripts/test/runTests.ts` 会排除 `build/`，本次单目录结果为 43 项、13 文件。运行模块测试时优先使用项目 runner 或显式源码测试文件，避免重复执行已生成的副本。既有 build 内容未清理或改动。
- **已确认缺陷：长期记忆设置未同步到其他已运行工作区后端**。复现方式：两个使用相同 `memory.json` 的 Agent runtime；通过 runtime B 的 `/api/memory/settings` POST `{ "enabled": false, "autoExtract": false }` 后，在 runtime A GET 同一端点。期望 A、B 都立即返回关闭状态，实际 B 返回关闭、A 仍返回开启。隔离 TypeScript 复现输出为 `savedByWorkspaceB=false/false`、`workspaceAAfterBSave=true/true`。已在 `memorySettingsRoutes.test.ts` 增加双 runtime 回归测试，定向结果该文件 2 pass、1 fail，失败中 A 仍返回 `{ enabled: true, autoExtract: true }`。服务器启动时各自读取一次设置，POST 只更新处理请求的 runtime。未改产品实现。
- **已确认安全缺陷：桌面 Browser/Computer Host 未强制校验浏览器 Token**。`browserHost.cjs` 仅在 `options.requireAuth` 为真时拒绝缺少或错误的 `x-vibeharness-browser-token`；Electron `main.cjs` 构造 host 时未传该选项，尽管启动时会生成并传递 Token 给 Agent 服务。隔离 TypeScript 复现对 `/computer/command` 不带 Token POST 一个 `type` 操作，得到 HTTP 200 且主机回调执行 1 次。期望匿名请求得到 401 且不触发回调。桥接仅监听 loopback，但本机其他进程无需 Token 即可探测并操控桌面浏览器/Computer host。现有 browserHost 测试也断言未带 Token 的请求返回 200，因此其“authenticates commands”名称与实际覆盖相反。未改产品实现。
- **已确认缺陷：会话详情缓存失效未隔离进行中的旧请求**。复现步骤：启动 `createSessionDetailCache` 对某会话、`tail=40` 的未完成详情请求；调用 `invalidate(workspace, sessionId)`；随后对同一请求键启动运行完成后的详情刷新，再让旧请求返回。期望刷新发起新的 fetch 并缓存新会话快照；实际 `getOrStartFetch` 仍命中旧 Promise，探针输出 `fetchCalls=1`、`refreshReusedOldSnapshot=true`、`cachedUpdatedAt=old`。桌面调用链在 `main.tsx` 的 `fetchSessionDetail` 无条件写缓存，选中已缓存会话的后台刷新可能与发消息重叠；发送开始及运行完成均会 invalidate，完成后的刷新可能复用失效前的请求并把旧消息快照合并回界面。已在 `sessionCache.test.ts` 增加确定性回归测试，当前定向结果为 3 pass、1 fail，失败为 `refreshedResult.updatedAt` 实际仍是 `old` 而预期 `new`。未改产品实现。
- 本轮在新增两项回归测试前，`bun run test` 完成 13/13 批次、0 失败；构建、源码洁净检查和测试 TS 检查通过。现在运行 `bun ./scripts/test/runTests.ts src/client/desktop/Chat/sessionCache.test.ts src/server/Memory/memorySettingsRoutes.test.ts` 得到 5 pass、2 fail，分别命中已记录的缓存失效和跨 runtime 记忆设置问题。`tsc -p tsconfig.tests.json` 在新增测试后通过。Chat 目录先前 88 项通过；Browser、Approvals、Memory、REPL 定向测试 43 项通过、1 项按缺少捆绑运行时跳过。另用 TypeScript 驱动本机 Node 24 实测 persistent REPL 连续变量、表达式结果和后续 cell 正常。未启动 Electron 界面，避免打断用户。
- 本轮恢复后重跑 `bun run test`，构建缓存未命中后完整构建、GUI 类型检查、测试类型检查和源码洁净检查都通过，分批测试走到 13/13 并以退出码 1 结束。Memory 批次清楚报告 1 个失败；不从被截断的控制台输出猜测全套总失败数。定向重跑 `sessionCache.test.ts` 与 `memorySettingsRoutes.test.ts` 为 5 pass、2 fail，两个失败都可稳定复现。
- **已确认集成缺陷：Electron 未为 Browser/Computer loopback host 启用 token 鉴权**。补充的 TypeScript host 测试证明显式 `requireAuth: true` 时，无 token 的 `/browser/command` 与 `/computer/command` 都返回 401，且 Computer 回调没有执行；同时检查 `src/client/desktop/main.cjs` 的 `createBrowserHostController` 实际 options，发现没有设置 `requireAuth: true`。`browserHost.test.ts` 定向结果 6 pass、1 fail，失败正是主进程配置缺少鉴权。旧测试曾把无 token 的 `/browser/command` 200 当作成功，现改成在明确开启鉴权的 fixture 下要求 401。未改产品实现。
- 为提高缓存回归的代表性，测试现用生产同形的 `sessionCacheKey(workspace, session)::tail=40` 请求键，并先填充后失效一个缓存条目；失效后并发刷新仍复用 pending 旧 Promise，得到旧快照而非新快照。跨 runtime 记忆用例也先按服务器启动路径读取同一个设置文件，再用该设置初始化两个 runtime，结果仍证明只有执行 POST 的 runtime 更新了服务内存状态。两项断言均非默认值或键格式造成的假失败。
- 测试复核后 `bun run check:types` 通过，`build/` 构建产物与 GUI bundle 写在 E 盘；当时 C 盘余量 64.29 GiB、E 盘 119.37 GiB。GUI 打包仍发出多个压缩 chunk 大于 500 kB 的既有告警。没有使用 Computer Use，没有 commit 或 push。
- **附件 `.gitignore` 条件性缺陷已修复**。上传现在会保留既有规则并追加最终的应用隐私规则，拒绝跟随符号链接 `.gitignore`。Workspace 测试以真实 Git `check-ignore` 验证新建与既有忽略文件场景；5 项附件测试通过，全量 `bun run test` 完成 13/13 批次、0 失败。
- **PDF Read 分页提示已收紧**。模型描述明确要求选页仅用 `pages`，新调用省略 `offset/limit`；只带旧分页字段的调用仍兼容，同时发送时会明确告知行分页字段已忽略。Read、ReadMany、ReAct 定向测试 91 项通过；全量 `bun run test` 13/13 批次、0 失败。
- **Read 参数跨文件类型误报已修复**。复现方式：读取普通 Markdown/技能文件时误带 PDF 专用 `page_text_offset`。期望文件内容仍正常返回，并给出 Markdown/代码应仅用 `path`（分段时用 `offset/limit`）的示例；之前实际在读取前失败，Agent 连续重试后被 ReAct 重复调用保护拦截。现在非 PDF 与 PDF 图片模式会忽略该字段并附上用法示例，工具 schema 也明确普通文件的参数。ReadTool 定向测试 29 项通过；已增加 Markdown 误参及 PDF 图片模式回归覆盖。未启动桌面界面。
- 较早的一次完整套件曾有 `manualSkill.test.ts` 在 Windows 上遇到瞬时 `EPERM rename`；单文件、同批和后续完整套件复跑均通过，记录为待观察的非复现性测试波动。
- 每个 Electron smoke profile 会产生约 20–36 MiB 的 Chromium 缓存。失败 profile 默认保留会不断累积，现测试脚本默认清理失败 profile，只有显式设置 `VIBEHARNESS_KEEP_SMOKE_PROFILE=1` 才保留诊断目录。当前盘点到 47 个旧 smoke profile，约 1,140.6 MiB，位于 E 盘的 `.vibeharness-cache/`；当时 C 盘约剩 62.2 GiB、E 盘约剩 119.4 GiB。本轮尝试清理已确认的测试目录时，执行策略拒绝递归删除，未绕过限制。保留目录不会占用 C 盘，但后续应避免重复保留失败 profile。
- 本轮只修改 `test/desktop/` 与本文件，没有修改产品实现，也没有 commit 或 push。工作区中既有的 Monaco 编辑器改动属于其他工作，保持未触碰。
