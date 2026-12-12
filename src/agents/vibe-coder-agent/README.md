# Vibe Coder Agent

这个目录是一个独立的 Agent Runtime package：它组合自己的 ReAct loop、上下文策略、模型接入和工具插件。代码依赖 VibeHarness 内核契约，但不把 Agent 策略放进 `kernel/`。

## 入口与组成

- `Harness.ts` 从 `vibeharness.agent.json` 组装插件 bundle，并提供宿主审批策略。
- `loop/ReAct.ts` 是 ReAct 接入点，实现放在 `loop/ReAct/`；`loop/PlanExecute/` 留作后续实现。
- `context/Sessions.ts` 与 `context/Window.ts` 是上下文接入点，各自实现放在同名目录。
- `workspace/Files.ts` 和 `git/Git.ts` 是工作区与 Git 接入点，实现分别放在 `workspace/Files/` 和 `git/Git/`。
- `providers/DeepSeek.ts`、`providers/OpenAISubscription.ts` 等是 provider 接入点，具体 provider 实现按 `providers/deepseek/`、`providers/openai/` 归档；`providers/ModelRouter.ts` 负责选择和路由。
- `tools/Read.ts`、`tools/Edit.ts` 等是大驼峰工具接入点；每个工具的内部实现位于对应目录，并使用小驼峰 `*Tool.ts` 命名，例如 `tools/ReadTool/readTool.ts`。工具注册名保持小写 `read`、`edit`；`tools/catalog.ts` 负责工具目录。
- `platform/OpenExternal.ts` 是平台能力接入点，平台实现分别放在 `platform/win/`、`platform/mac/`、`platform/linux/`。
- `vibeharness.agent.json` 声明此 Agent 使用的插件和配置。

实现文件放在所属模块目录中，模块测试与实现相邻。跨模块调用通过明确的模块入口完成，避免把不同职责重新集中到大型工具或 provider 文件里。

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

Agent 的 `git` 工具与桌面 Git 页面共用 [git/Git.ts](./git/Git.ts) 暴露的工作区操作。状态、差异、日志和分支查询可直接读取；暂存、提交、创建和切换分支由宿主审批策略拦截后执行。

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
