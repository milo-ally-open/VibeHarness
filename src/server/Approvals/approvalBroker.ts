import { randomUUID } from "node:crypto";
import type { ToolApprovalRequest } from "@vibeharness/sdk";
import { assessCommandRisk, commandPrefix } from "@vibeharness/agent";
import type { ApprovalRuleKind, CommandRisk } from "@vibeharness/agent";

export interface ApprovalRememberRule {
  readonly kind: Extract<ApprovalRuleKind, "command-exact" | "command-prefix">;
  readonly value: string;
}

export interface ApprovalRequestEvent {
  readonly approvalId: string;
  readonly runId: string;
  readonly sourceSessionId: string;
  readonly sessionId: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly preview?: string;
  readonly risk?: CommandRisk;
  readonly remember?: ApprovalRememberRule;
}

export interface ApprovalSettledEvent {
  readonly approval: ApprovalRequestEvent;
  readonly approved: boolean;
  readonly reason: "user" | "timeout" | "cancelled" | "error";
}

interface PendingApproval {
  readonly resolve: (approved: boolean) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => void;
  phase: "waiting" | "settling";
  aborted: boolean;
}

/** Host-side approval bridge shared by HTTP, TUI, and GUI adapters. */
export class ApprovalBroker {
  readonly #pending = new Map<string, PendingApproval>();
  readonly #listeners = new Set<(event: ApprovalRequestEvent) => void>();
  readonly #settledListeners = new Set<(event: ApprovalSettledEvent) => void>();
  readonly #sessionAliases = new Map<string, string>();
  readonly #timeoutMs: number;

  constructor(timeoutMs = 90_000) {
    this.#timeoutMs = timeoutMs;
  }

  request(input: ToolApprovalRequest, preview?: string): Promise<boolean> {
    if (input.context.signal?.aborted) return Promise.resolve(false);
    const approvalId = randomUUID();
    return new Promise((resolveApproval) => {
      const onAbort = (): void => {
        if (pending.phase === "settling") pending.aborted = true;
        else void this.resolve(approvalId, false, undefined, "cancelled");
      };
      const timer = setTimeout(
        () => this.resolve(approvalId, false, undefined, "timeout"),
        this.#timeoutMs,
      );
      const argument = asRecord(input.arguments);
      const command = input.tool === "exec" && typeof argument.command === "string"
        ? argument.command
        : undefined;
      const risk = command === undefined ? undefined : assessCommandRisk(command);
      const prefix = command === undefined || risk ? undefined : commandPrefix(command);
      const event: ApprovalRequestEvent = {
        approvalId,
        runId: input.context.runId,
        sourceSessionId: input.context.sessionId,
        sessionId: this.rootSessionId(input.context.sessionId),
        tool: input.tool,
        arguments: input.arguments,
        ...(preview === undefined ? {} : { preview }),
        ...(risk === undefined ? {} : { risk }),
        ...(command === undefined || risk ? {} : {
          remember: {
            kind: prefix === undefined ? "command-exact" : "command-prefix",
            value: prefix ?? command.trim(),
          },
        }),
      };
      const pending: PendingApproval = {
        resolve: resolveApproval,
        timer,
        ...(input.context.signal === undefined ? {} : { signal: input.context.signal, onAbort }),
        phase: "waiting",
        aborted: false,
      };
      this.#pending.set(approvalId, pending);
      this.#events.set(approvalId, event);
      input.context.signal?.addEventListener("abort", onAbort, { once: true });
      for (const listener of this.#listeners) {
        try {
          listener(event);
        } catch {
          // A disconnected UI subscriber must not turn a pending approval into a denial.
        }
      }
    });
  }

  linkSession(childSessionId: string, parentSessionId: string): () => void {
    this.#sessionAliases.set(childSessionId, parentSessionId);
    return () => {
      if (this.#sessionAliases.get(childSessionId) === parentSessionId) {
        this.#sessionAliases.delete(childSessionId);
      }
    };
  }

  private rootSessionId(sessionId: string): string {
    const visited = new Set<string>();
    let current = sessionId;
    while (!visited.has(current)) {
      visited.add(current);
      const parent = this.#sessionAliases.get(current);
      if (!parent || visited.has(parent)) break;
      current = parent;
    }
    return current;
  }

  async resolve(
    approvalId: string,
    approved: boolean,
    beforeResolve?: () => Promise<() => Promise<void>>,
    reason: ApprovalSettledEvent["reason"] = "user",
  ): Promise<boolean> {
    const pending = this.#pending.get(approvalId);
    if (!pending || pending.phase !== "waiting") return false;
    pending.phase = "settling";
    clearTimeout(pending.timer);
    let rollback: (() => Promise<void>) | undefined;
    try {
      if (approved && beforeResolve) rollback = await beforeResolve();
      if (pending.aborted || pending.signal?.aborted) {
        await rollback?.();
        this.notifySettled(approvalId, false, "cancelled");
        pending.resolve(false);
        this.finish(approvalId, pending);
        return true;
      }
      this.notifySettled(approvalId, approved, reason);
      pending.resolve(approved);
      this.finish(approvalId, pending);
      return true;
    } catch (error) {
      await rollback?.().catch(() => undefined);
      this.notifySettled(approvalId, false, "error");
      pending.resolve(false);
      this.finish(approvalId, pending);
      throw error;
    }
  }

  pending(approvalId: string): ApprovalRequestEvent | undefined {
    return this.#pending.has(approvalId) ? this.#events.get(approvalId) : undefined;
  }

  listPending(): readonly ApprovalRequestEvent[] {
    return [...this.#events.values()];
  }

  subscribe(listener: (event: ApprovalRequestEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  subscribeSettled(listener: (event: ApprovalSettledEvent) => void): () => void {
    this.#settledListeners.add(listener);
    return () => this.#settledListeners.delete(listener);
  }

  close(): void {
    for (const [approvalId, pending] of this.#pending) {
      if (pending.phase === "settling") {
        // A user decision may be awaiting an async side effect (for example,
        // persisting a remembered rule). Closing the host must still prevent
        // that approval from being committed when the side effect completes.
        pending.aborted = true;
        continue;
      }
      void this.resolve(approvalId, false, undefined, "cancelled");
    }
    this.#listeners.clear();
    this.#settledListeners.clear();
    this.#sessionAliases.clear();
  }

  readonly #events = new Map<string, ApprovalRequestEvent>();

  private notifySettled(
    approvalId: string,
    approved: boolean,
    reason: ApprovalSettledEvent["reason"],
  ): void {
    const approval = this.#events.get(approvalId);
    if (!approval) return;
    const event = { approval, approved, reason } satisfies ApprovalSettledEvent;
    for (const listener of this.#settledListeners) {
      try {
        listener(event);
      } catch {
        // Persistence and host observers must not change the approval decision.
      }
    }
  }

  private finish(approvalId: string, pending: PendingApproval): void {
    this.#pending.delete(approvalId);
    this.#events.delete(approvalId);
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener("abort", pending.onAbort);
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
}
