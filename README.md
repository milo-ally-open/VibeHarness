<div align="center">

<img src="src/client/desktop/Renderer/logo-vibe.png" alt="VibeHarness Logo" width="96" height="96" />

# VibeHarness

**可编程 Agent 运行时驱动的桌面级 AI 编程工作区**

*Programmable Agent Runtime &amp; Extensible Desktop AI Coding Workspace*

<p>
  <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-%3E%3D1.4.3-000000?style=flat-square&logo=bun" alt="Bun >= 1.4.3" /></a>
  <a href="https://www.electronjs.org/"><img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 44" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" /></a>
  <a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/Architecture-Kernel%20%2B%20BFF%20%2B%20Desktop-6E56CF?style=flat-square" alt="Architecture" /></a>
</p>

[核心特性](#-核心特性) •
[模型供应商](#-多模型与推理接入) •
[系统架构](#-系统架构) •
[快速开始](#-快速开始) •
[SDK 与扩展](#-sdk-与扩展生态) •
[文档导航](#-文档导航)

</div>

---

**VibeHarness** 是一个集成了**可编程微内核运行时**、**本地 BFF 服务**与 **Electron 桌面 IDE** 的开源 AI Coding Agent 平台。

它不只是一个聊天壳，也不是把策略写死的黑盒应用——内核将契约与生命周期严格隔离在 [`src/packages/`](src/packages/)，产品级 Agent 能力沉淀在 [`src/kernel/`](src/kernel/)，并通过 [`src/server/`](src/server/) 与 [`src/client/desktop/`](src/client/desktop/) 提供完整的多工作区桌面体验：多模型 OAuth/API Key 接入、可视化子 Agent 编排与工作流编辑器、实时工具轨迹与审批沙箱、多格式文档工作区、Git 源码控制以及插件/Skills/MCP 生态。

---

## ✨ 核心特性

### 1. 桌面级 AI 工作区（Electron + React 19 + Vite）
- **多工作区与会话管理**：按工作区组织会话，支持关联多个文件夹、分支对话（Branch）、历史搜索与数据迁移。输入框选择关联文件夹，Git 分支随所选仓库联动。
- **可控执行流与统一审批**：支持流式推理输出、运行中 `steer` 指令插队、实时中断（Abort 不阻塞回合释放）、`ask_user` 多题澄清交互，以及统一的危险工具与子 Agent 审批弹窗。
- **专业文件与终端工作台**：
  - **代码与文档**：集成 Monaco Editor、Markdown（支持 GFM、KaTeX 公式与 Mermaid 图表）、PDF 分页提取与预览（`pdfjs-dist`），以及 Word / Excel / PowerPoint 原生渲染查看。
  - **源码控制（Git）**：内置变更 Diff 检视、分文件暂存/取消暂存、提交历史、分支切换与 AI 提交信息草稿生成。
  - **集成终端与检查器（Inspector）**：内置 `xterm` + `node-pty` 终端、Token/上下文窗口占用明细、压缩诊断日志与文件 Checkpoint 快照恢复。

### 2. 子 Agent 编排与可视化工作流
- **可视化工作流编辑器**：支持编排多阶段、多角色任务流，并与内核 `workflowRuntime` / 准入层级通道（Tier Lanes）打通。
- **精细化子 Agent 策略**：按角色独立配置系统指令、工具权限白名单与委派深度；结果经过宿主证据校验后回传主 Agent。

### 3. 上下文工程、记忆与可控演化
- **多源上下文注入**：自动装载工作区 `AGENTS.md` / `CLAUDE.md` / `.vibeharness/AGENTS.md`、项目规则（`.vibeharness/rules/*.md`）以及 `@path` 实时文件引用。
- **上下文压缩与持久记忆**：支持 Provider 原生压缩（如 Responses `/responses/compact`）与摘要回退投影；支持结构化记忆（`memory_read` / `memory_write` / `memory_delete`）。技能蒸馏由用户通过 Learn 模式或设置页主动触发。
- **Spec &amp; Enhance 受控工具演化**：通过独立的 meta 工具面（`spec` / `enhance`）查看可演化工具的状态与约束，并在宿主审批下通过 `ToolProgram` 提交受约束候选，不触碰源码与核心循环。

### 4. 插件市场、Skills 与 MCP 生态
- **多渠道扩展市场**：内置官方、社区与第三方渠道支持，涵盖 **Plugins**、**Skills** 与 **MCP Servers**（基于 `@modelcontextprotocol/sdk`）的安装、更新、启停与配置管理。
- **标准化扩展权限模型**：通过 `plugin.json` 声明 `apiVersion` 与权限（如 `tools`、`commands`、`storage`、`lifecycle-hooks`），提供隔离的持久化存储和 `turn_start` / `turn_end` 生命周期钩子。
- **自动化与自学习**：支持定时/周期性后台自动化任务（`Automations`）与可控的信号触发经验召回（`Learning`）。

---

## 🔌 多模型与推理接入

VibeHarness 通过 [`src/kernel/providers/`](src/kernel/providers/) 统一接入主流大模型供应商，支持模型能力发现、动态/分级推理强度（Reasoning Effort）与摘要控制，并在桌面端通过系统安全存储加密凭据（独立服务模式支持 `VIBEHARNESS_CREDENTIALS_KEY`）。

| 供应商 | 图标 | 接入方式 | 能力亮点 |
| --- | :---: | --- | --- |
| **OpenAI** | <img src="src/client/desktop/Models/assets/model-provider-openai.svg" width="24" alt="OpenAI" /> | ChatGPT OAuth 订阅 / API Key / 自定义 Responses | Responses API、上下文压缩、推理档位控制、`invalid_grant` 自动恢复 |
| **Anthropic** | <img src="src/client/desktop/Models/assets/model-provider-anthropic.svg" width="24" alt="Anthropic" /> | Claude OAuth / API Key | Anthropic Messages 协议、工具调用与扩展推理支持 |
| **Google** | <img src="src/client/desktop/Models/assets/model-provider-gemini.svg" width="24" alt="Google" /> | Google OAuth / Gemini API Key | Gemini 系列模型接入、视觉附件与工具调用支持 |
| **DeepSeek** | <img src="src/client/desktop/Models/assets/model-provider-deepseek.svg" width="24" alt="DeepSeek" /> | 官方 API Key | Anthropic Messages 兼容接入、推理模式与视觉支持 |

---

## 🏗 系统架构

VibeHarness 采用**单向分层架构**，将抽象契约、产品实现、BFF 编排与桌面界面清晰解耦：

```mermaid
flowchart TB
    subgraph Desktop["src/client/desktop — Electron 桌面应用"]
        UI["React 19 + Vite Renderer<br/>Chat / Workflow / Git / Marketplace / Inspector"]
        Main["Electron Main &amp; Preload<br/>安全存储 / Browser OAuth Bridge / 多工作区调度"]
    end

    subgraph Server["src/server — Agent BFF 服务 (Loopback HTTP / SSE)"]
        BFF["Sessions · Approvals · Providers · Git · Workspace<br/>Workflow · Marketplace · MCP · Skills · Automations"]
    end

    subgraph Kernel["src/kernel — 产品级 Agent Runtime"]
        Runtime["ReAct Loop · Subagent Runner · Context &amp; Memory<br/>Providers · LSP / MCP · OS Sandbox &amp; Checkpoints · 22+ Tools"]
    end

    subgraph Packages["src/packages — 可复用微内核契约"]
        SDK["@vibeharness/sdk"]
        Core["@vibeharness/runtime"]
        Contracts["@vibeharness/model · tool · context · loop"]
        Sys["@vibeharness/system (DI · Events · Transactional HMR)"]
        SDK --> Core --> Contracts --> Sys
    end

    UI <-->|Loopback HTTP + SSE| BFF
    Main -->|托管/唤醒本地 BFF| BFF
    BFF -->|装配与驱动| Runtime
    Runtime -->|遵循单向契约| SDK
```

### 核心内核包（`src/packages/`）

依赖方向严格保持单向：`system ← model / tool / context / loop ← runtime ← sdk`（由 `src/packages/system/test/deps.test.ts` 自动化守卫）：

| 包名 | 职责 |
| --- | --- |
| `@vibeharness/system` | 插件生命周期、Token 依赖注入容器、事件总线、演化协调与事务式 HMR（`@vibeharness/system/hmr`） |
| `@vibeharness/model` | 统一模型请求/消息结构、流式事件（`ModelEvent`）、`Usage` 与错误分类（`ProviderError`） |
| `@vibeharness/tool` | `Tool`、`ToolProgram`、`ToolCatalog` 与隔离工具面（`task` / `meta`） |
| `@vibeharness/context` | `SessionStore`、`ContextManager`、`TokenCounter` |
| `@vibeharness/loop` | `AgentInput`、`AgentEvent`、`AgentLoop` 与回合预算视图 |
| `@vibeharness/runtime` | `AgentRuntime`、Bundle 加载、内核级用量记账、事件序列信封、预算硬停与会话并发锁 |
| `@vibeharness/sdk` | 开发者统一入口：契约再导出、`defineTool` / `defineTools` 与默认实现 |

---

## 🚀 快速开始

### 环境要求
- **Bun** `>= 1.4.3`（包管理、脚本运行与测试执行）
- **Electron** `44.x`（由 `bun install` 自动安装，支持 Windows / macOS / Linux）

### 安装与运行

```sh
# 1. 安装依赖
bun install

# 2. 启动桌面端开发模式（Electron + Vite 热更新 + 本地 Agent BFF）
bun run dev

# 3. 或者构建后启动生产版桌面应用
bun run build
bun run gui

# 4. 仅启动本地 Loopback BFF 服务（不启动 Electron 窗口）
bun run server
```

> **安全提示**：BFF 默认仅监听 `loopback` 地址，不暴露到局域网；独立运行后端时可通过环境变量 `VIBEHARNESS_CREDENTIALS_KEY`（32 字节十六进制）保护本地加密凭据，切勿将密钥提交至仓库。

### 常用研发命令

```sh
bun run build        # 全量 TypeScript 编译、GUI 检查/构建与源码洁净度校验
bun run check:types  # build + 测试代码类型检查 (tsconfig.tests.json)
bun run test         # 类型检查 + 全量单元/集成测试
bun run test:watch   # 监听模式运行内核基础测试
```

---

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

## 📁 目录结构

```text
VibeHarness/
├── src/
│   ├── packages/          # 可复用内核契约与默认实现 (system, model, tool, context, loop, runtime, sdk)
│   ├── kernel/            # Agent 运行时实现 (ReAct, context, providers, tools, subagents, git, mcp, lsp, platform)
│   ├── server/            # Loopback BFF 服务 (HTTP/SSE 路由、审批、会话、工作流、市场、Git、工作区)
│   └── client/desktop/    # Electron 主进程、Preload 与 React/Vite 桌面端工作区
├── resources/             # 内置市场图标、内置 Skills 与 Well-known 配置
├── docs/                  # 架构与设计文档
├── scripts/               # 构建与源码洁净度校验脚本
├── CONTRIBUTING.md        # 开发与贡献指南
└── package.json
```

---

## 📚 文档导航

| 文档 | 内容说明 |
| --- | --- |
| [docs/PACKAGING.md](docs/PACKAGING.md) | Windows、Linux、macOS 安装包构建、签名与验证 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 四层架构详解、单向依赖守卫、事件/用量/审批/压缩/工作流核心数据流 |
| [src/kernel/README.md](src/kernel/README.md) | Agent Runtime 内部模块、工具体系、`Spec/Enhance`、记忆与学习机制说明 |
| [src/server/README.md](src/server/README.md) | Agent BFF 接口边界、SSE 流式运行、Steer 与 Git/Workspace 安全约束 |
| [docs/PLUGIN_DEVELOPMENT.md](docs/PLUGIN_DEVELOPMENT.md) | 插件目录、MCP 与 Skill 配置示例 |
| [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) | 当前阶段范围、验证与已知限制 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 本地环境搭建、代码与目录规范、测试要求及提交流程 |

---

## 🧭 设计原则

- **契约优先**：`src/packages/` 只定义接口、信封与生命周期，不绑定具体厂商协议或 UI 实现。
- **策略即 Token**：模型、循环、工具目录、上下文、审批与记忆策略均通过服务 Token 装配与替换。
- **宿主守门，安全优先**：危险操作审批、路径隔离、凭据加密与预算硬停由宿主与内核强制执行；`Spec` / `Enhance` 仅在受限 `ToolProgram` 契约内演进，绝不越权修改源码。
