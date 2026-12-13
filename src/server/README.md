# Agent BFF

这个服务承接桌面 renderer 的 HTTP/SSE 请求，连接 `src/kernel` 中的 Agent Runtime、审批交互、会话、模型配置和 Git 工作区能力。

```sh
bun run build
bun server.ts
```

服务默认绑定 loopback，支持 `/healthz`、模型与 Provider 配置、会话、流式运行、steer、运行取消、工具审批、工作区目录与文本预览，以及 Git 工作流接口。工作区 API 仅允许访问当前根目录，隐藏 `.git` 和 `node_modules`，并限制预览文件为 1 MiB。对话运行通过 `POST /api/sessions/:id/run` 建立流；运行期间 `POST /api/sessions/:id/steer` 会排入追加指令，`POST /api/sessions/:id/abort` 取消该会话当前运行，并将 `AbortSignal` 传递给 Agent Runtime。审批通过 SSE 发给桌面宿主，未处理的请求 90 秒后自动拒绝。Git API 提供状态、差异、暂存/取消暂存、提交历史和分支操作；所有命令通过参数数组调用，不经过 shell，并将路径限制在当前仓库。Electron 宿主会为工作区选择创建对应的本地 BFF 实例。

Agent 运行策略归 `src/kernel`；本 BFF 是该运行时的宿主适配层，不包含 Agent loop 或上下文策略。
