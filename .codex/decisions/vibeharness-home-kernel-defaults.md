# Honor VIBEHARNESS_HOME as Default Home Root in Kernel & Server

## Context
Desktop launches set `VIBEHARNESS_HOME` to keep all runtime state (MCP configs, skills, memory, learning, cache) inside the portable install/project directory instead of writing to `os.homedir()/.vibeharness`.

## Decision
Updated default `homeDirectory` fallbacks in `src/server/server.ts` and `src/kernel/` context/MCP modules (`Instructions`, `Learning`, `Memory`, `Skills`, `mcp`) to prefer `process.env.VIBEHARNESS_HOME?.trim() || homedir()`. Explicit `homeDirectory` arguments (such as test overrides) remain unchanged.
