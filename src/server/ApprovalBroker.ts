import { randomUUID } from "node:crypto";
import type { ToolApprovalRequest } from "@vibeharness/sdk";

export interface ApprovalRequestEvent {
  readonly approvalId: string;
  readonly runId: string;
  readonly sessionId: string;
  readonly tool: string;
  readonly arguments: unknown;
}

interface PendingApproval {
  readonly resolve: (approved: boolean) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => void;
}

/** Host-side approval bridge shared by HTTP, TUI, and GUI adapters. */
export class ApprovalBroker {
  readonly #pending = new Map<string, PendingApproval>();
  readonly #listeners = new Set<(event: ApprovalRequestEvent) => void>();
  readonly #sessionAliases = new Map<string, string>();
  readonly #timeoutMs: number;

  constructor(timeoutMs = 90_000) {
    this.#timeoutMs = timeoutMs;
  }

  request(input: ToolApprovalRequest): Promise<boolean> {
    if (input.context.signal?.aborted) return Promise.resolve(false);
    const approvalId = randomUUID();
    return new Promise((resolveApproval) => {
      const onAbort = (): void => {
        this.resolve(approvalId, false);
      };
      const timer = setTimeout(() => this.resolve(approvalId, false), this.#timeoutMs);
      const pending: PendingApproval = {
        resolve: resolveApproval,
        timer,
        ...(input.context.signal === undefined ? {} : { signal: input.context.signal, onAbort }),
      };
      this.#pending.set(approvalId, pending);
      input.context.signal?.addEventListener("abort", onAbort, { once: true });
      const event: ApprovalRequestEvent = {
        approvalId,
        runId: input.context.runId,
        sessionId: this.#sessionAliases.get(input.context.sessionId) ?? input.context.sessionId,
        tool: input.tool,
        arguments: input.arguments,
      };
      for (const listener of this.#listeners) listener(event);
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

  resolve(approvalId: string, approved: boolean): boolean {
    const pending = this.#pending.get(approvalId);
    if (!pending) return false;
    this.#pending.delete(approvalId);
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener("abort", pending.onAbort);
    }
    pending.resolve(approved);
    return true;
  }

  subscribe(listener: (event: ApprovalRequestEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    for (const approvalId of this.#pending.keys()) this.resolve(approvalId, false);
    this.#listeners.clear();
    this.#sessionAliases.clear();
  }
}
