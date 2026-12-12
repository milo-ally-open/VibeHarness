# Vibe Coder Agent

这个目录是一个独立的 Agent Runtime package：它组合自己的 ReAct loop、上下文策略、模型接入和工具插件。代码依赖 VibeHarness 内核契约，但不把 Agent 策略放进 `kernel/`。

## 入口与组成

- `Harness.ts` 从 `vibeharness.agent.json` 组装插件 bundle，并提供宿主审批策略。
- `loop/ReAct.ts` 实现这个 Agent 的对话循环。
- `context/` 管理持久会话和模型上下文窗口。
- `providers/` 接入 ChatGPT 订阅、DeepSeek 与可配置的 OpenAI 兼容服务。
- `tools/` 定义任务工具和受控的 `spec` / `enhance` 工具。
- `vibeharness.agent.json` 声明此 Agent 使用的插件和配置。

## 使用

在仓库根目录构建该 package：

```sh
bun install
bun run build
```

宿主可以通过 `@vibeharness/vibe-coder-agent` 导入 `createAgentHarness`，或直接运行配套的 BFF：

```sh
bun servers/vibe-coder-agent/server.ts
```

凭据通过 `VIBEHARNESS_CREDENTIALS_KEY` 加密保存。Agent 自己不拥有 Electron、HTTP server 或 GUI 生命周期。
