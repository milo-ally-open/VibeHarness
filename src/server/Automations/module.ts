import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const { createScheduler } = require("./automationScheduler.cjs") as {
  createScheduler(options: Record<string, unknown>): AutomationScheduler;
};

export interface AutomationScheduler {
  start(): void;
  stop(): void;
  list(): AutomationRecord[];
  save(input: Record<string, unknown>): AutomationRecord;
  remove(id: string): boolean;
  setEnabled(id: string, enabled: boolean): AutomationRecord;
  runNow(id: string): Promise<boolean>;
  handleTurnComplete(sessionId: string, status: string): void;
  handleApprovalStatus(sessionId: string, approvalId: string, pending: boolean): void;
}

export interface AutomationHistoryEntry {
  at: string;
  status: string;
  sessionId?: string;
  error?: string;
  scheduledAt?: string;
  trigger?: "manual" | "schedule";
}

export interface AutomationRecord {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  kind: string;
  enabled: boolean;
  nextRunAt: string | null;
  history: AutomationHistoryEntry[];
  autonomy: string;
  permissionMode: "read-only" | "ask" | "auto" | "full";
  model?: string;
  reasoningEffort?: string;
  fireCount: number;
  decisions: Array<{
    at: string;
    triggerId: string;
    scheduledAt: string;
    trigger: "manual" | "schedule";
    outcome: string;
    sessionId?: string;
    result?: "ok" | "error";
    error?: string;
  }>;
}
