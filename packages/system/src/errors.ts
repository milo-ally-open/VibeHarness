export type VibeHarnessErrorCode =
  | "INVALID_PLUGIN"
  | "MISSING_SERVICE"
  | "DUPLICATE_SERVICE"
  | "DEPENDENCY_CYCLE"
  | "INVALID_LIFECYCLE"
  | "PLUGIN_ACTIVATION"
  | "PLUGIN_DISPOSAL"
  | "RELOAD_FAILED"
  | "QUIESCE_TIMEOUT";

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
