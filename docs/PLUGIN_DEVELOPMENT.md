# VibeHarness Plugin Development Guide (`MCP + Skill`)

VibeHarness standardizes plugins around **`MCP + Skill`**: every plugin is a self-contained directory that bundles its **tools** (via `mcp.json` or optional `index.ts`), its **instructions** (via `SKILL.md`), and optional **reference/script assets** (`scripts/`, `references/`).

## Directory Layout

```text
my-plugin/
├── plugin.json      # Required manifest (id, name, version, apiVersion: 1, permissions)
├── mcp.json         # Standard MCP server definition (stdio or HTTP)
├── server.ts        # Self-contained MCP server (stdin/stdout JSON-RPC 2.0)
├── SKILL.md         # Agent skill instructions describing when & how to use the tools
├── scripts/         # Optional helper scripts readable/executable by the Agent
└── references/      # Optional reference documentation readable by the Agent
```

## 1. `plugin.json`

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "apiVersion": 1,
  "permissions": ["tools"]
}
```

- `id` must match the folder name (`my-plugin`).
- When `mcp.json` is present, `main` is optional.

## 2. `mcp.json`

```json
{
  "mcpServers": {
    "my_plugin": {
      "command": "${VIBEHARNESS_BUN_EXECUTABLE}",
      "args": ["${VIBEHARNESS_PLUGIN_DIR}/server.ts"],
      "env": {}
    }
  }
}
```

- `${VIBEHARNESS_PLUGIN_DIR}` is automatically expanded to the plugin's installed directory.
- Tools exposed by `my_plugin` are registered in the Agent runtime as `mcp__my_plugin__<tool_name>`.

## 3. `SKILL.md`

```markdown
---
name: my-plugin
description: Short trigger description for when the Agent should use this plugin.
---

# My Plugin Guide
Explain the workflow and exact `mcp__my_plugin__*` tool names here.
```

- When the plugin is enabled, `SKILL.md` (plus `baseDir`, `scripts/`, and `references/`) is automatically indexed into the Agent's available skills and readable via `read`.
- When the plugin is disabled or uninstalled, its MCP servers, tools, and `SKILL.md` are all unloaded together.

## Reference Examples

- Official Browser Use plugin: `resources/marketplace/plugins/browser-use/`
- Official Computer Use plugin: `resources/marketplace/plugins/computer-use/`
