<div align="center">
  <img src="src/client/desktop/Renderer/logo-vibe.png" alt="VibeHarness" width="104" height="104" />
  <h1>VibeHarness</h1>
  <p><strong>可编程 Agent 运行时驱动的桌面 AI 编程工作区</strong></p>
  <p>Programmable Agent Runtime · Desktop AI Coding Workspace</p>
  <p>
    <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-1.4.3-000000?style=flat-square&logo=bun" alt="Bun 1.4.3" /></a>
    <a href="https://www.electronjs.org/"><img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 44" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" /></a>
  </p>
  <p>
    <a href="#核心能力">核心能力</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#系统架构">系统架构</a> ·
    <a href="#模型接入">模型接入</a> ·
    <a href="#开发与文档">开发与文档</a>
  </p>
</div>

VibeHarness 将桌面工作区、Agent 运行时和可扩展工具整合在一起。会话、代码与文件留在本地工作区，Agent 通过受控工具完成任务，并在界面中呈现运行过程和结果。

## 核心能力

| 区域 | 能力 |
| --- | --- |
| **桌面工作区** | 多工作区与会话、文件搜索和预览、集成终端、Git 工作台 |
| **Agent 运行** | 流式对话、权限审批、子 Agent、可编辑工作流与文件检查点 |
| **文件上下文** | 通过 `@` 引用或添加附件；读取文本、Office、PDF、图片、视频帧与音频信息 |
| **运行控制** | 上下文用量、压缩、可配置记忆、工作区指令与定时任务 |
| **扩展** | Skills、MCP、插件，以及 Spec / Enhance 工具约束管理 |

Read 支持按需返回文字、视觉内容或两者，并在工具结果中展示实际读取的页面、图片或视频帧。文件格式、参数和实现细节见[多模态上下文指南](docs/FILE_CONTEXT.md)。

## 快速开始

需要 [Bun](https://bun.sh/) 1.4.3 或更高版本。

```sh
git clone https://github.com/milo-ally-open/VibeHarness.git
cd VibeHarness
bun install
bun run dev
```

开发模式会启动 Electron、前端热更新和本地 BFF。首次使用时，在设置中连接支持的模型供应商。

## 系统架构

```mermaid
flowchart TB
    subgraph Desktop["Desktop · Electron"]
      UI["React / Vite · Chat / Git / Workspace"]
      Host["Main / Preload · Host integration"]
    end
    subgraph Server["Server · Local BFF"]
      API["Loopback HTTP / SSE · Sessions / Approvals"]
    end
    subgraph Kernel["Kernel · Agent runtime"]
      Agent["Agent loop · Tools / Providers / Context"]
    end
    subgraph Packages["Packages · Shared contracts"]
      SDK["System / Runtime / SDK"]
    end
    UI <--> API
    Host --> API
    API --> Agent
    Agent --> SDK
```

| 层 | 职责 |
| --- | --- |
| [Desktop](src/client/desktop/) | Electron 主进程、受限 Preload 与 React 界面 |
| [Server](src/server/) | 本地 BFF，连接桌面端与 Agent Runtime |
| [Kernel](src/kernel/) | Agent 循环、工具、Provider 与上下文策略 |
| [Packages](src/packages/) | 可复用契约、运行时和 SDK |

## 模型接入

| 供应商 | 连接方式 |
| --- | --- |
| <img src="src/client/desktop/Models/assets/model-provider-openai.svg" width="20" alt="" /> OpenAI | ChatGPT OAuth、API Key |
| <img src="src/client/desktop/Models/assets/model-provider-anthropic.svg" width="20" alt="" /> Anthropic | Claude OAuth、API Key |
| <img src="src/client/desktop/Models/assets/model-provider-gemini.svg" width="20" alt="" /> Google | Google OAuth、Gemini API Key |
| <img src="src/client/desktop/Models/assets/model-provider-deepseek.svg" width="20" alt="" /> DeepSeek | API Key |

凭据由桌面端安全存储管理。模型能力、上下文限制和用量明细以供应商实际提供的信息为准。

## 开发与文档

| 命令 | 用途 |
| --- | --- |
| `bun run build` | 构建并检查源码目录 |
| `bun run check:types` | 构建并检查应用与测试类型 |
| `bun run test` | 运行类型检查和单元、集成测试 |
| `bun run package:win` | 打包 Windows 应用 |

生产形态启动可用 `bun run gui`，单独运行本地 BFF 可用 `bun run server`。

- [架构与依赖边界](docs/ARCHITECTURE.md)
- [多模态文件上下文](docs/FILE_CONTEXT.md)
- [Kernel 模块](src/kernel/README.md) · [Server 接口](src/server/README.md)
- [SDK 快速开始](docs/SDK_QUICKSTART.md) · [插件开发](docs/PLUGIN_DEVELOPMENT.md)
- [打包与发布](docs/PACKAGING.md) · [开发与贡献](CONTRIBUTING.md)
