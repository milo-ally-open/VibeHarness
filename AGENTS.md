# AGENTS.md — VibeHarness

> 开始工作前请读最新日报 `docs/daily_reports/2026-12-31.md`；按需回看 `docs/daily_reports/2026-12-30.md` 与 `docs/daily_reports/2026-12-29.md`。
> 并注意国际化。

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

每次开始工作前都要重读本文件和最新日报，并把可复现缺陷与后续验证状态记录在这里。
## 持续维护记录

- `.codex/` 是本机工作记录，受 `.gitignore` 保护。不要使用 `git add -f`。`1c5bf17` 已从 `main` 当前树移除所有已跟踪的 `.codex` 文件并保留本地副本。旧提交历史仍包含这些文件，未经用户明确授权不要重写 `main` 历史或 force-push。
- 脚本迁移后入口位于 `scripts/build/`、`scripts/check/`、`scripts/package/`、`scripts/runtimes/` 和 `scripts/test/`。迁移引用已检查，Read 测试 63 项、脚本测试 19 项、文档链接检查通过。每次迁移后仍需检查 `package.json`、文档和 GitHub Actions 的入口。
- 多模态 Read、主动上传、`@` 文件引用与图片缩放已完成代码链路审计，并由相关源码测试覆盖上传存储/空间保护、模糊搜索与图标、Read 的 PDF/Office/图片模式、SSE 图像回执/历史恢复和缩放行为；本机定向复验为 118 pass、0 fail。尚未启动 Electron 进行真实窗口手动交互，收尾时应明确披露这一点，不要把自动化覆盖说成 UI 手测。
- 2026-12-30 Read 补充 `.odt` / `.odp` 本地读取：有界提取 `content.xml` 的结构化文字，视觉模式复用 Office 嵌入栅格图提取；ODP 按幻灯片名称标记。两种格式不支持完整排版渲染或页选择，工具会明确说明。Kernel 全套 811 pass、8 skip、0 fail，Read 与 Office 定向 38 pass；构建、应用/测试类型检查和源码洁净检查通过。
- `7b11e0a` 将上述 ODT/ODP Read 支持限制为 7 个产品文件并已推送 `main`。GitHub 主 CI run 66 的 Windows、macOS、Ubuntu 都通过新 ODT/ODP 用例，但整条 job 仍只失败于共享 Memory 设置跨 Runtime 不同步测试。Tool runtimes run 63 的 Windows、Ubuntu 已通过，macOS job 尚在排队。不要将未确认归属的 Memory/Runtime/server 文件混入该提交。
- `4e5174a` 已推送 4 个测试文件，补充 POSIX 双引号文件名经过 composer 引用编码后可被 Kernel 读取、多文件夹附件落到选择的 folder alias，以及 Read 图片 SSE 回执保留完整 MIME/base64 与结果文字。定向 4 文件 29 pass、238 assertions，测试 TS 类型检查通过。主 CI run 67 与 Tool runtimes run 64 尚待核验。
- `1c5bf17` 的 Windows、Linux 和 macOS CI 已通过。每次推送后都要核验最新 `main` 的 CI 结果。
- 2026-12-30 Memory 跨 Runtime 设置同步修复已由 `5b5f7e7` 推送到 `main`。主 CI run 73 三个平台通过；Tool runtimes run 70 的 Windows 与 Ubuntu 通过，macOS 当时仍排队。此前关于这些文件“未提交、作者未确认”的详细记录仅描述历史快照，当前状态以最新测试续验记录与 `git status` 为准。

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
- **Read 旧 PDF 参数误带已改为可恢复提示**。普通 Markdown、代码或 Skill 文件读取时，即使旧调用误带 `page_text_offset`，仍返回文件内容并附上 `path` 与可选 `offset/limit` 的示例。PDF 页面选择继续使用 `pages`，长页续读使用不透明 `continuation`。Agent 可见的 JSON Schema 保持封闭，不再暴露 `page_text_offset`；运行时兼容校验会忽略旧字段并追加纠正提示。`@` 引用 AVIF、TIFF 时会明确提示使用 Read 视觉模式。ReadTool、ReadMany 和 FileMentions 定向测试 42 项通过；`bun run check:types` 通过。未做 Electron 交互验证。
- 较早的一次完整套件曾有 `manualSkill.test.ts` 在 Windows 上遇到瞬时 `EPERM rename`；单文件、同批和后续完整套件复跑均通过，记录为待观察的非复现性测试波动。
- 每个 Electron smoke profile 会产生约 20–36 MiB 的 Chromium 缓存。失败 profile 默认保留会不断累积，现测试脚本默认清理失败 profile，只有显式设置 `VIBEHARNESS_KEEP_SMOKE_PROFILE=1` 才保留诊断目录。当前盘点到 47 个旧 smoke profile，约 1,140.6 MiB，位于 E 盘的 `.vibeharness-cache/`；当时 C 盘约剩 62.2 GiB、E 盘约剩 119.4 GiB。本轮尝试清理已确认的测试目录时，执行策略拒绝递归删除，未绕过限制。保留目录不会占用 C 盘，但后续应避免重复保留失败 profile。
- 本轮只修改 `test/desktop/` 与本文件，没有修改产品实现，也没有 commit 或 push。工作区中既有的 Monaco 编辑器改动属于其他工作，保持未触碰。


## 后续产品路线 TODO（2026-12-30）

定位：VibeHarness 是可自行定制、底层工具可插拔/可配置、支持经授权的多厂商模型及订阅接入的轻量通用 Agent Harness。以下为修复当前已知缺陷后优先推进的三项工作，按优先级实施，先验证现有能力，避免重复建设。

### P1：插件生态与 SDK
- [ ] 完善 MCP + Skill 插件开发模板、SDK 与最小示例，明确 manifest、配置、权限、版本兼容及生命周期约定。
- [ ] 验证官方/社区/用户扩展的导入、安装、启停、刷新、卸载、工具及 Skill 注册/回收，补充隔离与回归测试。保持 Browser Use / Computer Use 的宿主集成；通过统一工具契约与 Agent 内核解耦。
- [ ] 验收：新开发者仅凭文档和模板即可在约 10 分钟内构建、导入并调用一个自定义插件，无须修改 Kernel；禁用或卸载后不残留工具、Skill 或后台服务。

### P2：多厂商模型与订阅接入层
- [ ] 梳理现有 Provider 适配器，统一模型能力描述、上下文预算、工具调用、多模态、推流、错误与额度状态；对厂商差异做显式适配、降级与提示。
- [ ] 在各厂商允许的授权和订阅接入方式范围内完善接入、凭据保护、续期及可用性验证，不绕过厂商限制。保留自定义 API Provider 的可配置性。
- [ ] 验收：同一会话工作流与插件在至少两个合法接入的 Provider 之间切换时，无须修改插件或 Kernel；用可复现的测试说明能力差异以及失败处理。

### P3：产品轻量化与按需加载
- [ ] 明确 packages/Kernel/BFF/Desktop/插件边界，整理体积过大的控制器与重复逻辑，优先通过既有接口和模块化改进，避免无收益大重构。
- [ ] 将非必要能力按需加载，控制启动耗时、常驻内存、插件/工具上下文 token 成本；保持原有功能、权限、工作区隔离与持久化可靠性。
- [ ] 验收：在固定环境、同一代表性工作流下记录改动前后的冷启动时间、常驻内存与上下文成本，给出可复现指标和回归测试；无功能回退。暂缓移动端等新产品形态，优先打磨稳定、开放且轻量的 Agent 底座。

## 2026-12-30 测试代理续验记录

- `cd8d885` 当前树全量 `bun run test` 完成 13/13 批，构建、类型检查与源码洁净检查通过，最终退出码 1。该全量运行在批次 12 明确失败于跨 runtime Memory 设置用例和 `manualSkill.test.ts` 的 Windows `EPERM rename`。独立针对 `manualSkill.test.ts` 复跑 6 次，每次均 2 pass、0 fail；EPERM 暂定为全量运行下的间歇性 Windows 测试/文件系统波动，不能据单次全量失败归结为稳定产品缺陷。
- Browser host 集成鉴权、会话缓存失效竞态、跨 workspace runtime 记忆设置不同步由本轮添加的 TypeScript 回归测试分别稳定复现。详见上文各缺陷条目；本轮未改产品实现。
- 针对当前提交的 Workspace 模块定向运行 `bun ./scripts/test/runTests.ts src/client/desktop/Workspace`，13 个文件、43 pass、0 fail。实现由开发工作负责，本项仅为测试验证。没有启动 Electron smoke 或 Computer Use。
- 另运行 `bun ./scripts/test/runTests.ts test/scripts`，8 个文件、19 pass、0 fail、134 个断言。
- 全量测试之后，目标盘余量为 C 64.26 GiB、E 119.35 GiB。`bun run dev`、Electron dev launcher、Vite 与 workspace server 等既有开发进程仍在运行，本轮没有停止或重启它们。

## 2026-12-30 全量回归复验（测试代理）

- 本轮只验证共享工作树，没有修改开发代理的产品实现或测试文件，没有启动 Electron 界面、使用 Computer Use、提交或推送。
- `bun run test` 成功退出，完成 13/13 批次。构建入口、TypeScript 项目检查、测试 TS 检查和源码洁净度检查均通过。此前记录的 Browser host 鉴权配置、会话详情缓存失效竞态、跨 workspace Memory 设置不同步在当前树的全量及定向测试中均通过；Read opaque continuation、配置 watcher 原子替换和 Workspace overflow 查询缓存测试也通过。
- 6 个关键回归文件定向运行结果为 53 pass、0 fail、253 个断言。`test/scripts` 为 19 pass、0 fail、134 个断言。文档链接检查覆盖 11 个项目文档并通过。
- 本轮没有发现可稳定复现的新缺陷。条件性 REPL worker 测试按当前机器环境跳过。未运行 Electron 桌面 smoke，因此真实 UI 与平台交互仍未由本轮验证。
- 测试输出与临时目录均位于 E 盘工作区。运行后可用空间约为 C 64.11 GiB、E 119.29 GiB；未清理既有数据或缓存。开发 agent 当前的未提交实现保持未触碰。

## 2026-12-30 最新共享树回归复验（测试代理）

- 最新全量 `bun run test` 成功退出，13/13 批次共 1,420 pass、8 skip、0 fail。构建、TypeScript 检查、测试 TS 检查和源码洁净度检查通过。此次覆盖最新 `e222e63` 与当时仍在共享工作树的实现改动。
- 全量后对 7 个关键测试文件再次定向复验，60 pass、0 fail、275 个断言。覆盖 PDF opaque continuation、文件引用图片提示、Browser host Token 鉴权、会话缓存失效、跨 runtime Memory 设置同步、配置 watcher 原子替换和超限 Workspace 查询缓存。
- `test/scripts` 19 pass、0 fail、134 个断言；文档链接检查覆盖 11 个项目文档并通过。没有稳定复现新缺陷。8 项平台/运行时条件性用例跳过，Electron UI 与真实桌面交互未验证。
- 测试代理没有修改开发实现或提交、推送。当前 `HEAD` 与 `origin/main` 均为 `e222e63`，该提交不是测试代理创建或推送的；共享树仍有开发工作未提交，本轮仅验证。C 盘余量约 63.97 GiB，E 盘约 119.29 GiB。

## 2026-12-30 CI 结果对照补记（测试代理）

- GitHub CI run 53 对 `e222e63` 的 Windows、macOS Intel、Ubuntu job 均报告失败。Windows job 日志确认唯一失败测试为跨 runtime Memory 设置同步：runtime B POST 关闭后，runtime A GET 仍收到 `{ enabled: true, autoExtract: true }`，而断言期望两项均为 `false`。
- 前述本机全量 `bun run test` 的 1,420 pass、8 skip、0 fail 是在共享工作树运行，当时开发 agent 的 Memory route、config watcher、会话缓存等文件存在未提交改动。因此本机结果不能当作干净 `e222e63` 的 CI 通过证明。该实现与相关测试修改不属于测试代理，本代理没有碰触、提交或推送这些文件。

## 2026-12-30 主代理实施续记

- `773a4ef` 已推送到 `main`，只包含 `src/client/desktop/main.cjs` 与 Workspace 搜索实现/测试。Electron Browser host 生产配置现在强制 `requireAuth: true`；超出 25 万条目索引上限时，相同模糊查询结果最多缓存 32 项、有效期 1 秒。相关定向测试 11 项、58 个断言通过，`bun run check:types` 通过。
- `cad15ca` 已推送到 `main`，只包含 Read 工具实现与测试。PDF `pages` 与旧 `page_text_offset` 被忽略时，结果给出保留当前文件路径和页范围的可复制示例。ReadTool 定向测试 30 项、160 个断言通过；完整类型/构建检查通过。
- `2139f1c` 由 `composer_gap_audit` 协作者单独创建，只包含 `sessionCache.ts` 和 `sessionCache.test.ts`。其定向测试 5 项、24 个断言通过；主代理未编辑这些文件。
- Read、ReadMany、视频、音频、文件引用、附件、工具结果折叠和图像缩放的 9 个定向测试文件合计 78 项、377 个断言通过。`toolActivityGroup` 覆盖 Read 预览默认折叠。
- `cad15ca` 对应 GitHub CI run 55 当时仍在运行；此前 run 54 明确失败于共享工作树里的 session cache 竞态及 Memory 跨 runtime 设置回归。Memory/Runtime/server 文件仍由其他工作负责，主代理未编辑、暂未推送这些文件。每次后续 push 仍需核验跨平台 CI 与 Tool runtimes。

## 2026-12-30 主代理 CI 与全量验证续记

- GitHub CI run 55（`cad15ca`）最终在 Windows、Ubuntu、macOS Intel 三个平台都失败于跨 Runtime Memory 设置同步回归。该提交树没有当前共享工作区中的 Memory route、config watcher、server 变更。只读审计代理确认共享树内 Memory 路由定向测试 3 pass、16 assertions，配置 watcher 4 pass，主代理未编辑或推送这些其他工作负责的文件。
- Tool runtimes run 54 的 Windows 与 Ubuntu job 已通过，macOS job仍排队。

## 2026-12-30 测试代理续验补记

- 复核 `build/logs/test-audit-cad15ca-20261230.log`：该轮全量测试为 13/13 批、1,421 pass、8 skip、0 fail。第十一节写的 1,421 pass、16 skip 来自另一轮运行，不应合并成同一份结果。
- 当前共享树对 Memory route、Runtime watcher、Workspace 等 7 个定向测试文件为 60 pass、275 assertions；`test/scripts` 为 19 pass、134 assertions。测试代理未修改开发 agent 的产品实现或测试源码。
- 全量测试中 Windows Runtime 用例因测试环境未设置运行时根路径而条件跳过。用 E 盘现有 `build/tool-runtimes/win32-x64` 显式设置 `VIBEHARNESS_TOOL_RUNTIME_ROOT`，经项目 runner 对 4 个 TypeScript 测试文件复跑，7 pass、36 assertions；包含真实 Windows ACL Sandbox 与 Node/Python REPL worker 用例。没有下载或复制运行时。本机 Linux/macOS 条件跳过中，Linux 两项由 Tool runtimes run 54 的 Ubuntu 日志证实通过；macOS 两项因其 job cancelled 尚未验证。
- 显式配置现有 Windows bundled runtime 后，完整运行 299 个 TypeScript 测试文件，13/13 批、1,425 pass、4 skip、0 fail。日志在 `build/logs/test-full-with-bundled-win-runtime-20261230.log`。先前全量中被环境配置跳过的 Windows 工具路径优先级、Python 环境隔离、REPL workers 与 Windows ACL REPL 沙箱均实际通过。剩余 Linux/macOS 条件用例中，Linux 由 run 54 Ubuntu 覆盖通过；macOS 原生 job cancelled。
- 只读复核 GitHub CI：run 55（干净 `cad15ca`）和 run 56（`489090e`）的 Windows、Ubuntu、macOS 三个平台均失败于跨 Runtime Memory 设置同步断言。run 56 日志确认 runtime A 的 GET 返回 `{ enabled: true, autoExtract: true }`，而期望为 `{ enabled: false, autoExtract: false }`。Tool runtimes run 54 的 Windows 与 Ubuntu 成功，macOS cancelled。
- 完整测试执行窗口前后，Workspace 图像预览/缩放与 Office 视觉源码被开发 agent 更新。相关变更全部落盘后，对 `src/client/desktop/Workspace` 和 `src/kernel/context/Documents` 的 15 个文件复验为 53 pass、246 assertions，日志为 `build/logs/test-workspace-doc-visual-20261230.log`；`tsc -p tsconfig.gui.json --noEmit` 和 `tsc -p tsconfig.tests.json --noEmit` 均通过。测试代理没有编辑相关源码或测试。
- 随后 Chat 引用、Read/Read Many 与 FILE_CONTEXT 文档又有开发 agent 更新。对 Chat、Workspace、Documents、FileMentions、ReadTool、ReadManyTool 共 53 个测试文件定向运行，293 pass、0 skip、0 fail，日志为 `build/logs/test-late-read-chat-visual-20261230.log`。最新 `tsconfig.gui.json`、`tsconfig.tests.json` noEmit 检查及 11 文件文档链接检查均通过。测试代理没有编辑这些实现或测试。
- GitHub CI run 57（干净 `2f506d1`）在 Windows、Ubuntu、macOS 三个平台均失败于同一跨 Runtime Memory 设置同步断言。Windows 日志仍显示 GET 收到默认 `{ enabled: true, autoExtract: true }`，断言要求两个字段为 `false`。本机 1,425 pass 的完整测试是在含其他协作者未提交修复的共享工作树上运行，不能作为干净提交通过证明。
- 最后核对时 C 盘约 63.68 GiB、E 盘约 119.28 GiB 可用。未启动或关闭桌面进程，未使用 Computer Use，未提交、推送或上传测试产物。
- 主代理本轮重跑当前共享树 `bun run test`，13/13 批次完成，1,421 pass、16 skip、0 fail。该验证包含其他协作者未提交的 Memory/Runtime/server 与会话缓存改动，不能作为 `cad15ca` 干净提交的 CI 证据，也不构成对这些改动的归属认领。
- README 恢复了紧凑的功能矩阵、模型接入、分层职责与开发文档导航，保留原有 Logo、版本徽章、供应商图标和架构图。文档链接检查通过。只提交并推送 README 为 `489090e`，未夹带共享工作区的其他未提交文件。
- README 提交触发的 CI run 56 在 Windows、Ubuntu、macOS Intel 均因旧 Memory 跨 Runtime 同步测试失败，失败点与 README 无关。Tool runtimes run 54 的 Windows、Ubuntu 已通过，macOS job 已重跑并在排队。
- 本轮结束时 C 盘约 63.76 GiB 可用，E 盘约 119.28 GiB 可用。未启动 Electron 桌面、未使用 Computer Use，未清理既有文件或缓存。
- 2026-12-30 continued Read hardening rejects misspelled argument keys before file I/O and gives per-format examples; legacy `page_text_offset` and PDF `offset/limit` compatibility remains. The user-visible history now parses composer-generated quoted file references into extension-aware chips, ODS selected-sheet pictures are covered, and image-wheel listener behavior has a direct regression test. Full `bun run test` completed 13/13 batches with no failures; check:types passed. Commit `4ad5cb6` contains only these product changes and is pushed to `main`. GitHub CI run 58 failed on Windows, macOS, and Ubuntu only at the cross-runtime Memory setting test because this commit excludes the uncommitted Memory/Runtime/server files whose ownership is not confirmed. Tool runtimes run 55 passed on all three platforms. Keep `.codex/decisions/` local and ignored.
- 2026-12-30 test-agent integration check: started two real BFF `startServer` instances with separate temporary workspaces and one shared config directory, POSTed memory settings disabled through one instance, then GET them through the other. The second BFF returned `{ enabled: false, autoExtract: false }`; both servers closed and the exact temporary test root was removed. This verifies persisted settings are visible across BFF instances through the HTTP route. It does not by itself prove the watcher refreshed an active Agent before the GET; the route and watcher unit tests cover those pieces separately. No product source was edited.
- Re-ran the memory-settings UI, instructions, ReAct, BFF route and config-watcher TypeScript tests together: 80 pass, 0 fail, 314 assertions. `bun run check:types` passed after the latest shared-tree edits, including the cached production build, project build-mode checks, source-tree cleanliness check and test TS check. `bun ./scripts/test/runTests.ts test/scripts` passed 19 tests across 8 files with 134 assertions.
- Re-ran the complete project TypeScript suite after the latest shared-tree changes with the existing E-drive Windows runtime explicitly enabled: 13/13 batches, 299 files, 1,431 pass, 4 platform-conditioned skips, 0 fail. Log: `build/logs/test-full-latest-after-integration-20261230.log`. Windows ACL and bundled REPL tests executed and passed; the remaining skips are Linux/macOS-only cases, so native macOS sandbox coverage remains unverified locally. The runner's own temporary root was removed; older unrelated test-temp directories were left untouched.
- At the start of that full run, local `HEAD` and `origin/main` were both `4ad5cb6` (`fix(multimodal): improve read guidance and file previews`). The test agent did not create or push this commit. The shared worktree still had uncommitted `src/server/Memory/*`, `src/server/Runtime/*`, and `src/server/server.ts` changes, so the passing suite validates the combined working tree rather than a clean checkout of `4ad5cb6`. Connected GitHub lookups returned no push workflow run or commit status for `4ad5cb6`; CI is therefore not verified here.
- Additional ephemeral Bun/TypeScript checks round-tripped four Windows/POSIX-style attachment references containing Unicode, spaces, `@`, and folder separators through parsing and body editing, and verified quoted file-like text in prose stays ordinary text. Passed without writing test source files.
- Clean-commit risk remains: `4ad5cb6` changes no Memory route, config watcher, or server wiring. `git show HEAD:src/server/Memory/memorySettingsRoutes.ts` still serves GET from that runtime's in-memory service and has no cross-runtime reload watcher. These five relevant working-tree files remain uncommitted; therefore the current passing suite does not establish that `origin/main` fixes the previously observed cross-runtime Memory CI failure. GitHub check lookup for `4ad5cb6` returned no run/status.

## 2026-12-30 测试代理 CI 核验补记

- 通过只读 GitHub Actions API 核实 `4ad5cb6ce41143f2c65c092da214ad51c709dfb2` 的 CI run 58（run ID `52659830509`）。Windows `162965080789`、macOS Intel `162965081319` 和 Ubuntu `162965081334` 的 Build/typecheck/test 步骤全部因 `memory setting changes are visible to every runtime sharing the settings file` 失败。三份 job log 均显示 runtime A GET 的 `autoExtract` 是 `true`，测试期待 `false`；没有从本次失败中观察到其他失败测试。
- 同提交的 Tool runtimes run 55（run ID `52659830757`）在 Ubuntu、macOS 15 和 Windows 的所有步骤均成功。该检查只说明打包 Runtime 工作流通过，不能替代主 CI 测试。
- 共享工作树中由开发工作留下的 Memory route、config watcher 与 server 未提交改动未由测试代理编辑。对现有 `memorySettingsRoutes.test.ts` 和 `configWatcher.test.ts` 连续执行 4 轮，每轮 7 pass、0 fail，合计 28 pass；另有前述跨 BFF 临时 TS 集成检查和全量 TypeScript 套件通过。它们验证的是含未提交改动的共享树，不能证明远端干净提交通过。
- 证据链接：[CI run 58](https://github.com/milo-ally-open/VibeHarness/actions/runs/52659830509)，[Tool runtimes run 55](https://github.com/milo-ally-open/VibeHarness/actions/runs/52659830757)。未重跑、重触发或修改 GitHub 工作流。

- 记忆关闭完整链路定向运行 9 个 TypeScript 测试文件，UI、活动记录、Memory 工具目录门控、自动抽取和 ReAct 注入共 100 pass、379 assertions。结果基于含开发 agent 未提交变更的共享树，未改动其实现或测试。
- session SSE 图片回归文件 7 pass、137 assertions，包含 Read image 的 MIME 与数据传递。此前该树全量测试为 299 个测试文件、1,431 pass、4 skip、0 fail；这些结果不代表后来远端 f58bc2f 的干净提交状态。
- `check:types` 此前在完整共享树通过。后续一次完整检查的 GUI bundle 和 GUI 类型检查完成，但构建期源码指纹变化导致构建以 `Build inputs changed during the build` 中止，测试 TS 检查没有由该命令运行。单独 `tsc -p tsconfig.tests.json --noEmit` 通过。
- Tool runtimes run 56 最终为 cancelled，Windows 与 Ubuntu 通过，macOS native job 最终 cancelled。

## 2026-12-30 测试代理续验：f58bc2f 与 CI run 63

- 只读检查 HEAD 与 origin/main 均为 `f58bc2f`。GitHub 主 CI run 63（`52668295354`）的 Windows、macOS Intel、Ubuntu job 全部失败。
- Ubuntu 与 macOS 的日志都显示两个 POSIX backslash 文件引用用例在 `expect(context).toContain(...)` 处失败，因为 `buildFileMentionContext` 返回 `undefined`。Windows 定向测试通过，但这两个 POSIX 用例在 Windows 分支提前返回，不能覆盖 POSIX 行为。现有证据确认 POSIX 文件引用没有形成上下文，尚未定位实现层或用例层的根因。
- 三个平台的主 CI 都失败于 `memory setting changes are visible to every runtime sharing the settings file`。远端 f58bc2f 的干净提交仍有跨 runtime Memory 设置同步回归。当前本机共享工作树的 Windows 定向 Memory route 测试通过，但包含开发 agent 未提交的改动，不能推翻远端 CI 结果。
- 本机定向 runner 对 FileMentions 与 Memory route 共 13 pass、0 fail。单独的 `tsc -p tsconfig.tests.json --noEmit` 通过。完整 `check:types` 的 GUI 构建约 49 秒且成功，随后源码指纹变化使总命令中止。
- Tool runtimes run 60（`52668295449`）的 Windows 与 Ubuntu job 完成成功，macOS job 在核对时仍排队。主 CI 和 Tool runtimes 是不同覆盖范围，不将局部成功写作全平台通过。
- 构建产物写在 E 盘，核对时 C 盘可用约 63.45 GiB、E 盘约 119.28 GiB。测试代理未使用 Computer Use、未提交或推送，开发 agent 未提交的 Memory/Runtime/server 与 FileMentions 测试改动未触碰。
## 2026-12-30 追加｜POSIX `@` 文件引用反斜杠回归（已修复）

- 复现：Ubuntu 上读取名字含字面 `\` 的普通 POSIX 文件，测试直接 `readFile` 成功，但 `buildFileMentionContext` 返回空。期望引用与内容均可读取，实际 `realpath` 在 Bun/Linux 对该路径抛 `ENOENT`。
- 修复：仅对 POSIX 且引用含字面反斜杠的路径逐段 `lstat`，逐个解析并校验符号链接仍位于工作区根内；常规路径和 Windows 继续走原 `realpath` 路径。新增单/多文件夹别名以及工作区内外符号链接回归测试。
- `c0ba2eb` 已推送。GitHub CI run 65 的 Ubuntu、Windows、macOS 三平台文件引用回归均通过；整条 CI 仍因独立的跨 runtime Memory 设置测试失败，该测试和相关共享文件未纳入本提交。

## 2026-12-30 测试代理续验：c0ba2eb 全量测试与跨平台残留

- HEAD 与 origin/main 为 `c0ba2eb`。本机 `bun run test` 在该提交开始时启动并以退出码 0 完成 13/13 批次，包含构建、项目 TypeScript 检查、测试 TS 检查和源码洁净度检查。工作树同时包含其他开发者尚未提交的 Memory/Runtime/server 变更，因此本机通过不能代表干净远端树。
- `src/kernel/context/FileMentions/fileMentions.test.ts`、Memory route 与 config watcher 定向 runner 共 18 pass、0 fail。Windows 会跳过文件引用测试中仅适用于 POSIX 的分支。GitHub 主 CI run 65（`52697925614`）的三平台均显示 POSIX backslash 引用测试已通过，旧文件名的修复在 Ubuntu 与 macOS 上得到实际覆盖。
- 主 CI run 65 的 Windows、Ubuntu、macOS Intel 三个 job 仍全部失败，唯一失败为 `memory setting changes are visible to every runtime sharing the settings file`。当前共享树的 Memory route 和 watcher 定向测试通过，但相关实现仍是未提交工作，不能算远端修复。
- Tool runtimes run 62（`52697925550`）Windows 与 Ubuntu job 通过。macOS job 首次失败在 `directory-poller.test.ts`：测试写入文件并调用 `acknowledge(file)` 后，仍收到该文件的变更通知。失败日志实际观察到 `nested/plugin.ts` 被再次报告；本机 Windows 连续 10 轮通过。已单独重跑该 macOS job，重试 job `163095141568` 通过，同一个 poller 用例在 macOS 复跑中成功。首轮失败、复跑通过，说明存在间歇性或时序敏感表现，单次通过不足以排除竞态。
- `bun ./scripts/test/runTests.ts test/scripts` 为 19 pass、0 fail、134 assertions。
- 本机 Memory route 与 config watcher 两个测试文件额外连续复跑 10 轮，10 pass、0 fail，结果仍只覆盖含未提交开发变更的 Windows 共享树。`bun ./scripts/check/documentationLinks.ts` 验证 11 个文档文件的本地链接通过。`git diff --check` 无空白错误。
- 构建与测试只写入 E 盘。收尾核对 C 盘约 63.52 GiB、E 盘约 119.26 GiB 可用。未使用 Computer Use，未启动 Electron smoke，未提交、推送或上传测试产物。开发 agent 未提交文件保持原样。
- 证据：[主 CI run 65](https://github.com/milo-ally-open/VibeHarness/actions/runs/52697925614)，[Tool runtimes run 62](https://github.com/milo-ally-open/VibeHarness/actions/runs/52697925550)。

## 2026-12-30 主代理续办｜文件上下文功能审计

- 重新读取本文件、日报、README、CONTRIBUTING 和架构文档。核对 Add file 的流式上传与 1 GiB 空间保留、`@` 搜索/路径图标/历史附件 chip、Read 的 PDF/Office/表格/图片/视频/音频模式、SSE 图像结果和历史恢复、图片预览缩放调用链。审核时使用官方 OpenAI 文件上传说明和 Anthropic PDF 处理说明作为当前外部参考；本项目保留工作区路径引用，并让 Agent 按模型视觉能力选择提取文字或附带视觉输入。
- 用项目 runner 对 13 个相关测试文件定向复验，118 pass、0 fail、595 assertions。覆盖附件引用、模糊搜索、工作区上传、视觉读图/Office、PDF 图像 SSE、保存回放、默认折叠、文件图标和缩放。测试日志在 E 盘 `build/logs/multimodal-audit-20261230.log`；文档链接检查验证 11 个文件通过。
- 修正 Kernel README 中过期的 PDF 缓存位置和上限说明。实现使用应用缓存目录，限制总计 16 MiB、128 项、单项 256 KiB；没有增加依赖或生成大文件。
- 没有启动 Electron 窗口，因而未做真实桌面交互手测。不要把代码审计或测试渲染称为手动 UI 验证。测试运行前 C 盘约 63.37 GiB、E 盘约 120.50 GiB 可用；输出放在 E 盘。
### 追加验证：全量复跑、Read 多模态与干净基线复现

- 再次 `bun run test` 完成 13/13 批次，1,438 pass、8 skip、0 fail；构建、项目类型检查、测试 TS 检查和源码洁净检查在此次运行中通过。日志为 `build/logs/test-c0ba-repeat-20261230.log`。
- 该全量测试运行期间，开发 agent 更新了 Office/ReadTool 文件；其修改时间晚于全量运行启动。因此不能把全量通过描述成覆盖同一个固定源码快照。针对当前最新的 `officeDocument.test.ts` 与 `readTool.test.ts` 后续定向测试为 38 pass、192 assertions、0 fail，随后 `tsc -p tsconfig.tests.json --noEmit` 通过。
- 为区分远端提交与共享工作树，在 E 盘创建并随后移除干净 `c0ba2eb` 临时 worktree。直接运行其既有 `memorySettingsRoutes.test.ts` 为 2 pass、1 fail、14 assertions；跨 runtime 用例保存 `enabled=false, autoExtract=false` 后，从第二 runtime GET 仍收到 `true, true`。该复现与 GitHub 主 CI run 65 三个平台的失败完全一致，证明远端 `c0ba2eb` 的 Memory 设置跨 runtime 不同步问题仍存在。
- 当前共享工作树 Memory/Runtime/server 修改下，相关定向测试先前连续 10 轮通过；该本机结果不改变干净 `c0ba2eb` 的失败结论，开发中的改动仍需独立提交后 CI 验证。
- Read 多模态和干净基线测试日志位于 `build/logs/`。临时 worktree 已清理；当前 C 盘与 E 盘均保有充足余量。没有改动产品源码、没有提交、推送或上传。

## 2026-12-30 测试代理续验：4e5174a、共享树与新插件样例

- 远端 `main` 与本地 HEAD 为 `4e5174a`（`test(files): cover multimodal delivery and path edges`）。对该提交的四个附件、mention、session SSE、workspace 上传测试重跑为 29 pass、238 assertions、0 fail。当前共享树的 Read/Office 测试为 38 pass、194 assertions；Memory routes 与 config watcher 为 7 pass、16 assertions；新增 MCP-only 插件导入和 starter 示例测试为 5 pass、25 assertions。最新 `tsc -p tsconfig.tests.json --noEmit` 通过。
- 当前共享树完整 `bun run test` 完成 13/13 批次，1,442 pass、8 skip、0 fail、18,215 assertions。运行期间 Marketplace 文件和示例仍在被开发者修改，因此不把全量结果说成覆盖一个固定快照；新增 Marketplace 与 starter 测试随后针对运行时的最新文件单独通过。日志在 `build/logs/test-shared-full-20261230.log` 与 `build/logs/test-latest-plugin-starter-20261230.log`。
- 最新 `bun run check:types` 通过，包括生产构建、TS 项目检查、测试 TS 检查与源码洁净检查；产物缓存命中，未新增 `src/` 构建产物。构建存在大于 500 kB 的既有 chunk 提示，但退出成功。日志在 `build/logs/check-types-latest-shared-20261230.log`。
- GitHub 主 CI run 67（`52706621380`）的 Windows、Ubuntu、macOS 三个 job 都失败，唯一测试失败仍是 `memory setting changes are visible to every runtime sharing the settings file`：第二 runtime 实际收到 `enabled=true, autoExtract=true`，用例期望 `false, false`。GitHub Tool runtimes run 64（`52706621479`）三平台均成功。共享树两份 Memory/Runtime 测试当前通过，但源码是开发中的未提交版本，不能代表 `4e5174a` 已修复。
- 旧 `c0ba2eb` 干净 worktree 中 Goal interrupt 两场景曾稳定失败，当前共享树完整套件通过，且 run 67 CI 的失败仅落在 Memory 测试；目前应将其记为旧快照与共享环境的差异，不要继续表述成当前已确认的 Goal 产品缺陷。
- 共享工作树存在开发者未提交变更。Memory/Runtime/server 文件时间为凌晨 04:13–04:15，早于本轮完整测试且被该轮覆盖；Marketplace store 文件在下午 16:00–16:01 修改，MCP starter 测试和示例在 16:03 添加。完整日志未出现 starter 集成测试名，所以已在全量运行后对两个 Marketplace 测试文件定向跑 5 pass、25 assertions。`SDK_QUICKSTART.md` 在最后一次类型检查之后（16:11）新增插件开发指南链接，仅是文档变化。测试代理没有修改任何开发者文件；后续测试仍应先核对工作树状态和文件时间。
- 之前“临时 worktree 已清理”的记录需更正：Worktree 元数据已移除，但忽略目录 `build/test-snapshot-c0ba/node_modules` 的 Junction 仍指向仓库根 `node_modules`。两次对这个精确 junction 的删除均被自动命令审核阻止；未尝试绕过。它位于 E 盘且是小型目录链接，不增加 C 盘空间使用。
- 收尾可用空间最新复核约为 C 盘 56.71 GiB、E 盘 120.41 GiB；本轮所有日志与构建/测试临时输出都留在 E 盘。没有 Computer Use、没有提交或推送测试产物，也没有上传代码或日志。

## 2026-12-30 主代理｜插件导入缺陷与起步示例

- 修复手动导入 MCP-only 插件时把不存在的代码入口补成空 `main`，导致合法 `plugin.json` + `mcp.json` 目录被拒绝的问题。没有 `main` 且未找到代码入口时保留字段缺省；增加对应回归测试。
- 新增无依赖 MCP + Skill 起步包，并更新插件开发指南与 SDK quickstart 入口说明。集成测试实际走手动目录导入、扩展发现、Skill 索引、MCP 配置解析、stdio 服务启动、工具调用和卸载，验证 MCP 工具清理。
- 最新共享树 `bun run test` 完成 13/13 批次，1,444 pass、8 条平台/环境跳过、0 fail；流程中的类型检查、构建、测试类型检查和源码洁净度检查通过。文档链接检查覆盖 11 个文件。
- 全量结果来自共享工作树，包含其他人尚未确认归属的 5 个 Memory/Runtime/server 文件。不要把这些文件纳入插件提交；保持 `.codex` 未跟踪、未暂存。插件提交 `7a2d793`、`e6d086b`、`70be50e` 已推送到 `main`。对应 GitHub 主 CI run 70 的 Windows、Ubuntu、macOS 都只失败于既有跨 Runtime Memory 设置同步测试；日志确认 Ubuntu 的 MCP-only 导入与生命周期测试通过。Tool runtimes run 67 三平台通过。
- P1 插件工作仍在继续。真实扩展 API 下导入、enable/disable、refresh 后保持禁用、重新启用及 uninstall 的 MCP + Skill 生命周期回归通过，最终 route 测试为 2 pass、38 assertions；相关三文件为 7 pass、63 assertions。尚未做桌面 UI 手动验证。后续可继续按 AGENTS.md 审计官方/社区/用户扩展与产品路线。构建、日志和测试临时输出留在 E 盘；C 盘保有充足余量。未使用 Computer Use。

## 2026-12-30 测试代理续验｜独立复核与跨平台 CI

- 我独立复跑扩展 API、MCP + Skill starter、Memory route 和 Runtime config watcher 四个 TypeScript 测试文件，10 pass、0 fail、60 assertions。另一个临时 BFF API 集成检查的 21 个断言通过，覆盖真实 HTTP 导入、启停、刷新与卸载。
- 开发者启动的完整 `bun run test` 日志显示 13/13 批、300 个测试文件、1,444 pass、8 个平台条件 skip、0 fail。`check:types` 的构建、GUI 类型检查、测试类型检查和源码洁净度检查成功完成后，测试批次才开始。日志位于 `build/logs/plugin-lifecycle-full-20261230.log`。
- 我运行 `test/scripts`，19 pass、134 assertions，并检查了 11 个项目文档的本地链接，结果通过。没有发现新的稳定可复现缺陷。
- 只读复核 GitHub 主 CI run 70 的 Windows、Ubuntu 和 macOS job，三者都在跨 runtime Memory 设置测试失败，runtime A 返回 `enabled=true, autoExtract=true`，测试期望两项均为 `false`。这与既有 Memory 缺陷一致。Tool runtimes run 67 的 Windows、Ubuntu 和 macOS job 均成功。共享树本地 Memory 测试通过依赖未提交的 route、watcher 和 server 修改，不能证明干净远端提交已修复。
- 我启动的第二轮全量 runner 在发现开发者同时运行全量检查后取消，避免持续占用共享测试资源。产品实现和开发者源码没有被我修改。
- 自己生成的 5,366 字节临时 TS 测试留在 E 盘 `build/test-temp/plugin-lifecycle-audit-20261230.test.ts`。自动命令审核拒绝了包含该精确文件清理操作的组合命令，我没有改用其他方式。没有使用 Computer Use、没有提交、推送或上传。收尾 C 盘约 56.98 GiB、E 盘约 120.15 GiB 可用。

## 新增 Google SSE 错误分类回归｜待实现代理处理

- 开发者新增的 `src/kernel/providers/Google/google.test.ts` 目前包含 Gemini SSE 结构化错误分类测试。我通过项目 runner 对该文件复跑，现有普通 GoogleProvider 测试通过，但新增用例失败，结果为 1 pass、1 fail、11 assertions。
- 429 `RESOURCE_EXHAUSTED` 的结构化 SSE 错误应映射为 `ProviderError(kind="rate_limit", status=429)`。实际 `GoogleProvider.generate` 在 `google.ts` 的 SSE 分支把所有流内错误传给 `providerError(400, message)`，因此收到的是 `invalid_request` 与状态 400。当前新增测试在第一个 429 场景失败，循环后面的 503 和 400 场景尚未执行。
- `tsc -p tsconfig.tests.json --noEmit` 在新增测试后通过。Google Provider 实现源码在本次失败复验时没有变化。测试代理没有修改该实现或开发者测试。最新全量结果早于这个测试变更，不可用于宣称该回归已通过。

## 2026-12-30 主代理追加｜跨 Provider SSE 错误分类修复

- 对照测试代理报告后修复了真实缺陷：Google、Anthropic-compatible Messages（Anthropic / DeepSeek）以及两种 OpenAI Responses 适配器此前会把 SSE 内部的结构化错误丢失、硬编码成 400，或降成普通 Error，导致限流无法走现有 retry policy。
- 新增共用的 provider stream error normalizer。根据各厂商 SSE 字段映射限流、服务错误、认证、上下文溢出及常见请求错误；无可识别状态时保留为 non-retryable `unknown`，不伪造 HTTP 状态。没有改变 shared model contract 或 retry policy。
- Provider 目录 16 个测试文件为 75 pass、0 fail、282 assertions；包含 Google、Anthropic、DeepSeek 和两种 OpenAI Responses 入口的流级回归。全量 `bun run test` 完成 13/13 批次，1,451 pass、8 个环境/平台跳过、0 fail；构建、应用类型检查、测试类型检查和源码洁净检查通过。Vite 仍发出既有大 chunk 警告。
- Provider SSE 错误映射的 ADR 位于被忽略的 `.codex/decisions/provider-stream-error-normalization.md`，保持本机状态。此功能提交仅选取 `src/kernel/providers/` 下的实现与测试，不包含共享 Memory/Runtime/server、AGENTS/daily 旧记录、构建日志或 `.codex`。

## 2026-12-30 测试代理收尾｜Provider SSE 后全量复验

- 在 Provider SSE 实现与测试落盘后，我重新运行 `bun run test`。`check:types` 的 TS build、测试 TS 检查和源码洁净度验证通过，随后 13/13 批次、301 个测试文件为 1,451 pass、8 个平台/环境 skip、0 fail、18,277 assertions，命令退出码 0。日志在 E 盘 `build/logs/test-full-current-stream-normalization-20261230.log`。
- 运行前后核对改动源码时间戳。Provider 变更均早于全量测试开始，Memory/Runtime/server 共享树变更也早已落盘；结果验证的是共享工作树。未提交的 Memory/Runtime/server 变更仍需后续 CI 验证，不能仅凭本机全量通过结案。GitHub 主 CI run 70 的三平台 Memory 跨 runtime 失败仍是此前干净 `main` 的证据。
- Provider 实现和测试由开发者提交为 `9a58b9a`，当前本地 `main` 与 `origin/main` 一致。Memory/Runtime/server 仍是开发者未提交修改。我没有编辑或暂存 `src/` 文件，没有提交、推送、上传或启动桌面窗口。另一个全量 runner 同时运行，服务集成测试耗时较长，但本轮 runner 正常退出。
- 收尾 C 盘约 56.85 GiB、E 盘约 120.13 GiB 可用。没有使用 Computer Use。

## 2026-12-30 测试代理续验｜Provider 配额分类与 HTTP 错误诊断

- 针对共享工作树里新增的 Provider quota 分类和 Google/Anthropic token-limit 校验，用项目 runner 定向跑 7 个当前源码测试文件，40 pass、0 fail、203 assertions。覆盖 Anthropic、Google、OpenAI Responses、ChatGPT Responses、共用错误映射、模型能力和 Runtime ProviderError。此前全量结果早于这批开发者未提交改动，不能替代当前快照的全量结果。
- 确认一个错误诊断回归：`providerResponseError` 只从 JSON 对象中的 `error.message` 取消息。当前用 TypeScript 直接传入 HTTP 502 的纯文本 `upstream gateway maintenance ticket 431`，以及 `{"error":"maintenance ticket 431"}`，两种都只得到 `OpenAI request failed (502).`，原始正文丢失。该 helper 被 OpenAI Responses generate/compact 和 ChatGPT Responses generate 的 HTTP 失败路径使用；此前 OpenAI Responses 保留最多 1,000 字符正文，ChatGPT Responses 的 `#apiError` 支持字符串错误、详情字段和 `x-request-id`。当前 helper 也无法接收或保留 request ID。建议实现端补回有界诊断信息并增加这些边界测试。没有改动产品代码或开发者测试。
- 重复测试时不要直接用 `bun test --rerun-each=10` 推断当前源码：本轮它发现并执行了旧的 `build/ui-check/staged-a5ecb268c0e942a9b3f76ecfbe98fc0f` 测试副本，部分当前源码用例缺失。对指定源码文件用 `bun ./scripts/test/runTests.ts <文件路径...>` 连续 10 轮，当前回归集合为 190 pass、0 fail、880 assertions。目录级及重复运行优先使用项目 runner，避免构建副本造成误报或漏测。
- 收尾时共享工作树的 `bun run test` 已由开发侧启动并仍在 Session/Workspace 服务端批次运行。该进程输出与退出码对此测试代理不可见，所以不登记为通过，也未中断或另起第二条全量测试。应由启动它的终端确认最终退出码和统计。最近核对 C 盘约 56.74 GiB、E 盘约 120.04 GiB 可用。

## 2026-12-30 测试代理最终续验｜全量套件与 Provider 诊断修复

- 该全量运行随后生成 E 盘日志 `build/logs/test-provider-quota-full-20261230.log` 并完成 13/13 批次。共 1,458 pass、8 个环境/平台 skip、0 fail、18,307 assertions（1,466 tests across 301 files）；build、GUI typecheck、测试 TS 检查与源码洁净检查均在测试批次前成功。构建仍报告既有大 chunk 提示。完整测试代码快照包括 20:09 落盘的 Runtime quota fallback 修改；日志和退出摘要均已核对。
- 全量测试结束后，开发者在 20:21–20:23 更新 `providerResponseError` 和 OpenAI/ChatGPT Responses 调用路径，补回最多 1,000 字符响应正文、JSON 字符串错误和 request ID，并对 request ID 做换行清理与长度上限。开发者也添加了相关回归测试。测试代理没有写入这些产品或测试文件。改动后项目 runner 对 8 个 Provider/Runtime 测试文件复验为 75 pass、0 fail、305 assertions；对 20:23 最后更新的错误映射测试再次复验为 4 pass、0 fail、27 assertions。纯文本 502 和 `{"error":"..."}` 现均保留受限诊断详情，request ID 输出无换行且最多 200 字符。
- 全量后一次并发期间的类型检查曾因源码时间戳改变而报 `Build inputs changed during the build`，没有用绕锁方式处理。源码稳定后 E 盘 `build/logs/build-2026-12-30T12-24-02-537Z.log` 显示生产 build、GUI typecheck 和源码洁净检查完成；随后独立运行 `bun ./node_modules/typescript/bin/tsc -p tsconfig.tests.json --noEmit` 退出码 0。该复验包含 20:23 的 Provider 错误映射更新。
- `bun test --rerun-each=10` 选到过期 `build/ui-check/staged-*` 副本这一测试发现选择问题已如前记入，重复测试继续用项目 runner 显式指向源码。没有修改 `src/`、没有提交、推送或上传、没有启动桌面窗口或使用 Computer Use。最后核对 C 盘约 56.74 GiB、E 盘约 120.13 GiB 可用。

## 2026-12-30 最终快照校验｜Provider 诊断更新后的完整测试

- 开发端在 Provider HTTP 诊断更新后运行最终 `bun run test`，日志为 E 盘 `build/logs/provider-quota-full-20261230-final.log`。确认 13/13 批次、301 个测试文件、1,459 pass、8 个环境/平台 skip、0 fail、18,310 assertions。build、GUI typecheck、测试 TS 检查和源码洁净度检查先于测试批次完成。当前工作树的产品源码最后修改时间为 20:23，最终构建从 20:24:49 开始，时间戳未显示构建期间改动。
- 此最终快照已包含此前 HTTP 错误诊断缺陷的开发端改动。相关 Provider/Runtime 8 文件定向测试 75 pass、305 assertions；最后改过的 `providerStreamError.ts` 定向测试 4 pass、27 assertions；另外独立 `tsc -p tsconfig.tests.json --noEmit` 退出码 0。测试代理只审查和验证，没有写入实现或开发者测试。
- 本次结束时工作树仍有未提交 Provider 和共享 Memory/Runtime/server 变更。测试代理只更新本文件和日报，没有提交、推送、上传或运行桌面 UI。构建与测试日志在 E 盘，C 盘约 76.02 GiB、E 盘约 120.12 GiB 可用。

## 2026-12-30 主代理｜Provider 配额、模型元数据与 HTTP 诊断收尾

- OpenAI `insufficient_quota` 现在归类为不可重试的 `quota`。Runtime 不会在同一账号重试，并可进入现有跨 Provider fallback。Google 与 Anthropic 的目录 token 限额只接受 1 到 10,000,000 范围内的安全正整数，已知模型回退到维护的目录值，未知值保持未定义。
- HTTP 错误归一化保留结构化 quota code、有界纯文本/字符串错误正文，并保留经过换行清理且最多 200 字符的 `x-request-id`。OpenAI Responses 生成/压缩及 ChatGPT Responses 生成入口已覆盖回归测试。
- 当前源码 Provider + Runtime 定向测试 122 pass、0 fail、438 assertions。最终 `bun run test` 为 13/13 批次、301 个测试文件、1,459 pass、8 skip、0 fail、18,310 assertions。`bun run check:types` 通过，包含构建、GUI 类型检查、测试 TS 检查与源码洁净检查。首次检查遇到当时仍登记的 Vite 构建锁，原进程消失后未绕锁重跑并通过。Vite 仍有既有大 chunk 提示。
- 提交 `5b03d13`（`fix(providers): handle exhausted quota and invalid limits`）已推送 `main`。提交只包含 16 个 Provider/Model/Runtime 源码与测试文件。AGENTS/日报和共享 Memory/Runtime/server 文件都未纳入提交。
- GitHub 主 CI run 72（`52751049784`）三平台仍在安装依赖/准备阶段；Tool runtimes run 69（`52751049818`）Ubuntu 在构建、Windows 在安装依赖、macOS 排队。当前状态是进行中，尚不能记为远端 CI 通过或失败。测试日志留在 E 盘 `build/logs/provider-quota-full-20261230-final.log`；检查时 C 盘约 76.01 GiB、E 盘约 120.12 GiB 可用。没有启动 Electron 或使用 Computer Use。

## 2026-12-30 测试代理续验｜Memory 设置同步与全量验证

- **提交基线已更新。** 本轮开始时 `HEAD` / `origin/main` 为 `5b03d13`，随后仓库更新到 `5b5f7e7`（`fix(memory): sync settings across runtimes`）。该提交只改 Memory settings route、Runtime config watcher、server wiring 和对应测试。五个源码文件的最后修改时间均早于本轮全量测试日志创建时间，测试结束时与提交内容相同；当前源码已提交，工作树只剩本记录文件与日报有本地改动。
- **更正上一条的进行中状态。** 旧基线 `5b03d13` 的主 CI run 72（`52751049784`）之后在 Windows、Ubuntu、macOS Intel 全部失败，唯一失败用例是 `memory setting changes are visible to every runtime sharing the settings file`。期望 `enabled=false, autoExtract=false`，实际读回两项均为 `true`。三平台日志均指向该同一断言。Tool runtimes run 69（`52751049818`）Windows 与 Ubuntu 成功，macOS 取消。
- **新提交的远端 CI。** `5b5f7e7` 的主 CI run 73（`52753819755`）已在 Windows、Ubuntu、macOS Intel 全部通过。Tool runtimes run 70（`52753819714`）Windows 与 Ubuntu 已通过，macOS native job 在最近一次核验时仍排队。
- **本机全量验证。** `bun run test` 对含上述五个 Memory/Runtime/server 改动的源码快照完成 13/13 批次，301 个测试文件、1,459 pass、8 个环境/平台 skip、0 fail、18,310 次 `expect()`。日志中的 `Ran 1,467 tests` 是 pass 与 skip 总数，不是 pass 数。命令先运行 `check:types`，生产构建、TS 项目检查、GUI 检查、测试 TS 检查和源码洁净检查均成功。日志为 `build/logs/test-current-shared-memory-20261230.log`。
- **Memory 定向稳定性。** `memorySettingsRoutes.test.ts` 与 `configWatcher.test.ts` 经项目 runner 连续 10 轮，每轮 7 pass、0 fail，共 70 pass、160 次 `expect()`。最新测试 TS 检查退出码为 0。日志为 `build/logs/memory-sync-current-20261230.log` 和 `build/logs/memory-sync-repeat10-current-20261230.log`。
- **脚本与文档范围。** 默认 `bun run test` 不包含根目录 `test/scripts`，因此额外运行得到 19 pass、134 次 `expect()`；本地文档链接检查覆盖 11 个文档文件并通过。根 `test/desktop/desktopSmoke.ts` 是会启动并显示 Electron 窗口的交互冒烟脚本，本轮没有运行，避免打断用户；因此没有声称完成桌面窗口冒烟或手动 UI 验证，也没有使用 Computer Use。
- **归属与空间。** 本轮没有修改产品或开发者 TypeScript 源码，没有提交、推送或上传。日志写在 E 盘 `build/logs/`。收尾时 C 盘约 75.9 GiB、E 盘约 120.1 GiB 可用。

### 补充核验：桌面 smoke TypeScript 静态检查

- `tsconfig.tests.json` 未包含根目录 `test/desktop/**/*.ts`。我用与 `tsconfig.base.json` 相同的 NodeNext、strict、Bun/Node 类型设置，对六个桌面 smoke TypeScript 文件单独运行 `tsc --noEmit`，退出码为 0。该结果只证明静态类型检查通过，不代表 Electron smoke 实际通过。
- 桌面 smoke 会启动并显示独立 Electron 窗口，本轮没有执行其运行时流程，以免抢占用户桌面。源码测试与静态检查均不等同于真实窗口手测。

### 补充核验：Windows 沙箱与 bundled tool 本地覆盖

- 使用项目测试 runner 对 Windows workspace sandbox、Windows REPL sandbox、REPL tool 和 tool runtime 四个测试文件定向运行，结果为 3 pass、4 skip、0 fail、9 assertions。Windows ACL 沙箱用例实际执行并通过，确认临时工作区内可写、受保护目录与工作区外文件未被修改。
- 首次 4 个 skip 的实际原因是测试进程没有设置 `VIBEHARNESS_TOOL_RUNTIME_ROOT`，不是 runtime 包缺失。完整 Tool runtimes CI run 70 的 Windows 与 Ubuntu job 已通过；macOS job 目前已取消，结果待核验。首次日志为 `build/logs/windows-tool-sandbox-repl-20261230.log`。
- 只运行了隔离在临时目录的测试；没有触碰项目源文件、用户文件或 C 盘大体积产物。

### 补充核验：复用本机 Windows bundled runtimes

- 发现 E 盘已有 `build/tool-runtimes/win32-x64`（目录约 616 MiB），其中 Python 3.13.5、Node 24.24.0、Git 2.56.0 均可直接启动。将 `VIBEHARNESS_TOOL_RUNTIME_ROOT` 限定在该现有目录后，重跑同四个沙箱/工具测试文件，7 pass、0 skip、0 fail、36 assertions；Windows ACL sandbox、bundled REPL sandbox、REPL worker、Git/Python PATH 与 Python 环境隔离用例全部执行并通过。日志为 `build/logs/windows-tool-sandbox-repl-bundled-20261230.log`。
- 未运行 runtime 准备/下载命令，没有增加 runtime 缓存或写入 C 盘。

## 2026-12-30 测试代理续验｜Desktop Tool Starter 与当前完整套件

- 开发侧在共享工作树新增 `examples/plugins/desktop-tool-starter/`，让扩展工具可省略 `ToolProgram`，并补充桌面工具 starter 的端到端扩展生命周期测试及开发文档。测试代理只读取并验证这些共享改动，没有编辑产品或开发者测试源码。
- 定向运行 `src/kernel/extensions` 与 `pluginStarter.test.ts` 共 5 个测试文件，12 pass、0 fail、88 assertions。新 starter 用例通过导入、启用、工具执行、命令解析、停用与卸载流程。`tsc -p tsconfig.tests.json --noEmit` 退出码为 0；本地文档链接检查覆盖 11 个文档文件并通过。
- 在新改动时间戳稳定后运行当前完整 `bun run test`，13/13 批次、301 个测试文件、1,460 pass、8 skip、0 fail、18,319 assertions。`check:types` 中的构建缓存校验、TypeScript 项目检查和源码洁净检查均通过；新 starter 用例也包含在完整运行中。日志为 `build/logs/test-current-plugin-starter-20261230.log`，定向日志为 `build/logs/desktop-plugin-starter-focused-20261230.log`。
- 默认 `bun run test` 不涵盖根 `test/scripts`，所以在相同文档/示例快照上补跑 8 个脚本测试文件，19 pass、0 fail、134 assertions。日志为 `build/logs/test-scripts-current-plugin-starter-20261230.log`。
- **更正 CI 待办状态。** 主 CI run 73 在 Windows、Ubuntu、macOS Intel 全部成功。Tool runtimes run 70 的 Windows 与 Ubuntu 成功，macOS job 后续状态为 `cancelled`，因此该次 CI 的 macOS 专项结果尚未验证。首次本机全量运行未设置已存在的 Windows runtime root，导致相应条件测试 skip；后续补跑已在 Windows runtime root 下通过。没有自行重启远端 CI。
- 本轮未运行 Electron 窗口 smoke，未使用 Computer Use，未改实现、提交、推送或上传。测试日志保存在 E 盘。检查时 C 盘约 75.87 GiB、E 盘约 120.08 GiB 可用。

### 补充核验：Windows runtime root 下的完整套件

- 设置现有 `build/tool-runtimes/win32-x64` 为 `VIBEHARNESS_TOOL_RUNTIME_ROOT` 后再次运行完整 `bun run test`，13/13 批次、301 个测试文件、1,464 pass、4 个 Linux/macOS 平台 skip、0 fail、18,348 assertions。原 4 个 Windows bundled-runtime skip 全部变为实际通过；GUI 生产构建、GUI 类型检查、TS 项目检查和源码洁净检查均完成。构建约 87 秒，仍有已知的 Vite 大 chunk 警告。日志为 `build/logs/test-current-plugin-starter-windows-runtimes-20261230.log`。
- 完整套件期间新增 `pluginStarter.test.ts` 的最后更新时间早于构建开始时间；结束时实现、示例和测试源码没有再变化。当前测试入口之外的 8 个 `test/scripts` 文件也已独立补跑，19 pass、134 assertions。
- **远端状态与上传边界。** 测试代理没有提交或推送。核对时 HEAD / 本地 `origin/main` 已为 `af80ef1518e2fa74b31b7c104ecf754847c66ef3`，GitHub API 也可读取该提交，说明该提交已同步到远端。此前用户明确要求不要上传 GitHub；这是对已发生远端更新的事实记录，不是测试代理发起的操作。该提交主 CI run 74 当时 Windows 与 Ubuntu 成功、macOS 进行中；Tool runtimes run 71 当时 Windows 与 Ubuntu 成功、macOS 进行中。后续需只读复核结果，严禁本测试流程发起 push 或 workflow 重跑。

## 2026-12-31 主代理｜超大工作区 @ 搜索取消

- **已确认性能缺陷**：当 workspace 文件索引超过 250,000 项后，每个新搜索词都会重新递归扫描所有工作区文件夹。Composer 输入变化或关闭建议菜单只忽略旧响应，没有取消客户端请求，BFF 也没有把断开的响应传给扫描器，因此快速输入会留下多个完整磁盘扫描并行运行。
- 已让 Composer 在查询变化或卸载时 abort fetch，Workspace 搜索路由在客户端断开时取消请求。超限扫描增加合作式中止与按查询共享的引用计数，只有最后一个订阅者退出才终止扫描，避免取消一个请求误伤其他同查询请求。索引超限后的搜索仍覆盖未缓存文件，未降低文件匹配范围或增加磁盘缓存。
- 新增溢出索引的共享订阅取消回归测试。搜索与 Workspace 路由定向测试共 7 pass、0 fail；完整 `bun run test` 13/13 批次、退出码 0，其中 bundled REPL worker 因未配置运行时目录而跳过。`bun run check:types` 的生产构建、GUI 检查、源码洁净检查完成，`tsc -p tsconfig.tests.json --noEmit` 通过。没有进行 Electron 手动交互验证。
- 2026-12-31 Read Office 视觉+文字热路径：同一 Office 缓冲区在视觉预览和文字结果间曾重复 Ream 解析、Markdown 转换，并重复扫描 ZIP 展开尺寸。首次优化按 `Uint8Array` 身份做模块级 WeakMap 复用，但后续复验发现调用方复用并改写同一个可变缓冲区时会读到陈旧结果。现改为每次 Read 创建独立的 `OfficeDocumentCache`，只在同一请求内共享 ZIP 校验、Ream parse 和 Markdown Promise；未传入缓存的独立 helper 调用不跨调用复用。新增同长度 DOCX 覆盖同一数组的回归测试，第二次读取确认看到新正文。定向 Read/Office 测试 42 pass、216 assertions；`bun run check:types` 通过；完整 `bun run test` 13/13 批、1,462 pass、8 个环境/平台 skip、0 fail。详情见本日报“Office Read 缓存作用域修正”。没有做 Electron 手动视觉验证。此前方案 ADR 保留在被忽略的本地 `.codex/decisions/read-office-buffer-reuse.md`，不会提交或上传。
- 2026-12-31 DeepSeek 模型目录视觉能力不一致：`listModels()` 先前仅给当前选中模型设置 `vision`，但生成请求会依据实际请求的模型 ID 判断图像支持。现对目录内每个模型按相同规则计算 `supportsVision ?? isVisionModel(id)`。新增目录元数据与非当前选中 vision 模型图像请求回归测试；DeepSeek 定向测试 12 pass，`bun run check:types`（构建、GUI 类型检查、测试类型检查及源码洁净检查）通过。决策记录在被忽略的 `.codex/decisions/deepseek-vision-capability.md`，不会提交或上传。
- 2026-12-31 Provider 用量归一化：Google、DeepSeek、OpenAI Responses（含订阅与网页搜索）此前接受负数、非整数或超出安全整数范围的 token 计数，Anthropic 也允许小数进入运行时。现在所有 Provider 共用非负安全整数校验；Google 与 OpenAI 的缓存子桶按 inclusive 输入总量限界并拆成互斥计数，DeepSeek/Anthropic 保持原有分桶语义；Google 思考 token 与候选 token 求和饱和到安全整数上限。Provider 定向 17 文件 86 pass、0 fail；完整 `bun run test` 13/13 批、302 文件、1,467 pass、8 个环境/平台 skip、0 fail、18,357 assertions。构建、GUI/测试类型检查和源码洁净检查通过，仍有既有 Vite 大 chunk 警告。日志位于 E 盘 `build/logs/test-p2-usage-normalization-final-full.log`。本地 ADR `.codex/decisions/provider-usage-normalization.md` 受忽略保护，不会提交或上传。未启动 Electron 窗口或使用 Computer Use；测试后 C 盘约 75.75 GiB、E 盘约 108 GiB 可用。
- 2026-12-31 Provider 上下文预算：Google 与 Anthropic 的 `resolveModel()` 对未列出的模型曾填入 1,000,000 / 200,000 上下文及固定输出上限，即使适配器没有该模型能力依据。现未知模型省略 `contextWindow` 和 `maxOutputTokens`，已列入目录的模型及官方 curated metadata 保持原样。Google/Anthropic 定向回归包含在 Provider 17 文件 86 pass 中；新改动后的完整 `bun run test` 为 13/13 批、302 文件、1,467 pass、8 skip、0 fail、18,361 assertions，构建、GUI/测试类型检查和源码洁净检查通过。日志 `build/logs/test-p2-provider-model-budget-final-full.log`。决策记录只在本机忽略的 `.codex/decisions/provider-model-budget.md`。

## 2026-12-31 测试代理独立复验

- 本节仅记录测试代理的独立验证，与上方开发代理的功能实现记录分开。基线为 `5b702825b9704b228d109141137742f288cfdb96`。Windows 本机 `bun run test` 完成 13/13 批次、301 个测试文件，1,465 pass、4 skip、0 fail；额外 `test/scripts` 为 19 pass / 134 assertions，Office 定向测试为 9 pass / 36 assertions。日志均在 E 盘 `build/logs/`。
- 高重复验证通过：目录轮询测试重复 100 次，100 pass / 500 assertions；Workspace 搜索测试重复 20 次，100 pass / 260 assertions。GitHub 主 CI run 76 与 Tool runtimes run 73 在 Windows、Ubuntu、macOS 均通过。
- **复现可变输入下的 Office 缓存一致性缺陷，产品可达性尚未确认。** `officeDocument.ts` 用 `WeakSet<Uint8Array>` 按对象身份记住成功校验，但 `Uint8Array` 内容可变。内存夹具先将一个压缩 ZIP 的展开尺寸头临时改小并通过校验，再恢复为超过 128 MiB 的展开尺寸；同一个对象再次校验仍被放行，而 `slice()` 副本会抛出提取上限错误。这确认了校验结果会因同一缓冲区后续变化而过期。当前 UI / 文件读取调用链是否能让用户触发同一缓冲区跨调用修改，尚未证明；因此记录为 helper 级可复现缺陷，不能表述为已确认的远程利用路径。
- 先前 macOS CI 有一次目录轮询测试短暂失败（测试期望无回调，实际拿到 `nested/plugin.ts`），重试通过；本机重复 100 次通过。该测试直接调用轮询器，没有走原生 watcher 防抖路径，目前只能确认测试时序敏感，不能据此确认生产 watcher 有缺陷。
- 本轮没有编辑产品 TypeScript 源码、使用 Computer Use、提交或推送。没有做 Electron 窗口手动验收。测试日志在 E 盘，未向 C 盘写入大体积产物。
### 延续复验：完整套件与缓存影响边界（2026-12-31）

- 重新运行 `bun run test`，退出码 0，13/13 批次、301 个测试文件，1,465 pass、4 skip、0 fail。该命令包含生产构建、GUI/应用类型检查、测试类型检查和全量测试。日志 `build/logs/test-goal-full-20261231-020630.log`。另外 `bun ./scripts/test/runTests.ts test/scripts` 为 19 pass / 134 assertions，日志 `build/logs/test-goal-scripts-20261231.log`；`bun ./scripts/check/documentationLinks.ts` 检查 13 个文档文件通过。
- **更直接地复现同一缓冲区缓存过期。** 在内存中生成两个同长、各 1,038 字节的 DOCX，一个含 `Alpha sample 中文`，另一个含 `Bravo sample 中文`。先对第一个 `Uint8Array` 调用 `readOfficeDocumentBytes` 得到 Alpha，再用第二个 ZIP 覆盖同一个数组；再次调用仍返回 Alpha，没有读到 Bravo。这说明 `parsedDocuments` / `markdownDocuments` 按可变缓冲区身份复用结果。仍是 helper 级一致性缺陷，正常 Read 入口如何让用户复用并改写这个私有对象尚无证据。
- **缩小 ZIP bomb 结论。** 新 ZIP 的真实 payload 为 33 MiB，只把中央目录展开尺寸改成 1 后，`validateZipSize` 会接受该声明；直接交给当前 `fflate.unzipSync` 只得到 1 字节，并未按实际 deflate 流无界扩展。因此单靠伪造中央目录大小未证明可绕过正常 Read 的解压内存上限。之前“先让同一数组通过校验、再把声明改回大尺寸”的验证，仍能证明 `WeakSet` 身份缓存会跳过后续校验，但它不是未经篡改输入可直接触发的攻击路径。
- **正常调用链未观察到源缓冲区修改。** 1,328 字节 DOCX 依次走文本读取、Office 页面预览和内嵌图片提取，SHA-256 三段前后保持一致，结果分别包含正文、1 张预览页和 1 张图片。故目前把该问题限定为可变输入 API 的缓存一致性风险，不报为已确认的用户态安全漏洞。
- 没有运行 `test/desktop/desktopSmoke.ts`，该脚本会启动并显示 Electron 窗口，可能打断用户；没有使用 Computer Use。没有改产品 TypeScript、提交或推送。

### 测试代理收尾复验（2026-12-31）

- 独立定向复验：Desktop 目录 69 pass / 323 assertions；Read Documents、ReadTool、ReadManyTool 47 pass / 238 assertions；`test/scripts` 19 pass / 134 assertions；本地文档链接检查 13 个文档通过。记忆设置、Workspace 搜索、Browser Host、Session Cache、Browser Host kernel 测试组合重复 5 轮，共 120 pass / 575 assertions。GUI 类型检查与测试 TS 项目检查退出码均为 0。记录日志在 E 盘 `build/logs/test-goal-*.log`。
- 一次完整 `bun run test` 已完成 13 批，观察到 1,465 pass、4 个平台条件 skip、0 fail；日志为 `build/logs/test-goal-full-current-snapshot-20261231-024206.log`。当时外层源码哈希摘要格式有歧义，所以不把该次标注为已证明源码全程稳定。
- 最后一次带明确 SHA-256 清单的全量验证在构建阶段被项目保护中止，未进入测试批次。920 个源/测试/脚本输入中，`src/client/desktop/main.tsx` 在构建进行时从 `33A0A7AA65C67A7E8F3163DE0E0F742408DC58EB23495F985AFE4B0BD31518DD` 变为 `66566DEB984CB439566C3AE52AFFA0055119A1C996C0982F16D06EE81B00A763`，`bun run check:types` 因 “Build inputs changed during the build” 退出，最终命令退出码 1。此为并发源码编辑造成的验证中断，不能算作测试断言失败；结果日志及前后 SHA 清单均保存在 E 盘 `build/logs/`。测试代理没有改动该源码。
- Office 缓冲区复用只确认了可变输入下 helper 缓存一致性问题，产品可达性仍未证明。伪造 ZIP 中央目录尺寸的 33 MiB deflate 探针经当前 `fflate.unzipSync` 只输出 1 字节；正常 DOCX 文本、页预览、图片提取顺序读取时 SHA-256 不变。不要将这组证据写成已确认的用户态 ZIP bomb。
- 本轮没有改产品/开发者 TypeScript、使用 Computer Use、启动会显示窗口的 Electron smoke、提交或推送。收尾检查 C 盘约 76.02 GiB、E 盘约 120.06 GiB 可用。
- 2026-12-31 DeepSeek HTTP 402 余额不足：Messages HTTP 适配此前归类为 `invalid_request`，DeepSeek 搜索丢弃错误正文并抛通用异常。现基于官方 HTTP 状态经共享归一化映射到不可重试 `quota`，429 仍为可重试 `rate_limit`；SSE 保留已验证的限流映射。完整套件在最终状态码收紧之前通过（13/13 批、1,474 pass、4 平台 skip、0 fail），精确最终代码重新通过 `check:types` 和 Provider 3 文件 22 pass。前一提交 GitHub run 86 的 macOS 目录轮询测试失败、Tool runtime run 82 的 macOS job 取消，均非本 Provider 改动；新提交需继续核验 Actions。ADR 位于本地忽略的 `.codex/decisions/provider-quota-classification.md`，不得提交或上传。
- 2026-12-31 Google 429 配额分类：Google Gemini 生成 HTTP 与 SSE 都使用共享 Provider 错误归一化。只有 typed `google.rpc.QuotaFailure` 中明确指向 per-day request/token 的 quota ID 或 metric 才归类为当前请求不重试的 `quota`；per-minute 和缺少周期标识的 429 保持 retryable `rate_limit`。回归验证 HTTP、SSE 与重试标志。`bun run check:types` 和完整 `bun run test` 通过，13/13 批、302 文件运行、1,472 pass、8 skip、0 fail。日志在 E 盘忽略的 `build/logs/`，ADR 在本机忽略的 `.codex/decisions/`，不要上传后者。
