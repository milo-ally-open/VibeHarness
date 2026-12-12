# 教程 1：从零构建一个 Agent Bundle

本教程讲解 [`examples/vibe-coder-agent`](../examples/vibe-coder-agent) 是怎么搭起来的：从内核契约一路走到可运行的终端会话，包括模型接入、工具、上下文管理、ReAct 循环、插件组合与热更新。

核心设计规则只有一条：**VibeHarness 提供小而稳定的契约与生命周期原语，Agent 的行为由 bundle 作者决定。** 内核不替你选模型厂商，也不规定循环策略、工具策略或上下文策略。

## 1. 运行成品示例

需要 Bun 1.4.3 或更高版本。默认凭据库在 Windows 上使用 DPAPI；其他系统需要把 `VIBEHARNESS_CREDENTIALS_KEY` 配成 32 字节的十六进制密钥。

在仓库根目录执行：

```sh
bun install
bun run build
bun examples/vibe-coder-agent/main.ts --self-check
```

启动交互式对话：

```sh
bun run example
```

示例自己定义了 `example`、`dev`、`self-check` 三个脚本，所以进入示例目录后同样可用：

```sh
cd examples/vibe-coder-agent
bun run example
bun run dev
bun run self-check
```

首次运行会打开浏览器完成 ChatGPT 登录。连接成功后，在 `You>` 提示符输入消息；同一会话里的后续消息会保留上下文。输入 `/help` 查看命令，`/exit` 退出。也可以在命令行给一条初始消息，之后继续对话：

```sh
bun run example "检查并改进 calculate 工具"
```

开发时监听源码、按插件粒度热替换：

```sh
bun run dev
```

阅读本教程时可以对照这个目录：

```text
examples/vibe-coder-agent/
├── main.ts                  # 宿主入口与终端对话
├── README.md                # 示例速查
├── package.json
├── tsconfig.json
├── vibeharness.agent.json    # 插件组合清单
├── loop/
│   └── react.ts              # ReAct 循环实现
├── models/
│   └── chatgpt-plan.ts       # ChatGPT 模型适配器
├── context/
│   ├── sessions.ts           # 会话存储（SDK 工厂）
│   └── window.ts             # 上下文窗口策略（SDK 工厂）
└── tools/
    ├── catalog.ts            # 工具目录（SDK 工厂）
    ├── Calculate.ts
    ├── Read.ts
    ├── Write.ts
    ├── Edit.ts
    ├── Exec.ts
    ├── Spec.ts
    └── Enhance.ts
```

每个可调用工具占一个 PascalCase 命名的 TypeScript 文件，`Spec` 与 `Enhance` 也遵守同一规则。示例的编译产物统一输出到 `examples/vibe-coder-agent/build/`。

## 2. 从内核契约出发

内核包只描述接口与生命周期边界，具体决策留给 Agent bundle。

| 包 | bundle 能拿到什么 |
| --- | --- |
| `@vibeharness/loop` | Agent 输入、回合事件、能力对象与 `AgentLoop` 契约 |
| `@vibeharness/model` | 模型请求、消息、工具 schema、供应商契约与流事件 |
| `@vibeharness/context` | 会话与上下文管理契约 |
| `@vibeharness/tool` | 工具、`ToolProgram`、执行上下文与工具目录契约 |
| `@vibeharness/system` | 插件、服务、生命周期、校验、演化协调与 HMR |
| `@vibeharness/runtime` | bundle 加载与可运行的 `AgentRuntime` |
| `@vibeharness/sdk` | 开发者入口：契约再导出、`defineTool()`/`defineTools()`、默认实现 |

依赖方向是单向的：

```text
main.ts（宿主）
  └── AgentRuntime
       └── system 的 PluginRuntime
            ├── bundle 的 AgentLoop
            ├── bundle 的 ModelProvider
            ├── bundle 的 ToolCatalog
            └── bundle 的 SessionStore 与 ContextManager
```

runtime 只负责把清单里选中的服务装配起来。本示例的 ReAct 循环、计算器、模型适配器与消息窗口策略都不在内核里。

## 3. 创建 bundle 骨架

一个 Agent bundle 把「一个可运行 Agent 的全部实现」收在一处。先按循环、工具、上下文、模型分目录，再补宿主入口与清单：

```text
my-agent/
├── loop/
├── tools/
├── context/
├── models/
├── main.ts
├── vibeharness.agent.json
├── package.json
└── tsconfig.json
```

示例的 [`package.json`](../examples/vibe-coder-agent/package.json) 声明它用到的内核工作区包；[`tsconfig.json`](../examples/vibe-coder-agent/tsconfig.json) 把 `rootDir` 指向 bundle、`outDir` 指向 `build`，让 JavaScript 与声明文件落在一个目录。根 Bun 工作区包含该示例，所以 `workspace:*` 依赖能在本地解析。

清单是 bundle 的组合配方：每一项指明插件模块与其导出名。下面是示例完整的清单：

```json
{
  "name": "@vibeharness/vibe-coder-agent",
  "version": "0.1.0",
  "plugins": [
    {
      "name": "@vibeharness/vibe-coder-agent.tool-catalog",
      "entry": "./tools/catalog.ts",
      "exportName": "toolCatalog"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.sessions",
      "entry": "./context/sessions.ts",
      "exportName": "sessionStore"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.context-window",
      "entry": "./context/window.ts",
      "exportName": "contextWindow",
      "config": { "maxMessages": 80 }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.chatgpt-plan",
      "entry": "./models/chatgpt-plan.ts",
      "exportName": "chatGPTPlan",
      "config": {
        "appName": "VibeHarness",
        "credentialsPath": "$localData/VibeHarness/chatgpt-plan.enc"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.calculate",
      "entry": "./tools/Calculate.ts",
      "exportName": "calculator"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.read",
      "entry": "./tools/Read.ts",
      "exportName": "read",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.write",
      "entry": "./tools/Write.ts",
      "exportName": "write",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.edit",
      "entry": "./tools/Edit.ts",
      "exportName": "edit",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.exec",
      "entry": "./tools/Exec.ts",
      "exportName": "exec",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.spec",
      "entry": "./tools/Spec.ts",
      "exportName": "spec"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.enhance",
      "entry": "./tools/Enhance.ts",
      "exportName": "enhance"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.react-loop",
      "entry": "./loop/react.ts",
      "exportName": "reactLoop",
      "config": {}
    }
  ]
}
```

配置值支持 `$bundle`、`$workspace`、`$localData` 这类 bundle 变量；示例用它们把工作区边界和凭据位置写清楚。清单里的条目要和 bundle 实际导出的插件、服务 token 保持一致。

## 4. 接入模型

bundle 自己实现一个满足 `@vibeharness/model` 契约的供应商，并注册 `ModelProviderToken`。示例的 [`models/chatgpt-plan.ts`](../examples/vibe-coder-agent/models/chatgpt-plan.ts) 用 Sign in with ChatGPT 与 OpenAI Responses API 完成这件事。

宿主会向供应商查询账户与可用模型。未连接的用户先走浏览器登录（PKCE + 本地回调），供应商校验返回的身份令牌与 plan 权限后才发起模型请求。示例默认使用 `gpt-6-luna`，可以用 `--model=<slug>` 选择账户可见的其他模型。

每次生成时，适配器把会话消息与 JSON Schema 工具定义转换成 Responses API 的输入，把文本与函数调用事件流式交回循环，并通过模型契约报告完成或错误。工具执行始终发生在本地，模型只负责提出调用。

凭据记录存放在源码树之外：Windows 上使用当前用户的 DPAPI 加密；其他系统要求 `VIBEHARNESS_CREDENTIALS_KEY`，并用 AES-256-GCM 加密保存。登录只是 plan 用量的用户授权，不读取 Codex 的私有缓存，也不暴露 ChatGPT 对话历史。

这个示例选择了特定适配器，但其他 bundle 完全可以换成本地模型、API key 供应商或别的服务——`@vibeharness/model` 与 runtime 都不需要改。

## 5. 定义工具与 ToolProgram

普通工具由名称、描述、输入 schema 和执行函数组成。每个工具单独放在 `tools/` 下的 PascalCase 文件里；示例使用 SDK 的 `defineTool()`（[`tools/Calculate.ts`](../examples/vibe-coder-agent/tools/Calculate.ts)）：

```ts
const calculateTool = defineTool({
  definition: {
    name: "calculate",
    description: "Evaluate a bounded arithmetic expression.",
    inputSchema: z.object({ expression: z.string().min(1) }),
  },
  execute: async ({ expression }) => ({
    content: String(calculate(expression)),
  }),
  program: calculatorProgram,
  commitCandidate: commitCalculatorCandidate,
});
```

输入 schema 在执行前校验模型给出的参数；`execute` 完成任务并返回结构化结果。工具还可以暴露自己的 `ToolProgram`，演化流程只能通过它来检视或提出变更。

计算器的 `ToolProgram` 演示了四个操作：

1. `describe()`：说明可变更的能力与约束。
2. `inspect()`：返回结构化状态（版本、最大表达式长度）。
3. `propose(change)`：接受 `set_max_expression_length`，产出候选状态。
4. `validate(candidate)`：校验取值是 100 到 10000 之间的整数。

校验通过后，系统请工具提交候选。计算器用一次状态赋值作为提交点，候选里没有源码文本，也没有文件路径。没有可变更内容的工具同样会暴露只读的 `ToolProgram`。

示例的任务工具是 `Calculate`、`Read`、`Write`、`Edit`、`Exec`。普通工作区工具被限制在用户工作区内，并保护 Agent bundle 目录；`Exec` 在没有操作系统级工作区沙箱时默认失败关闭。

## 6. 分离元工具与可编程任务工具

示例向循环暴露两个工具面：

- 任务面：`read`、`write`、`edit`、`exec`、`calculate`。
- 元认知面：`spec`、`enhance`。

[`tools/Spec.ts`](../examples/vibe-coder-agent/tools/Spec.ts) 提供任务工具 `ToolProgram` 的只读描述与最近执行结果；[`tools/Enhance.ts`](../examples/vibe-coder-agent/tools/Enhance.ts) 接收结构化变更请求，转交给目标任务工具的 `ToolProgram`，再请系统演化管理器校验并提交候选。

边界由代码强制，不靠提示词。示例的 [`tools/catalog.ts`](../examples/vibe-coder-agent/tools/catalog.ts) 只是调用 SDK 的 `createToolCatalog()`；这个默认目录在元工具注册时会剥离任何编程能力，换成只读、不可提案的接口，也不会把元工具登记为演化目标。因此 Agent 拿不到修改 `Spec`/`Enhance` 的编程接口。

这个 Agent 只能通过各工具定义的接口演化**选定的工具行为**；它不能借此修改循环、上下文管理器、模型适配器、内核或元工具。候选的校验与提交归系统所有，Agent 既没有通用源码编辑器，也没有 reload manager。

## 7. 存储会话与准备上下文

对话持久化与上下文选择是两件独立的插件职责，示例都直接用 SDK 的默认实现：

[`context/sessions.ts`](../examples/vibe-coder-agent/context/sessions.ts) 通过 `createSessionStore()` 注册 `SessionStoreToken`。内存实现负责创建会话，并以不可变方式追加用户、助手与工具消息。它刻意保持简单：进程结束会话即消失；生产 bundle 换成数据库实现即可，循环契约不变。

[`context/window.ts`](../examples/vibe-coder-agent/context/window.ts) 通过 `createContextWindow()` 注册 `ContextManagerToken`。每次模型请求前，它只保留最近配置条数的消息，示例清单把 `maxMessages` 设为 80。其他 Agent 可以在同一契约后面做摘要、长期记忆检索、敏感内容脱敏或从别处组装上下文。

窗口策略只决定**本轮发哪些消息**，不会删除会话底层的完整历史。

## 8. 编写 Agent 循环

ReAct 循环在 [`loop/react.ts`](../examples/vibe-coder-agent/loop/react.ts)，注册 `AgentLoopToken`，并注入它需要的服务：`ModelProviderToken`、`ToolCatalogToken`、`SessionStoreToken`、`ContextManagerToken`。

每次 `AgentRuntime.run()` 时，循环会：

1. 创建或取回会话，追加用户消息。
2. 取得当前会话消息，交给上下文管理器准备下一次模型请求。
3. 从任务面与元工具面构建模型可见的工具 schema。
4. 流式读取模型输出，收集文本与工具调用。
5. 把助手回复与工具调用记录追加进会话。
6. 通过工具目录执行每个工具调用，追加结果并发出工具结果事件。
7. 重复模型生成，直到模型不再请求工具；超过迭代上限则报告错误。

循环拥有这段控制流；模型传输、工具行为与上下文策略始终是注入的服务。它还会拒绝同一会话的并发回合，并把取消操作传递到正在进行的模型与工具调用。

循环只产出事件「载荷」：`runId`、`seq`、`ts` 这类信封字段由 runtime 统一盖上，`eventsSince()` 可以按序号重放。token 用量也由 runtime 记账（`runtime.usage(runId)`），回合预算（`maxTokens`/`maxToolCalls`/`deadlineMs`）同样在 runtime 侧执法，超限时事件流以 `budget_exhausted` 结束。

## 9. 组合插件并启动终端

[`main.ts`](../examples/vibe-coder-agent/main.ts) 是 bundle 唯一的宿主入口。`createVibeCoderAgent()` 找到 `vibeharness.agent.json` 后调用 `loadRuntimeBundle()`：runtime 加载清单里的每个插件模块、解析配置、装配服务，返回 Agent runtime 与销毁方法。

随后 CLI 会：

1. 读取模型账户，必要时登录，并选择可用模型。
2. 用 Node 的 `readline/promises` 打开终端提示符。
3. 整个对话共用一个会话 ID。
4. 每轮调用 `bundle.runtime.run({ sessionId, message, model })`，并实时显示文本、工具活动与结果。
5. 处理 `/help` 与 `/exit`，最后在 `finally` 里销毁 bundle。

`main.ts` 只有在被直接运行时才启动 CLI，所以其他宿主也可以导入它复用装配逻辑。示例自己的 [`README.md`](../examples/vibe-coder-agent/README.md) 有更简洁的运行说明。

## 10. 用系统管理的热更新开发

运行 `bun run dev` 或传 `--watch`，system 会监听清单里启用的插件源码。HMR 属于 `@vibeharness/system`，通过 `@vibeharness/system/hmr` 子路径暴露；`@vibeharness/runtime` 在加载 bundle 时使用这个加载器。

被监听的源码变化时：

1. Bun 把入口模块和它相对依赖的 TypeScript/JavaScript 重新打包到 `node_modules/.vibeharness-cache/<bundle 指纹>/`（源码树之外，避免监听器看到自己的产物）。
2. system 把选中的插件导出加载进一个隔离的候选 fiber。
3. 激活前先校验候选的服务绑定。
4. 等待受影响的在途操作到达安全边界，然后替换活动插件并销毁旧 fiber。
5. 如果候选加载或校验失败，候选被销毁，旧插件继续生效。

这是**开发者 HMR**：人改源码，系统安全替换插件。Agent 驱动的工具演化是另一条路径：Agent 提交结构化的 `ToolProgram` 变更，系统校验并提交，全程不把源码树或 reload manager 交给 Agent。

监听器跟踪的是清单里启用的插件条目及其源码依赖；修改清单本身需要重启宿主。HMR 与宿主同进程运行，它不是不可信第三方代码的隔离边界。

## 11. 构建、检查与扩展

在仓库根目录：

```sh
bun run build
bun run check:types
bun examples/vibe-coder-agent/main.ts --self-check
```

自检会验证：元工具不会成为演化目标、`spec` 不泄露元工具的编程细节、合法的计算器候选会生效、非法候选被拒绝且不替换已生效状态。

想按这个模式再做一个 Agent，就在 bundle 里做选择：实现自己的循环、模型供应商、工具、`ToolProgram`、会话存储与上下文策略；把它们的插件导出写进清单；最后给它一个宿主 `main.ts`。内核包继续保持「可复用契约 + 系统生命周期」的定位。

## 参考文件

- [Agent bundle README](../examples/vibe-coder-agent/README.md)
- [Bundle 清单](../examples/vibe-coder-agent/vibeharness.agent.json)
- [交互宿主](../examples/vibe-coder-agent/main.ts)
- [ReAct 循环](../examples/vibe-coder-agent/loop/react.ts)
- [ChatGPT 模型供应商](../examples/vibe-coder-agent/models/chatgpt-plan.ts)
- [会话存储](../examples/vibe-coder-agent/context/sessions.ts)
- [上下文窗口](../examples/vibe-coder-agent/context/window.ts)
- [工具目录](../examples/vibe-coder-agent/tools/catalog.ts)
- [计算器工具与 ToolProgram](../examples/vibe-coder-agent/tools/Calculate.ts)
- [Spec 工具](../examples/vibe-coder-agent/tools/Spec.ts)
- [Enhance 工具](../examples/vibe-coder-agent/tools/Enhance.ts)

模型授权流程可参考 OpenAI 的 Sign in with ChatGPT 文档：[登录](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)、[模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)、[预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)、[账号与会话](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)。
