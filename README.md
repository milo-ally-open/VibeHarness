<div align="center">
  <img src="src/client/desktop/Renderer/logo-vibe.png" alt="VibeHarness Logo" width="104" height="104" />
  <h1>VibeHarness</h1>
  <p><strong>可编程 Agent 运行时驱动的桌面 AI 编程工作区</strong></p>
  <p>Programmable Agent Runtime · Desktop AI Coding Workspace</p>
  <p>
    <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-1.4.3-000000?style=flat-square&logo=bun" alt="Bun 1.4.3" /></a>
    <a href="https://www.electronjs.org/"><img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 44" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" /></a>
  </p>
  <p><a href="#核心功能">核心功能</a> · <a href="#快速开始">快速开始</a> · <a href="#系统架构">系统架构</a> · <a href="#模型接入">模型接入</a> · <a href="#文档">文档</a></p>
</div>

## 核心功能

| 工作区 | Agent | 扩展 |
| --- | --- | --- |
| 多工作区与会话、文件编辑、终端、Git 工作台 | 流式对话、工具审批、子 Agent、可视化工作流 | Skills、MCP、插件、定时任务 |
| 文件与文档预览、上下文用量与压缩 | 可配置的记忆与工作区指令、文件检查点 | 通过 Spec / Enhance 查看和调整工具约束 |

## 快速开始

需要 [Bun](https://bun.sh/) 1.4.3 或更高版本。

```sh
bun install
bun run dev
```

开发模式启动 Electron、前端热更新和本地 BFF。在设置中连接模型供应商后即可创建会话。

| 常用命令 | 用途 |
| --- | --- |
| `bun run build` | 构建项目并检查源码目录 |
| `bun run test` | 类型检查及单元、集成测试 |
| `bun run package:win` | 构建 Windows 安装包 |

## 系统架构

```mermaid
flowchart TB
    Desktop["Desktop · Electron / React"]
    BFF["Server · HTTP / SSE"]
    Kernel["Kernel · Agent / Tools / Providers"]
    SDK["Packages · Runtime / SDK / Contracts"]
    Desktop <--> BFF
    BFF --> Kernel
    Kernel --> SDK
```

| 层级 | 职责 |
| --- | --- |
| [Packages](src/packages/) | 可复用的契约、运行时与 SDK |
| [Kernel](src/kernel/) | Agent 循环、工具、模型与上下文 |
| [Server](src/server/) | 本地 BFF、会话与接口编排 |
| [Desktop](src/client/desktop/) | Electron 主进程与 React 界面 |

## 模型接入

| 供应商 | 接入方式 |
| --- | --- |
| <img src="src/client/desktop/Models/assets/model-provider-openai.svg" width="20" alt="" /> OpenAI | ChatGPT OAuth、API Key |
| <img src="src/client/desktop/Models/assets/model-provider-anthropic.svg" width="20" alt="" /> Anthropic | Claude OAuth、API Key |
| <img src="src/client/desktop/Models/assets/model-provider-gemini.svg" width="20" alt="" /> Google | Google OAuth、Gemini API Key |
| <img src="src/client/desktop/Models/assets/model-provider-deepseek.svg" width="20" alt="" /> DeepSeek | API Key |

模型能力与用量展示取决于供应商提供的信息。凭据由桌面端安全存储管理。

## 文档

- [架构与依赖边界](docs/ARCHITECTURE.md)
- [SDK 快速开始](docs/SDK_QUICKSTART.md) · [插件开发](docs/PLUGIN_DEVELOPMENT.md)
- [打包与发布](docs/PACKAGING.md) · [项目状态](docs/PROJECT_STATUS.md)
- [开发与贡献](CONTRIBUTING.md)
