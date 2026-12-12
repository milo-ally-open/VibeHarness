import { access } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EvolutionManagerToken } from "@vibeharness/system";
import { ToolCatalogToken } from "@vibeharness/tool";
import {
  loadRuntimeBundle,
  type LoadRuntimeBundleOptions,
} from "@vibeharness/runtime";
import { ChatGPTPlanModelToken } from "./models/chatgpt-plan.js";

const args = Bun.argv.slice(2).filter((arg) => arg !== "--");
const watch = args.includes("--watch");
const selfCheck = args.includes("--self-check");
const showHelp = args.includes("--help") || args.includes("-h");
const modelArg = args.find((arg) => arg.startsWith("--model="));
const defaultModel = "gpt-6-luna";
let initialMessage = args
  .filter((arg) => arg !== "--watch" && arg !== "--self-check")
  .filter((arg) => arg !== "--help" && arg !== "-h")
  .filter((arg) => !arg.startsWith("--model="))
  .join(" ")
  .trim();

export async function createVibeCoderAgent(
  options: LoadRuntimeBundleOptions = {},
) {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const manifestCandidates = [
    resolve(moduleDirectory, "vibeharness.agent.json"),
    resolve(moduleDirectory, "..", "vibeharness.agent.json"),
  ];

  for (const manifestFile of manifestCandidates) {
    try {
      await access(manifestFile);
      return loadRuntimeBundle(manifestFile, options);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
  }

  throw new Error("Could not find vibeharness.agent.json next to main.ts.");
}

async function runSelfCheck(): Promise<void> {
  const bundle = await createVibeCoderAgent({ watch: false });

  try {
    const tools = bundle.runtime.get(ToolCatalogToken);
    const evolution = bundle.runtime.get(EvolutionManagerToken);
    const context = {
      runId: "local-self-check",
      sessionId: "local-self-check",
    };
    const taskNames = tools.list("task").map((tool) => tool.definition.name);
    const metaNames = tools.list("meta").map((tool) => tool.definition.name);

    console.log("Tools: " + [...taskNames, ...metaNames].sort().join(", "));

    const metaTargets = evolution.list().filter((target) =>
      metaNames.includes(target.toolId)
    );
    if (metaTargets.length > 0) {
      throw new Error("Meta tools must never be registered as evolution targets.");
    }

    const spec = await tools.execute("spec", {}, context, "meta");
    if (spec.isError || /"(?:spec|enhance)"/.test(spec.content)) {
      throw new Error("The spec tool exposed meta-tool implementation details.");
    }

    const longExpression = "1+".repeat(250) + "1";
    const before = await tools.execute(
      "calculate",
      { expression: longExpression },
      context,
    );
    if (!before.isError) {
      throw new Error("The calculator accepted an over-limit expression.");
    }

    const candidate = await tools.execute(
      "enhance",
      {
        tool: "calculate",
        change: { operation: "set_max_expression_length", value: 1_000 },
      },
      context,
      "meta",
    );
    if (candidate.isError) throw new Error(candidate.content);

    const after = await tools.execute(
      "calculate",
      { expression: longExpression },
      context,
    );
    if (after.isError || after.content !== "251") {
      throw new Error("The validated candidate did not activate.");
    }

    const rejected = await tools.execute(
      "enhance",
      {
        tool: "calculate",
        change: { operation: "set_max_expression_length", value: 10_001 },
      },
      context,
      "meta",
    );
    if (!rejected.isError) {
      throw new Error("The invalid candidate unexpectedly passed validation.");
    }

    const retained = await tools.execute(
      "calculate",
      { expression: longExpression },
      context,
    );
    if (retained.isError || retained.content !== "251") {
      throw new Error("The rejected candidate changed the active calculator.");
    }

    console.log("Candidate validation, activation, and rejection checks passed.");
  } finally {
    await bundle.dispose();
  }
}

async function runAgent(): Promise<void> {
  const bundle = await createVibeCoderAgent({ watch });

  try {
    const account = bundle.runtime.get(ChatGPTPlanModelToken);
    const profile = await account.getProfile();
    if (!profile?.planUsageEnabled) {
      const connected = await account.signIn();
      if (connected.email) {
        console.log("Connected ChatGPT account: " + connected.email);
      }
    }

    const models = await account.listModels();
    if (models.length === 0) {
      throw new Error("This ChatGPT account did not return any listed models.");
    }

    const model = modelArg?.slice("--model=".length) ?? defaultModel;
    if (!models.some((item) => item.id === model)) {
      throw new Error(
        `Model '${model}' is not available to this account. ` +
          "Choose an available model with --model=<slug>.",
      );
    }

    const displayName = models.find((item) => item.id === model)?.displayName ?? model;
    console.log("Using " + displayName + ".");
    console.log("Vibe Coder Agent is ready. Type /help for commands or /exit to quit.");

    const sessionId = "vibe-coder-" + crypto.randomUUID();

    const terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });

    try {
      while (true) {
        let message: string;
        try {
          if (initialMessage) {
            message = initialMessage;
            initialMessage = "";
            console.log("\nYou> " + message);
          } else {
            message = await terminal.question("\nYou> ");
          }
        } catch {
          console.log("\nGoodbye.");
          break;
        }

        const trimmedMessage = message.trim();
        if (!trimmedMessage) continue;
        if (["/exit", "/quit", "/q"].includes(trimmedMessage.toLowerCase())) {
          console.log("Goodbye.");
          break;
        }
        if (trimmedMessage.toLowerCase() === "/help") {
          console.log("Commands: /help, /exit (or /quit)");
          continue;
        }

        try {
          process.stdout.write("\nAgent> ");
          for await (const event of bundle.runtime.run({
            sessionId,
            message: trimmedMessage,
            model,
          })) {
            if (event.type === "text_delta") {
              process.stdout.write(event.text);
            } else if (event.type === "tool_start") {
              console.log("\n[tool] " + event.tool);
            } else if (event.type === "tool_result") {
              console.log("[tool result] " + event.result);
              process.stdout.write("Agent> ");
            } else if (event.type === "error") {
              throw event.error;
            }
          }
          console.log("\n");
        } catch (error) {
          console.error("\n[turn error] " + (error instanceof Error ? error.message : String(error)));
        }
      }
    } finally {
      terminal.close();
    }
  } finally {
    await bundle.dispose();
  }
}

if (import.meta.main) {
  try {
    if (showHelp) {
      console.log("Usage: bun examples/vibe-coder-agent/main.ts [options] [initial message]");
      console.log("Options: --watch, --model=<slug>, --self-check, --help");
      console.log("Chat commands: /help, /exit");
    } else if (selfCheck) {
      await runSelfCheck();
    } else {
      await runAgent();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
