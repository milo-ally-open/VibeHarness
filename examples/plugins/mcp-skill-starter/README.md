# MCP + Skill Starter

A dependency-free VibeHarness plugin example with one stdio MCP tool and one Agent Skill.

1. In VibeHarness, open **Plugins → Import → Import plugin directory** and select this folder.
2. Enable the imported plugin in the installed plugins list.
3. Ask the Agent for a short greeting. The Skill points it to `mcp__hello_world__greet_4855372ab9`.

`plugin.json` declares the VibeHarness plugin API version and requested host permissions. `mcp.json` starts `server.ts` with the Bun executable supplied by VibeHarness. `SKILL.md` provides the Agent workflow. The MCP server writes protocol messages to stdout only.

The example has no dependencies or build step. Importing a plugin runs its code with the user's account permissions. The manifest permission list controls VibeHarness extension APIs and does not sandbox an MCP subprocess.
