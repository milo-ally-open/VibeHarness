<div align="center">
  <img src="src/client/desktop/Renderer/logo-vibe.png" alt="VibeHarness" width="104" height="104" />
  <h1>VibeHarness</h1>
  <p><strong>可编程 Agent 运行时驱动的桌面 AI 编程工作区</strong></p>
  <p>
    <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-1.4.3-000000?style=flat-square&logo=bun" alt="Bun" /></a>
    <a href="https://www.electronjs.org/"><img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
  </p>
</div>

## 快速开始

需要 [Bun](https://bun.sh/) 1.4.3 或更高版本。

```sh
bun install
bun run dev
```

在设置中连接模型即可开始。使用 `@` 搜索文件，使用 `/` 选择命令与技能。

## 能力

- **桌面工作区** · 会话、文件预览、终端与 Git 工作台
- **Agent** · 流式执行、工具审批、子 Agent 与可视化工作流
- **上下文** · 多模态读取、用量统计、压缩与可配置记忆
- **扩展** · Skills、MCP、插件与定时任务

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
    Server <--> Kernel["Kernel · Agent Runtime"]
    Kernel --> Packages["Packages · SDK / Runtime"]
```

## 开发

| 命令 | 用途 |
| --- | --- |
| `bun run build` | 构建与源码检查 |
| `bun run test` | 类型检查与测试 |
| `bun run package:win` | Windows 打包 |

[架构](docs/ARCHITECTURE.md) · [多模态上下文](docs/FILE_CONTEXT.md) · [SDK](docs/SDK_QUICKSTART.md) · [插件开发](docs/PLUGIN_DEVELOPMENT.md) · [打包](docs/PACKAGING.md) · [贡献指南](CONTRIBUTING.md)
