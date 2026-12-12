# Vibe Coder Agent

基于 VibeHarness 的完整教学 Agent bundle。它自带 ReAct 循环、ChatGPT 模型适配、会话与上下文策略、任务工具集，以及受控的工具演化流程。

## 运行

在仓库根目录：

```sh
bun install
bun run build
bun run example
```

在示例目录里也可以直接运行：

```sh
cd examples/vibe-coder-agent
bun run example
```

宿主会启动交互式终端对话。在 `You>` 提示符输入消息，输入 `/exit` 退出。首次使用会打开浏览器完成 ChatGPT 登录。

默认模型是 `gpt-6-luna`；如果当前账户不可用，用 `--model=<slug>` 换成账户里可见的模型。

开发时监听插件源码：

```sh
bun run dev
```

在本目录下，`bun run dev` 会以同样的宿主入口启动并开启源码监听。

不登录、只检查本地组合是否正确：

```sh
bun examples/vibe-coder-agent/main.ts --self-check
```

## 目录结构

- `main.ts`：唯一的宿主入口。
- `loop/react.ts`：Agent 循环实现。
- `models/chatgpt-plan.ts`：把模型契约接到 ChatGPT plan API。
- `context/`：会话存储与上下文窗口策略（都通过 SDK 工厂创建）。
- `tools/`：工具目录（SDK 工厂）与每个工具一个 PascalCase 文件。
- `vibeharness.agent.json`：插件组合清单。
- 编译产物输出到 `build/`。

[`docs/tutorial1.md`](../../docs/tutorial1.md) 从内核契约开始逐步搭建这个示例，并解释模型接入、工具与 `ToolProgram`、上下文管理、运行时组合、终端宿主与系统管理的热更新。
