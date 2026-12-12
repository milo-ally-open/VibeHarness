# Vibe Coder Agent

A complete teaching Agent bundle built on VibeHarness. This example supplies its own ReAct loop, ChatGPT plan model provider, session and context policy, task Tools, and controlled Tool evolution flow.

## Run

From the repository root:

```sh
bun install
bun run build
bun run example
```

The same command works from this Agent directory:

```sh
cd examples/vibe-coder-agent
bun run example
```

The host starts an interactive terminal conversation. Enter messages at `You>` and type `/exit` to quit. On first use, it opens a browser for Sign in with ChatGPT.

The default model is `gpt-6-luna`. Override it with `--model=<slug>` if that model is not available to the connected account.

For plugin source watching during development:

```sh
bun run dev
```

From this Agent directory, `bun run dev` starts the same host with source watching enabled.

To check the local composition without signing in:

```sh
bun examples/vibe-coder-agent/main.ts --self-check
```

## Layout

- `main.ts` is the only host entry point.
- `loop/react.ts` implements the Agent loop.
- `models/chatgpt-plan.ts` connects the model contract to the ChatGPT plan API.
- `context/` contains session storage and the context-window policy.
- `tools/` contains the catalog and one PascalCase file per Tool.
- `vibeharness.agent.json` composes the plugins.
- Compiled bundle output goes to `build/`.

[`docs/tutorial1.md`](../../docs/tutorial1.md) builds the example from the kernel contracts up and explains the model integration, Tools and ToolPrograms, context management, runtime composition, terminal host, and system-managed hot reload.
