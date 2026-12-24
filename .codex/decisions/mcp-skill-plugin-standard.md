# MCP + Skill 插件开发范式与内核扩展说明

## 背景
为了将 `browser-use`、`computer-use` 等能力标准化为 **MCP + Skill** 架构（`plugin.json` + `mcp.json` + `server.ts` + `SKILL.md`），插件无需强制编写 `index.ts` 与 `api.registerTool` 胶水代码。

## 内核扩展点
1. **支持纯 `mcp.json` 插件（可选 `main` / `entry`）**
   - `src/kernel/extensions/Manifest/extensionTypes.ts`：`DiscoveredExtension.entry` 改为可选。
   - `src/kernel/extensions/Manifest/extensionManifest.ts`：`readExtension` 允许插件目录包含 `mcp.json` 时省略 `manifest.main` 与 `index.ts`。
   - `src/kernel/extensions/Runtime/extensionLoader.ts`：`createExtensionPlugin` 在 `!extension.entry` 时返回轻量 `definePlugin`，避免强行动态导入不存在的入口文件。

2. **插件级 `${VIBEHARNESS_PLUGIN_DIR}` 变量展开**
   - `src/kernel/mcp/mcpConfig.ts`：`readMcpConfig` 在读取 `<pluginRoot>/mcp.json` 时自动将 `command`、`args`、`env` 中的 `${VIBEHARNESS_PLUGIN_DIR}` 展开为插件根目录的绝对路径，确保插件安装到任意 `VIBEHARNESS_HOME` 路径后均可直接定位 `server.ts` 等本地脚本。

## 复用性与规范性
- 上述能力为所有第三方与官方 `MCP + Skill` 插件共享，符合 `AGENTS.md` 中“通用可复用 + 规范一致性”的内核扩展要求。
