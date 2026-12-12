# Vibe Coder Agent BFF

这个服务只服务于 `@vibeharness/vibe-coder-agent`。它承接桌面 renderer 的 HTTP/SSE 请求，连接 Agent Runtime、审批交互、会话、模型配置和 Git 工作区能力。

```sh
bun run build
bun server.ts
```

服务默认绑定 loopback，支持 `/healthz`、模型与 Provider 配置、会话、流式运行、工具审批和 Git 状态接口。Electron 宿主会为工作区选择创建对应的本地 BFF 实例。

增加其他 Agent 时，应为它创建独立的 Agent package 和相应的 `servers/<agent>/` BFF，不要把 Agent 策略移进内核或让这个 BFF 成为所有 Agent 的全局后端。
