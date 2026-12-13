export type VibeHarnessErrorCode =
  | "INVALID_PLUGIN"
  | "MISSING_SERVICE"
  | "DUPLICATE_SERVICE"
  | "DEPENDENCY_CYCLE"
  | "INVALID_LIFECYCLE"
  | "PLUGIN_ACTIVATION"
  | "PLUGIN_DISPOSAL"
  | "RELOAD_FAILED"
  | "QUIESCE_TIMEOUT"
  | "SESSION_BUSY"
  | "BUDGET_EXCEEDED";

export class VibeHarnessError extends Error {
  readonly code: VibeHarnessErrorCode;
  readonly plugin?: string;
  override readonly cause?: unknown;

  constructor(code: VibeHarnessErrorCode, message: string, options: { plugin?: string; cause?: unknown } = {}) {
    super(message);
    this.name = "VibeHarnessError";
    this.code = code;
    if (options.plugin !== undefined) this.plugin = options.plugin;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export class MissingServiceError extends VibeHarnessError {
  readonly serviceId: string;
  constructor(serviceId: string, plugin?: string) {
    super("MISSING_SERVICE", `Required service '${serviceId}' is not available${plugin ? ` for plugin '${plugin}'` : ""}.`, { ...(plugin ? { plugin } : {}) });
    this.name = "MissingServiceError";
    this.serviceId = serviceId;
  }
}

export class DuplicateServiceError extends VibeHarnessError {
  readonly serviceId: string;
  constructor(serviceId: string) {
    super("DUPLICATE_SERVICE", `Service '${serviceId}' already has an unrelated provider.`);
    this.name = "DuplicateServiceError";
    this.serviceId = serviceId;
  }
}

/** A session runs one turn at a time; the kernel rejects overlapping runs instead of interleaving history. */
export class SessionBusyError extends VibeHarnessError {
  readonly sessionId: string;
  readonly activeRunId: string;
  constructor(sessionId: string, activeRunId: string) {
    super("SESSION_BUSY", `Session '${sessionId}' is already running (run '${activeRunId}').`);
    this.name = "SessionBusyError";
    this.sessionId = sessionId;
    this.activeRunId = activeRunId;
  }
}

/** The kernel stops a run at a model-call boundary once its budget is spent. */
export class BudgetExceededError extends VibeHarnessError {
  readonly reason: "tokens" | "deadline" | "tool_calls";
  readonly used: number;
  readonly limit: number;
  constructor(reason: BudgetExceededError["reason"], used: number, limit: number) {
    super("BUDGET_EXCEEDED", `Run budget exhausted (${reason}: ${used} >= ${limit}).`);
    this.name = "BudgetExceededError";
    this.reason = reason;
    this.used = used;
    this.limit = limit;
  }
}
