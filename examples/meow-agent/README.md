# Meow Agent

一个单文件参考 bundle，用 VibeHarness 的契约呈现 MeowCode `src/agent` 的骨架：循环只负责控制流，工具面、审批、压缩与预算都由内核以服务形式注入。

## 运行

在仓库根目录：

```sh
bun install
bun run build
bun examples/meow-agent/main.ts --self-check
```

`--self-check` 完全离线、不联网、不写仓库：它在临时目录里组合运行时，验证工具面隔离、审批拒绝与放行、低阈值压缩、路径守卫、用量记账、预算终止与事件信封单调性，结束后删除临时目录。

环境变量：

- `MEOW_WORKSPACE`：把工具指向另一个目录（默认当前工作目录）。
- `MEOW_ALLOW_WRITES=1`：放行 write 工具的审批策略（默认拒绝）。

## 已移植

| MeowCode 概念 | 本 bundle 的实现 |
| --- | --- |
| 精简 ReAct 循环，循环拥有控制流 | `reactLoop`：迭代 → 模型 → 工具 → 回填消息并写入会话 |
| 任务面 / 元面工具隔离 | 内核 `SurfaceScopedToolCatalog`：`read`、`write` 在 task 面，`plan` 只在 meta 面 |
| 审批策略 | `ToolApprovalPolicyToken`：只显式放行 `read` / `plan`；`write` 需宿主设置 `MEOW_ALLOW_WRITES=1`，其他工具默认拒绝 |
| 压缩策略 | `CompactionPolicyToken` + SDK `createContextWindow`；self-check 用低阈值确认策略确实执行 |
| 会话存储 | SDK `createSessionStore`（内存、写时复制） |
| 预算与用量 | 内核按回合记账：`runtime.usage(runId)`，超限时事件流以 `budget_exhausted` 结束 |
| 工作区路径守卫 | 词法检查 + `realpath`：拒绝绝对路径、`..` 逃逸与工作区内的 symlink 逃逸 |
| 事件信封 | 内核盖 `runId` / `seq` / `ts`，self-check 断言每个 run 内严格单调 |

## 有意不移植

- 真实模型适配、鉴权与多模型路由：这里用确定性 `ScriptedProvider`，只按提示词首词触发固定工具调用。
- Usage 与 `maxTokens` 只统计经 runtime 包装的主模型调用。压缩策略若自行调用模型，该调用目前不计入这份 usage 和预算；策略作者需自行计量。
- 交互式审批通道与审批记忆：只演示 allow/deny 策略，`ask` 留给宿主实现。
- 子代理与委派：内核有 `SubagentRunnerToken`，本 bundle 未接线。
- 工具演化与编程：`ToolProgram`、`enhance` 类元工具属于 `examples/vibe-coder-agent`。
- MCP、外部工具、遥测、凭据存储与插件热更新：保留为内核能力，未在这一个 bundle 里展开。

目标是让架构对得上，而不是复刻 MeowCode 的完整体量。
