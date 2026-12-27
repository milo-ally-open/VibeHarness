# VibeHarness 系统架构

本文档说明 VibeHarness 从微内核契约到桌面应用 UI 的四层架构、模块边界与核心运行链路。

---

## 1. 分层总览

| 层级 | 目录 | 职责边界 |
| --- | --- | --- |
| **Desktop UI** | `src/client/desktop/` | Electron 主进程、受限 Preload 与 React 19 / Vite 渲染器；负责多工作区管理、UI 交互、系统安全存储与 OAuth 浏览器宿主桥接 |
| **BFF Service** | `src/server/` | 仅监听 loopback 的 HTTP + SSE 服务；承接桌面端请求，编排 Agent Runtime、审批回路、会话、Git、工作区文件与市场生态 |
| **Agent Kernel** | `src/kernel/` | 产品级 Agent 实现；组合 ReAct loop、上下文窗口/压缩、记忆/规则、多模型 Provider、22+ 工具、MCP/LSP、OS 沙箱与子 Agent 编排 |
| **Runtime Packages** | `src/packages/` | 领域无关的可复用微内核与 SDK；定义契约、Token DI 容器、事件信封、用量记账与事务式 HMR |

---

## 2. 微内核单向依赖（`src/packages/`）

`src/packages/` 下的依赖关系严格单向，并由 `src/packages/system/test/deps.test.ts` 在测试阶段强制校验：

```text
@vibeharness/system
   ↑
   ├── @vibeharness/model
   ├── @vibeharness/tool
   ├── @vibeharness/context
   └── @vibeharness/loop
          ↑
   @vibeharness/runtime
          ↑
   @vibeharness/sdk
```

### 关键内核不变量
1. **事件信封不可伪造**：`runId`、`seq`、`ts` 统一由 `AgentRuntime` 封装签发，支持 `AgentRuntime.eventsSince()` 事件重放。
2. **用量与预算在内核层结算**：`runtime.usage(runId)` 汇总本次运行的 token 与缓存 token 用量；当显式配置 `maxTokens` / `maxToolCalls` / `deadlineMs` 超限时，流式事件以 `budget_exhausted` 硬停。
3. **协议不污染内核**：`ModelProvider` 仅作为抽象契约存在于 `@vibeharness/model`，OpenAI / Anthropic / Google / DeepSeek 的具体 HTTP/SSE 适配位于 `src/kernel/providers/`。

---

## 3. 核心运行链路

### 3.1 对话运行、Steer 与取消
```text
Desktop Composer
  ──POST /api/sessions/:id/run──▶ BFF Session Route
                                    ├─▶ 写入会话 & 启动 ReAct Loop
                                    ├─▶ SSE 推送 text_delta / reasoning_delta / tool_start / tool_result / usage_estimate
  ◀─SSE 事件流──────────────────────┘

运行中追加指令:
  POST /api/sessions/:id/steer ──▶ 写入有序 Steer 队列 ──▶ ReAct 在工具边界或批次收束后作为新 user 消息接续

主动中断:
  POST /api/sessions/:id/abort ──▶ 触发 AbortSignal ──▶ ReAct 立即结算并释放回合锁，不无限等待底层插件清理
```

### 3.2 工具审批与 `ask_user` 澄清通道
- **Allowlist 与审批回路**：只读工具（如 `read`、`read_many`、`list_dir`、`glob`、`grep`、`calculate`、`spec` 及只读 Git 操作）默认放行；写入、执行（`exec`）及写 Git 操作按权限模式进入审批。
- **统一弹窗与子 Agent 透传**：待审批请求通过 SSE 推送至桌面端，由 `ApprovalDialog` 统一展示，子 Agent 的审批请求也会关联回所属父会话。
- **独立澄清通道**：`ask_user` 通过独立的问题事件与回答端点挂起工具执行，支持多题选择或自定义文本输入，不与工具权限审批混用。

### 3.3 多供应商接入与凭证恢复
- `src/kernel/providers/` 维护 OpenAI（ChatGPT OAuth / API Key / 自定义 Responses）、Google Gemini（OAuth / API Key）、Anthropic Claude（OAuth / API Key）与 DeepSeek（API Key）。
- 桌面端在主进程通过 `safeStorage` 保护敏感凭据，并通过 `Browser/browserHost.cjs` 与 `kernel/tools/BrowserTool/browserHost.ts` 协调 OAuth 浏览器回调；当检测到 `invalid_grant` 等失效凭据时，清理过期授权令牌并保留账号绑定信息，确保 UI 准确进入可重连状态。

### 3.4 上下文、记忆与受控演化（`Spec` / `Enhance`）
- **上下文装配**：每轮推理整合 `AGENTS.md` / `CLAUDE.md` / `.vibeharness/AGENTS.md`、`.vibeharness/rules/*.md`、`@path` 文件引用以及检索到的记忆索引。
- **双工具面隔离**：任务工具位于 `task` 面，`spec` 与 `enhance` 位于独立的 `meta` 面，二者不能跨面调用；`enhance` 只能对工具自己声明的 `ToolProgram` 提交结构化候选，并受宿主审批保护。

---

## 4. 工作区与会话

工作区是命名容器，可关联多个文件夹。会话归属工作区，执行时选择其中一个文件夹作为工作目录。Git 操作和分支显示以所选文件夹的仓库为准；非仓库目录仍可用于会话。权限由统一宿主策略管理。

Plan 支持计划审阅和编辑，Goal 保存目标与进度，并通过运行时续接机制推进任务。续接受预算、用户暂停和阻塞状态约束。Learn 通过显式操作触发技能蒸馏。

## 5. 延伸阅读

- [src/kernel/README.md](../src/kernel/README.md) — Agent Runtime 内部各领域模块与运行策略详解
- [src/server/README.md](../src/server/README.md) — BFF HTTP/SSE 接口与安全约束说明
