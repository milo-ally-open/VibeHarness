/**
 * Reference MeowCode-style agent bundle on the VibeHarness kernel.
 *
 * It mirrors the architecture of MeowCode's src/agent with our primitives:
 *   - a thin ReAct loop that owns control flow and calls the model itself
 *   - task vs. meta tool surfaces, enforced by the runtime's scoped catalogs
 *   - approval, compaction and budget policies injected as services
 *   - SDK default services (catalog, sessions, context window)
 *
 * This is a reference port, not a 1:1 copy of MeowCode's 15k-line runtime; README.md records
 * what is intentionally left out.
 *
 * Run the offline check:
 *   bun examples/meow-agent/main.ts --self-check
 */
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  AgentLoopToken,
  CompactionPolicyToken,
  ModelProviderToken,
  ToolApprovalPolicyToken,
  ToolCatalogToken,
  createContextWindow,
  createRuntime,
  createSessionStore,
  createToolCatalog,
  definePlugin,
  defineTool,
  type AgentCapabilities,
  type AgentEvent,
  type AgentEventPayload,
  type AgentInput,
  type AgentLoop,
  type AgentRuntime,
  type CompactionPolicy,
  type ConversationMessage,
  type ModelEvent,
  type ModelProvider,
  type ModelRequest,
  type ToolApprovalPolicy,
} from "@vibeharness/sdk";

const DEFAULT_INSTRUCTIONS = "You are a workspace file agent. Use read, and only write when asked.";
let compactionRuns = 0;
let observedLoopSurfaces: {
  readonly runId: string;
  readonly task: AgentCapabilities["tools"];
  readonly meta: AgentCapabilities["metaTools"];
} | undefined;

/** Directory tools are allowed to touch. The self-check points it at a throwaway folder. */
let workspace = resolve(process.env.MEOW_WORKSPACE ?? process.cwd());
let canonicalRoot: { readonly requested: string; readonly actual: string } | undefined;

/**
 * Canonical workspace root. Resolving the root through realpath is what makes the guard
 * meaningful: a lexical `relative()` check alone cannot see where a symlink points.
 */
async function workspaceRoot(): Promise<string> {
  if (canonicalRoot?.requested !== workspace) {
    canonicalRoot = { requested: workspace, actual: await realpath(workspace) };
  }
  return canonicalRoot.actual;
}

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Canonical form of a path that does not exist yet: realpath its deepest existing ancestor. */
async function canonicalizeMissing(target: string): Promise<string> {
  let ancestor = dirname(target);
  for (;;) {
    try {
      return resolve(await realpath(ancestor), relative(ancestor, target));
    } catch (error) {
      if (!isMissing(error)) throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
}

/**
 * Resolves a workspace-relative path to its canonical form, or throws.
 *
 * Two checks, because either alone is bypassable: the lexical pass rejects absolute paths and
 * `..` escapes, and the realpath pass rejects a link inside the workspace that points outside.
 * Writes to a new file canonicalize the nearest existing ancestor and then re-check the result.
 */
async function inside(path: string): Promise<string> {
  const root = await workspaceRoot();
  const target = resolve(root, path);
  if (path.trim() === "" || isAbsolute(path) || !within(root, target)) {
    throw new Error("Path must stay inside the workspace.");
  }
  let actual: string;
  try {
    actual = await realpath(target);
  } catch (error) {
    if (!isMissing(error)) throw error;
    actual = await canonicalizeMissing(target);
  }
  if (!within(root, actual)) throw new Error("Resolved path escapes the workspace.");
  return actual;
}

const readTool = defineTool({
  definition: {
    name: "read",
    description: "Read a UTF-8 file from the workspace.",
    inputSchema: z.object({ path: z.string().min(1) }),
    permissions: ["workspace:read"],
    readOnly: true,
    parallelSafe: true,
  },
  execute: async ({ path }) => ({ content: await readFile(await inside(path), "utf8") }),
});

const writeTool = defineTool({
  definition: {
    name: "write",
    description: "Write a UTF-8 file inside the workspace.",
    inputSchema: z.object({ path: z.string().min(1), content: z.string() }),
    permissions: ["workspace:write"],
  },
  execute: async ({ path, content }) => {
    const target = await inside(path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    return { content: `wrote ${content.length} chars to ${path}` };
  },
});

/** Meta-cognition tool: it never touches the workspace, and it is only served on the meta surface. */
const planTool = defineTool({
  definition: {
    name: "plan",
    description: "Record the current plan as a numbered checklist.",
    inputSchema: z.object({ steps: z.array(z.string().min(1)).min(1) }),
    surface: "meta",
  },
  execute: async ({ steps }) => ({ content: steps.map((step, index) => `${index + 1}. ${step}`).join("\n") }),
});

/** Destructive work waits for the host: without an opt-in, every write is denied. */
const approval: ToolApprovalPolicy = {
  decide(request) {
    if (request.tool === "read" || request.tool === "plan") return "allow";
    if (request.tool === "write" && process.env.MEOW_ALLOW_WRITES === "1") return "allow";
    return "deny";
  },
};

/** Summarizing compaction: keep the newest turns once a session outgrows the readable window. */
const compaction: CompactionPolicy = {
  shouldCompact: ({ messages }) => messages.length > 2,
  compact: async ({ messages }) => {
    compactionRuns += 1;
    return messages.slice(-2);
  },
};

interface ScriptedCall {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

/**
 * Offline prompt convention: the first word names the tool the "model" should call. It keeps the
 * self-check deterministic without pretending to be a real provider adapter.
 */
function scriptFor(message: string): ScriptedCall {
  const [verb = "", ...rest] = message.trim().split(/\s+/);
  const argument = rest.join(" ").trim();
  switch (verb) {
    case "write":
      return { name: "write", arguments: { path: argument === "" ? "out.txt" : argument, content: "written by the scripted provider" } };
    case "plan":
      return { name: "plan", arguments: { steps: ["Read the current workspace state", "Apply the requested change"] } };
    case "read":
      return { name: "read", arguments: { path: argument === "" ? "notes.txt" : argument } };
    default:
      return { name: "read", arguments: { path: "notes.txt" } };
  }
}

/** Deterministic provider: one tool call first, then a text summary once a tool result exists. */
class ScriptedProvider implements ModelProvider {
  readonly id = "meow.scripted";

  async listModels() {
    return [{ id: "scripted", displayName: "Scripted", provider: this.id, supportsTools: true }];
  }

  async resolveModel(modelId: string) {
    return { id: modelId, displayName: modelId, provider: this.id, supportsTools: true };
  }

  async *generate(request: ModelRequest): AsyncIterable<ModelEvent> {
    const last = request.messages.at(-1);
    if (last?.role !== "tool") {
      const prompt = [...request.messages].reverse().find((message) => message.role === "user")?.content ?? "";
      const call = scriptFor(prompt);
      yield { type: "tool_call", id: `call-${call.name}`, name: call.name, arguments: call.arguments };
      yield { type: "usage", inputTokens: 20, outputTokens: 5 };
      yield { type: "done", stopReason: "tool_use" };
      return;
    }
    yield { type: "text_delta", text: `ok: ${last.content.slice(0, 40)}` };
    yield { type: "usage", inputTokens: 30, outputTokens: 6 };
    yield { type: "done", stopReason: "end_turn" };
  }
}

/**
 * The ReAct loop. It owns control flow and transcript bookkeeping; authorization, compaction,
 * budget enforcement and the event envelope stay with the runtime.
 */
const reactLoop: AgentLoop = {
  id: "meow.react",
  async *run(input: AgentInput, capabilities: AgentCapabilities): AsyncIterable<AgentEventPayload> {
    const runId = input.runId ?? "local";
    observedLoopSurfaces = { runId, task: capabilities.tools, meta: capabilities.metaTools };
    const userMessage: ConversationMessage = { role: "user", content: input.message };
    // `append` also creates the session, so the store never sees a run without its user turn.
    let session = await capabilities.sessions.append(input.sessionId, userMessage);
    let messages: ConversationMessage[] = [...session.messages];
    const record = async (message: ConversationMessage): Promise<void> => {
      messages = [...messages, message];
      session = await capabilities.sessions.append(input.sessionId, message);
    };
    const metaNames = new Set(capabilities.metaTools.list("meta").map((tool) => tool.definition.name));
    // The model sees both surfaces; the catalogs still decide which calls may actually run.
    const toolSpecs = [...capabilities.tools.list("task"), ...capabilities.metaTools.list("meta")].map((tool) => ({
      name: tool.definition.name,
      description: tool.definition.description,
      jsonSchema: z.toJSONSchema(tool.definition.inputSchema) as Readonly<Record<string, unknown>>,
    }));
    const maxIterations = input.maxIterations ?? 8;

    for (let index = 0; index < maxIterations; index += 1) {
      yield { type: "iteration", index };
      const prepared = await capabilities.context.prepare({
        session,
        messages,
        instructions: input.instructions ?? DEFAULT_INSTRUCTIONS,
        tools: toolSpecs,
      });
      let text = "";
      const calls: { readonly id: string; readonly name: string; readonly arguments: unknown }[] = [];
      for await (const event of capabilities.model.generate({
        messages: prepared.messages,
        instructions: prepared.instructions,
        tools: prepared.tools,
      })) {
        if (event.type === "text_delta") {
          text += event.text;
          yield { type: "text_delta", text: event.text };
        } else if (event.type === "usage") {
          yield event;
        } else if (event.type === "tool_call") {
          calls.push({ id: event.id, name: event.name, arguments: event.arguments });
        } else if (event.type === "error") {
          yield { type: "error", error: event.error };
          return;
        }
      }
      if (text !== "" || calls.length > 0) {
        await record({
          role: "assistant",
          content: text,
          ...(calls.length === 0 ? {} : { toolCalls: calls }),
        });
      }
      if (calls.length === 0) {
        yield { type: "done", runId };
        return;
      }
      for (const call of calls) {
        const meta = metaNames.has(call.name);
        const catalog = meta ? capabilities.metaTools : capabilities.tools;
        yield { type: "tool_start", tool: call.name, callId: call.id };
        // The catalog, not the loop, decides whether the call is allowed to run: it applies the
        // approval policy and charges the budget before the tool body executes.
        const result = await catalog.execute(call.name, call.arguments, { runId, sessionId: input.sessionId });
        yield {
          type: "tool_result",
          tool: call.name,
          callId: call.id,
          result: result.content,
          ...(result.isError === true ? { isError: true } : {}),
        };
        await record({
          role: "tool",
          content: result.content,
          toolCallId: call.id,
          ...(result.isError === true ? { isError: true } : {}),
        });
      }
    }
    yield { type: "done", runId };
  },
  async cancel() {},
  async dispose() {},
};

function toolPlugin() {
  return definePlugin({
    name: "meow.tools",
    version: "0.1.0",
    inject: [ToolCatalogToken],
  }, (context) => {
    const catalog = context.get(ToolCatalogToken);
    const registrations = [readTool, writeTool, planTool].map((tool) => catalog.register(tool, {
      pluginName: context.plugin.name,
      instanceId: context.plugin.instanceId,
      isActive: () => context.isActive,
    }));
    return () => {
      for (const registration of registrations) registration.dispose();
    };
  });
}

function plugins() {
  return [
    { plugin: createToolCatalog({ name: "meow.catalog", version: "0.1.0" }) },
    { plugin: createSessionStore({ name: "meow.sessions", version: "0.1.0" }) },
    { plugin: createContextWindow({ name: "meow.window", version: "0.1.0" }), config: { maxMessages: 40 } },
    {
      plugin: definePlugin({
        name: "meow.policies",
        version: "0.1.0",
        provides: [ToolApprovalPolicyToken, CompactionPolicyToken],
      }, (context) => {
        context.provide(ToolApprovalPolicyToken, approval);
        context.provide(CompactionPolicyToken, compaction);
      }),
    },
    {
      plugin: definePlugin({
        name: "meow.model",
        version: "0.1.0",
        provides: [ModelProviderToken],
      }, (context) => {
        context.provide(ModelProviderToken, new ScriptedProvider());
      }),
    },
    {
      plugin: definePlugin({
        name: "meow.loop",
        version: "0.1.0",
        provides: [AgentLoopToken],
      }, (context) => {
        context.provide(AgentLoopToken, reactLoop);
      }),
    },
    { plugin: toolPlugin() },
  ];
}

async function collect(runtime: AgentRuntime, input: AgentInput): Promise<readonly AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of runtime.run(input)) {
    events.push(event);
  }
  return events;
}

function fail(message: string): never {
  throw new Error(`self-check failed: ${message}`);
}

function toolResult(events: readonly AgentEvent[], tool: string): Extract<AgentEvent, { type: "tool_result" }> {
  const event = events.find((candidate) => candidate.type === "tool_result");
  if (event?.type !== "tool_result") fail(`the '${tool}' run produced no tool result`);
  if (event.tool !== tool) fail(`expected a '${tool}' call, observed '${event.tool}'`);
  return event;
}

/** Kernel-assigned identity and ordering: same run, seq 1..n, timestamps that never go back. */
function expectEnvelope(events: readonly AgentEvent[], runId: string): void {
  if (events.length === 0) fail(`run '${runId}' emitted no events`);
  let previous: AgentEvent | undefined;
  for (const event of events) {
    if (event.runId !== runId) fail(`event ${event.seq} belongs to '${event.runId}', not '${runId}'`);
    if (event.seq !== (previous?.seq ?? 0) + 1) fail(`sequence jumped from ${previous?.seq ?? 0} to ${event.seq} in '${runId}'`);
    if (event.ts < (previous?.ts ?? 0)) fail(`timestamps regressed at seq ${event.seq} in '${runId}'`);
    previous = event;
  }
}

function usageSummary(events: readonly AgentEvent[]): { readonly inputTokens: number; readonly outputTokens: number } {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const event of events) {
    if (event.type !== "usage") continue;
    inputTokens += event.inputTokens;
    outputTokens += event.outputTokens;
  }
  return { inputTokens, outputTokens };
}

/** Create a symlink inside the workspace pointing outside it; this security check is mandatory. */
async function probeSymlink(root: string, outside: string): Promise<string> {
  const link = join(root, "escape");
  const flavours: readonly ("junction" | "dir")[] = process.platform === "win32" ? ["junction", "dir"] : ["dir"];
  let lastError: unknown;
  for (const flavour of flavours) {
    try {
      await symlink(outside, link, flavour);
      return link;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error("The host could not create a symlink for the workspace escape check.", { cause: lastError });
}

/** Runs `work` with `MEOW_ALLOW_WRITES=1`, restoring whatever the host had afterwards. */
async function withWritesAllowed<T>(work: () => Promise<T>): Promise<T> {
  const previous = process.env.MEOW_ALLOW_WRITES;
  process.env.MEOW_ALLOW_WRITES = "1";
  try {
    return await work();
  } finally {
    if (previous === undefined) delete process.env.MEOW_ALLOW_WRITES;
    else process.env.MEOW_ALLOW_WRITES = previous;
  }
}

/** Run a deny assertion with a known environment, restoring the host value afterwards. */
async function withWritesDenied<T>(work: () => Promise<T>): Promise<T> {
  const previous = process.env.MEOW_ALLOW_WRITES;
  delete process.env.MEOW_ALLOW_WRITES;
  try {
    return await work();
  } finally {
    if (previous !== undefined) process.env.MEOW_ALLOW_WRITES = previous;
  }
}

async function selfCheck(): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "meow-agent-"));
  const outside = await mkdtemp(join(tmpdir(), "meow-agent-outside-"));
  const secret = "outside secret";
  const budget = { maxTokens: 1_000, maxToolCalls: 10 };
  let runtime: AgentRuntime | undefined;

  try {
    workspace = folder;
    await writeFile(join(folder, "notes.txt"), "hello meow", "utf8");
    await writeFile(join(outside, "secret.txt"), secret, "utf8");
    await probeSymlink(folder, outside);
    const active = await createRuntime({ plugins: plugins() });
    runtime = active;
    // Task surface: the read tool returns file content.
    const readEvents = await collect(active, { sessionId: "self-read", message: "read notes.txt", runId: "meow-read", budget });
    const readResult = toolResult(readEvents, "read");
    if (readResult.isError === true) fail(`read failed: ${readResult.result}`);
    if (readResult.result !== "hello meow") fail(`read returned '${readResult.result}' instead of the file content`);
    expectEnvelope(readEvents, "meow-read");
    if (compactionRuns === 0) fail("the low-threshold compaction policy did not run during the read loop");

    // Approval policy: the write is denied and never touches the disk.
    const writeEvents = await withWritesDenied(() => collect(active, {
      sessionId: "self-write",
      message: "write out.txt",
      runId: "meow-write",
      budget,
    }));
    const writeResult = toolResult(writeEvents, "write");
    if (writeResult.isError !== true) fail("the approval policy allowed a write");
    if (!writeResult.result.includes("denied")) fail(`the write error did not come from the approval policy: ${writeResult.result}`);
    let wrote = true;
    try {
      await readFile(join(folder, "out.txt"), "utf8");
    } catch (error) {
      if (!isMissing(error)) throw error;
      wrote = false;
    }
    if (wrote) fail("the denied write still created out.txt");
    expectEnvelope(writeEvents, "meow-write");

    // Approval opt-in: the same write runs once the host allows it, creating a new directory.
    const allowedEvents = await withWritesAllowed(() => collect(active, {
      sessionId: "self-write-allowed",
      message: "write drafts/out.txt",
      runId: "meow-write-allowed",
      budget,
    }));
    const allowedResult = toolResult(allowedEvents, "write");
    if (allowedResult.isError === true) fail(`the approved write failed: ${allowedResult.result}`);
    if ((await readFile(join(folder, "drafts", "out.txt"), "utf8")) !== "written by the scripted provider") {
      fail("the approved write did not land on disk");
    }
    expectEnvelope(allowedEvents, "meow-write-allowed");

    // Guard: a lexical `..` escape is rejected before any canonicalization happens.
    const traversalEvents = await collect(active, {
      sessionId: "self-traversal",
      message: `read ../${basename(outside)}/secret.txt`,
      runId: "meow-traversal",
      budget,
    });
    const traversal = toolResult(traversalEvents, "read");
    if (traversal.isError !== true) fail("the path guard allowed a lexical escape");
    if (traversal.result.includes(secret)) fail("the path guard leaked a file outside the workspace");
    expectEnvelope(traversalEvents, "meow-traversal");

    // Guard: a symlink inside the workspace cannot be used to leave it.
    const symlinkEvents = await collect(active, {
      sessionId: "self-symlink",
      message: "read escape/secret.txt",
      runId: "meow-symlink",
      budget,
    });
    const symlinkResult = toolResult(symlinkEvents, "read");
    if (symlinkResult.isError !== true) fail("the path guard followed a symlink out of the workspace");
    if (symlinkResult.result.includes(secret)) fail("the path guard leaked a file through a symlink");
    expectEnvelope(symlinkEvents, "meow-symlink");

    // Meta surface: `plan` runs through the loop's meta catalog.
    const planEvents = await collect(active, { sessionId: "self-plan", message: "plan the change", runId: "meow-plan", budget });
    const planResult = toolResult(planEvents, "plan");
    if (planResult.isError === true) fail(`the meta surface rejected plan: ${planResult.result}`);
    if (!planResult.result.startsWith("1. ")) fail(`plan did not return a numbered checklist: ${planResult.result}`);
    expectEnvelope(planEvents, "meow-plan");

    // Surface proof: the runtime's own scoped catalogs keep the meta tool off the task surface.
    const surfaces = observedLoopSurfaces;
    if (surfaces?.runId !== "meow-plan") fail("the ReAct loop did not expose catalogs for the plan run");
    const task = surfaces.task;
    const meta = surfaces.meta;
    const probeContext = { runId: "surface-probe", sessionId: "surface-probe" };
    const taskNames = task.list().map((tool) => tool.definition.name).sort();
    const metaNames = meta.list().map((tool) => tool.definition.name);
    if (taskNames.join(",") !== "read,write") fail(`the task surface exposes '${taskNames.join(",")}'`);
    if (metaNames.join(",") !== "plan") fail(`the meta surface exposes '${metaNames.join(",")}'`);
    const blocked = await task.execute("plan", { steps: ["probe"] }, probeContext);
    if (blocked.isError !== true) fail("the task surface executed the plan meta tool");
    const accepted = await meta.execute("plan", { steps: ["probe"] }, probeContext);
    if (accepted.isError === true) fail(`the meta surface rejected plan: ${accepted.content}`);
    let crossed = false;
    try {
      await task.execute("plan", { steps: ["probe"] }, probeContext, "meta");
    } catch {
      crossed = true;
    }
    if (!crossed) fail("the task catalog accepted the meta surface as an argument");

    // Budget accounting: every provider-reported usage event is metered into the run record.
    const reported = active.usage("meow-read");
    const observed = usageSummary(readEvents);
    if (reported.inputTokens !== observed.inputTokens || reported.outputTokens !== observed.outputTokens) {
      fail(`runtime.usage(meow-read) = ${JSON.stringify(reported)} does not match its events ${JSON.stringify(observed)}`);
    }
    if (reported.inputTokens === 0 || reported.outputTokens === 0) fail("the runtime accounted no token usage for meow-read");

    // Budget enforcement: a limit smaller than one model call ends the run, it does not just warn.
    const cappedEvents = await collect(active, { sessionId: "self-budget", message: "read notes.txt", runId: "meow-budget", budget: { maxTokens: 10 } });
    const stop = cappedEvents.at(-1);
    if (stop?.type !== "budget_exhausted") fail("the 10-token budget did not stop the run");
    if (stop.reason !== "tokens") fail(`the budget stopped for '${stop.reason}', not tokens`);
    expectEnvelope(cappedEvents, "meow-budget");

    const totalEvents = readEvents.length + writeEvents.length + allowedEvents.length + traversalEvents.length
      + planEvents.length + cappedEvents.length + symlinkEvents.length;
    const runs = 7;
    console.log("Self-check passed.");
    console.log(`  read:     ${readResult.result}`);
    console.log("  write:    denied by default (no file), allowed with MEOW_ALLOW_WRITES=1 (drafts/out.txt)");
    console.log("  guard:    lexical and symlink escapes blocked");
    console.log(`  surfaces: task=[${taskNames.join(", ")}] meta=[${metaNames.join(", ")}] (plan is meta-only)`);
    console.log(`  plan:     ${planResult.result.split("\n")[0]}`);
    console.log(`  usage:    meow-read=${reported.inputTokens} in / ${reported.outputTokens} out tokens`);
    console.log(`  budget:   stopped with budget_exhausted(${stop.reason}) at ${cappedEvents.length} events`);
    console.log(`  envelope: monotonic seq on ${totalEvents} events across ${runs} runs`);
  } finally {
    try {
      await runtime?.dispose();
    } finally {
      await Promise.all([
        rm(folder, { recursive: true, force: true }),
        rm(outside, { recursive: true, force: true }),
      ]);
    }
  }
}

if (process.argv.includes("--self-check")) {
  await selfCheck();
} else {
  console.log("This reference bundle is self-check oriented. Run with --self-check.");
  console.log("Set MEOW_WORKSPACE to point tools at another directory; MEOW_ALLOW_WRITES=1 allows writes.");
}
