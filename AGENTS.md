# AGENTS.md — VibeHarness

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
- 2026-12-29 本地验收：`bun run test` 完成 13 批、1,409 项测试，0 失败，构建与类型检查通过。脚本测试 19 项通过，项目文档链接检查覆盖 10 个文档文件且通过。
- 同次构建的 Vite 告警指出多个压缩 chunk 超过 500 kB。产物探针测得 `ts.worker` 为 6.96 MB，`workspaceExtendedOfficeEditor` 为 4.08 MB。快速压缩估算中，gzip level 1 分别为 2.18 MB 与 2.02 MB，Brotli quality 3 分别为 1.43 MB 与 1.46 MB。这些结果不是构建失败，但暴露了编辑器加载体积风险。
- 2026-12-29 Workspace 图片预览缩放：普通滚轮之前只滚动视口，放大需要 Ctrl/Command 滚轮或工具栏按钮，容易被误认为缩放锁定。现改为指针位置锚定的普通滚轮缩放，补充键盘 `+` / `-` / `0` / `1`、滚动设备单位归一、1%–1600% 限幅和拖拽平移状态反馈。缩放单测 2 项通过，`bun run check:types`（包含构建和源码洁净度）通过；尚未做桌面交互手测。
- 2026-12-29 主动上传磁盘余量：附件会保存在所选工作区的 `.vibeharness/attachments/`，原有 512 MiB 单文件上限无法避免连续上传耗尽工作区所在盘。现在上传前用 `statfs` 检查目标盘容量，并为系统保留 1 GiB；容量不足或无法确认容量时拒绝上传。附件与工作区路由定向测试 16 项通过，`bun run check:types` 通过。实现未新增依赖、缓存或后台清理任务。
- 2026-12-29 Read 图像格式缺口：工作区文件类型已识别 AVIF、BMP、ICO、TIFF，但 Read 的视觉路由未覆盖它们；Electron `nativeImage` 跨平台保证范围仅 PNG/JPEG，原 TIFF 在本地 canvas 路径会报 Unsupported image type。期望这些格式进入视觉读取并在宿主不支持时可控转换，实际之前会被当作二进制文本或 TIFF 读取失败。已补扩展名路由、签名验证和模型兼容转换，并以按需 UTIF 解码器覆盖 TIFF 本地回退。当前 TIFF 读取首个 IFD，源文件上限 16 MiB、图像像素上限 40 MP。定向 Read 测试 68 项通过，完整 `bun run test` 的 13 批全部通过；构建和类型检查通过，Vite 仍报告既有大 chunk 警告。
