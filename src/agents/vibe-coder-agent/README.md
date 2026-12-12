# Vibe Coder Agent

这个目录是一个独立的 Agent Runtime package：它组合自己的 ReAct loop、上下文策略、模型接入和工具插件。代码依赖 VibeHarness 内核契约，但不把 Agent 策略放进 `kernel/`。

## 入口与组成

- `harness.ts` 从 `vibeharness.agent.json` 组装插件 bundle，并提供宿主审批策略。
- `loop/module.ts` 暴露 ReAct loop，实现放在 `loop/ReAct/`；`loop/PlanExecute/` 留作后续实现。
- `context/module.ts` 汇总 `Sessions/` 与 `Window/` 两个上下文实现。
- `workspace/module.ts` 与 `git/module.ts` 分别暴露工作区和 Git 能力，实现放在 `workspace/Files/` 与 `git/Git/`。
- `providers/module.ts` 暴露模型插件；`providers/DeepSeek/`、`providers/OpenAI/` 分别维护 provider 实现，跨 provider 选择逻辑直接放在 `providers/router.ts`。
- `tools/module.ts` 同时组装工具 catalog 并导出工具插件，避免为每个工具增加重复的根级转发文件。工具实现按职责放在 `tools/<ToolName>/`，内部文件用小驼峰 `*Tool.ts` 命名，例如 `tools/ReadTool/readTool.ts`；注册名保持小写 `read`、`edit`。
- `platform/module.ts` 按当前操作系统选择 `platform/Win/`、`platform/Mac/` 或 `platform/Linux/` 的命令实现，并统一启动外部程序。
- `vibeharness.agent.json` 按 `model`、`tool`、`context`、`loop` 四个维度声明插件及配置；harness 在 Agent 包内转换为 kernel bundle loader 所需的运行清单，不改变 kernel 契约。

## 模型、压缩与审批

- DeepSeek 通过 Anthropic Messages 协议调用：`POST /anthropic/v1/messages`。历史中的 assistant 工具调用与后续工具结果会按 Messages 的 `tool_use` / `tool_result` 结构往返。
- OpenAI 订阅与自定义 Responses Provider 通过 Responses API 调用。启用压缩时先请求 `/responses/compact`，把厂商返回的 opaque compaction item 原样带回同一模型请求；模型或端点不支持时，按 Agent 的上下文策略生成摘要并保留最近消息。DeepSeek Messages 当前走摘要回退。
- Agent 在上下文接近窗口阈值时压缩；provider 明确报告上下文溢出时，runtime 也会进行一次压缩后重试。压缩请求经过 runtime 的用量计量与预算。
- 宿主对 `read`、`calculate`、`spec` 和 Git 只读操作应用 allowlist；其他工具先进入审批回路。桌面端通过 SSE 显示审批卡片，批准一次才执行；拒绝、取消或等待超时都会拒绝本次调用。
- 对话运行中可以继续输入 steer 指令。BFF 将它排入该 session 的运行队列，ReAct loop 在模型完成当前输出后将其作为新的 user 消息继续执行。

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

在仓库根目录构建该 package：

```sh
bun install
bun run build
```

宿主可以通过 `@vibeharness/vibe-coder-agent` 导入 `createAgentHarness`，或直接运行配套的 BFF：

```sh
bun src/server/vibe-coder-agent/server.ts
```

凭据通过 `VIBEHARNESS_CREDENTIALS_KEY` 加密保存。Agent 自己不拥有 Electron、HTTP server 或 GUI 生命周期。
