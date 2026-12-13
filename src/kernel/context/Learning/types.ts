export type LearningScope = "user" | "project";
export type LearningKind = "profile" | "guideline" | "skill" | "proposal";
export type LearningStatus = "tentative" | "active" | "retired";

export type TraitDimension =
  | "communication"
  | "rigor"
  | "autonomy"
  | "coding_style"
  | "toolchain"
  | "domain";

export const TRAIT_DIMENSIONS: readonly TraitDimension[] = [
  "communication",
  "rigor",
  "autonomy",
  "coding_style",
  "toolchain",
  "domain",
];

export interface UserTrait {
  dimension: TraitDimension;
  statement: string;
  confidence: number;
  evidence: string[];
  lastConfirmed: string;
  status: LearningStatus;
  userStated?: boolean;
}

export interface ProfileFile {
  readonly version: 1;
  traits: UserTrait[];
  updatedAt: string;
}

export interface GuidelineTrigger {
  readonly command?: string;
  readonly error?: string;
  readonly keyword?: string;
  readonly regex?: string;
  readonly filePattern?: string;
}

export interface Guideline {
  id: string;
  text: string;
  trigger: GuidelineTrigger;
  status: LearningStatus;
  confidence: number;
  created: string;
}

export interface GuidelinesFile {
  readonly version: 1;
  items: Guideline[];
  updatedAt: string;
}

export interface LedgerEntry {
  helped: number;
  hurt: number;
  applied: number;
  status: LearningStatus;
  revision: number;
  lastOutcomeAt: string;
}

export interface LedgerFile {
  readonly version: 1;
  updatedAt: string;
  perAdaptation: Record<string, LedgerEntry>;
  dailyCalls: { date: string; count: number };
}

export interface CommandFingerprint {
  readonly command: string;
  readonly exitCode: number;
}

export interface RecoveryPair {
  readonly failed: string;
  readonly recovered: string;
}

export interface TurnOutcomeRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly timestamp: string;
  readonly scope: LearningScope;
  readonly status: "completed" | "error" | "aborted";
  readonly toolCalls: number;
  readonly toolErrors: number;
  readonly commandFingerprints: readonly CommandFingerprint[];
  readonly recoveryPairs: readonly RecoveryPair[];
  readonly errorSignatures: readonly string[];
  readonly recalledIds: readonly string[];
  readonly skillReads: readonly string[];
  readonly userCorrected: boolean;
  readonly implicitScore: number;
  readonly holdout: boolean;
}

export interface JournalEntry {
  readonly id: string;
  readonly ts: string;
  readonly action: "apply" | "rollback" | "retire" | "reject";
  readonly scope: LearningScope;
  readonly kind: LearningKind;
  readonly name?: string;
  readonly revision: number;
  readonly prevRevision?: number;
  readonly snapshotId?: string;
  readonly actor: "model" | "learner" | "evaluator";
  readonly reason?: string;
}

export interface LearningStateFile {
  readonly version: 1;
  lastIdleAt: number;
  watermarks: Record<string, number>;
}

export type LearningOp =
  | {
    readonly op: "profile";
    readonly scope: LearningScope;
    readonly dimension: TraitDimension;
    readonly statement: string;
    readonly userStated?: boolean;
    readonly reason?: string;
  }
  | {
    readonly op: "guideline";
    readonly scope: LearningScope;
    readonly id?: string;
    readonly text: string;
    readonly trigger: GuidelineTrigger;
    readonly reason?: string;
  }
  | {
    readonly op: "skill";
    readonly scope: LearningScope;
    readonly name: string;
    readonly description: string;
    readonly content: string;
    readonly replaces?: string;
    readonly reason?: string;
  }
  | {
    readonly op: "proposal";
    readonly scope: LearningScope;
    readonly name: string;
    readonly content: string;
    readonly reason?: string;
  };

export const MAX_OPS_PER_BATCH = 6;
export const DEFAULT_MAX_LEARNED_SKILLS = 20;
export const DEFAULT_DAILY_CALL_BUDGET = 40;
export const MAX_OUTCOME_RECORDS = 500;
export const MAX_SKILL_CONTENT_CHARS = 6_000;
export const MAX_GUIDELINE_CHARS = 300;
export const MAX_TRAIT_CHARS = 200;
export const PROMOTE_HELPED = 3;
export const RETIRE_HURT = 2;

export function adaptationId(
  scope: LearningScope,
  kind: LearningKind,
  name?: string,
): string {
  return name ? `${scope}:${kind}:${name}` : `${scope}:${kind}`;
}

export function isRetiredStatus(status: string | null | undefined): boolean {
  return status === "retired";
}
