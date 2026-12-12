# VibeHarness

**一个用于构建可编程 Agent 运行时的小内核。**

VibeHarness 把运行时限制在契约与生命周期上：模型、循环、工具与上下文策略都由开发者决定，再通过插件组合成一个可运行的 bundle。内核不会替你选模型厂商，也不规定循环怎么写。

## 环境要求

- Bun 1.4.3 或更高版本
- 默认凭据库在 Windows 上使用 DPAPI；其他系统需要设置 `VIBEHARNESS_CREDENTIALS_KEY`（32 字节十六进制）

## 快速开始

```sh
bun install
bun run build
bun examples/vibe-coder-agent/main.ts --self-check
```

`--self-check` 不联网、不需要登录，只验证工具面隔离与工具演化流程。启动交互式终端会话：

```sh
bun run example
```

首次运行会打开浏览器完成 ChatGPT 登录；之后在 `You>` 提示符输入消息，`/help` 查看命令，`/exit` 退出。也可以在命令行直接给第一条消息：

```sh
bun run example "检查并改进 calculate 工具"
```

## 内核包（`kernel/`）

| 包 | 提供什么 |
| --- | --- |
| `@vibeharness/system` | 插件生命周期、服务注册、事件、演化协调、事务式 HMR（`@vibeharness/system/hmr`） |
| `@vibeharness/model` | 模型请求/消息、流事件、`Usage`、`ProviderError` 分类 |
| `@vibeharness/tool` | `Tool`、`ToolProgram`、`ToolCatalog` 与工具面（task/meta） |
| `@vibeharness/context` | `SessionStore`、`ContextManager`、`TokenCounter` |
| `@vibeharness/loop` | `AgentInput`、`AgentEvent`、`AgentLoop` 与回合预算视图 |
| `@vibeharness/runtime` | `AgentRuntime`、bundle 加载、用量记账、预算硬停、会话并发锁 |
| `@vibeharness/sdk` | 开发者入口：契约再导出、`defineTool`/`defineTools`、默认实现（catalog、会话、上下文窗口）、telemetry |

依赖方向是单向的：`system ← model/tool/context/loop ← runtime ← sdk`，由 `kernel/system/test/deps.test.ts` 守着。

几条已经固定的约定：

- 事件信封由内核盖：`runId`、`seq`、`ts` 不由循环伪造，`AgentRuntime.eventsSince()` 可重放。
- 用量由内核记账：`runtime.usage(runId)` 返回本次运行的 token 汇总（含可选的缓存 token）。
- 预算是执法而不是建议：超过 `maxTokens`/`maxToolCalls`/`deadlineMs` 时，事件流以 `budget_exhausted` 结束。
- 协议不进口内核：`ModelProvider` 是契约，适配器留在 bundle 或 SDK 的可选层。

## 目录结构

```text
kernel/     内核包（system/model/tool/context/loop/runtime/sdk）
examples/   可运行的示例 Agent
docs/       教程
```

## 学习路径

[`examples/vibe-coder-agent`](examples/vibe-coder-agent) 是一个完整的教学 Agent：自带 ReAct 循环、ChatGPT 模型适配、会话与上下文策略、工具集，以及受控的工具演化流程。

[教程 1](docs/tutorial1.md) 从内核契约出发，一步步讲到可运行的终端会话：模型接入、工具与 `ToolProgram`、上下文管理、插件组合与热更新。示例自己的 [README](examples/vibe-coder-agent/README.md) 提供最简运行命令。

## 常用命令

```sh
bun run build        # 编译所有内核包与示例
bun run check:types  # 构建 + 测试代码类型检查
bun run test         # 上述检查 + 全量测试
bun run test:watch   # 监听模式跑测试
bun run example      # 启动示例 Agent
bun run dev          # 启动示例并监听源码（HMR）
```

## 设计原则

- **契约优先**：内核只描述接口和生命周期，不做实现选择。
- **策略即 token**：循环、模型、工具目录、上下文、审批与预算都能通过服务 token 替换。
- **插件是生命周期单位**：校验、隔离、事务式替换与依赖重启由 system 负责。
- **Agent 不能改实现**：演化只能通过 `ToolProgram` 提出候选，由宿主校验并提交；Agent 拿不到源码编辑器，也拿不到 reload manager。
