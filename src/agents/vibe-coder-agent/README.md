# Vibe Coder Agent

这个目录是一个独立的 Agent Runtime package：它组合自己的 ReAct loop、上下文策略、模型接入和工具插件。代码依赖 VibeHarness 内核契约，但不把 Agent 策略放进 `kernel/`。

## 入口与组成

- `Harness.ts` 从 `vibeharness.agent.json` 组装插件 bundle，并提供宿主审批策略。
- `loop/ReAct.ts` 实现这个 Agent 的对话循环。
- `context/` 管理持久会话和模型上下文窗口。
- `workspace/` 提供路径受限的工作区目录枚举与文本预览。
- `providers/` 接入 ChatGPT 订阅、DeepSeek 与可配置的 OpenAI 兼容服务。
- `tools/` 定义文件、命令、Git、任务委派和受控的 `spec` / `enhance` 工具。
- `vibeharness.agent.json` 声明此 Agent 使用的插件和配置。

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

Agent 的 `git` 工具与桌面 Git 页面共用 [git/Git.ts](./git/Git.ts) 中的工作区操作。状态、差异、日志和分支查询可直接读取；暂存、提交、创建和切换分支由宿主审批策略拦截后执行。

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
