import path from "node:path";
import type { CommandFingerprint, TurnOutcomeRecord } from "./types.js";

const CHINESE_CORRECTION =
  /(?:不对|不是(?:这样|我要的|这个意思)|我是说|我指的是|错了|搞错|别这样|重来|改回去|你理解错)/;
const ENGLISH_CORRECTION =
  /\b(?:no,|nope|that'?s (?:not|wrong)|i meant|not what i (?:asked|meant)|undo that|revert that|wrong file|you misunderstood)\b/i;
const EXPLICIT_SAVE =
  /(?:记住|记一下|记下来|以后都(?:这样|用这个)|下次(?:也|就)|保存(?:这个|下来)|save this|remember this|keep this in mind)/i;
const HEAVY_TURN_TOOL_CALLS = 8;
const REPEATED_FAILURE = 2;

export type LearningSignal =
  | { readonly type: "correction"; readonly detail: string }
  | { readonly type: "explicit_save"; readonly detail: string }
  | { readonly type: "command_failure"; readonly detail: string }
  | { readonly type: "recovery"; readonly detail: string }
  | { readonly type: "heavy_turn"; readonly detail: string }
  | { readonly type: "skill_recall"; readonly detail: string };

export interface TurnTrace {
  toolCalls: number;
  toolErrors: number;
  commandFingerprints: CommandFingerprint[];
  errorSignatures: string[];
  skillReads: string[];
  userTexts: string[];
}

export function createTurnTrace(): TurnTrace {
  return {
    toolCalls: 0,
    toolErrors: 0,
    commandFingerprints: [],
    errorSignatures: [],
    skillReads: [],
    userTexts: [],
  };
}

export function skillNameFromPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/");
  const marker = "/.vibeharness/learning/skills/";
  const index = normalized.indexOf(marker);
  if (index < 0) return null;
  return normalized.slice(index + marker.length).split("/")[0] || null;
}

export function extractErrorSignature(text: string): string | null {
  const source = text.slice(0, 4_000);
  const patterns: RegExp[] = [
    /(?:^|\n)\s*((?:error|Error|ERROR)[^\n]{0,120})/,
    /\b(Cannot find module|Module not found|command not found|No such file)[^\n]{0,80}/,
    /\b(TS\d{4})\b/,
    /\b(E[A-Z]{3,})\b:\s/,
    /(?:^|\n)\s*(FAILED|FAIL)\s+[^\n]{0,80}/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(source);
    const signature = match?.[1];
    if (signature !== undefined) return signature.trim().slice(0, 120);
  }
  return null;
}

export function recordToolCall(
  trace: TurnTrace,
  input: { readonly name: string; readonly args: unknown; readonly ok: boolean; readonly output?: string },
): void {
  trace.toolCalls += 1;
  if (!input.ok) trace.toolErrors += 1;
  const args = (input.args ?? {}) as Record<string, unknown>;

  if (input.name === "exec" && typeof args.command === "string") {
    trace.commandFingerprints.push({
      command: args.command.trim(),
      exitCode: input.ok ? 0 : 1,
    });
    if (input.ok) return;
  }

  if (!input.ok && typeof input.output === "string") {
    const signature = extractErrorSignature(input.output);
    if (signature && !trace.errorSignatures.includes(signature)) {
      trace.errorSignatures.push(signature);
    }
  }

  if (input.name === "read" && typeof args.path === "string") {
    const skill = skillNameFromPath(args.path);
    if (skill && !trace.skillReads.includes(skill)) trace.skillReads.push(skill);
  }
}

export function deriveRecoveryPairs(fingerprints: readonly CommandFingerprint[]) {
  const pairs: Array<{ failed: string; recovered: string }> = [];
  const pending: string[] = [];
  for (const fingerprint of fingerprints) {
    if (fingerprint.exitCode !== 0) {
      pending.push(fingerprint.command);
      continue;
    }
    if (pending.length === 0) continue;
    const tool = fingerprint.command.split(/\s+/)[0] ?? "";
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const failed = pending[index];
      if (failed === undefined) continue;
      if ((failed.split(/\s+/)[0] ?? "") === tool) {
        pairs.push({ failed, recovered: fingerprint.command });
        pending.splice(index, 1);
        break;
      }
    }
  }
  return pairs.slice(-5);
}

export function repeatedFailures(fingerprints: readonly CommandFingerprint[]) {
  const counts = new Map<string, number>();
  for (const fingerprint of fingerprints) {
    if (fingerprint.exitCode === 0) continue;
    counts.set(fingerprint.command, (counts.get(fingerprint.command) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= REPEATED_FAILURE)
    .map(([command, count]) => ({ command, count }));
}

export function detectSignals(trace: TurnTrace): LearningSignal[] {
  const signals: LearningSignal[] = [];
  const firstUser = trace.userTexts.find((text) => text.trim().length > 0) ?? "";
  if (CHINESE_CORRECTION.test(firstUser) || ENGLISH_CORRECTION.test(firstUser)) {
    signals.push({ type: "correction", detail: firstUser.slice(0, 200) });
  }
  if (EXPLICIT_SAVE.test(firstUser)) {
    signals.push({ type: "explicit_save", detail: firstUser.slice(0, 200) });
  }
  for (const failure of repeatedFailures(trace.commandFingerprints)) {
    signals.push({
      type: "command_failure",
      detail: `${failure.command} (failed ${failure.count}x)`,
    });
  }
  const pairs = deriveRecoveryPairs(trace.commandFingerprints);
  if (pairs.length) {
    signals.push({
      type: "recovery",
      detail: pairs.map((pair) => `${pair.failed} -> ${pair.recovered}`).join("; ").slice(0, 300),
    });
  }
  if (trace.toolCalls >= HEAVY_TURN_TOOL_CALLS) {
    signals.push({ type: "heavy_turn", detail: `${trace.toolCalls} tool calls` });
  }
  if (trace.skillReads.length) {
    signals.push({ type: "skill_recall", detail: trace.skillReads.join(", ") });
  }
  return signals;
}

export function isUserCorrection(text: string): boolean {
  return CHINESE_CORRECTION.test(text) || ENGLISH_CORRECTION.test(text);
}

export function computeImplicitScore(input: {
  readonly status: "completed" | "error" | "aborted";
  readonly toolErrors: number;
  readonly userCorrected: boolean;
}): number {
  if (input.userCorrected) return -1;
  if (input.status === "aborted") return -1;
  if (input.status === "error") return -0.5;
  return input.toolErrors === 0 ? 1 : 0.5;
}

export function hashSessionTurn(sessionId: string, turnIndex: number): number {
  const source = `${sessionId}:${turnIndex}`;
  let hash = 0;
  for (let index = 0; index < source.length; index += 1) {
    hash = (hash << 5) - hash + source.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash);
}

export function isControlGroupHoldout(sessionId: string, turnIndex: number): boolean {
  return hashSessionTurn(sessionId, turnIndex) % 100 < 15;
}

export function buildOutcomeRecord(input: {
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly status: "completed" | "error" | "aborted";
  readonly trace: TurnTrace;
  readonly recalledIds: readonly string[];
  readonly userCorrected: boolean;
  readonly holdout: boolean;
}): TurnOutcomeRecord {
  return {
    id: `${input.sessionId}-${input.turnIndex}-${Date.now()}`,
    sessionId: input.sessionId,
    turnIndex: input.turnIndex,
    timestamp: new Date().toISOString(),
    scope: "project",
    status: input.status,
    toolCalls: input.trace.toolCalls,
    toolErrors: input.trace.toolErrors,
    commandFingerprints: input.trace.commandFingerprints.slice(-40),
    recoveryPairs: deriveRecoveryPairs(input.trace.commandFingerprints),
    errorSignatures: input.trace.errorSignatures.slice(-8),
    recalledIds: [...input.recalledIds],
    skillReads: [...input.trace.skillReads],
    userCorrected: input.userCorrected,
    implicitScore: computeImplicitScore({
      status: input.status,
      toolErrors: input.trace.toolErrors,
      userCorrected: input.userCorrected,
    }),
    holdout: input.holdout,
  };
}

export function looksLikeLearnedSkillPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return normalized.includes("/.vibeharness/learning/skills/");
}

export function shortPath(root: string, target: string): string {
  const relative = path.relative(root, target);
  return relative && !relative.startsWith("..") ? relative : target;
}
