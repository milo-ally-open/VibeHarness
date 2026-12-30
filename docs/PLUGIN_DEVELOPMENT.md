# VibeHarness Plugin Development

VibeHarness supports two extension entry points. A desktop extension uses `index.ts` and the host API for tools, commands, hooks, and storage. An MCP + Skill plugin pairs an MCP server in `mcp.json` with Agent instructions in `SKILL.md`. A directory may include both entry points.

Start with the runnable, dependency-free [MCP + Skill example](../examples/plugins/mcp-skill-starter/README.md). Import its directory from **Plugins → Import → Import plugin directory**, then enable it in the installed plugins list.

## Directory Layout

```text
my-plugin/
├── plugin.json      # Required manifest (id, name, version, apiVersion: 1, permissions)
├── mcp.json         # Standard MCP server definition (stdio or HTTP)
├── server.ts        # Optional self-contained stdio MCP server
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
- `apiVersion` must be `1`. Unsupported versions are rejected.
- `permissions` must be a non-empty list of unique supported permissions.
- `version` is the plugin's release label. The current host does not resolve plugin dependency ranges or select compatible releases from it.
- `main` may be omitted when `mcp.json` is present. For a code extension, set `main` to its entry file or provide an `index.ts`, `index.mts`, `index.js`, `index.mjs`, or `index.cjs` file.
- The manifest is strict. Current permission values are `tools`, `tool-hooks`, `commands`, `storage`, `lifecycle-hooks`, `browser`, and `computer-use`.

Permissions expose host APIs to a code extension. They do not sandbox plugin code or an MCP subprocess. Import only code you trust.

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
- `${PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_ROOT}` are also recognized for compatibility.
- Other `${NAME}` values are read from the host process environment when the MCP server starts. Keep credentials in environment variables and out of manifests and source files.
- MCP tools are registered with server and tool names plus a stable suffix. Use the exact tool name shown in the active catalog.
- For a stdio server, write JSON-RPC protocol messages to stdout. Send diagnostics to stderr so they cannot corrupt the MCP stream.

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

The plugin `version` is informational today. `apiVersion` is the host contract version and is validated exactly. The host does not yet declare a supported-version range for third-party plugins.

## Configuration and lifecycle

The current manifest has no generic editable `config` field. MCP values can reference environment variables with `${NAME}`. Code extensions that need persistent JSON data may request `storage`, then use `api.storage` in the desktop extension API. Keep secrets in environment variables or the host credential controls.

Import copies the selected directory into the user extension store. The installed plugin can then be enabled or disabled in the Plugins view. Disabling unloads host registrations and excludes the plugin's MCP and Skill components from active runtime discovery. Uninstall removes the imported plugin directory. MCP configuration changes restart affected MCP processes.

The separate [SDK quickstart](SDK_QUICKSTART.md) demonstrates assembling an Agent runtime with `@vibeharness/sdk`. It is not required for an MCP + Skill plugin and does not replace the desktop plugin manifest.

## Reference Examples

- Official Browser Use plugin: `resources/marketplace/plugins/browser-use/`
- Official Computer Use plugin: `resources/marketplace/plugins/computer-use/`
