# VibeHarness

**A small kernel for building programmable Agent runtimes.**

VibeHarness keeps the runtime packages focused on contracts and lifecycle. Developers choose the Agent loop, model, tools, and context policy, then compose them into a runnable bundle.

## Requirements

- Bun 1.4.3 or later
- Windows for the default DPAPI credential store. Other systems need `VIBEHARNESS_CREDENTIALS_KEY`.

## Learn from the first example

[`examples/vibe-coder-agent`](examples/vibe-coder-agent) is a concrete, teaching Agent bundle. Its complete walkthrough is [Tutorial 1](docs/tutorial1.md), which follows the bundle from its contracts and plugins through its host entry point at [`main.ts`](examples/vibe-coder-agent/main.ts).

```sh
bun install
bun run build
bun examples/vibe-coder-agent/main.ts --self-check
```

Start the interactive terminal chat:

```sh
bun run example
```

The example opens a terminal chat. Enter messages at the `You>` prompt and type `/exit` to quit. An optional positional message is sent as the first turn before the prompt appears.

On first use, the example opens a browser for Sign in with ChatGPT. The complete explanation of the model integration, bundle construction, Tool evolution, context management, and hot reload is in [Tutorial 1](docs/tutorial1.md).

## Kernel packages

- `@vibeharness/system`: plugin lifecycle, services, events, and transactional HMR.
- `@vibeharness/model`: model provider and stream contracts.
- `@vibeharness/tool`: Tool, ToolProgram, and catalog contracts.
- `@vibeharness/context`: session and context-management contracts.
- `@vibeharness/loop`: Agent input, events, and loop contract.
- `@vibeharness/runtime`: runtime and bundle assembly.
- `@vibeharness/sdk`: small plugin and tool authoring helpers.

The example has its own [README](examples/vibe-coder-agent/README.md) for quick-start instructions.
