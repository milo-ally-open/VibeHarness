import type {
  AskUserInteraction,
  AskUserQuestion,
  AskUserRequest,
} from "@vibeharness/agent";

export interface AskUserEvent {
  readonly callId: string;
  readonly runId: string;
  readonly sessionId: string;
  readonly questions: readonly AskUserQuestion[];
}

export interface AskUserSettledEvent {
  readonly callId: string;
  readonly sessionId: string;
}

interface PendingAsk {
  readonly event: AskUserEvent;
  readonly resolve: (answers: readonly string[]) => void;
  readonly timer?: ReturnType<typeof setTimeout>;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => void;
}

export class AskUserBroker implements AskUserInteraction {
  readonly #pending = new Map<string, PendingAsk>();
  readonly #listeners = new Set<(event: AskUserEvent) => void>();
  readonly #settledListeners = new Set<(event: AskUserSettledEvent) => void>();
  readonly #sessionAliases = new Map<string, string>();
  readonly #timeoutMs: number | undefined;

  constructor(timeoutMs?: number) {
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new RangeError("Ask-user timeout must be a positive finite number of milliseconds.");
    }
    this.#timeoutMs = timeoutMs;
  }

  request(input: AskUserRequest): Promise<readonly string[]> {
    if (input.signal?.aborted) return Promise.resolve(unanswered(input.questions));
    if (this.#pending.has(input.callId)) {
      return Promise.reject(new Error(`Ask call '${input.callId}' is already pending.`));
    }

    return new Promise((resolve) => {
      const event: AskUserEvent = {
        callId: input.callId,
        runId: input.runId,
        sessionId: this.#sessionAliases.get(input.sessionId) ?? input.sessionId,
        questions: input.questions,
      };
      const onAbort = (): void => {
        this.#settle(input.callId, unanswered(input.questions));
      };
      const pending: PendingAsk = {
        event,
        resolve,
        ...(this.#timeoutMs === undefined ? {} : {
          timer: setTimeout(
            () => this.#settle(input.callId, unanswered(input.questions)),
            this.#timeoutMs,
          ),
        }),
        ...(input.signal === undefined ? {} : { signal: input.signal, onAbort }),
      };
      if (input.signal) {
        input.signal.addEventListener("abort", onAbort, { once: true });
      }
      this.#pending.set(input.callId, pending);
      for (const listener of this.#listeners) {
        try {
          listener(event);
        } catch {
          // A disconnected UI listener cannot strand the Agent turn.
        }
      }
    });
  }

  respond(callId: string, answers: readonly string[]): boolean {
    return this.#settle(callId, answers);
  }

  pendingForSession(sessionId: string): readonly AskUserEvent[] {
    return [...this.#pending.values()]
      .map((pending) => pending.event)
      .filter((event) => event.sessionId === sessionId);
  }

  cancelSession(sessionId: string): number {
    let cancelled = 0;
    for (const [callId, pending] of this.#pending) {
      if (pending.event.sessionId !== sessionId) continue;
      if (this.#settle(callId, unanswered(pending.event.questions))) cancelled += 1;
    }
    return cancelled;
  }

  linkSession(childSessionId: string, parentSessionId: string): () => void {
    this.#sessionAliases.set(childSessionId, parentSessionId);
    return () => {
      if (this.#sessionAliases.get(childSessionId) === parentSessionId) {
        this.#sessionAliases.delete(childSessionId);
      }
    };
  }

  subscribe(listener: (event: AskUserEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  subscribeSettled(listener: (event: AskUserSettledEvent) => void): () => void {
    this.#settledListeners.add(listener);
    return () => this.#settledListeners.delete(listener);
  }

  close(): void {
    for (const [callId, pending] of this.#pending) {
      this.#settle(callId, unanswered(pending.event.questions));
    }
    this.#listeners.clear();
    this.#settledListeners.clear();
    this.#sessionAliases.clear();
  }

  #settle(callId: string, answers: readonly string[]): boolean {
    const pending = this.#pending.get(callId);
    if (!pending) return false;
    this.#pending.delete(callId);
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener("abort", pending.onAbort);
    }
    pending.resolve(answers);
    const event = {
      callId,
      sessionId: pending.event.sessionId,
    };
    for (const listener of this.#settledListeners) {
      try {
        listener(event);
      } catch {
        // A UI notification failure cannot affect the suspended Agent loop.
      }
    }
    return true;
  }
}

function unanswered(questions: readonly AskUserQuestion[]): string[] {
  return questions.map(() => "（未回答）");
}
