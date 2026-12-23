import {
  parseWorkflowDocument,
  type WorkflowDocument,
  type WorkflowGateFailure,
  type WorkflowNode,
} from "./workflowDocument.js";

export type WorkflowTier = "T0" | "T1" | "T2";
export type WorkflowGateStatus = "pending" | "passed" | "failed";
export type WorkflowLaneStatus = "queued" | "active" | "done" | "blocked";

export interface WorkflowLane {
  readonly id: string;
  readonly objective: string;
  readonly ownedPaths: string[];
  readonly verificationCommands: string[];
  readonly dependsOn: string[];
  status: WorkflowLaneStatus;
  readonly gateOrder: string[];
  readonly gates: Record<string, WorkflowGateStatus>;
  readonly closers: Record<string, string | undefined>;
  repairCount: number;
}

export interface WorkflowRun {
  readonly tier: WorkflowTier;
  readonly taskShape: string;
  readonly lanes: WorkflowLane[];
  completed: boolean;
}

export interface WorkflowEvidence {
  readonly valid: boolean;
  readonly status: "completed" | "failed" | "cancelled";
  readonly summary: string;
  readonly filesChanged: readonly string[];
  readonly commands: readonly { readonly argv: string; readonly exitCode: number }[];
  readonly findings: readonly { readonly severity: "critical" | "major" | "minor"; readonly message: string }[];
  readonly invalidReason?: string;
}

export interface WorkflowGateOutcome {
  readonly ok: boolean;
  readonly verdict: "pass" | "fail" | "none";
  readonly message: string;
  readonly laneId?: string;
  readonly gateId?: string;
}

export interface WorkflowLaneInput {
  readonly id: string;
  readonly objective: string;
  readonly ownedPaths?: readonly string[];
  readonly verificationCommands?: readonly string[];
  readonly dependsOn?: readonly string[];
}

export const MAIN_WORKFLOW_LANE_ID = "main";
export const DEFAULT_WORKFLOW_REPAIR_LIMIT = 3;
export const DEFAULT_WORKFLOW_LANE_LIMIT = 6;
export const DEFAULT_PARALLEL_TOOL_CALL_LIMIT = 2;

export const WORKFLOW_ADMISSION_TOOLS: ReadonlySet<string> = new Set([
  "write",
  "edit",
  "multi_edit",
  "patch",
  "delete_file",
  "move_file",
  "exec",
  "git",
  "task",
  "memory_write",
  "memory_delete",
]);

interface GateStep {
  readonly id: string;
  readonly name: string;
  readonly closedBy: string;
  readonly onFail?: WorkflowGateFailure;
}

export interface WorkflowRoleOverride {
  readonly name?: string;
  readonly systemPrompt?: string;
  readonly tools?: readonly string[];
  readonly maxIterations?: number;
  readonly maxTokens?: number | null;
  readonly maxToolCalls?: number | null;
  readonly deadlineMs?: number | null;
}

/** Resolve an optional workflow limit: null disables the limit, undefined inherits a default. */
export function resolveWorkflowLimit(
  configured: number | null | undefined,
  fallback?: number | null,
): number | undefined {
  if (configured === null) return undefined;
  const resolved = configured ?? fallback;
  return resolved === null ? undefined : resolved;
}

export interface WorkflowAgentLimits {
  readonly maxDepth?: number | null;
  readonly maxChildrenPerRun?: number | null;
  readonly maxBackgroundSubagents?: number | null;
  readonly maxParallelToolCalls?: number | null;
  readonly maxIterations?: number;
  readonly maxTokens?: number | null;
  readonly maxToolCalls?: number | null;
  readonly deadlineMs?: number | null;
}

function nodeRole(node: WorkflowNode | undefined): string | undefined {
  if (!node || node.type !== "role") return undefined;
  return node.data.role ?? node.id;
}

function deriveGateSteps(document: WorkflowDocument): Map<string, GateStep[]> {
  const gateNodes = new Map(
    document.nodes.filter((node) => node.type === "gate").map((node) => [node.id, node]),
  );
  const rolesByGate = new Map<string, string>();
  for (const edge of document.edges) {
    if (edge.type !== "gate-role") continue;
    const role = nodeRole(document.nodes.find((node) => node.id === edge.target));
    if (role) rolesByGate.set(edge.source, role);
  }

  const ordered = new Map<string, Array<GateStep & { readonly order: number }>>();
  for (const edge of document.edges) {
    if (edge.type !== "tier-gate") continue;
    const tier = document.nodes.find((node) => node.id === edge.source);
    const gate = gateNodes.get(edge.target);
    if (tier?.type !== "tier" || !gate) continue;
    const steps = ordered.get(edge.source) ?? [];
    steps.push({
      id: gate.id,
      name: gate.data.name,
      closedBy: rolesByGate.get(gate.id) ?? "",
      order: edge.order ?? Number.MAX_SAFE_INTEGER,
      ...(gate.data.onFail ? { onFail: gate.data.onFail } : {}),
    });
    ordered.set(edge.source, steps);
  }

  return new Map([...ordered.entries()].map(([tierId, steps]) => [
    tierId,
    steps
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id, "en"))
      .map(({ order: _order, ...step }) => step),
  ]));
}

function strings(value: readonly string[] | undefined): string[] {
  return (value ?? []).map((item) => item.trim()).filter(Boolean).slice(0, 12);
}

function pathsOverlap(left: string, right: string): boolean {
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const first = normalize(left);
  const second = normalize(right);
  return first === second
    || first.startsWith(`${second}/`)
    || second.startsWith(`${first}/`);
}

function hasDependencyCycle(lanes: readonly WorkflowLaneInput[]): boolean {
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): boolean => {
    const current = state.get(id) ?? 0;
    if (current === 1) return true;
    if (current === 2) return false;
    state.set(id, 1);
    const lane = lanes.find((item) => item.id === id);
    if (lane?.dependsOn?.some(visit)) return true;
    state.set(id, 2);
    return false;
  };
  return lanes.some((lane) => visit(lane.id));
}

export class WorkflowRuntime {
  private run: WorkflowRun | null = null;
  private document: WorkflowDocument;
  private gateSteps: Map<string, GateStep[]>;

  constructor(
    document: WorkflowDocument,
    private readonly maxRepairsOverride?: number | null,
    private readonly maxLanesOverride?: number | null,
  ) {
    if (maxRepairsOverride !== undefined && maxRepairsOverride !== null
      && (!Number.isSafeInteger(maxRepairsOverride) || maxRepairsOverride < 0)) {
      throw new RangeError("Workflow repair limit must be a non-negative safe integer or null.");
    }
    if (maxLanesOverride !== undefined && maxLanesOverride !== null
      && (!Number.isSafeInteger(maxLanesOverride) || maxLanesOverride < 1)) {
      throw new RangeError("Workflow lane limit must be a positive safe integer or null.");
    }
    this.document = parseWorkflowDocument(document);
    this.gateSteps = deriveGateSteps(this.document);
  }

  get state(): WorkflowRun | null {
    return this.run;
  }

  get active(): boolean {
    return this.run !== null && !this.run.completed;
  }

  get needsAdmission(): boolean {
    return this.run === null;
  }

  get stalled(): boolean {
    if (!this.active || !this.run) return false;
    const open = this.run.lanes.filter((lane) => lane.status !== "done");
    return open.length > 0 && open.every((lane) => lane.status === "blocked");
  }

  get shouldContinue(): boolean {
    return this.active && !this.stalled;
  }

  roleOverride(role: string): WorkflowRoleOverride | undefined {
    const node = this.document.nodes.find((candidate) => candidate.type === "role"
      && (candidate.data.role ?? candidate.id) === role);
    if (!node) return undefined;
    const systemPrompt = node.data.systemPrompt?.trim();
    return {
      name: node.data.name,
      ...(systemPrompt ? { systemPrompt } : {}),
      ...(node.data.tools === undefined ? {} : { tools: [...node.data.tools] }),
      ...(node.data.maxIterations === undefined ? {} : { maxIterations: node.data.maxIterations }),
      ...(node.data.maxTokens === undefined ? {} : { maxTokens: node.data.maxTokens }),
      ...(node.data.maxToolCalls === undefined ? {} : { maxToolCalls: node.data.maxToolCalls }),
      ...(node.data.deadlineMs === undefined ? {} : { deadlineMs: node.data.deadlineMs }),
    };
  }

  get agentLimits(): WorkflowAgentLimits {
    const node = this.rootAgentNode();
    return {
      ...(node?.data.maxDepth === undefined ? {} : { maxDepth: node.data.maxDepth }),
      ...(node?.data.maxChildrenPerRun === undefined
        ? {}
        : { maxChildrenPerRun: node.data.maxChildrenPerRun }),
      ...(node?.data.maxBackgroundSubagents === undefined
        ? {}
        : { maxBackgroundSubagents: node.data.maxBackgroundSubagents }),
      ...(node?.data.maxParallelToolCalls === undefined
        ? {}
        : { maxParallelToolCalls: node.data.maxParallelToolCalls }),
      ...(node?.data.maxIterations === undefined ? {} : { maxIterations: node.data.maxIterations }),
      ...(node?.data.maxTokens === undefined ? {} : { maxTokens: node.data.maxTokens }),
      ...(node?.data.maxToolCalls === undefined ? {} : { maxToolCalls: node.data.maxToolCalls }),
      ...(node?.data.deadlineMs === undefined ? {} : { deadlineMs: node.data.deadlineMs }),
    };
  }

  get rootAgentTools(): ReadonlySet<string> | null {
    const node = this.rootAgentNode();
    return node?.data.tools === undefined ? null : new Set(node.data.tools);
  }

  get rootAgentPrompt(): string | null {
    return this.rootAgentNode()?.data.systemPrompt?.trim() || null;
  }

  setDocument(value: unknown): boolean {
    if (this.active) return false;
    let document: WorkflowDocument;
    try {
      document = parseWorkflowDocument(value);
    } catch {
      return false;
    }
    this.document = document;
    this.gateSteps = deriveGateSteps(document);
    return true;
  }

  reset(): void {
    this.run = null;
  }

  admit(input: {
    readonly tier: unknown;
    readonly taskShape: string;
    readonly lanes?: readonly WorkflowLaneInput[];
  }): { readonly ok: true; readonly report: string } | { readonly ok: false; readonly error: string } {
    if (this.active) {
      return { ok: false, error: "A governed workflow is already active." };
    }
    if (input.tier !== "T0" && input.tier !== "T1" && input.tier !== "T2") {
      return { ok: false, error: "tier must be T0, T1, or T2." };
    }
    const taskShape = input.taskShape.trim();
    if (!taskShape) return { ok: false, error: "taskShape must be non-empty." };
    const tier = input.tier;
    const sequence = this.gateSteps.get(tier) ?? [];
    for (const step of sequence) {
      if (!step.closedBy) {
        return { ok: false, error: `Gate '${step.id}' has no role binding in the workflow graph.` };
      }
    }

    if (sequence.length === 0 || tier === "T0") {
      this.run = { tier, taskShape, lanes: [], completed: true };
      return {
        ok: true,
        report: this.withTierInstructions(`Workflow admitted (${tier}, no gates): ${taskShape}`, tier),
      };
    }

    if (tier === "T1") {
      // Models commonly include an empty or generic `lanes` field even after
      // choosing T1. T1 has one runtime-owned lane, so this irrelevant field
      // must not turn a valid admission into a retry loop.
      this.run = {
        tier,
        taskShape,
        lanes: [this.createLane(MAIN_WORKFLOW_LANE_ID, taskShape, tier)],
        completed: false,
      };
      return {
        ok: true,
        report: this.withTierInstructions(
          `Workflow admitted (T1, one lane): ${taskShape}${input.lanes === undefined ? "" : "\nT1 uses one implicit lane; the supplied lanes were ignored."}\nGates: ${sequence.map((step) => step.id).join(" → ")}`,
          tier,
        ),
      };
    }

    if (!input.lanes?.length) return { ok: false, error: "T2 requires one or more lanes." };
    const maxLanes = this.maxWorkflowLanes();
    if (maxLanes !== undefined && input.lanes.length > maxLanes) {
      return { ok: false, error: `T2 supports at most ${maxLanes} lanes under the current workflow limit.` };
    }
    const ids = new Set<string>();
    const lanes: WorkflowLane[] = [];
    for (const lane of input.lanes) {
      if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(lane.id)) {
        return { ok: false, error: `Invalid lane id '${lane.id}'.` };
      }
      if (!lane.objective.trim()) return { ok: false, error: `Lane '${lane.id}' requires an objective.` };
      if (ids.has(lane.id)) return { ok: false, error: `Duplicate lane id '${lane.id}'.` };
      ids.add(lane.id);
      lanes.push(this.createLane(lane.id, lane.objective.trim(), tier, {
        ownedPaths: strings(lane.ownedPaths),
        verificationCommands: strings(lane.verificationCommands),
        dependsOn: strings(lane.dependsOn),
        status: "queued",
      }));
    }
    for (const lane of lanes) {
      const unknown = lane.dependsOn.find((dependency) => !ids.has(dependency));
      if (unknown) return { ok: false, error: `Lane '${lane.id}' depends on unknown lane '${unknown}'.` };
    }
    if (hasDependencyCycle(lanes)) return { ok: false, error: "Lane dependency graph contains a cycle." };
    for (let leftIndex = 0; leftIndex < lanes.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < lanes.length; rightIndex += 1) {
        const overlap = lanes[leftIndex]!.ownedPaths.find((left) =>
          lanes[rightIndex]!.ownedPaths.some((right) => pathsOverlap(left, right)));
        if (overlap) {
          return {
            ok: false,
            error: `Lanes '${lanes[leftIndex]!.id}' and '${lanes[rightIndex]!.id}' overlap at '${overlap}'.`,
          };
        }
      }
    }

    this.run = { tier, taskShape, lanes, completed: false };
    this.advance();
    return {
      ok: true,
      report: this.withTierInstructions(
        `Workflow admitted (T2, ${lanes.length} lanes): ${lanes.map((lane) => `${lane.id} [${lane.status}]`).join(", ")}\nGates: ${sequence.map((step) => step.id).join(" → ")}`,
        tier,
      ),
    };
  }

  noteRootMutation(path: string): string | null {
    if (!this.run || this.run.completed || this.run.tier !== "T1") return null;
    const lane = this.run.lanes[0];
    if (!lane || lane.status !== "active") return null;
    const pending = this.pendingGate(lane);
    if (!pending || pending.closedBy !== "implementer") return null;
    lane.gates[pending.id] = "passed";
    lane.closers[pending.id] = "root";
    return `Gate ${pending.id} passed: observed workspace mutation at ${path}.`;
  }

  applyGate(input: {
    readonly laneId?: string;
    readonly role: string;
    readonly agentId: string;
    readonly evidence: WorkflowEvidence;
  }): WorkflowGateOutcome {
    if (!this.run || this.run.completed) return this.none("No active workflow run.");
    const laneId = input.laneId ?? (this.run.tier === "T1" ? MAIN_WORKFLOW_LANE_ID : undefined);
    if (!laneId) return this.none("T2 workflow requires laneId for each gate.");
    const lane = this.run.lanes.find((item) => item.id === laneId);
    if (!lane) return this.none(`Unknown workflow lane '${laneId}'.`);
    if (lane.status !== "active") return this.none(`Workflow lane '${laneId}' is ${lane.status}.`);
    const pending = this.pendingGate(lane);
    if (!pending) return this.none(`Workflow lane '${laneId}' has no pending gate.`);
    if (pending.closedBy !== input.role) {
      return this.none(`Gate '${pending.id}' requires role '${pending.closedBy}', received '${input.role}'.`);
    }

    const previousClosers = lane.gateOrder
      .slice(0, lane.gateOrder.indexOf(pending.id))
      .map((gateId) => lane.closers[gateId])
      .filter((closer): closer is string => Boolean(closer));
    if (previousClosers.includes(input.agentId)) {
      return this.none(`Gate '${pending.id}' requires an independent Agent.`);
    }

    lane.closers[pending.id] = input.agentId;
    if (this.gatePasses(input.role, input.evidence)) {
      lane.gates[pending.id] = "passed";
      const next = this.pendingGate(lane);
      if (!next) {
        lane.status = "done";
        this.advance();
        this.completeIfDone();
        return {
          ok: true,
          verdict: "pass",
          laneId,
          gateId: pending.id,
          message: `Gate '${pending.id}' passed; lane '${laneId}' is done.`,
        };
      }
      return {
        ok: true,
        verdict: "pass",
        laneId,
        gateId: pending.id,
        message: `Gate '${pending.id}' passed; next is '${next.id}' closed by '${next.closedBy}'.`,
      };
    }

    lane.repairCount += 1;
    const loopTarget = pending.onFail?.startsWith("loop-to:")
      ? pending.onFail.slice("loop-to:".length).trim()
      : lane.gateOrder[0];
    const maxRepairs = this.maxWorkflowRepairs();
    if ((maxRepairs !== undefined && lane.repairCount > maxRepairs) || pending.onFail === "block") {
      lane.status = "blocked";
      for (const gateId of lane.gateOrder) {
        lane.gates[gateId] = "pending";
        lane.closers[gateId] = undefined;
      }
      return {
        ok: true,
        verdict: "fail",
        laneId,
        gateId: pending.id,
        message: `Gate '${pending.id}' failed and lane '${laneId}' is blocked.`,
      };
    }
    const resetIndex = lane.gateOrder.indexOf(loopTarget ?? "");
    const fromIndex = resetIndex >= 0 ? resetIndex : 0;
    for (const gateId of lane.gateOrder.slice(fromIndex)) {
      lane.gates[gateId] = "pending";
      lane.closers[gateId] = undefined;
    }
    return {
      ok: true,
      verdict: "fail",
      laneId,
      gateId: pending.id,
      message: `Gate '${pending.id}' failed; rework starts at '${lane.gateOrder[fromIndex]}'.`,
    };
  }

  frontier(): string | null {
    if (!this.active || !this.run) return null;
    const lines = [`Active workflow (${this.run.tier}): ${this.run.taskShape}`];
    for (const lane of this.run.lanes) {
      const pending = this.pendingGate(lane);
      const next = lane.status === "done"
        ? "done"
        : lane.status === "blocked"
          ? "blocked — report to the user"
          : pending
            ? `await ${pending.id} (${pending.name}; ${pending.closedBy}); dispatch task with role '${pending.closedBy}'${this.run.tier === "T2" ? ` and laneId '${lane.id}'` : ""}`
            : "await dependencies";
      const repairLimit = this.maxWorkflowRepairs();
      lines.push(`- ${lane.id} [${lane.status}] ${next} (${lane.repairCount}/${repairLimit ?? "unlimited"} repairs)`);
    }
    return lines.join("\n");
  }

  snapshot(): {
    readonly tier: WorkflowTier;
    readonly taskShape: string;
    readonly completed: boolean;
    readonly lanes: readonly {
      readonly id: string;
      readonly objective: string;
      readonly status: WorkflowLaneStatus;
      readonly gates: Readonly<Record<string, WorkflowGateStatus>>;
      readonly repairCount: number;
    }[];
  } | null {
    if (!this.run) return null;
    return {
      tier: this.run.tier,
      taskShape: this.run.taskShape,
      completed: this.run.completed,
      lanes: this.run.lanes.map((lane) => ({
        id: lane.id,
        objective: lane.objective,
        status: lane.status,
        gates: { ...lane.gates },
        repairCount: lane.repairCount,
      })),
    };
  }

  private createLane(
    id: string,
    objective: string,
    tier: WorkflowTier,
    overrides: Partial<Pick<WorkflowLane, "ownedPaths" | "verificationCommands" | "dependsOn" | "status">> = {},
  ): WorkflowLane {
    const gateOrder = (this.gateSteps.get(tier) ?? []).map((step) => step.id);
    const gates = Object.fromEntries(gateOrder.map((gateId) => [gateId, "pending" as const]));
    const closers = Object.fromEntries(gateOrder.map((gateId) => [gateId, undefined]));
    return {
      id,
      objective,
      ownedPaths: overrides.ownedPaths ?? [],
      verificationCommands: overrides.verificationCommands ?? [],
      dependsOn: overrides.dependsOn ?? [],
      status: overrides.status ?? "active",
      gateOrder,
      gates,
      closers,
      repairCount: 0,
    };
  }

  private rootAgentNode(): WorkflowNode | undefined {
    return this.document.nodes.find((node) => node.type === "agent" && node.id === "main")
      ?? this.document.nodes.find((node) => node.type === "agent");
  }

  private maxWorkflowRepairs(): number | undefined {
    const configured = this.maxRepairsOverride === undefined
      ? this.rootAgentNode()?.data.maxWorkflowRepairs
      : this.maxRepairsOverride;
    return configured === null
      ? undefined
      : configured ?? DEFAULT_WORKFLOW_REPAIR_LIMIT;
  }

  private maxWorkflowLanes(): number | undefined {
    const configured = this.maxLanesOverride === undefined
      ? this.rootAgentNode()?.data.maxWorkflowLanes
      : this.maxLanesOverride;
    return configured === null
      ? undefined
      : configured ?? DEFAULT_WORKFLOW_LANE_LIMIT;
  }

  private withTierInstructions(report: string, tier: WorkflowTier): string {
    const node = this.document.nodes.find((candidate) =>
      candidate.type === "tier" && candidate.id === tier);
    const instructions = node?.data.instructions?.trim();
    return instructions ? `${report}\nTier instructions: ${instructions}` : report;
  }

  private pendingGate(lane: WorkflowLane): GateStep | undefined {
    const tier = this.run?.tier;
    if (!tier) return undefined;
    for (const gateId of lane.gateOrder) {
      if (lane.gates[gateId] !== "passed") {
        return this.gateSteps.get(tier)?.find((step) => step.id === gateId);
      }
    }
    return undefined;
  }

  private gatePasses(role: string, evidence: WorkflowEvidence): boolean {
    if (!evidence.valid || evidence.status !== "completed") return false;
    if (role === "implementer") return evidence.filesChanged.length > 0;
    if (role === "reviewer") {
      return !evidence.findings.some((finding) => finding.severity === "critical");
    }
    if (role === "juror" || role === "goal-checker") {
      return !evidence.findings.some((finding) =>
        finding.severity === "critical" || finding.severity === "major");
    }
    if (role === "verifier" || role === "fresh-verifier") {
      return evidence.commands.length > 0
        && evidence.commands.every((command) => command.exitCode === 0);
    }
    return true;
  }

  private advance(): void {
    if (!this.run) return;
    for (const lane of this.run.lanes) {
      if (lane.status !== "queued") continue;
      if (lane.dependsOn.every((dependency) =>
        this.run!.lanes.some((candidate) => candidate.id === dependency && candidate.status === "done"))) {
        lane.status = "active";
      }
    }
  }

  private completeIfDone(): void {
    if (!this.run || this.run.lanes.length === 0) return;
    if (this.run.lanes.every((lane) => lane.status === "done")) this.run.completed = true;
  }

  private none(message: string): WorkflowGateOutcome {
    return { ok: false, verdict: "none", message };
  }
}
