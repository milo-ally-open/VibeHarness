# Unify Plugin, Skill, and MCP Lifecycle

## Context
Previously, installing a plugin via Marketplace only copied files to disk without discovering/enabling it or persisting enabled state across restarts. Furthermore, plugin-bundled `SKILL.md` files and companion `mcp.json` configs were ignored by `Skills` and `McpConfig`.

## Decision
- Added `statePath` persistence to `ExtensionHost` (`src/kernel/extensions/Runtime/extensionHost.ts`) so enabled plugins stay enabled across restarts.
- Added `ExtensionSkillRootsToken` and `ExtensionHost.activePluginPaths()`, wired into `Instructions`, `Skills`, `ReadTool`, and `skillsRoutes` so active plugins automatically expose their `SKILL.md`, `skills/`, `scripts/`, and `references/` and remove them when disabled/uninstalled.
- Extended `Skills` (`SkillEntry.baseDir`, `hasScripts`, `hasReferences`) to surface skill asset directories in the skill index.
- Extended `readMcpConfig` (`src/kernel/mcp/mcpConfig.ts`) with `pluginRoots` to load companion `mcp.json` from active plugins, and wired `marketplaceRoutes` + `extensionRoutes` to auto-discover, auto-enable, and reload MCP on plugin install/uninstall/import/toggle.
