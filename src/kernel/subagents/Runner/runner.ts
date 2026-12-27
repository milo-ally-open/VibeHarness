import {
  SubagentRunnerToken,
  SessionStoreToken,
  definePlugin,
  type AgentRuntime,
  type AgentEvent,
  type SubagentRequest,
  type SubagentResult,
} from "@vibeharness/sdk";
import { randomUUID } from "node:crypto";
import {
  SessionDirectoryToken,
  balancedSessionTranscriptLength,
  branchPersistentSession,
  readPersistentSessionTraceId,
  writePersistentSessionTraceId,
} from "../../context/Sessions/sessions.js";
import {
  recoverInterruptedChildRuns,
  readChildContext,
  finishChildRun,
  startChildRun,
  writeChildContext,
  type PersistedChildContext,
} from "../Contexts/childContextStore.js";
import {
  findAgentRole,
  findCustomRoleBase,
  readAgentArchitecture,
} from "../../architecture/module.js";
import {
  buildChildResult,
  CHILD_RESULT_CONTRACT,
  CHILD_RESULT_ROLES,
  renderChildResult,
  type ChildObservations,
  type ChildResult,
  type WorkflowRole,
} from "../Results/childResult.js";
import {
  createSubagentToolPolicy,
  SubagentToolPolicyToken,
} from "./toolPolicy.js";
import {
  WorkflowSessionToken,
  type WorkflowSessionService,
} from "../../architecture/Workflow/workflowSessions.js";
import { resolveWorkflowLimit } from "../../architecture/Workflow/workflowRuntime.js";

const MAX_TRACKED_PARENTS = 2_000;
const MAX_TRACKED_CHILDREN = 2_000;
const MAX_BACKGROUND_SUBAGENTS = 4;
const TRACKING_TTL_MS = 30 * 60_000;
const DEFAULT_BACKGROUND_WAIT_MS = 30_000;
// Node clamps setTimeout delays above 2^31 - 1 ms to an almost immediate
// timeout. Retain only that platform boundary; callers may request longer
// waits than one minute and can wait again after a timeout.
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface SubagentHostOptions {
  readonly linkSession?: (
    childSessionId: string,
    parentSessionId: string,
    controller: AbortController,
  ) => () => void;
  readonly onProgress?: (event: SubagentProgressEvent) => void;
}

interface AgentSubagentResult extends SubagentResult {
  readonly status: "completed" | "failed" | "aborted";
  readonly childResult?: ChildResult;
}

export type SubagentProgressEvent =
  | {
      readonly phase: "started";
      readonly parentSessionId: string;
      readonly childSessionId: string;
      readonly runId: string;
      readonly role: string;
      readonly roleId?: string;
      readonly task: string;
      readonly background: boolean;
      readonly startedAt: string;
    }
  | {
      readonly phase: "event";
      readonly parentSessionId: string;
      readonly childSessionId: string;
      readonly runId: string;
      readonly event: AgentEvent;
    }
  | {
      readonly phase: "completed";
      readonly parentSessionId: string;
      readonly childSessionId: string;
      readonly runId: string;
      readonly summary: string;
      readonly toolCalls: number;
      readonly usage: SubagentResult["usage"];
      readonly childResult?: ChildResult;
      readonly durationMs: number;
    }
  | {
      readonly phase: "failed";
      readonly parentSessionId: string;
      readonly childSessionId: string;
      readonly runId: string;
      readonly status: "failed" | "aborted";
      readonly error: { readonly name: string; readonly message: string };
      readonly summary: string;
      readonly toolCalls: number;
      readonly usage: SubagentResult["usage"];
      readonly childResult?: ChildResult;
      readonly durationMs: number;
    };

function notify(
  callback: SubagentHostOptions["onProgress"],
  event: SubagentProgressEvent,
): void {
  try {
    callback?.(event);
  } catch {
    // Host observers must not change the child Agent's result.
  }
}

interface ParentActivity {
  count: number;
  touchedAt: number;
}

type ChildExecutionContext = Omit<PersistedChildContext, "sessionId" | "createdAt" | "runs">;

export function subagentRunnerPlugin(runtime: AgentRuntime, options: SubagentHostOptions = {}) {
  const depthByRun = new Map<string, number>();
  const activityByParent = new Map<string, ParentActivity>();
  const childContexts = new Map<string, ChildExecutionContext>();
  const activeContinuations = new Set<string>();
  const backgroundCompletions = new Map<string, Promise<SubagentResult>>();
  const backgroundParents = new Map<string, string>();
  const activeBackgrounds = new Set<string>();
  const toolPolicy = createSubagentToolPolicy();
  let workflows: WorkflowSessionService | undefined;
  let sessionsDirectory: string | undefined;

  const runner = {
    isChildSession(sessionId: string): boolean {
      return childContexts.has(sessionId);
    },
    parentSessionId(sessionId: string): string | undefined {
      return childContexts.get(sessionId)?.parentSessionId;
    },
    async forkChildSession(forkOptions: {
      readonly parentSessionId: string;
      readonly roleId?: string;
      readonly roleName?: string;
      readonly task?: string;
      readonly instructions?: string;
    }): Promise<{ readonly sessionId: string }> {
      const architecture = await readAgentArchitecture();
      const roleId = forkOptions.roleId?.trim() || "sidechat";
      const resolvedRole = roleId === "sidechat"
        ? findAgentRole(architecture, "general")
        : findAgentRole(architecture, roleId);
      const roleName = forkOptions.roleName?.trim() || resolvedRole.name;
      const instructions = forkOptions.instructions?.trim() || [
        "You are a side-chat child Agent inheriting the parent conversation context.",
        "Answer questions, investigate, or execute tasks within your inherited host permissions without duplicating the parent's pending task loop.",
      ].join(" ");
      const sessionId = `subagent-${randomUUID()}`;
      const sessions = typeof (runtime as unknown as { readonly has?: unknown }).has === "function"
        && runtime.has(SessionStoreToken)
        ? runtime.get(SessionStoreToken)
        : undefined;
      const parentSession = sessions
        ? await sessions.get(forkOptions.parentSessionId)
        : undefined;
      if (sessionsDirectory && parentSession) {
        const balancedCount = balancedSessionTranscriptLength(parentSession.messages);
        const branched = await branchPersistentSession(sessionsDirectory, parentSession, balancedCount, {
          sessionId,
          title: roleName,
          mode: "default",
          stripModeNotes: true,
        });
        const loaded = await sessions?.get(sessionId);
        if (!loaded && sessions) {
          for (const message of branched.messages) {
            await sessions.append(sessionId, message);
          }
        }
      } else if (parentSession && sessions) {
        const balancedCount = balancedSessionTranscriptLength(parentSession.messages);
        for (const message of parentSession.messages.slice(0, balancedCount)) {
          await sessions.append(sessionId, message);
        }
      } else {
        await sessions?.getOrCreate(sessionId);
        if (sessionsDirectory) {
          const traceId = await readPersistentSessionTraceId(
            sessionsDirectory,
            forkOptions.parentSessionId,
          );
          await writePersistentSessionTraceId(sessionsDirectory, sessionId, traceId);
        }
      }
      const childContext: ChildExecutionContext = {
        parentSessionId: forkOptions.parentSessionId,
        task: forkOptions.task?.trim() || "Side chat",
        roleId,
        roleName,
        instructions,
        depth: 1,
      };
      if (sessionsDirectory) {
        await writeChildContext(sessionsDirectory, { sessionId, ...childContext });
      }
      childContexts.delete(sessionId);
      childContexts.set(sessionId, childContext);
      while (childContexts.size > MAX_TRACKED_CHILDREN) {
        const oldest = childContexts.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        childContexts.delete(oldest);
      }
      return { sessionId };
    },
    async run(
      request: SubagentRequest,
      runOptions?: { readonly signal?: AbortSignal },
    ): Promise<SubagentResult> {
      if (request.background && !request.childSessionId) {
        const workflowLimits = await workflows?.get(request.sessionId)
          .then((workflow) => workflow.agentLimits)
          .catch(() => undefined);
        const maxBackgroundSubagents = resolveWorkflowLimit(
          workflowLimits?.maxBackgroundSubagents,
          MAX_BACKGROUND_SUBAGENTS,
        );
        const activeForSession = [...activeBackgrounds]
          .filter((childSessionId) => backgroundParents.get(childSessionId) === request.sessionId)
          .length;
        if (maxBackgroundSubagents !== undefined
          && activeForSession >= maxBackgroundSubagents) {
          throw new Error(
            `Background subagent limit reached: at most ${maxBackgroundSubagents} may run at once.`,
          );
        }
        const childSessionId = `subagent-${randomUUID()}`;
        const childRequest = { ...request, childSessionId };
        const completion = runner.run(childRequest);
        backgroundCompletions.set(childSessionId, completion);
        backgroundParents.set(childSessionId, request.sessionId);
        activeBackgrounds.add(childSessionId);
        pruneBackgroundRuns(backgroundCompletions, activeBackgrounds, backgroundParents);
        void completion.then(
          () => activeBackgrounds.delete(childSessionId),
          () => activeBackgrounds.delete(childSessionId),
        );
        return {
          summary: `Background subagent started. [agent id: ${childSessionId}] Call task mode "wait" with this agent_id when its result is needed.`,
          sessionId: childSessionId,
          status: "running",
        };
      }

      pruneActivity(activityByParent);
      const architecture = await readAgentArchitecture();
      const workflow = await workflows?.get(request.sessionId);
      const workflowLimits = workflow?.agentLimits;
      const parentDepth = depthByRun.get(request.parentRunId) ?? 0;
      const depth = parentDepth + 1;
      const maxDepth = resolveWorkflowLimit(workflowLimits?.maxDepth, architecture.maxDepth);
      if (maxDepth !== undefined && depth > maxDepth) {
        throw new Error(`Subagent depth limit reached (maximum depth: ${maxDepth}).`);
      }

      const activity = activityByParent.get(request.parentRunId) ?? { count: 0, touchedAt: Date.now() };
      const maxChildrenPerRun = resolveWorkflowLimit(
        workflowLimits?.maxChildrenPerRun,
        architecture.maxChildrenPerRun,
      );
      if (maxChildrenPerRun !== undefined && activity.count >= maxChildrenPerRun) {
        throw new Error(`A run may start at most ${maxChildrenPerRun} child agents.`);
      }
      const roleMatch = /^\[vibeharness-role:([a-z0-9-]+)\]\n/.exec(request.task);
      const roleId = roleMatch?.[1] ?? "general";
      const role = roleId === "custom"
        ? findCustomRoleBase(architecture)
        : findAgentRole(architecture, roleId);
      const workflowRole = workflow?.roleOverride(roleId);
      const maxIterations = request.maxIterations ?? workflowRole?.maxIterations;
      if (maxIterations !== undefined
        && (!Number.isSafeInteger(maxIterations) || maxIterations < 0)) {
        throw new RangeError("Child maxIterations must be a non-negative safe integer.");
      }
      const withoutRole = roleMatch ? request.task.slice(roleMatch[0].length) : request.task;
      const laneMatch = /^\[vibeharness-lane:([a-z0-9_-]+)\]\n/.exec(withoutRole);
      const laneId = laneMatch?.[1];
      const task = laneMatch ? withoutRole.slice(laneMatch[0].length) : withoutRole;
      activity.count += 1;
      activity.touchedAt = Date.now();
      activityByParent.set(request.parentRunId, activity);

      const sessionId = request.childSessionId ?? `subagent-${randomUUID()}`;
      const runId = randomUUID();
      if (sessionsDirectory) {
        const traceId = await readPersistentSessionTraceId(
          sessionsDirectory,
          request.sessionId,
        );
        await writePersistentSessionTraceId(sessionsDirectory, sessionId, traceId);
      }
      const instructions = [
        "You are a delegated child Agent.",
        `Your assigned role is '${workflowRole?.name ?? role.name}'. ${workflowRole?.systemPrompt ?? role.instructions}`,
        ...(laneId ? [`You are assigned to governed workflow lane '${laneId}'.`] : []),
        "Complete only the assigned task and return a concise, evidence-based report to the parent Agent.",
        "The host enforces tool permissions. Do not impose token, tool-call, or elapsed-time budgets; the host may stop the run when needed.",
        ...(CHILD_RESULT_ROLES.has(role.id as WorkflowRole)
          ? [CHILD_RESULT_CONTRACT]
          : []),
      ].join(" ");
      const childContext: ChildExecutionContext = {
        parentSessionId: request.sessionId,
        ...(request.parentCallId === undefined
          ? {}
          : { parentCallId: request.parentCallId }),
        task,
        roleId,
        roleName: workflowRole?.name ?? role.name,
        ...(laneId === undefined ? {} : { laneId }),
        instructions,
        ...(request.model === undefined ? {} : { model: request.model }),
        ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
        ...(maxIterations === undefined ? {} : { maxIterations }),
        ...(workflowRole?.tools === undefined ? {} : { tools: workflowRole.tools }),
        depth,
      };
      if (sessionsDirectory) {
        await writeChildContext(sessionsDirectory, { sessionId, ...childContext });
        await startChildRun(sessionsDirectory, sessionId, {
          runId,
          task,
          startedAt: new Date().toISOString(),
          background: request.background === true,
        });
      }
      const childController = new AbortController();
      const signal = runOptions?.signal
        ? AbortSignal.any([runOptions.signal, childController.signal])
        : childController.signal;
      const unlink = options.linkSession?.(
        sessionId,
        request.sessionId,
        childController,
      );
      const unlinkWorkflow = workflows?.linkSubagent(sessionId, request.sessionId);
      toolPolicy.begin(sessionId, roleId, workflowRole?.tools);
      depthByRun.set(runId, depth);
      childContexts.delete(sessionId);
      childContexts.set(sessionId, childContext);
      while (childContexts.size > MAX_TRACKED_CHILDREN) {
        const oldest = childContexts.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        childContexts.delete(oldest);
      }
      const summary: string[] = [];
      let toolCalls = 0;
      let turnStatus = "failed";
      let errorMessage: string | undefined;
      let errorName: string | undefined;
      const startedAt = Date.now();

      notify(options.onProgress, {
        phase: "started",
        parentSessionId: request.sessionId,
        childSessionId: sessionId,
        runId,
        role: workflowRole?.name ?? role.name,
        roleId,
        task,
        background: request.background === true,
        startedAt: new Date(startedAt).toISOString(),
      });

      try {
        for await (const event of runtime.run({
          sessionId,
          runId,
          message: task,
          ...(request.model === undefined ? {} : { model: request.model }),
          ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
          ...(maxIterations === undefined ? {} : { maxIterations }),
          instructions,
          signal,
        })) {
          notify(options.onProgress, {
            phase: "event",
            parentSessionId: request.sessionId,
            childSessionId: sessionId,
            runId,
            event,
          });
          if (event.type === "text_delta") summary.push(event.text);
          if (event.type === "tool_start") toolCalls += 1;
          if (event.type === "done") turnStatus = "completed";
          if (event.type === "error") throw event.error;
        }
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error);
        errorName = error instanceof Error ? error.name : "Error";
        turnStatus = runOptions?.signal?.aborted || isAbortError(error)
          ? "aborted"
          : "failed";
      } finally {
        depthByRun.delete(runId);
        toolPolicy.finish(sessionId);
        unlinkWorkflow?.();
        unlink?.();
      }

      const text = summary.join("").trim();
      const childResult = CHILD_RESULT_ROLES.has(role.id as WorkflowRole)
        ? buildChildResult({
            role: role.id as WorkflowRole,
            report: text,
            turnStatus,
            ...(errorMessage ? { errorMessage } : {}),
            observations: await collectChildObservations(runtime, sessionId),
          }) ?? undefined
        : undefined;
      const result: AgentSubagentResult = {
        summary: [
          text,
          ...(!childResult && errorMessage ? [`Subagent ${turnStatus}: ${errorMessage}`] : []),
          ...(childResult ? [renderChildResult(childResult)] : []),
        ].filter(Boolean).join("\n\n"),
        status: turnStatus === "completed"
          ? "completed"
          : turnStatus === "aborted" || turnStatus === "interrupted"
            ? "aborted"
            : "failed",
        sessionId,
        runId,
        toolCalls,
        usage: runtime.usage(runId),
        ...(childResult ? { childResult } : {}),
      };
      await persistChildRunResult(
        sessionsDirectory,
        sessionId,
        runId,
        result,
        startedAt,
        request.background === true,
      );
      if (turnStatus === "completed") {
        notify(options.onProgress, {
          phase: "completed",
          parentSessionId: request.sessionId,
          childSessionId: sessionId,
          runId,
          summary: result.summary,
          toolCalls,
          usage: result.usage,
          ...(result.childResult === undefined ? {} : { childResult: result.childResult }),
          durationMs: Date.now() - startedAt,
        });
      } else {
        notify(options.onProgress, {
          phase: "failed",
          parentSessionId: request.sessionId,
          childSessionId: sessionId,
          runId,
          status: result.status === "aborted" ? "aborted" : "failed",
          error: {
            name: errorName ?? "Error",
            message: errorMessage ?? `Child Agent ${turnStatus} before completing.`,
          },
          summary: result.summary,
          toolCalls,
          usage: result.usage,
          ...(result.childResult === undefined ? {} : { childResult: result.childResult }),
          durationMs: Date.now() - startedAt,
        });
      }
      return result;
    },
    async waitFor(
      sessionId: string,
      waitOptions: {
        readonly parentSessionId: string;
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
      },
    ): Promise<SubagentResult> {
      const context = sessionsDirectory
        ? await readChildContext(sessionsDirectory, sessionId)
        : undefined;
      const child = context ?? childContexts.get(sessionId);
      const latest = context?.runs.at(-1);
      const hasCompletion = backgroundCompletions.has(sessionId);
      if ((!child && !hasCompletion)
        || (!child && backgroundParents.get(sessionId) !== waitOptions.parentSessionId)
        || (child && child.parentSessionId !== waitOptions.parentSessionId)
        || (child && !latest?.background && !hasCompletion)) {
        throw new Error("Only a known background child Agent can be waited on.");
      }

      const completion = backgroundCompletions.get(sessionId);
      if (completion) {
        const outcome = await waitForBackgroundCompletion(
          completion,
          clampBackgroundWait(waitOptions.timeoutMs),
          waitOptions.signal,
        );
        if (outcome !== "timeout" && outcome !== "aborted") return outcome;
        return {
          summary: outcome === "aborted"
            ? "Waiting was cancelled; the background child is still running."
            : "The background child is still running. Wait again when its result is needed.",
          sessionId,
          ...(latest?.runId === undefined ? {} : { runId: latest.runId }),
          status: "running",
        };
      }

      if (!latest) throw new Error("Background child run history is unavailable.");
      return {
        summary: latest.summary ?? "Background child run has no saved summary.",
        sessionId,
        runId: latest.runId,
        status: latest.status,
        toolCalls: latest.toolCalls,
        ...(latest.usage === undefined ? {} : { usage: latest.usage }),
      };
    },
    async continueSession(
      sessionId: string,
      message: string,
      runOptions?: {
        readonly runId?: string;
        readonly signal?: AbortSignal;
        readonly model?: string;
        readonly reasoningEffort?: string;
        readonly sessionMode?: "default" | "plan" | "goal" | "learn";
      },
    ): Promise<SubagentResult> {
      const child = childContexts.get(sessionId);
      if (!child) {
        throw new Error(
          "This child Agent's role context is unavailable; it cannot be continued safely.",
        );
      }
      const task = message.trim();
      if (!task) throw new Error("A non-empty continuation message is required.");
      if (activeContinuations.has(sessionId)) {
        throw new Error("This child Agent already has an active continuation.");
      }

      const runId = runOptions?.runId ?? randomUUID();
      const startedAt = Date.now();
      if (sessionsDirectory) {
        await startChildRun(sessionsDirectory, sessionId, {
          runId,
          task,
          startedAt: new Date(startedAt).toISOString(),
        }).catch(() => undefined);
      }
      const controller = new AbortController();
      const signal = runOptions?.signal
        ? AbortSignal.any([runOptions.signal, controller.signal])
        : controller.signal;
      const unlink = options.linkSession?.(
        sessionId,
        child.parentSessionId,
        controller,
      );
      const unlinkWorkflow = workflows?.linkSubagent(
        sessionId,
        child.parentSessionId,
      );
      activeContinuations.add(sessionId);
      toolPolicy.begin(sessionId, child.roleId, child.tools);
      depthByRun.set(runId, child.depth);
      const summary: string[] = [];
      let toolCalls = 0;
      let turnStatus = "failed";
      let errorMessage: string | undefined;
      let errorName: string | undefined;

      notify(options.onProgress, {
        phase: "started",
        parentSessionId: child.parentSessionId,
        childSessionId: sessionId,
        runId,
        role: child.roleName,
        roleId: child.roleId,
        task,
        background: false,
        startedAt: new Date(startedAt).toISOString(),
      });

      try {
        for await (const event of runtime.run({
          sessionId,
          runId,
          message: task,
          ...((runOptions?.model ?? child.model) === undefined ? {} : { model: runOptions?.model ?? child.model }),
          ...((runOptions?.reasoningEffort ?? child.reasoningEffort) === undefined
            ? {}
            : { reasoningEffort: runOptions?.reasoningEffort ?? child.reasoningEffort }),
          ...(runOptions?.sessionMode === undefined ? {} : { sessionMode: runOptions.sessionMode }),
          ...(child.maxIterations === undefined ? {} : { maxIterations: child.maxIterations }),
          instructions: child.instructions,
          signal,
        })) {
          notify(options.onProgress, {
            phase: "event",
            parentSessionId: child.parentSessionId,
            childSessionId: sessionId,
            runId,
            event,
          });
          if (event.type === "text_delta") summary.push(event.text);
          if (event.type === "tool_start") toolCalls += 1;
          if (event.type === "done") turnStatus = "completed";
          if (event.type === "error") throw event.error;
        }
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error);
        errorName = error instanceof Error ? error.name : "Error";
        turnStatus = signal.aborted || isAbortError(error) ? "aborted" : "failed";
      } finally {
        depthByRun.delete(runId);
        toolPolicy.finish(sessionId);
        unlinkWorkflow?.();
        unlink?.();
        activeContinuations.delete(sessionId);
      }

      const text = summary.join("").trim();
      const childResult = CHILD_RESULT_ROLES.has(child.roleId as WorkflowRole)
        ? buildChildResult({
            role: child.roleId as WorkflowRole,
            report: text,
            turnStatus,
            ...(errorMessage ? { errorMessage } : {}),
            observations: await collectChildObservations(runtime, sessionId),
          }) ?? undefined
        : undefined;
      const result: AgentSubagentResult = {
        summary: [
          text,
          ...(!childResult && errorMessage ? [`Subagent ${turnStatus}: ${errorMessage}`] : []),
          ...(childResult ? [renderChildResult(childResult)] : []),
        ].filter(Boolean).join("\n\n"),
        status: turnStatus === "completed"
          ? "completed"
          : turnStatus === "aborted" || turnStatus === "interrupted"
            ? "aborted"
            : "failed",
        sessionId,
        runId,
        toolCalls,
        usage: runtime.usage(runId),
        ...(childResult ? { childResult } : {}),
      };
      await persistChildRunResult(sessionsDirectory, sessionId, runId, result, startedAt, false);
      if (turnStatus === "completed") {
        notify(options.onProgress, {
          phase: "completed",
          parentSessionId: child.parentSessionId,
          childSessionId: sessionId,
          runId,
          summary: result.summary,
          toolCalls,
          usage: result.usage,
          ...(result.childResult === undefined ? {} : { childResult: result.childResult }),
          durationMs: Date.now() - startedAt,
        });
      } else {
        notify(options.onProgress, {
          phase: "failed",
          parentSessionId: child.parentSessionId,
          childSessionId: sessionId,
          runId,
          status: result.status === "aborted" ? "aborted" : "failed",
          error: {
            name: errorName ?? "Error",
            message: errorMessage ?? `Child Agent ${turnStatus} before completing.`,
          },
          summary: result.summary,
          toolCalls,
          usage: result.usage,
          ...(result.childResult === undefined ? {} : { childResult: result.childResult }),
          durationMs: Date.now() - startedAt,
        });
      }
      return result;
    },
  };

  return definePlugin({
    name: "@vibeharness/agent.subagent-runner",
    version: "0.1.0",
    optionalInject: [WorkflowSessionToken, SessionDirectoryToken],
    provides: [SubagentRunnerToken, SubagentToolPolicyToken],
  }, async (context) => {
    workflows = context.has(WorkflowSessionToken)
      ? context.get(WorkflowSessionToken)
      : undefined;
    sessionsDirectory = context.has(SessionDirectoryToken)
      ? context.get(SessionDirectoryToken)
      : undefined;
    if (sessionsDirectory) {
      for (const child of await recoverInterruptedChildRuns(sessionsDirectory)) {
        const { sessionId, createdAt: _createdAt, runs: _runs, ...executionContext } = child;
        childContexts.set(sessionId, executionContext);
      }
      while (childContexts.size > MAX_TRACKED_CHILDREN) {
        const oldest = childContexts.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        childContexts.delete(oldest);
      }
    }
    context.provide(SubagentRunnerToken, runner);
    context.provide(SubagentToolPolicyToken, toolPolicy);
    return () => {
      childContexts.clear();
      activeContinuations.clear();
      backgroundCompletions.clear();
      backgroundParents.clear();
      activeBackgrounds.clear();
      depthByRun.clear();
      activityByParent.clear();
    };
  });
}

async function persistChildRunResult(
  directory: string | undefined,
  sessionId: string,
  runId: string,
  result: AgentSubagentResult,
  startedAt: number,
  background: boolean,
): Promise<void> {
  if (!directory) return;
  const endedAt = new Date().toISOString();
  await finishChildRun(directory, sessionId, runId, {
    status: result.status,
    background,
    endedAt,
    durationMs: Math.max(0, Date.now() - startedAt),
    summary: result.summary.slice(0, 1_200),
    ...(result.status === "failed" || result.status === "aborted"
      ? { error: result.summary.slice(0, 1_000) }
      : {}),
    toolCalls: result.toolCalls ?? 0,
    ...(result.usage === undefined ? {} : {
      usage: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      },
    }),
    ...(result.childResult === undefined ? {} : {
      childResult: {
        valid: result.childResult.valid,
        summary: result.childResult.summary,
        ...(result.childResult.invalidReason === undefined
          ? {}
          : { invalidReason: result.childResult.invalidReason }),
        findings: result.childResult.findings.map(({ severity }) => ({ severity })),
      },
    }),
  }).catch(() => undefined);
}

async function waitForBackgroundCompletion(
  completion: Promise<SubagentResult>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SubagentResult | "timeout" | "aborted"> {
  if (signal?.aborted) return "aborted";
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    const finish = (result: SubagentResult | "timeout" | "aborted"): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = (): void => finish("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    void completion.then(
      (result) => finish(result),
      (error: unknown) => finish({
        summary: error instanceof Error ? error.message : String(error),
        status: "failed",
      }),
    );
    if (signal?.aborted) onAbort();
  });
}

function clampBackgroundWait(timeoutMs: number | undefined): number {
  if (!Number.isFinite(timeoutMs)) return DEFAULT_BACKGROUND_WAIT_MS;
  return Math.max(0, Math.min(MAX_TIMER_DELAY_MS, Math.trunc(timeoutMs ?? 0)));
}

function pruneBackgroundRuns(
  completions: Map<string, Promise<SubagentResult>>,
  active: ReadonlySet<string>,
  parents: Map<string, string>,
): void {
  while (completions.size > MAX_TRACKED_CHILDREN) {
    const completed = [...completions.keys()].find((sessionId) => !active.has(sessionId));
    if (completed) {
      completions.delete(completed);
      parents.delete(completed);
      continue;
    }
    break;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function collectChildObservations(
  runtime: AgentRuntime,
  sessionId: string,
): Promise<ChildObservations> {
  if (typeof (runtime as unknown as { readonly has?: unknown }).has !== "function"
    || !runtime.has(SessionStoreToken)) {
    return { filesChanged: [], commands: [] };
  }
  const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
  const calls = new Map<string, { readonly name: string; readonly arguments: unknown }>();
  for (const message of session.messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) {
      calls.set(call.id, { name: call.name, arguments: call.arguments });
    }
  }

  const filesChanged = new Set<string>();
  const commands: Array<{ argv: string; exitCode: number }> = [];
  for (const message of session.messages) {
    if (message.role !== "tool" || message.isError || !message.toolCallId) continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    const args = asRecord(call.arguments);
    if ((call.name === "write" || call.name === "edit") && typeof args.path === "string") {
      filesChanged.add(args.path);
      continue;
    }
    if (call.name !== "exec" || typeof args.command !== "string") continue;
    try {
      const result: unknown = JSON.parse(message.content);
      if (isRecord(result) && typeof result.exitCode === "number" && Number.isFinite(result.exitCode)) {
        commands.push({ argv: args.command, exitCode: result.exitCode });
      }
    } catch {
      // An unstructured tool response is not command evidence.
    }
  }
  return { filesChanged: [...filesChanged], commands };
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pruneActivity(activityByParent: Map<string, ParentActivity>): void {
  const now = Date.now();
  for (const [runId, activity] of activityByParent) {
    if (now - activity.touchedAt > TRACKING_TTL_MS) activityByParent.delete(runId);
  }
  while (activityByParent.size > MAX_TRACKED_PARENTS) {
    const oldest = activityByParent.keys().next().value;
    if (oldest === undefined) break;
    activityByParent.delete(oldest);
  }
}
