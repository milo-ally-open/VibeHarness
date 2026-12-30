# SDK 与扩展开发

> 本文介绍如何通过 `@vibeharness/sdk` 独立组装 Agent runtime。若要开发可从桌面端导入的插件，请看 [插件开发指南](./PLUGIN_DEVELOPMENT.md) 与其中的 [桌面工具](../examples/plugins/desktop-tool-starter/README.md)、[MCP + Skill](../examples/plugins/mcp-skill-starter/README.md) 起步示例。两种入口的清单、生命周期和运行环境不同。

## 🧩 SDK 与扩展生态

### 1. 使用 `@vibeharness/sdk` 从零组装 Agent

开发者可以脱离桌面端，直接使用 `@vibeharness/sdk` 组合自定义模型、工具、会话与循环。下面是一个可直接运行的离线最小示例（保存为 `quick-agent.ts` 后执行 `bun quick-agent.ts`）：

<details>
<summary>展开查看完整可运行示例（quick-agent.ts）</summary>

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

const runtime = await createRuntime({
  plugins: [
    { plugin: createToolCatalog({ name: "quick.catalog", version: "1.0.0" }) },
    { plugin: createSessionStore({ name: "quick.sessions", version: "1.0.0" }) },
    { plugin: createContextWindow({ name: "quick.context", version: "1.0.0" }), config: { maxMessages: 80 } },
    { plugin: defineTools({ name: "quick.tools", version: "1.0.0", tools: [hello] }) },
    {
      plugin: definePlugin({ name: "quick.model", version: "1.0.0", provides: [ModelProviderToken] }, (ctx) =>
        ctx.provide(ModelProviderToken, demoModel)
      ),
    },
    {
      plugin: definePlugin({ name: "quick.loop", version: "1.0.0", provides: [AgentLoopToken] }, (ctx) =>
        ctx.provide(AgentLoopToken, loop)
      ),
    },
  ],
});

try {
  for await (const event of runtime.run({ sessionId: "quick-session", runId: "quick-run", message: "Ada" })) {
    if (event.type === "text_delta") process.stdout.write(event.text);
  }
  process.stdout.write("\n");
} finally {
  await runtime.dispose();
}
```

</details>

### 2. 编写桌面端扩展（`plugin.json`）

桌面端扩展默认不自动加载，需由用户在扩展面板显式启用。需要持久化状态或监听回合生命周期时，在 `plugin.json` 中声明对应权限：

```json
{
  "id": "task-notes",
  "name": "Task Notes",
  "version": "1.0.0",
  "apiVersion": 1,
  "permissions": ["tools", "commands", "storage", "lifecycle-hooks"],
  "main": "index.mjs"
}
```

- **`storage`**：通过 `api.storage.get<T>(key)` / `set(key, value)` / `delete(key)` 读写独立命名空间下的 JSON 数据（位于用户配置目录 `VibeHarness/plugin-data/<extension-id>.json`）。
- **`lifecycle-hooks`**：注册 `api.on("turn_start", handler)` 与 `api.on("turn_end", handler)`，异常与卸载生命周期均由宿主隔离。

---
