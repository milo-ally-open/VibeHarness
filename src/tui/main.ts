import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { ModelProviderToken } from "@vibeharness/sdk";
import { createAgentHarness } from "@vibeharness/vibe-coder-agent";

const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
let activeRun: AbortController | undefined;
let selectedModel = process.env.VIBEHARNESS_MODEL ?? "deepseek/deepseek-flash";
let sessionId = randomUUID();
let exiting = false;

function help(): void {
  console.log([
    "/help                 Show commands",
    "/models               List models from connected providers",
    "/use <provider/model> Select a model, e.g. deepseek/deepseek-flash",
    "/login                Connect a ChatGPT subscription",
    "/logout               Disconnect the saved ChatGPT account",
    "/new                  Start a new persistent session",
    "/cancel               Cancel the active run",
    "/exit                 Quit",
  ].join("\n"));
}

const harness = await createAgentHarness({
  watch: process.env.VIBEHARNESS_WATCH === "1",
  approveTool: async ({ tool, arguments: args }) => {
    console.log(`\nApproval requested for ${tool}:`);
    console.log(JSON.stringify(args, null, 2));
    const answer = (await terminal.question("Allow once? [y/N] ")).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  },
});

async function runTurn(message: string): Promise<void> {
  activeRun = new AbortController();
  try {
    for await (const event of harness.runtime.run({
      sessionId,
      runId: randomUUID(),
      model: selectedModel,
      message,
      signal: activeRun.signal,
      budget: { maxTokens: 100_000, maxToolCalls: 100, deadlineMs: 30 * 60_000 },
    })) {
      if (event.type === "text_delta") process.stdout.write(event.text);
      else if (event.type === "tool_start") console.log(`\n[${event.tool}] running…`);
      else if (event.type === "tool_result") {
        if (event.isError) console.log(`\n[${event.tool}] error: ${event.result}`);
      } else if (event.type === "budget_exhausted") {
        console.log(`\n[budget exhausted: ${event.reason}]`);
      } else if (event.type === "error") {
        console.error(`\n[agent error] ${event.error.message}`);
      }
    }
  } catch (error) {
    console.error(`\n[run failed] ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    activeRun = undefined;
    console.log("\n");
  }
}

async function handleCommand(line: string): Promise<boolean> {
  const [command = "", ...parts] = line.trim().split(/\s+/);
  const argument = parts.join(" ");
  switch (command) {
    case "/help":
      help();
      return true;
    case "/models": {
      const models = await harness.runtime.get(ModelProviderToken).listModels();
      for (const model of models) console.log(`${model.id}${model.id === selectedModel ? "  (selected)" : ""}`);
      if (!models.length) console.log("No models are available yet. Configure DeepSeek or connect ChatGPT.");
      return true;
    }
    case "/use":
      if (!argument) console.log(`Selected model: ${selectedModel}`);
      else {
        await harness.runtime.get(ModelProviderToken).resolveModel(argument);
        selectedModel = argument;
        console.log(`Using ${selectedModel}.`);
      }
      return true;
    case "/login": {
      const account = await harness.openAI.signIn();
      console.log(`Connected ChatGPT account${account.email ? `: ${account.email}` : "."}`);
      return true;
    }
    case "/logout":
      await harness.openAI.signOut();
      console.log("ChatGPT account disconnected.");
      return true;
    case "/new":
      sessionId = randomUUID();
      console.log("Started a new session.");
      return true;
    case "/cancel":
      activeRun?.abort(new DOMException("Cancelled by the user.", "AbortError"));
      console.log("Cancellation requested.");
      return true;
    case "/exit":
      exiting = true;
      return false;
    default:
      console.log("Unknown command. Type /help.");
      return true;
  }
}

console.log("VibeHarness TUI — type /help for commands.");
console.log(`Session ${sessionId} · Model ${selectedModel}`);
help();
try {
  while (!exiting) {
    let line: string;
    try {
      line = await terminal.question("\nYou> ");
    } catch {
      break;
    }
    if (!line.trim()) continue;
    if (line.trim().startsWith("/")) {
      try {
        await handleCommand(line);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
      }
      continue;
    }
    await runTurn(line);
  }
} finally {
  activeRun?.abort(new DOMException("TUI is shutting down.", "AbortError"));
  terminal.close();
  await harness.dispose();
  console.log("Goodbye.");
}
