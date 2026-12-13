import { WORKFLOW_ROLES } from "../../architecture/Workflow/workflowDocument.js";

export type WorkflowRole = typeof WORKFLOW_ROLES[number];
export type ChildFinding = {
  readonly severity: "critical" | "major" | "minor";
  readonly message: string;
  readonly location?: string;
};
export type ChildResultStatus = "completed" | "failed" | "blocked";
export type ChildVerdict = "PASS" | "FAIL";

export interface ChildResult {
  readonly status: ChildResultStatus;
  readonly summary: string;
  readonly findings: readonly ChildFinding[];
  readonly checked: readonly string[];
  readonly verdict?: ChildVerdict;
  readonly filesChanged: readonly string[];
  readonly commands: readonly { readonly argv: string; readonly exitCode: number }[];
  readonly blockMissing: boolean;
  readonly valid: boolean;
  readonly invalidReason?: string;
}

export interface ChildObservations {
  readonly filesChanged: readonly string[];
  readonly commands: readonly { readonly argv: string; readonly exitCode: number }[];
}

export const CHILD_RESULT_ROLES: ReadonlySet<WorkflowRole> = new Set([
  "implementer",
  "reviewer",
  "verifier",
  "scoper",
  "depth-prober",
  "fresh-verifier",
  "juror",
  "sweeper",
  "goal-checker",
]);

const evidenceRoles: ReadonlySet<WorkflowRole> = new Set([
  "reviewer",
  "scoper",
  "depth-prober",
  "sweeper",
  "goal-checker",
  "juror",
]);

export const CHILD_RESULT_CONTRACT = [
  "End your final message with a fenced JSON block exactly like:",
  '```json\n{"status":"completed","summary":"one short paragraph","checked":["src/file.ts:12"],"findings":[]}\n```',
  "status must be completed, failed, or blocked. checked evidence is required for reviewer, scoper, depth-prober, sweeper, goal-checker, and juror.",
  'findings entries use {"severity":"critical|major|minor","message":"...","location":"path:line"}. juror must include verdict PASS or FAIL; missing verdict fails closed.',
  "The host replaces filesChanged and commands with observed execution evidence.",
].join("\n");

interface RawFinding {
  readonly severity?: unknown;
  readonly message?: unknown;
  readonly location?: unknown;
}

function extractJsonBlock(text: string): string | null {
  const matches = [...text.matchAll(/```json\s*([\s\S]*?)```/gi)];
  return matches.at(-1)?.[1]?.trim() ?? null;
}

function normalizeStatus(value: unknown): ChildResultStatus {
  const status = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (["completed", "done", "success", "succeeded", "passed", "ok"].includes(status)) {
    return "completed";
  }
  if (["blocked", "block", "stuck", "interrupted"].includes(status)) return "blocked";
  return "failed";
}

function normalizeSeverity(value: unknown): ChildFinding["severity"] {
  const severity = typeof value === "string" ? value.trim().toLowerCase() : "";
  return severity === "critical" || severity === "major" ? severity : "minor";
}

function normalizeFindings(value: unknown): ChildFinding[] {
  if (!Array.isArray(value)) return [];
  const findings: ChildFinding[] = [];
  for (const raw of value.slice(0, 20)) {
    const item = (raw ?? {}) as RawFinding;
    const message = typeof item.message === "string" ? item.message.trim() : "";
    if (!message) continue;
    const location = typeof item.location === "string" ? item.location.trim() : "";
    findings.push({
      severity: normalizeSeverity(item.severity),
      message: message.slice(0, 400),
      ...(location ? { location: location.slice(0, 200) } : {}),
    });
  }
  return findings;
}

function normalizeStrings(value: unknown, limit: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: string[] = [];
  for (const raw of value.slice(0, limit)) {
    const text = typeof raw === "string" ? raw.trim().slice(0, maxLength) : "";
    if (!text || seen.has(text)) continue;
    seen.add(text);
    output.push(text);
  }
  return output;
}

function normalizeVerdict(value: unknown): ChildVerdict | undefined {
  const verdict = typeof value === "string" ? value.trim().toUpperCase() : "";
  return verdict === "PASS" || verdict === "FAIL" ? verdict : undefined;
}

export function normalizeChildResult(report: string): ChildResult {
  const text = report.trim();
  const fallback: ChildResult = {
    status: "completed",
    summary: text.slice(0, 600),
    findings: [],
    checked: [],
    filesChanged: [],
    commands: [],
    blockMissing: true,
    valid: true,
  };
  const block = extractJsonBlock(report);
  if (!block) return fallback;

  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(block);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return fallback;
    parsed = value as Record<string, unknown>;
  } catch {
    return fallback;
  }

  const summary = typeof parsed.summary === "string" && parsed.summary.trim()
    ? parsed.summary.trim().slice(0, 600)
    : fallback.summary;
  const verdict = normalizeVerdict(parsed.verdict);
  const status = normalizeStatus(parsed.status);
  return {
    status: verdict === "FAIL" && status === "completed" ? "failed" : status,
    summary,
    findings: normalizeFindings(parsed.findings),
    checked: normalizeStrings(parsed.checked, 20, 200),
    ...(verdict ? { verdict } : {}),
    filesChanged: [],
    commands: [],
    blockMissing: false,
    valid: true,
  };
}

export function mergeHostObservations(
  result: ChildResult,
  observations: ChildObservations,
): ChildResult {
  return {
    ...result,
    filesChanged: [...new Set(observations.filesChanged)],
    commands: observations.commands.map((command) => ({
      argv: command.argv.slice(0, 300),
      exitCode: command.exitCode,
    })),
  };
}

export function validateChildResult(role: WorkflowRole, result: ChildResult): ChildResult {
  const invalid = (invalidReason: string): ChildResult => ({ ...result, valid: false, invalidReason });
  if (result.blockMissing) return invalid("MISSING_RESULT_BLOCK");
  if (result.status !== "completed") {
    if (role === "reviewer" && result.status === "failed" && result.findings.length === 0) {
      return invalid("REVIEW_FAILED_WITHOUT_FINDINGS");
    }
    return result;
  }
  if (!result.summary.trim()) return invalid("EMPTY_SUMMARY");
  if (role === "implementer" && result.filesChanged.length === 0) {
    return invalid("IMPLEMENTER_COMPLETED_WITHOUT_FILE_CHANGES");
  }
  if ((role === "verifier" || role === "fresh-verifier") && result.commands.length === 0) {
    return invalid("VERIFIER_COMPLETED_WITHOUT_COMMANDS");
  }
  if (role === "juror") {
    if (!result.verdict) return invalid("JUROR_MISSING_VERDICT");
    if (result.verdict === "FAIL") return invalid("JUROR_FAILED_CANNOT_COMPLETE");
  }
  if (evidenceRoles.has(role) && result.checked.length === 0) {
    return invalid("COMPLETED_WITHOUT_CHECKED_EVIDENCE");
  }
  return result;
}

export function buildChildResult(input: {
  readonly role: WorkflowRole;
  readonly report: string;
  readonly turnStatus: string;
  readonly errorMessage?: string;
  readonly observations: ChildObservations;
}): ChildResult | null {
  if (!CHILD_RESULT_ROLES.has(input.role)) return null;
  let result: ChildResult;
  if (input.turnStatus === "completed") {
    result = normalizeChildResult(input.report);
  } else if (input.turnStatus === "aborted" || input.turnStatus === "interrupted") {
    result = {
      status: "blocked",
      summary: input.report.trim().slice(0, 600) || "aborted before finishing",
      findings: [],
      checked: [],
      filesChanged: [],
      commands: [],
      blockMissing: false,
      valid: true,
    };
  } else {
    result = {
      status: "failed",
      summary: (input.errorMessage ?? input.report).trim().slice(0, 600) || "failed",
      findings: [],
      checked: [],
      filesChanged: [],
      commands: [],
      blockMissing: false,
      valid: true,
    };
  }
  return validateChildResult(input.role, mergeHostObservations(result, input.observations));
}

export function renderChildResult(result: ChildResult): string {
  const payload = {
    status: result.status,
    valid: result.valid,
    ...(result.invalidReason ? { invalidReason: result.invalidReason } : {}),
    ...(result.verdict ? { verdict: result.verdict } : {}),
    summary: result.summary,
    ...(result.checked.length ? { checked: result.checked } : {}),
    ...(result.filesChanged.length ? { filesChanged: result.filesChanged } : {}),
    ...(result.commands.length ? { commands: result.commands } : {}),
    ...(result.findings.length ? { findings: result.findings } : {}),
  };
  return `Child result (host-verified):\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;
}
