# Tutorial 1: Build an Agent Bundle from Scratch

This tutorial builds the Vibe Coder Agent in [`examples/vibe-coder-agent`](../examples/vibe-coder-agent). It follows the design from the kernel contracts up to a working terminal conversation: model connection, tools, context management, the ReAct loop, plugin composition, and hot reload.

The central design rule is that VibeHarness supplies small contracts and lifecycle primitives. The bundle author chooses and implements the Agent's behavior. The kernel does not choose a model vendor, a loop strategy, a tool policy, or a context policy.

## 1. Run the finished example

Requirements: Bun 1.4.3 or later. The default credential store uses Windows DPAPI; on another operating system, configure `VIBEHARNESS_CREDENTIALS_KEY` as a 32-byte hexadecimal key.

From the repository root:

```sh
bun install
bun run build
bun examples/vibe-coder-agent/main.ts --self-check
```

Start an interactive chat:

```sh
bun run example
```

The example defines its own `example`, `dev`, and `self-check` Bun scripts, so these also work when the current directory is `examples/vibe-coder-agent`:

```sh
bun run example
bun run dev
bun run self-check
```

The first run opens a browser for Sign in with ChatGPT. Once connected, enter messages at `You>`. Each message starts a turn in the same in-memory session, so follow-ups retain the conversation. Type `/help` for the available commands and `/exit` to close the Agent. You can provide an initial message on the command line and keep chatting afterward:

```sh
bun run example "Inspect and improve the calculate tool"
```

To watch source files and reload changed plugins during development:

```sh
bun run dev
```

This walkthrough explains how the finished Agent is assembled. You can keep the source tree open as you read:

```text
examples/vibe-coder-agent/
├── main.ts                  # Host entry point and terminal chat
├── README.md                # Example-specific quick start
├── package.json
├── tsconfig.json
├── vibeharness.agent.json    # Plugin composition manifest
├── loop/
│   └── react.ts              # ReAct AgentLoop implementation
├── models/
│   └── chatgpt-plan.ts       # ChatGPT plan model provider
├── context/
│   ├── sessions.ts           # In-memory conversation history
│   └── window.ts             # Recent-message context policy
└── tools/
    ├── catalog.ts            # Tool registry and evolution coordination
    ├── Calculate.ts
    ├── Read.ts
    ├── Write.ts
    ├── Edit.ts
    ├── Exec.ts
    ├── Spec.ts
    └── Enhance.ts
```

Each callable Tool has its own PascalCase TypeScript file. `Spec` and `Enhance` follow that naming rule too. The example's compiled output is kept together under `examples/vibe-coder-agent/build/`.

## 2. Start from the kernel contracts

The kernel packages describe the interfaces and lifecycle boundaries. They deliberately leave implementation decisions to the Agent bundle.

| Package | What the bundle gets |
| --- | --- |
| `@vibeharness/loop` | Agent input, turn events, capabilities, and the `AgentLoop` contract |
| `@vibeharness/model` | Model requests, messages, tool schemas, provider, and streaming events |
| `@vibeharness/context` | Session and context-manager contracts |
| `@vibeharness/tool` | Tool, ToolProgram, execution, and catalog contracts |
| `@vibeharness/system` | Plugins, services, lifecycle, validation, evolution coordination, and HMR |
| `@vibeharness/runtime` | Bundle loading and the runnable `AgentRuntime` adapter |
| `@vibeharness/sdk` | Small helpers such as `defineTool()` and `defineToolPlugin()` |

The dependency direction is:

```text
main.ts (host)
  └── AgentRuntime
       └── system PluginRuntime
            ├── bundle's AgentLoop
            ├── bundle's ModelProvider
            ├── bundle's ToolCatalog
            └── bundle's SessionStore and ContextManager
```

The runtime wires services selected by the manifest. It does not contain this example's ReAct loop, calculator, model adapter, or message-window policy.

## 3. Create the bundle skeleton

An Agent bundle groups one runnable Agent's implementations. Start with separate folders for its loop, tools, context, and models, then add a host entry point and a manifest:

```text
my-agent/
├── loop/
├── tools/
├── context/
├── models/
├── main.ts
├── vibeharness.agent.json
├── package.json
└── tsconfig.json
```

The example's [`package.json`](../examples/vibe-coder-agent/package.json) declares the kernel workspace packages it uses. Its [`tsconfig.json`](../examples/vibe-coder-agent/tsconfig.json) sets `rootDir` to the bundle and `outDir` to `build`, so JavaScript and declaration output land in one directory. The root Bun workspace includes the example so `workspace:*` dependencies resolve locally.

The manifest is the bundle's composition recipe. Each entry names a plugin module and the export that provides its implementation. Here is the complete manifest used by this example:

```json
{
  "name": "@vibeharness/vibe-coder-agent",
  "version": "0.1.0",
  "plugins": [
    {
      "name": "@vibeharness/vibe-coder-agent.tool-catalog",
      "entry": "./tools/catalog.ts",
      "exportName": "toolCatalogPlugin"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.sessions",
      "entry": "./context/sessions.ts",
      "exportName": "sessionStorePlugin"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.context-window",
      "entry": "./context/window.ts",
      "exportName": "contextWindowPlugin",
      "config": { "maxMessages": 80 }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.chatgpt-plan",
      "entry": "./models/chatgpt-plan.ts",
      "exportName": "chatGPTPlanPlugin",
      "config": {
        "appName": "VibeHarness",
        "credentialsPath": "$localData/VibeHarness/chatgpt-plan.enc"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.calculate",
      "entry": "./tools/Calculate.ts",
      "exportName": "calculatePlugin"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.read",
      "entry": "./tools/Read.ts",
      "exportName": "readPlugin",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.write",
      "entry": "./tools/Write.ts",
      "exportName": "writePlugin",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.edit",
      "entry": "./tools/Edit.ts",
      "exportName": "editPlugin",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.exec",
      "entry": "./tools/Exec.ts",
      "exportName": "execPlugin",
      "config": {
        "workspaceRoot": "$workspace",
        "protectedRoot": "$bundle"
      }
    },
    {
      "name": "@vibeharness/vibe-coder-agent.spec",
      "entry": "./tools/Spec.ts",
      "exportName": "specPlugin"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.enhance",
      "entry": "./tools/Enhance.ts",
      "exportName": "enhancePlugin"
    },
    {
      "name": "@vibeharness/vibe-coder-agent.react-loop",
      "entry": "./loop/react.ts",
      "exportName": "reactLoopPlugin",
      "config": {}
    }
  ]
}
```

Config values can use bundle variables such as `$bundle`, `$workspace`, and `$localData`; this example uses them to keep the workspace boundary and credential location explicit. Keep these manifest entries aligned with the plugin exports and service tokens implemented by the bundle.

## 4. Connect a model

The bundle implements a model provider that satisfies `@vibeharness/model` and provides `ModelProviderToken`. The example's [`models/chatgpt-plan.ts`](../examples/vibe-coder-agent/models/chatgpt-plan.ts) implements that adapter using Sign in with ChatGPT and the public OpenAI Responses API.

The host asks the provider for its account profile and available models. When an eligible user has not connected yet, the provider performs browser sign-in with PKCE and a loopback callback. It checks the returned identity token and the plan-usage grant before making model requests. The example defaults to `gpt-6-luna` and accepts `--model=<slug>` to select another model visible to the connected account.

For each generation request, the adapter converts the bundle's conversation messages and JSON-schema tool definitions into Responses API input, streams text and function-call events back to the loop, and reports completion or errors through the model contract. Tool execution remains local to the bundle; the model only proposes function calls.

The credential record is stored outside the source tree. On Windows it is encrypted with the current user's DPAPI. On other systems the example requires `VIBEHARNESS_CREDENTIALS_KEY` and stores an AES-256-GCM encrypted record. Sign-in is an optional user authorization for plan usage; it does not read Codex's private application cache or expose ChatGPT conversation history.

This example uses a particular model adapter, but another bundle can provide a local model, an API-key provider, or a different service without changing `@vibeharness/model` or the runtime.

## 5. Define tools and their ToolPrograms

A normal Tool has a name, description, input schema, and execution function. Define each Tool in its own PascalCase file under `tools/`; the example uses the SDK helper in [`tools/Calculate.ts`](../examples/vibe-coder-agent/tools/Calculate.ts):

```ts
const calculateTool = defineTool({
  definition: {
    name: "calculate",
    description: "Evaluate a bounded arithmetic expression.",
    inputSchema: z.object({ expression: z.string().min(1) }),
  },
  execute: async ({ expression }) => ({
    content: String(calculate(expression)),
  }),
  program: calculatorProgram,
  commitCandidate: commitCalculatorCandidate,
});
```

The input schema validates model-supplied arguments before execution. `execute` performs the task and returns a structured Tool result. A Tool can also expose its own `ToolProgram`, which is the only interface the evolution flow uses to inspect or propose changes to that Tool.

The calculator's ToolProgram demonstrates the four operations:

1. `describe()` lists its change capability and constraints.
2. `inspect()` returns structured state: version and maximum expression length.
3. `propose(change)` accepts the supported operation `set_max_expression_length` and produces a candidate state.
4. `validate(candidate)` checks that the value is an integer from 100 through 10,000.

After validation, the system asks the Tool to commit the candidate. The calculator performs a single state assignment as its commit point. Its candidate contains no source text or file path. A Tool that has no supported changes still exposes a read-only ToolProgram.

The example's task Tools are `Calculate`, `Read`, `Write`, `Edit`, and `Exec`. The ordinary workspace tools are constrained to the user's workspace and protect the Agent bundle directory. `Exec` fails closed unless the host supplies an OS-enforced workspace sandbox.

## 6. Separate meta tools from programmable task tools

The example exposes two tool surfaces to the loop:

- Task tools: `read`, `write`, `edit`, `exec`, and `calculate`.
- Meta tools: `spec` and `enhance`.

[`tools/Spec.ts`](../examples/vibe-coder-agent/tools/Spec.ts) provides read-only descriptions of task ToolPrograms and recent outcomes. [`tools/Enhance.ts`](../examples/vibe-coder-agent/tools/Enhance.ts) accepts a structured change request, sends it to the selected task Tool's ToolProgram, and asks the system evolution manager to validate and commit the candidate.

The catalog in [`tools/catalog.ts`](../examples/vibe-coder-agent/tools/catalog.ts) enforces the boundary in code. When a meta Tool registers, the catalog removes any programming capability and substitutes a read-only, non-proposable interface. It also does not register meta Tools as evolution targets. This means the Agent is not given a programming interface for `Spec` or `Enhance`; the boundary does not depend on the prompt telling it to behave.

This Agent can evolve selected Tool behavior through that Tool's defined interface. It cannot use the evolution flow to edit its loop, context manager, model adapter, kernel, or meta tools. The system owns candidate validation and commit; the Agent does not receive a generic source editor or the reload manager.

## 7. Store sessions and prepare context

Conversation persistence and context selection are separate plugin responsibilities.

[`context/sessions.ts`](../examples/vibe-coder-agent/context/sessions.ts) provides `SessionStoreToken`. Its in-memory store creates sessions and appends immutable user, assistant, and tool messages. It is intentionally simple: sessions disappear when the host process ends. A production bundle can replace it with a database-backed store without changing the loop contract.

[`context/window.ts`](../examples/vibe-coder-agent/context/window.ts) provides `ContextManagerToken`. Before each model request, it keeps the most recent configured number of messages. Here the manifest sets `maxMessages` to 80. A different Agent could summarize old turns, retrieve long-term memory, redact sensitive content, or build context from other sources behind the same context contract.

The window policy chooses which stored messages are sent on a turn; it does not erase the underlying session history.

## 8. Write the Agent loop

The ReAct loop lives in [`loop/react.ts`](../examples/vibe-coder-agent/loop/react.ts) and provides `AgentLoopToken`. It injects the services it needs: `ModelProviderToken`, `ToolCatalogToken`, `SessionStoreToken`, and `ContextManagerToken`.

For each `AgentRuntime.run()` call, the loop:

1. Creates or retrieves the session and appends the user's message.
2. Gets the current session messages and asks the context manager to prepare the next model request.
3. Builds model-visible tool schemas from the task and meta tool surfaces.
4. Streams model output, collecting text and any requested tool calls.
5. Appends the assistant response and tool-call records to the session.
6. Executes each requested Tool through the catalog, appends the result, and emits a tool-result event.
7. Repeats model generation until the model returns without tool calls, or reports an error if the configured iteration limit is reached.

The loop owns this control flow; model transport, Tool behavior, and context policy remain injected services. It also rejects concurrent turns for the same session and propagates cancellation to active model and Tool operations.

## 9. Compose plugins and start terminal chat

[`main.ts`](../examples/vibe-coder-agent/main.ts) is the bundle's single host entry point. `createVibeCoderAgent()` locates `vibeharness.agent.json` and calls `loadRuntimeBundle()`. The runtime loads each listed plugin module, resolves its configuration, composes the services, and returns an Agent runtime plus a dispose method.

The CLI then:

1. Retrieves the model account, signs in if needed, and selects an available model.
2. Opens a terminal prompt with Node's `readline/promises`.
3. Uses one session ID for every user message in that chat.
4. Calls `bundle.runtime.run({ sessionId, message, model })` for each turn and displays text, Tool activity, and results as they arrive.
5. Handles `/help` and `/exit`, then disposes the bundle in a `finally` block.

The source entry can also be imported by another host because the CLI only starts when `main.ts` is run directly. See the example's [`README.md`](../examples/vibe-coder-agent/README.md) for its concise run instructions.

## 10. Develop with system-managed hot reload

Run `bun run dev` or pass `--watch` to let the system watch enabled plugin source modules. HMR belongs to `@vibeharness/system`; `@vibeharness/runtime` uses the system loader while loading the bundle.

When a watched source module changes:

1. Bun rebuilds the entry module and its relative TypeScript/JavaScript dependencies into the ignored `.vibeharness-cache/` directory.
2. The system loads the selected plugin export into an isolated candidate plugin fiber.
3. The candidate's service bindings are validated before it is activated.
4. The system waits for affected in-flight operations to reach safe boundaries, then swaps the active plugin and disposes the previous fiber.
5. If candidate loading or validation fails, the candidate is disposed and the old plugin remains active.

This is developer HMR: the developer edits source and the system safely replaces a plugin while the host is running. Agent-driven Tool evolution is separate: the Agent submits structured ToolProgram changes, and the system validates and commits them without giving the Agent access to the source tree or reload manager.

The watcher tracks enabled manifest plugin entries and their source dependencies. Changing the manifest itself requires restarting the host. HMR runs in the same process, so it is not an isolation boundary for untrusted third-party code.

## 11. Build, check, and extend the example

From the repository root:

```sh
bun run build
bun run check:types
bun examples/vibe-coder-agent/main.ts --self-check
```

The self-check verifies that meta tools are not evolution targets, `spec` does not reveal meta-tool programming details, a valid calculator candidate activates, and an invalid candidate is rejected without replacing the active state.

To build another Agent from this pattern, make the design choices in the bundle: implement its own loop, model provider, Tools, ToolPrograms, context store, and context policy; list those plugin exports in its manifest; then give it one host `main.ts`. Keep kernel packages focused on reusable contracts and system lifecycle.

## Reference files

- [Agent bundle README](../examples/vibe-coder-agent/README.md)
- [Bundle manifest](../examples/vibe-coder-agent/vibeharness.agent.json)
- [Interactive host](../examples/vibe-coder-agent/main.ts)
- [ReAct loop](../examples/vibe-coder-agent/loop/react.ts)
- [ChatGPT plan model provider](../examples/vibe-coder-agent/models/chatgpt-plan.ts)
- [Session store](../examples/vibe-coder-agent/context/sessions.ts)
- [Context window](../examples/vibe-coder-agent/context/window.ts)
- [Tool catalog](../examples/vibe-coder-agent/tools/catalog.ts)
- [Calculator Tool and ToolProgram](../examples/vibe-coder-agent/tools/Calculate.ts)
- [Spec Tool](../examples/vibe-coder-agent/tools/Spec.ts)
- [Enhance Tool](../examples/vibe-coder-agent/tools/Enhance.ts)

For the model authorization flow, see OpenAI's primary Sign in with ChatGPT references: [sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference), [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations), and [profiles and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions).
