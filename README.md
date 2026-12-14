# VibeHarness

**一个用于构建可编程 Agent 运行时的小内核。**

VibeHarness 把运行时限制在契约与生命周期上：模型、循环、工具与上下文策略都由开发者决定，再通过插件组合成一个可运行的 bundle。内核不会替你选模型厂商，也不规定循环怎么写。

## 环境要求

- Bun 1.4.3 或更高版本
- 桌面端使用 Electron；依赖由 Bun 安装，在 Windows、macOS 和 Linux 上使用同一启动入口
- 桌面端通过系统安全存储保护模型凭据密钥；独立运行本地服务时，可设置 `VIBEHARNESS_CREDENTIALS_KEY`（32 字节十六进制）。

### 开发模式

```sh
bun install
bun run dev
```

`bun run dev` 一键启动 Electron 桌面端、Vite renderer 开发服务器和本地 Agent 后端。内核在后端进程中装配运行；前端资源支持热更新，`/api` 与事件流请求由 Vite 转发到后端。修改桌面 UI 时使用此命令。

### 启动桌面应用

```sh
bun install
bun run gui
```

`bun run gui` 会先构建 renderer，再启动 Electron 桌面窗口和本地 Agent server，适合检查生产构建。GUI 通过受限 preload API 控制窗口，聊天请求经 loopback HTTP 送到 Agent server。也可以只启动本地 HTTP server：

```sh
bun run server
```

服务器只监听 loopback 地址，不开放到局域网。独立服务的凭据密钥不要写入仓库或提交到版本控制。

## 快速开始

```sh
bun install
bun run build
```

构建通过后运行 `bun run gui` 启动 Electron 桌面端，或运行 `bun run server` 单独启动本地服务。日常 UI 开发使用 `bun run dev`。

### 从零组装一个最小 Agent

下面这个离线例子把五个部分都接起来：`ModelProvider`、一个 `Tool`、会话与上下文、开发者自定义的 `AgentLoop`，以及负责组合和运行它们的 `AgentRuntime`。模型是确定性的假模型，不需要 API key；接入真实模型时，只需替换 `demoModel` 插件。

将代码保存为仓库根目录的 `quick-agent.ts`，然后运行 `bun quick-agent.ts`：

```ts
import { z } from "zod";
import {
  AgentLoopToken,
  ModelProviderToken,
  createContextWindow,
  createRuntime,
  createSessionStore,
  createToolCatalog,
  definePlugin,
  defineTool,
  defineTools,
  type AgentEventPayload,
  type AgentLoop,
  type ModelEvent,
  type ModelProvider,
} from "@vibeharness/sdk";

const hello = defineTool({
  definition: {
    name: "hello",
    description: "Say hello to a person.",
    inputSchema: z.object({ name: z.string() }),
  },
  execute: async ({ name }) => ({ content: `Hello, ${name}!` }),
});

// A deterministic model keeps this example offline. Replace it with your model adapter.
const demoModel: ModelProvider = {
  id: "demo-model",
  async listModels() {
    return [{ id: "demo", displayName: "Demo", provider: this.id, supportsTools: true }];
  },
  async resolveModel(modelId) {
    return { id: modelId, displayName: "Demo", provider: this.id, supportsTools: true };
  },
  async *generate({ messages }): AsyncIterable<ModelEvent> {
    const last = messages.at(-1);
    if (last?.role === "tool") {
      yield { type: "text_delta", text: last.content };
      yield { type: "done", stopReason: "end_turn" };
      return;
    }
    const user = [...messages].reverse().find((message) => message.role === "user");
    yield {
      type: "tool_call",
      id: "hello-1",
      name: "hello",
      arguments: { name: user?.content ?? "world" },
    };
    yield { type: "done", stopReason: "tool_use" };
  },
};

// This loop owns the ReAct control flow. The runtime supplies model, tools,
// session storage and context management through AgentCapabilities.
const loop: AgentLoop = {
  id: "quick-start.react",
  async *run(input, capabilities): AsyncIterable<AgentEventPayload> {
    let session = await capabilities.sessions.append(input.sessionId, {
      role: "user",
      content: input.message,
    });
    let messages = [...session.messages];
    const append = async (message: (typeof messages)[number]) => {
      session = await capabilities.sessions.append(input.sessionId, message);
      messages = [...messages, message];
    };

    for (let turn = 0; turn < (input.maxIterations ?? 4); turn += 1) {
      const tools = capabilities.tools.list("task").map((tool) => ({
        name: tool.definition.name,
        description: tool.definition.description,
        jsonSchema: z.toJSONSchema(tool.definition.inputSchema),
      }));
      const prepared = await capabilities.context.prepare({
        session,
        messages,
        instructions: input.instructions ?? "Answer the user and use tools when useful.",
        tools,
      });
      const calls: Extract<ModelEvent, { type: "tool_call" }>[] = [];
      let text = "";

      for await (const event of capabilities.model.generate({
        messages: prepared.messages,
        instructions: prepared.instructions,
        tools: prepared.tools,
      })) {
        if (event.type === "tool_call") calls.push(event);
        if (event.type === "text_delta") {
          text += event.text;
          yield { type: "text_delta", text: event.text };
        }
        if (event.type === "usage") yield event;
      }

      if (text !== "" || calls.length > 0) {
        await append({ role: "assistant", content: text, ...(calls.length ? { toolCalls: calls } : {}) });
      }
      if (calls.length === 0) {
        yield { type: "done", runId: input.runId ?? "quick-start" };
        return;
      }

      for (const call of calls) {
        yield { type: "tool_start", tool: call.name, callId: call.id };
        const result = await capabilities.tools.execute(call.name, call.arguments, {
          runId: input.runId ?? "quick-start",
          sessionId: input.sessionId,
        });
        yield {
          type: "tool_result",
          tool: call.name,
          callId: call.id,
          result: result.content,
          ...(result.isError ? { isError: true } : {}),
        };
        await append({
          role: "tool",
          content: result.content,
          toolCallId: call.id,
          ...(result.isError ? { isError: true } : {}),
        });
      }
    }
    yield { type: "done", runId: input.runId ?? "quick-start" };
  },
  async cancel() {},
  async dispose() {},
};

const plugins = [
  { plugin: createToolCatalog({ name: "quick.catalog", version: "1.0.0" }) },
  { plugin: createSessionStore({ name: "quick.sessions", version: "1.0.0" }) },
  {
    plugin: createContextWindow({ name: "quick.context", version: "1.0.0" }),
    config: { maxMessages: 80 },
  },
  { plugin: defineTools({ name: "quick.tools", version: "1.0.0", tools: [hello] }) },
  {
    plugin: definePlugin({
      name: "quick.model",
      version: "1.0.0",
      provides: [ModelProviderToken],
    }, (context) => context.provide(ModelProviderToken, demoModel)),
  },
  {
    plugin: definePlugin({
      name: "quick.loop",
      version: "1.0.0",
      provides: [AgentLoopToken],
    }, (context) => context.provide(AgentLoopToken, loop)),
  },
];

const runtime = await createRuntime({ plugins });
try {
  for await (const event of runtime.run({
    sessionId: "quick-session",
    runId: "quick-run",
    message: "Ada",
  })) {
    if (event.type === "text_delta") process.stdout.write(event.text);
  }
  process.stdout.write("\n");
} finally {
  await runtime.dispose();
}
```

运行结果是 `Hello, Ada!`。循环是示例自己的策略；可以独立替换模型、工具、上下文插件或 Loop，而 runtime 继续负责组合、用量和事件信封。

### 桌面端扩展的持久化状态

桌面端扩展通过 `plugin.json` 声明 API 版本与能力。扩展默认不加载；用户启用后，宿主才执行其入口。需要保存设置或任务数据时，扩展必须声明 `storage` 权限：

```json
{
  "id": "task-notes",
  "name": "Task Notes",
  "version": "1.0.0",
  "apiVersion": 1,
  "permissions": ["tools", "commands", "storage"],
  "main": "index.mjs"
}
```

扩展入口通过 `api.storage.get<T>(key)`、`api.storage.set(key, value)` 和 `api.storage.delete(key)` 读写 JSON 值。每个扩展有独立命名空间，数据保存在用户配置目录下的 `VibeHarness/plugin-data/<extension-id>.json`，停用或重启不会清除。没有 `storage` 权限的扩展调用这些方法会在激活时失败；宿主没有配置存储目录时也会明确报错。

扩展可声明 `lifecycle-hooks` 权限后注册 `api.on("turn_start", handler)` 与 `api.on("turn_end", handler)`。开始事件包含 `sessionId`、`turnId` 和用户文本；结束事件还包含 `status`（`completed`、`aborted`、`error` 或 `interrupted`）及可选错误信息。宿主在终止事件交给调用方前等待结束钩子完成。钩子异常会被隔离，不会阻止回合收尾；扩展停用或热卸载时订阅会自动注销。

## 内核包（`src/packages/`）

| 包 | 提供什么 |
| --- | --- |
| `@vibeharness/system` | 插件生命周期、服务注册、事件、演化协调、事务式 HMR（`@vibeharness/system/hmr`） |
| `@vibeharness/model` | 模型请求/消息、流事件、`Usage`、`ProviderError` 分类 |
| `@vibeharness/tool` | `Tool`、`ToolProgram`、`ToolCatalog` 与工具面（task/meta） |
| `@vibeharness/context` | `SessionStore`、`ContextManager`、`TokenCounter` |
| `@vibeharness/loop` | `AgentInput`、`AgentEvent`、`AgentLoop` 与回合预算视图 |
| `@vibeharness/runtime` | `AgentRuntime`、bundle 加载、用量记账、预算硬停、会话并发锁 |
| `@vibeharness/sdk` | 开发者入口：契约再导出、`defineTool`/`defineTools`、默认实现（catalog、会话、上下文窗口）、telemetry |

依赖方向是单向的：`system ← model/tool/context/loop ← runtime ← sdk`，由 `src/packages/system/test/deps.test.ts` 守着。

几条已经固定的约定：

- 事件信封由内核盖：`runId`、`seq`、`ts` 不由循环伪造，`AgentRuntime.eventsSince()` 可重放。
- 用量由内核记账：`runtime.usage(runId)` 返回本次运行的 token 汇总（含可选的缓存 token）。
- 预算是执法而不是建议：超过 `maxTokens`/`maxToolCalls`/`deadlineMs` 时，事件流以 `budget_exhausted` 结束。
- 协议不进口内核：`ModelProvider` 是契约，适配器留在 bundle 或 SDK 的可选层。

## 目录结构

```text
src/packages/  可复用的运行时契约与默认实现
src/kernel/    Agent 实现：context、git、loop、platform、providers、tools、workspace 等领域
src/server/    对应 Agent 的 BFF 服务
src/client/desktop/ Electron 主进程、preload、renderer 与桌面 UI
```

产品代码按职责直接放在 `src/packages`、`src/kernel`、`src/server` 和 `src/client/desktop`。Agent 策略由 `src/kernel` 实现，BFF 编排该运行时，Electron 桌面端通过本地服务访问它。

## 学习路径

Agent 运行时的组成和开发约定见 [`src/kernel/README.md`](src/kernel/README.md)。内核契约位于 `src/packages`，服务端和桌面端分别位于 `src/server` 与 `src/client/desktop`。

## 常用命令

```sh
bun run build        # 编译内核包、Agent、服务端和桌面界面
bun run check:types  # 构建 + 测试代码类型检查
bun run test         # 上述检查 + 全量测试
bun run test:watch   # 监听模式跑测试
```

## 设计原则

- **契约优先**：内核只描述接口和生命周期，不做实现选择。
- **策略即 token**：循环、模型、工具目录、上下文、审批与预算都能通过服务 token 替换。
- **插件是生命周期单位**：校验、隔离、事务式替换与依赖重启由 system 负责。
- **Agent 不能改实现**：演化只能通过 `ToolProgram` 提出候选，由宿主校验并提交；Agent 拿不到源码编辑器，也拿不到 reload manager。
