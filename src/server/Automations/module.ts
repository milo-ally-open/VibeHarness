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
}

export interface AutomationRecord {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  kind: string;
  enabled: boolean;
  nextRunAt: string | null;
  history: Array<{ at: string; status: string; error?: string }>;
  autonomy: string;
  fireCount: number;
}
