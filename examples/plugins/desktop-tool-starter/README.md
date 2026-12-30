# Desktop Tool Starter

A dependency-free desktop extension with one Agent tool and one slash command.

1. In VibeHarness, open **Plugins → Import → Import plugin directory** and select this folder.
2. Enable **Desktop Tool Starter** in the installed plugins list.
3. Ask the Agent to greet someone, or enter `/starter-greet Ada`.

The extension registers `starter_greet_person` through the host API. Its input validator and JSON Schema are declared together so runtime calls and provider tool definitions share the same contract. The host supplies the default inspect-only `ToolProgram`, so a normal extension tool does not need to implement program inspection and mutation methods.

`plugin.json` requests only the `tools` and `commands` permissions used by this example. Importing a desktop extension runs its code with the user's account permissions. Manifest permissions gate VibeHarness APIs and do not sandbox extension code.
