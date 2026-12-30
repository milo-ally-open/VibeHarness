# Agent Runtime

这个目录实现产品 Agent Runtime：它组合 ReAct loop、上下文策略、模型接入和工具插件。它依赖 `src/packages/` 的可复用内核契约；Agent 策略留在本目录。

## 入口与组成

### 文件读取与附件

- `read` 支持文本、PDF、PNG/JPEG/GIF/WebP/AVIF/BMP/ICO/TIFF、DOC/DOCX、PPT/PPTX、XLS/XLSX/XLSM/XLSB/ODS、CSV/TSV。PDF 页码使用 `pages`，最多读取 20 页文本和 8 页视觉预览；`offset` / `limit` 用于文本行或表格行。表格可用 `sheet` 选择工作表。Office 文件上限为 32 MiB，压缩包解压体积和条目数也有上限。
- 视频通过现有 `ffmpeg`/`ffprobe` 检查，视觉模型可读取九帧概览。精确时间点使用 `read_video`。音频通过 `ffprobe` 返回元数据，语音转写需要单独的工具。
- 桌面端的 Add file 保存文件到所选工作区的 `.vibeharness/attachments/`，目录内的 Git 忽略规则防止误提交。模型收到带引号的路径引用，文本和 Office 内容按预算预览，图片由支持视觉的模型直接接收。工作区路径搜索支持模糊匹配。

### 运行时结构

- `harness.ts` 从 `vibeharness.agent.json` 组装插件 bundle，并提供宿主审批策略。
- `loop/module.ts` 暴露 ReAct loop，实现放在 `loop/ReAct/`；`loop/PlanExecute/` 留作后续实现。Steering 队列由 `ReAct/react.ts` 持有并随 ReAct 一起提供，不单独注册 loop 插件。
- `context/` 按职责拆分上下文能力；`vibeharness.agent.json` 直接指向各插件的实现文件，公开 API 由 `index.ts` 汇总。
  Instructions 会将工作区 `AGENTS.md`、`CLAUDE.md`、`.vibeharness/AGENTS.md`、项目规则
  和受限的 `@path` 引用放入每次模型请求；Rules 将项目规则保存在
  `.vibeharness/rules/*.md`，支持优先级、启用开关和 Token 预算。
  Memory 将全局用户事实保存在主机数据目录的 `.vibeharness/memory/`，将项目事实保存在各工作区的 `.vibeharness/memory/`。索引与使用准则按一个 4,000 字符总预算注入，先保留用户索引，再按工作区文件夹顺序保留项目条目；单条描述最多 200 字符，超限时仅保留完整条目。Settings → Memory 的「加载保存的上下文」主开关即时阻止长期记忆、`AGENTS.md`/`CLAUDE.md`、项目规则、已学习偏好和 Skill 索引自动加入模型请求，并禁用 `memory_*` 工具；文件仍保留，当前会话历史不会被清除，明确要求检查文件时仍可由工具读取。「自动提取长期记忆」只控制后台模型提取。默认两项开启。ReAct 在累计约三个用户回合或增量达到 4,000 Token 后，通过无工具模型请求提取候选写入；输入摘录最多 8,000 Token，输出最多两次请求（2,500 与 8,000 Token）。后台提取只写入或更新，不自动删除；每项自动变化仅记录时间、scope、名称和操作，保存在该工作区 `.vibeharness/memory/activity.json`，最近 100 条可在 Settings 查看。设置保存在主机配置目录的 `VibeHarness/memory.json`。模型请求失败不会中断用户回合。
  对话中的 `@path` 会由 `FileMentions/` 在真实路径校验后读取并作为本轮临时上下文提供给模型；预览限制为每轮最多 8 个引用、单文件 2 MB、每文件 400 行和约 32,000 字符总量。PDF 使用 `pdfjs-dist` 提取最多 20 页文本，每次最多约 16,000 字符；`read` 工具支持 `pages` 参数，例如 `1-5` 或 `1-3,7`，单次最多读取 20 页。按 PDF 内容哈希和页范围缓存解析结果，缓存写入 `VIBEHARNESS_HOME/cache/pdf`，总量最多 16 MiB、128 项，单项最多 256 KiB；未配置应用目录的独立调用不写磁盘缓存。桌面输入框提供工作区路径补全，引用内容不进入聊天时间线。工作区变更工具执行后会在下一次模型请求前刷新引用内容。
  大型 `exec` 输出会保存在 `.vibeharness/tool-output/`，模型拿到受限预览和路径后可用 `read` 的 `offset` / `limit` 分页查看；七天前的输出文件会在新输出写入时清理。
  `read` 可按 `modality=auto|text|image|both` 返回文本、视觉内容或两者；PDF 页面、Office 文档预览、工作表行与嵌入图像、图像文件和视频帧都通过同一工具结果返回，桌面端可展开查看。ODT/ODP 提供有界结构化文字与嵌入栅格图像提取，暂不支持完整排版渲染或按页选择。读取图像时校验扩展名与文件签名，必要时有界缩放或转为模型兼容格式，并沿用工作区和 Agent bundle 路径保护。`read_many` 一次读取最多 12 个工作区文件，在文件间公平分配输出预算，并逐文件报告失败；`list_dir` 隐藏构建和依赖目录，并限制目录输出量。`glob` 和 `grep` 通过随包提供的跨平台 ripgrep 搜索文件名与文本，支持结果上限、上下文行、取消和受保护路径过滤。四者都沿用工作区真实路径检查，不能读取 Agent bundle。
  `write`、`edit`、`multi_edit`、`patch`、`delete_file`、`move_file` 和通过宿主 OS 强制沙箱运行的 `exec` 会按会话及运行轮次记录文件前像与结果；会话检查器提供冲突检测后的恢复入口。`multi_edit` 按序计划并验证多文件替换；`patch` 支持 Codex 风格的新增、更新和删除 hunk，全部预校验通过后才写入；`delete_file` 和 `move_file` 也支持 checkpoint 恢复，包含符号链接本身而不跟随操作链接目标。变更工具都需要宿主审批，且 workflow 模式下须先 `admit`。`exec` 快照扫描跳过 `.git` 和 `node_modules`，单文件超过 4 MiB 会标记为不可恢复，整个工作区扫描上限为 25,000 个文件和 512 MiB。
- `workspace/module.ts` 与 `git/module.ts` 分别暴露工作区和 Git 能力，实现放在 `workspace/Files/`、`workspace/Folders/` 与 `git/Git/`。其中 `WorkspaceFolderRegistryToken` 管理工作区容器内平等的 `1..N` 个文件夹（支持 `<alias>/path` 与 `folder` 参数、唯一匹配解析、歧义拦截、只读标记及多根 checkpoint / Windows 沙箱 `--writable` 授权）。
- `providers/module.ts` 暴露模型插件；`providers/DeepSeek/`、`providers/OpenAI/` 分别维护 provider 实现，跨 provider 选择逻辑直接放在 `providers/router.ts`。
- `tools/module.ts` 同时组装工具 catalog 并导出工具插件，避免为每个工具增加重复的根级转发文件。工具实现按职责放在 `tools/<ToolName>/`，内部文件用小驼峰 `*Tool.ts` 命名，例如 `tools/ReadTool/readTool.ts`；注册名保持小写 `read`、`edit`。`multi_edit` 支持单次审批下按顺序修改多个文件，所有匹配先在内存校验，写入失败会回滚已写文件；成功时保留原文件 BOM 与 CRLF，并创建可恢复 checkpoint。`ask_user` 在问题含糊且会影响结果时向宿主发出多题澄清请求；Agent 回合挂起等待选择或自定义文本，收到答案后按原 tool call id 作为工具结果恢复。用户中止和转向新指令会结算未回答项；宿主可选配置等待超时，默认持续等待。`read` 对文本采用流式 UTF-8 行读取，支持 `offset` / `limit` 续读。受支持的文档和媒体按上文方式读取，Agent 实现路径仍受保护。
- `platform/module.ts` 按当前操作系统选择 `platform/Windows/`、`platform/MacOS/` 或 `platform/Linux/` 的命令实现，并统一启动外部程序。
- `vibeharness.agent.json` 按 `model`、`tool`、`context`、`loop` 四个维度声明插件及配置；harness 在 Agent 包内转换为 kernel bundle loader 所需的运行清单，不改变 kernel 契约。

会话保留模式切换和 Goal 进度的历史记录。发送模型请求时仅包含最新的模式说明，避免旧说明重复占用上下文。

## Spec 与 Enhance

ReAct 会把 `spec` 和 `enhance` 暴露在独立的 meta 工具面，并在系统指令中要求 Agent 先用 `spec` 查看工具接口与近期调用，再仅通过 `enhance` 请求目标工具明确支持的结构化改动。`spec` 可返回可演化工具的能力、约束、当前状态和调用结果，不读取源码；`enhance` 只调用目标工具自己的 `ToolProgram` 生成候选版本，由 System 校验版本、约束和候选状态后提交。meta 工具自身不注册为可演化目标，任务工具与 meta 工具也不能跨面调用。

当前 22 个任务工具都提供受限 `ToolProgram`，Spec 可读取其能力与状态，Enhance 只能提交工具自己声明的结构化改动；meta 工具不在任务工具目录中，也不能演化自己。候选仍由 System 校验和提交，不编辑源码或重载 Loop、Context、Agent。宿主审批策略不自动放行 `enhance`；只有宿主提供审批回调并批准后，ReAct 运行时才执行该请求。

## 模型、压缩与审批

- 桌面上下文用量优先使用请求报告的窗口，其次使用所选模型的窗口。两者都缺失时界面标注默认 96k 窗口为估算值。Anthropic 流式用量合并 `message_start` 的输入与缓存用量和 `message_delta` 的输出用量。

- DeepSeek 通过 Anthropic Messages 协议调用：`POST /anthropic/v1/messages`。历史中的 assistant 工具调用与后续工具结果会按 Messages 的 `tool_use` / `tool_result` 结构往返。
- OpenAI 订阅与自定义 Responses Provider 通过 Responses API 调用。启用压缩时先请求 `/responses/compact`，把厂商返回的 opaque compaction item 原样带回同一模型请求；模型或端点不支持时，按 Agent 的上下文策略生成摘要并保留最近消息。DeepSeek Messages 当前走摘要回退。
- Agent 在上下文接近窗口阈值时压缩；provider 明确报告上下文溢出时，runtime 也会进行一次压缩后重试。压缩请求经过 runtime 的用量计量与预算。摘要投影以原子 sidecar 持久化，后续轮次追加新消息后复用；provider 不透明投影只有在适配器声明稳定回放身份时才会持久化，并在重启后校验 Provider、模型及回放身份。任何一项不匹配都从完整 transcript 重新压缩。
- 会话 transcript 始终保留完整消息。生产 manifest 将窗口上限配置为 10,000 条，避免默认 80 条窗口在压缩策略前静默裁掉较早历史；真正压缩仍由 Agent 的 Context Window policy 决定。
- 每次实际压缩会在 Agent 的会话 journal 记录 provider/model、结果模式和状态；重新打开会话时，未结束的压缩会标记为 interrupted。Inspector 展示最近的压缩记录。该日志用于诊断，不是可恢复的 provider 执行 checkpoint。
- ReAct 流式输出期间会将最多 64,000 字符的 assistant 文本 checkpoint 写入会话目录；完成模型轮次后清理。进程重启后，session GET 会把匹配到中断 run 的部分回答补入 transcript，并用内容比对避免重复；这只是展示已生成文本，不会自动重放模型请求。
- 宿主对 `read`、`read_many`、`list_dir`、`glob`、`grep`、`calculate`、`spec` 和 Git 只读操作应用 allowlist；其他工具先进入审批回路。桌面端通过 SSE 显示审批卡片，批准一次才执行；拒绝、取消或等待超时都会拒绝本次调用。
- 澄清问题通过独立的 ask-user 请求/回答通道与工具审批分开处理：宿主 SSE 推送问题，answer API 按 call id 恢复等待中的工具；新 steer 和 abort 会结束等待，重连时可以查询该会话仍待回答的问题。与参考行为一致，默认不设置提问超时；宿主可通过 `startServer({ askUserTimeoutMs })` 显式设置。
- 记忆工具由 Agent 自己的 host allowlist 管理；名称、scope 和内容长度受 schema/存储契约限制，不能指定任意文件路径。后台提取复用当前所选模型，并按 session 持久化游标，跳过已处理的 transcript 区间。
- Learning 负责主动技能蒸馏（Active Skill Distillation）。用户在聊天中使用 `/learn` 模式，配合 `distill_skill` 从对话中提炼可复用的 `SKILL.md`，写入当前工作区的 `<workspace>/.vibeharness/learning/skills`。设置页用于查询、启停、编辑、定位和删除各工作区的技能。所有蒸馏输出需经过内容安全检查、`listAuthoredSkillNames` 命名冲突校验与 `applyLearningOps` 后写入，不会变成可执行代码；普通回合结束不会触发后台自动学习模型请求。
- 对话运行中可以继续输入 steer 指令。BFF 将有界队列项写入 Agent-owned session journal，ReAct loop 在当前工具执行边界或并行工具批次收束后将它作为新的 user 消息继续执行。应用重启后，未投递的指令会作为待发送项展示；不会自动执行，用户可以放回输入框、重新排队或删除。

目录表示职责边界；文件按实际用途命名。模块测试与实现相邻，领域接入文件只负责对外组装。

## 子 Agent 编排

配套 GUI 的“Agent 架构”页配置子 Agent 角色、预算、委派深度和每个 Agent 的子任务数量。配置按工作区保存在用户配置目录下；`task` 工具和子 Agent runner 每次委派都会重新读取，因此保存后立即生效，不需要重启 Runtime。

主 Agent 可调用 `task` 并传入角色 id，例如：

```json
{
  "role": "researcher",
  "task": "检查这个改动可能引入的回归，并提供文件与行号证据。"
}
```

省略 `role` 时使用 `general`。每个角色独立定义指令、Token 上限和工具调用上限；所有角色目前共享同一个 Agent Runtime 和工具面。

Agent 的 `git` 工具与桌面 Git 页面共用 [git/module.ts](./git/module.ts) 暴露的工作区操作。状态、差异、日志和分支查询可直接读取；暂存、提交、创建和切换分支由宿主审批策略拦截后执行。

## 使用

### 工具运行时与后台任务

- 打包脚本为当前系统和架构准备 Python、Node.js、Git，下载文件均校验 SHA-256，资源位于应用的 `tool-runtimes` 目录。开发时运行 `bun run tools:prepare` 准备 `build/tool-runtimes/<platform>-<arch>`。跨架构打包可通过 `VIBEHARNESS_PREBUILT_TOOL_RUNTIMES` 指定按目标目录组织的已准备资源。
- 子进程优先使用应用提供的运行时，不改动系统 PATH。`python_repl` 和 `nodejs_repl` 在同一会话中保留变量，支持 `reset`，单次执行最长 60 秒。`exec` 的 `background` 参数可启动后台命令，`background_jobs` 支持列出、查询、等待和取消。任务仅对所属会话可见，服务重启后不保留运行中的进程。
- 受限命令使用操作系统隔离。Windows 使用 ACL 沙箱，Linux 使用随应用打包的 Bubblewrap 和用户命名空间，macOS 使用系统的 sandbox-exec。Linux 需要内核允许非特权用户命名空间。隔离不可用时拒绝执行，完整访问模式仍由会话权限策略控制。


在仓库根目录构建该 package：

```sh
bun install
bun run build
```

宿主可以通过 `@vibeharness/agent` 导入 `createAgentHarness`，或直接运行配套的 BFF：

```sh
bun src/server/server.ts
```

凭据通过 `VIBEHARNESS_CREDENTIALS_KEY` 加密保存。Agent 自己不拥有 Electron、HTTP server 或 GUI 生命周期。
