import { randomUUID } from "node:crypto";
import { lstat, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  isMissingFileError,
  isReadOnlyOrPermissionError,
  isWithinDirectory,
  resolveGlobalAppConfigRoot,
  resolveGlobalConfigBase,
  resolveOwnedDirectorySegments,
} from "../../platform/storagePaths.js";

export const WORKFLOW_DOCUMENT_VERSION = 1 as const;
export type WorkflowProfile = "standard" | "minimal" | "complex" | `custom-${string}`;
export interface WorkflowProfileSummary {
  readonly id: WorkflowProfile;
  readonly name: string;
  readonly builtin: boolean;
}
export type WorkflowNodeType = "agent" | "tier" | "gate" | "role";
export type WorkflowEdgeType =
  | "agent-tier"
  | "agent-role"
  | "tier-gate"
  | "gate-role"
  | "role-delegation"
  | string;
export type WorkflowGateFailure = "block" | `loop-to:${string}`;

export interface WorkflowNodeData {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly invariant?: string;
  readonly onFail?: WorkflowGateFailure;
  readonly role?: string;
  readonly systemPrompt?: string;
  readonly tools?: readonly string[];
  /** `null` means unlimited; `0` keeps its existing disable/turn-unlimited semantics. */
  readonly maxDepth?: number | null;
  readonly maxChildrenPerRun?: number | null;
  readonly maxBackgroundSubagents?: number | null;
  readonly maxWorkflowLanes?: number | null;
  readonly maxWorkflowRepairs?: number | null;
  readonly maxParallelToolCalls?: number | null;
  readonly maxTokens?: number | null;
  readonly maxToolCalls?: number | null;
  readonly deadlineMs?: number | null;
  /** Maximum model/tool loop iterations; zero means unlimited. */
  readonly maxIterations?: number;
}

export interface WorkflowNode {
  readonly id: string;
  readonly type: WorkflowNodeType;
  readonly data: WorkflowNodeData;
  readonly position?: { readonly x: number; readonly y: number };
}

export interface WorkflowEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly type?: WorkflowEdgeType;
  readonly order?: number;
}

export interface WorkflowDocument {
  readonly version: typeof WORKFLOW_DOCUMENT_VERSION;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly metadata?: {
    readonly name?: string;
    readonly description?: string;
    readonly createdAt?: string;
    readonly updatedAt?: string;
  };
}

export interface WorkflowValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export const WORKFLOW_ROLES = [
  "general",
  "explore",
  "planner",
  "scoper",
  "depth-prober",
  "implementer",
  "reviewer",
  "verifier",
  "fresh-verifier",
  "juror",
  "sweeper",
  "goal-checker",
  "custom",
] as const;

const nodeTypes: ReadonlySet<string> = new Set(["agent", "tier", "gate", "role"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addStringFieldError(
  errors: string[],
  data: Record<string, unknown>,
  field: string,
  nodeId: string,
): void {
  if (data[field] !== undefined && typeof data[field] !== "string") {
    errors.push(`Node "${nodeId}" '${field}' must be a string if defined.`);
  }
}

export function validateWorkflowDocument(value: unknown): WorkflowValidationResult {
  if (!isRecord(value)) return { valid: false, errors: ["Document must be a JSON object."] };
  const errors: string[] = [];
  if (value.version !== WORKFLOW_DOCUMENT_VERSION) {
    errors.push(`Document version must be ${WORKFLOW_DOCUMENT_VERSION}.`);
  }
  if (!Array.isArray(value.nodes)) errors.push("Document 'nodes' must be an array.");
  if (!Array.isArray(value.edges)) errors.push("Document 'edges' must be an array.");
  if (errors.length) return { valid: false, errors };

  const nodeIds = new Set<string>();
  for (const [index, candidate] of (value.nodes as unknown[]).entries()) {
    if (!isRecord(candidate)) {
      errors.push(`Node at index ${index} must be an object.`);
      continue;
    }
    const id = typeof candidate.id === "string" ? candidate.id : "";
    if (!id.trim()) errors.push(`Node at index ${index} is missing a non-empty string 'id'.`);
    if (nodeIds.has(id)) errors.push(`Duplicate node id "${id}".`);
    nodeIds.add(id);
    if (typeof candidate.type !== "string" || !nodeTypes.has(candidate.type)) {
      errors.push(`Node "${id}" has an invalid type.`);
    }
    if (!isRecord(candidate.data)) {
      errors.push(`Node "${id}" is missing an object 'data' payload.`);
      continue;
    }

    const data = candidate.data;
    if (typeof data.name !== "string" || !data.name.trim()) {
      errors.push(`Node "${id}" must have a non-empty string 'name' in data.`);
    }
    for (const field of ["description", "instructions", "invariant", "systemPrompt"] as const) {
      addStringFieldError(errors, data, field, id);
    }
    for (const [field, minimum] of [
      ["maxDepth", 0],
      ["maxChildrenPerRun", 0],
      ["maxBackgroundSubagents", 0],
      ["maxWorkflowLanes", 1],
      ["maxWorkflowRepairs", 0],
      ["maxParallelToolCalls", 1],
      ["maxTokens", 1],
      ["maxToolCalls", 1],
      ["maxIterations", 0],
      ["deadlineMs", 1_000],
    ] as const) {
      const value = data[field];
      if (value !== undefined && value !== null
        && (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)) {
        errors.push(`Node "${id}" '${field}' must be a safe integer >= ${minimum}${field === "maxIterations" ? " or 0 for unlimited" : ""}${field === "maxDepth" || field === "maxChildrenPerRun" || field === "maxBackgroundSubagents" || field === "maxTokens" || field === "maxToolCalls" || field === "deadlineMs" ? " or null for unlimited" : ""}.`);
      }
    }
    if (candidate.type === "role") {
      if (data.role !== undefined && typeof data.role !== "string") {
        errors.push(`Role node "${id}" 'role' must be a string if defined.`);
      }
      const role = typeof data.role === "string" ? data.role : id;
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(role)) {
        errors.push(`Role node "${id}" references an invalid role id "${role}".`);
      }
      if (data.tools !== undefined && (!Array.isArray(data.tools)
        || data.tools.some((tool) => typeof tool !== "string" || !tool.trim()))) {
        errors.push(`Role node "${id}" 'tools' must be an array of non-empty strings.`);
      }
    }
    if (candidate.type === "tier" && data.instructions !== undefined
      && typeof data.instructions !== "string") {
      errors.push(`Tier node "${id}" 'instructions' must be a string.`);
    }
    if (candidate.type === "gate" && data.onFail !== undefined) {
      if (typeof data.onFail !== "string"
        || (data.onFail !== "block" && !data.onFail.startsWith("loop-to:"))) {
        errors.push(`Gate node "${id}" 'onFail' must be "block" or "loop-to:<nodeId>".`);
      }
    }
    if (candidate.position !== undefined) {
      const position = candidate.position;
      if (!isRecord(position) || typeof position.x !== "number" || typeof position.y !== "number"
        || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
        errors.push(`Node "${id}" 'position' must contain finite numeric x and y coordinates.`);
      }
    }
  }

  for (const candidate of value.nodes as unknown[]) {
    if (!isRecord(candidate) || candidate.type !== "gate" || !isRecord(candidate.data)) continue;
    const onFail = candidate.data.onFail;
    if (typeof onFail === "string" && onFail.startsWith("loop-to:")) {
      const target = onFail.slice("loop-to:".length).trim();
      if (!nodeIds.has(target)) errors.push(`Gate node "${String(candidate.id)}" loop-to target "${target}" does not exist.`);
    }
  }

  const edgeIds = new Set<string>();
  for (const [index, candidate] of (value.edges as unknown[]).entries()) {
    if (!isRecord(candidate)) {
      errors.push(`Edge at index ${index} must be an object.`);
      continue;
    }
    const id = typeof candidate.id === "string" ? candidate.id : "";
    if (!id.trim()) errors.push(`Edge at index ${index} is missing a non-empty string 'id'.`);
    if (edgeIds.has(id)) errors.push(`Duplicate edge id "${id}".`);
    edgeIds.add(id);
    if (typeof candidate.source !== "string" || !nodeIds.has(candidate.source)) {
      errors.push(`Edge "${id}" has a source that does not exist in nodes.`);
    }
    if (typeof candidate.target !== "string" || !nodeIds.has(candidate.target)) {
      errors.push(`Edge "${id}" has a target that does not exist in nodes.`);
    }
    if (candidate.order !== undefined && (typeof candidate.order !== "number" || !Number.isFinite(candidate.order))) {
      errors.push(`Edge "${id}" 'order' must be finite if defined.`);
    }
  }

  if (value.metadata !== undefined && !isRecord(value.metadata)) {
    errors.push("Document 'metadata' must be an object if defined.");
  }
  return { valid: errors.length === 0, errors };
}

export function parseWorkflowDocument(value: unknown): WorkflowDocument {
  const validation = validateWorkflowDocument(value);
  if (!validation.valid) throw new TypeError(validation.errors.join("\n"));
  return value as WorkflowDocument;
}

function node(
  id: string,
  type: WorkflowNodeType,
  name: string,
  role?: string,
  position?: { x: number; y: number },
  details: Partial<WorkflowNodeData> = {},
): WorkflowNode {
  return {
    id,
    type,
    data: { id, name, ...details, ...(role ? { role } : {}) },
    ...(position ? { position } : {}),
  };
}

export function createWorkflowSeed(profile: WorkflowProfile = "standard"): WorkflowDocument {
  const roleDetails: Record<string, string> = {
    general: "负责处理完整委派任务并向主 Agent 汇报。",
    explore: "只读检索、分析并提供证据。",
    planner: "整理有序计划、风险和验证方式。",
    scoper: "明确允许修改的范围和排除项。",
    "depth-prober": "验证计划依赖的关键假设。",
    implementer: "按所属工作范围实现任务。",
    reviewer: "独立检查正确性、安全性和一致性。",
    verifier: "执行验证命令并报告退出码。",
    "fresh-verifier": "由独立执行者复跑验证。",
    juror: "根据证据检查目标是否达成。",
    sweeper: "检查调用方、同类模块和遗留项。",
    "goal-checker": "逐条核对用户目标及证据。",
  };
  const supportRoles = profile === "complex"
    ? ["general", "explore"]
    : profile === "minimal"
      ? ["general", "explore"]
      : ["general", "explore", "planner"];
  const nodes: WorkflowNode[] = [
    node(
      "main",
      "agent",
      profile === "minimal" ? "极简 Agent" : profile === "complex" ? "复杂 Agent" : "标准 Agent",
      undefined,
      { x: 40, y: profile === "complex" ? 1_000 : 480 },
      { maxIterations: 0, maxWorkflowLanes: 6, maxWorkflowRepairs: 3, maxParallelToolCalls: 2 },
    ),
    ...supportRoles.map((role, index) => node(
      role,
      "role",
      role,
      role,
      { x: 400, y: 20 + index * 110 },
      { description: roleDetails[role] ?? "" },
    )),
  ];
  const edges: WorkflowEdge[] = supportRoles.map((role) => ({
    id: `main-${role}`,
    source: "main",
    target: role,
    type: "agent-role",
  }));

  if (profile !== "minimal") {
    const tiers = [
      { id: "T0", name: "琐碎任务", y: 480 },
      { id: "T1", name: "单车道", y: 650 },
      { id: "T2", name: "并行车道", y: 820 },
    ];
    nodes.push(...tiers.map((tier) => node(
      tier.id,
      "tier",
      tier.name,
      undefined,
      { x: 400, y: profile === "complex" ? tier.y + 80 : tier.y },
    )));
    edges.push(...tiers.map((tier) => ({
      id: `main-${tier.id}`,
      source: "main",
      target: tier.id,
      type: "agent-tier",
    })));

    const gates = profile === "complex"
      ? [
          ["G0", "基线", "verifier", 520],
          ["G1", "规划", "planner", 640],
          ["G2", "范围", "scoper", 760],
          ["G3.5", "深挖", "depth-prober", 880],
          ["G4", "实现", "implementer", 1_000],
          ["G5", "独立评审", "reviewer", 1_120],
          ["G6", "独立复验", "fresh-verifier", 1_240],
          ["G7", "终审", "juror", 1_360],
          ["sweep", "收敛清扫", "sweeper", 1_480],
          ["goal-check", "目标核对", "goal-checker", 1_600],
        ] as const
      : [
          ["G4", "实现", "implementer", 480],
          ["G5", "独立评审", "reviewer", 650],
          ["G6", "验证", "verifier", 820],
        ] as const;

    const gateNodes = gates.map(([id, name, role, y]) => node(
      id,
      "gate",
      name,
      undefined,
      { x: 760, y },
      {
        invariant: roleDetails[role] ?? "",
        ...(id === "G5" || id === "G6" || id === "G7" ? { onFail: "loop-to:G4" as const } : {}),
      },
    ));
    const gateRoles = [...new Set(gates.map(([, , role]) => role))];
    nodes.push(...gateNodes, ...gateRoles.map((role, index) => node(
      role,
      "role",
      role,
      role,
      { x: 1_120, y: profile === "complex" ? 520 + index * 120 : 480 + index * 170 },
      { description: roleDetails[role] ?? "" },
    )));

    const sequences: Record<string, readonly string[]> = profile === "complex"
      ? {
          T1: ["G0", "G4", "G5", "G6", "goal-check"],
          T2: ["G0", "G1", "G2", "G3.5", "G4", "G5", "G6", "G7", "sweep", "goal-check"],
        }
      : { T1: ["G4", "G5", "G6"], T2: ["G4", "G5", "G6"] };
    for (const [tierId, sequence] of Object.entries(sequences)) {
      sequence.forEach((gateId, index) => edges.push({
        id: `${tierId}-${gateId}`,
        source: tierId,
        target: gateId,
        type: "tier-gate",
        order: index + 1,
      }));
    }
    for (const [gateId, , role] of gates) {
      edges.push({
        id: `${gateId}-${role}`,
        source: gateId,
        target: role,
        type: "gate-role",
      });
    }
    if (profile === "complex") {
      edges.push(
        { id: "planner-implementer", source: "planner", target: "implementer", type: "role-delegation" },
        { id: "reviewer-implementer", source: "reviewer", target: "implementer", type: "role-delegation" },
        { id: "juror-implementer", source: "juror", target: "implementer", type: "role-delegation" },
      );
    }
  }

  return {
    version: WORKFLOW_DOCUMENT_VERSION,
    nodes,
    edges,
    metadata: {
      name: profile,
      description: profile === "complex"
        ? "工作流包含基线、规划、范围、实现、评审、独立验证和目标核对。"
        : profile === "minimal"
          ? "极简工作流，仅配置主 Agent 与基础子 Agent 角色。"
          : "标准工作流包含主 Agent、子 Agent、任务层级和实现评审门禁。",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };
}

function profileFileName(profile: WorkflowProfile): string {
  if (!/^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/.test(profile)) {
    throw new TypeError("Workflow profile id is invalid.");
  }
  return `${profile}.json`;
}

function within(root: string, target: string): boolean {
  return isWithinDirectory(root, target);
}

async function resolveGlobalWorkflowDirectory(create: boolean): Promise<string | null> {
  return resolveOwnedDirectorySegments(
    resolveGlobalConfigBase(),
    ["VibeHarness", "harness"],
    create,
    "Workflow",
  );
}

async function resolveLegacyWorkflowDirectory(workspaceRoot: string): Promise<string | null> {
  if (!workspaceRoot.trim()) return null;
  try {
    return await resolveOwnedDirectorySegments(
      resolve(workspaceRoot),
      [".vibeharness", "harness"],
      false,
      "Workflow",
    );
  } catch (error) {
    if (isMissingFileError(error) || isReadOnlyOrPermissionError(error)) return null;
    throw error;
  }
}

export function workflowDocumentPath(_workspaceRoot: string, profile: WorkflowProfile): string {
  return join(resolveGlobalAppConfigRoot(), "harness", profileFileName(profile));
}

export async function readWorkflowDocument(
  workspaceRoot: string,
  profile: WorkflowProfile = "standard",
): Promise<WorkflowDocument> {
  profileFileName(profile);
  const globalDirectory = await resolveGlobalWorkflowDirectory(false);
  if (globalDirectory) {
    const existing = await readProfileDocument(globalDirectory, profile);
    if (existing) return existing;
  }
  const legacyDirectory = await resolveLegacyWorkflowDirectory(workspaceRoot);
  if (legacyDirectory) {
    const legacy = await readProfileDocument(legacyDirectory, profile);
    if (legacy) return legacy;
  }
  if (profile.startsWith("custom-")) {
    throw new TypeError(`Custom workflow profile '${profile}' does not exist.`);
  }
  return createWorkflowSeed(profile);
}

export async function saveWorkflowDocument(
  value: unknown,
  _workspaceRoot: string,
  profile: WorkflowProfile = "standard",
): Promise<WorkflowDocument> {
  const document = parseWorkflowDocument(value);
  const directory = await resolveGlobalWorkflowDirectory(true);
  if (!directory) throw new Error("Workflow storage directory is unavailable.");
  const path = join(directory, profileFileName(profile));
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const oldDocument = await readProfileDocument(directory, profile);
  const timestamp = new Date().toISOString();
  const saved: WorkflowDocument = {
    ...document,
    metadata: {
      ...document.metadata,
      ...(!document.metadata?.createdAt && oldDocument?.metadata?.createdAt
        ? { createdAt: oldDocument.metadata.createdAt }
        : {}),
      updatedAt: timestamp,
    },
  };
  await writeFile(temporary, `${JSON.stringify(saved, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, path);
  return saved;
}

async function collectCustomProfiles(
  directory: string | null,
  seen: Set<string>,
  profiles: WorkflowProfileSummary[],
): Promise<void> {
  if (!directory) return;
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const match = /^(custom-[a-z0-9][a-z0-9-]{0,39})\.json$/.exec(entry.name);
    if (!match || !entry.isFile()) continue;
    const id = match[1] as WorkflowProfile;
    if (seen.has(id)) continue;
    const document = await readProfileDocument(directory, id);
    if (!document) continue;
    seen.add(id);
    profiles.push({
      id,
      name: document.metadata?.name?.trim() || id,
      builtin: false,
    });
  }
}

export async function listWorkflowProfiles(workspaceRoot: string): Promise<WorkflowProfileSummary[]> {
  const profiles: WorkflowProfileSummary[] = [
    { id: "standard", name: "标准", builtin: true },
    { id: "minimal", name: "极简", builtin: true },
    { id: "complex", name: "复杂", builtin: true },
  ];
  const seen = new Set<string>(profiles.map((item) => item.id));
  await collectCustomProfiles(await resolveGlobalWorkflowDirectory(false), seen, profiles);
  await collectCustomProfiles(await resolveLegacyWorkflowDirectory(workspaceRoot), seen, profiles);
  return profiles;
}

export async function createWorkflowProfile(
  workspaceRoot: string,
  name: string,
  cloneFrom: WorkflowProfile = "standard",
): Promise<{ readonly profile: WorkflowProfile; readonly document: WorkflowDocument }> {
  const normalizedName = normalizeWorkflowProfileName(name);
  const slug = normalizedName.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
  const profile = `custom-${slug || "agent"}-${randomUUID().slice(0, 8)}` as WorkflowProfile;
  const source = await readWorkflowDocument(workspaceRoot, cloneFrom);
  const document = await saveWorkflowDocument({
    ...source,
    metadata: { ...source.metadata, name: normalizedName },
  }, workspaceRoot, profile);
  return { profile, document };
}

export async function renameWorkflowProfile(
  workspaceRoot: string,
  profile: WorkflowProfile,
  name: string,
): Promise<WorkflowDocument> {
  assertCustomWorkflowProfile(profile);
  const document = await readWorkflowDocument(workspaceRoot, profile);
  return saveWorkflowDocument({
    ...document,
    metadata: { ...document.metadata, name: normalizeWorkflowProfileName(name) },
  }, workspaceRoot, profile);
}

export async function deleteWorkflowProfile(
  workspaceRoot: string,
  profile: WorkflowProfile,
): Promise<boolean> {
  assertCustomWorkflowProfile(profile);
  let deleted = false;
  const globalDirectory = await resolveGlobalWorkflowDirectory(false);
  if (globalDirectory) {
    const document = await readProfileDocument(globalDirectory, profile);
    if (document) {
      await unlink(join(globalDirectory, profileFileName(profile)));
      deleted = true;
    }
  }
  const legacyDirectory = await resolveLegacyWorkflowDirectory(workspaceRoot);
  if (legacyDirectory) {
    const legacy = await readProfileDocument(legacyDirectory, profile);
    if (legacy) {
      await unlink(join(legacyDirectory, profileFileName(profile))).catch((error: unknown) => {
        if (!deleted) throw error;
      });
      deleted = true;
    }
  }
  return deleted;
}

function assertCustomWorkflowProfile(profile: WorkflowProfile): void {
  if (!profile.startsWith("custom-")) {
    throw new TypeError("Built-in workflow profiles cannot be changed or deleted.");
  }
}

function normalizeWorkflowProfileName(name: string): string {
  const normalized = name.trim();
  if (!normalized || normalized.length > 80) {
    throw new TypeError("Workflow profile names must contain 1 to 80 characters.");
  }
  return normalized;
}

async function readProfileDocument(
  directory: string,
  profile: WorkflowProfile,
): Promise<WorkflowDocument | undefined> {
  const path = join(directory, profileFileName(profile));
  const info = await lstat(path).catch((error: unknown) => {
    if (isMissingFile(error)) return undefined;
    throw error;
  });
  if (!info) return undefined;
  if (info.isSymbolicLink()) throw new TypeError("Workflow documents cannot be symbolic links.");
  if (!info.isFile()) throw new TypeError("Workflow document path is not a file.");
  const actual = await realpath(path);
  if (!within(directory, actual)) throw new TypeError("Workflow document escapes its directory.");
  return parseWorkflowDocument(JSON.parse(await readFile(actual, "utf8")));
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}
