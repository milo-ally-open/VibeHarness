<div align="center">
  <img src="src/client/desktop/Renderer/logo-vibe.png" alt="VibeHarness" width="96" height="96" />
  <h1>VibeHarness</h1>
  <p><strong>可编程 Agent 运行时驱动的桌面 AI 工作区</strong></p>
  <p>
    <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-1.4.3-000000?style=flat-square&logo=bun" alt="Bun 1.4.3" /></a>
    <a href="https://www.electronjs.org/"><img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 44" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" /></a>
  </p>
</div>

本地代码工作区、受控 Agent 工具与可扩展运行时，集成在一个 Electron 桌面应用中。

## 核心能力

| 桌面工作区 | Agent | 多模态文件 | 扩展 |
| --- | --- | --- | --- |
| 会话、文件预览、终端、Git | 审批、子 Agent、可编辑工作流 | `@` 引用、附件、Office / PDF / 图片 / 视频 / 音频信息 | Skills、MCP、插件、定时任务 |

Read 可按需返回文字、图片或两者；工具结果可展开查看实际读取的页面与帧。详见[多模态上下文](docs/FILE_CONTEXT.md)。

## 快速开始

需要 [Bun 1.4.3+](https://bun.sh/)。

```sh
git clone https://github.com/milo-ally-open/VibeHarness.git
cd VibeHarness
bun install
bun run dev
```

首次启动后，在设置中连接模型供应商。

<p>
  <img src="src/client/desktop/Models/assets/model-provider-openai.svg" width="20" alt="" /> OpenAI ·
  <img src="src/client/desktop/Models/assets/model-provider-anthropic.svg" width="20" alt="" /> Anthropic ·
  <img src="src/client/desktop/Models/assets/model-provider-gemini.svg" width="20" alt="" /> Google ·
  <img src="src/client/desktop/Models/assets/model-provider-deepseek.svg" width="20" alt="" /> DeepSeek
</p>

## 架构

```mermaid
flowchart LR
    Desktop["Desktop · Electron / React"] <--> Server["Server · Local BFF"]
    Server --> Kernel["Kernel · Agent Runtime"]
    Kernel --> Packages["Packages · SDK / Contracts"]
```

## 开发

| 命令 | 用途 |
| --- | --- |
| `bun run build` | 构建与源码检查 |
| `bun run check:types` | 应用与测试类型检查 |
| `bun run test` | 类型检查及单元、集成测试 |

[架构](docs/ARCHITECTURE.md) · [SDK](docs/SDK_QUICKSTART.md) · [插件开发](docs/PLUGIN_DEVELOPMENT.md) · [打包](docs/PACKAGING.md) · [贡献](CONTRIBUTING.md)
