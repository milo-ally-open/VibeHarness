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

## 稳定版发布状态

项目当前尚未发布稳定版。源码提交 `155c4fd` 的跨平台 CI 已通过，发布校验器也有跨平台 SHA-512 与文件大小回归检查。最新文档提交 `b5286c5` 的 CI 中，Ubuntu 与 macOS 通过，Windows 验证作业返回退出码 1；本机随后全套测试 13/13 批次通过、打包脚本测试 21 项通过，但托管失败日志尚未复核，发布前仍需确认。

候选版本的功能摘要、已知限制和升级提示整理在[1.0.0 发布说明草案](docs/releases/v1.0.0-draft.md)。

当前 Windows `0.1.0` x64 离线安装包已在本机重新构建，包内运行时、后端、GUI 资源和 SHA-512 校验均通过。隔离可写目录安装与载荷校验通过。文件管理器直接启动未签名包会显示 Windows 安全警告；对指定目标 `E:\VibeHarness` 的安装复验在 Inno Setup 目录预检阶段返回 Win32 Access Denied（5），未更改目标文件或 ACL，安装没有完成。目标 ACL 显示当前用户组有修改权限，拒绝原因仍待排查。当前主机的 Electron 在应用入口执行前触发原生 V8 `EXCEPTION_BREAKPOINT`，因此桌面启动冒烟测试被记录为跳过；本机没有完成窗口、模型连接、文件与 Git 工作流的端到端验收。此包可用于本机验证，尚不能视为正式稳定发行包。

公开发布前仍需完成以下事项：

- 选择并加入项目许可证。仓库目前没有根目录 `LICENSE` 文件。
- 配置 Windows 代码签名，并配置 macOS Developer ID 签名与公证。本环境没有相应凭据，现有 Windows 安装包未签名，不能作为正式发行包。
- 在 Windows、macOS 和 Linux 原生环境构建最终安装包，并验收干净环境下的安装、首次启动、模型连接、文件与 Git 工作流、升级和卸载；当前 Windows 包的 SHA-512 已核对，macOS/Linux 资产及完整桌面验收仍未完成。
- 确认版本号与发布说明，再创建稳定版 tag 和 GitHub Release。完成以上门槛前不会标记或发布 `1.0.0`。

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
