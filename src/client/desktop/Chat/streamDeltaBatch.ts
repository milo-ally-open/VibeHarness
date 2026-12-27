export interface StreamDeltaBatch<T> {
  push(event: T): void;
  flush(): void;
  discard(): void;
}

export function appendCoalescedStreamEvents<
  T extends {
    readonly type?: string;
    readonly text?: unknown;
    readonly turnIndex?: unknown;
    readonly runAttemptId?: unknown;
  },
>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  if (incoming.length === 0) return [...existing];
  const next = [...existing];
  for (const event of incoming) {
    const last = next[next.length - 1];
    if (last
      && last.type === event.type
      && last.turnIndex === event.turnIndex
      && last.runAttemptId === event.runAttemptId
      && (event.type === "text_delta" || event.type === "reasoning_delta")
      && typeof last.text === "string"
      && typeof event.text === "string") {
      next[next.length - 1] = {
        ...last,
        text: `${last.text}${event.text}`,
      };
    } else {
      next.push(event);
    }
  }
  return next;
}

export function createStreamDeltaBatch<T>(
  onFlush: (events: readonly T[]) => void,
  delayMs = 16,
  schedule: (callback: () => void, delay: number) => unknown = setTimeout,
  cancel: (timer: unknown) => void = (timer) =>
    clearTimeout(timer as ReturnType<typeof setTimeout>),
): StreamDeltaBatch<T> {
  let pending: T[] = [];
  let timer: unknown | null = null;

  function flush() {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
    if (pending.length === 0) return;
    const events = pending;
    pending = [];
    onFlush(events);
  }

  return {
    push(event) {
      pending.push(event);
      if (timer !== null) return;

      // Keep first-token latency low and batch only the following deltas.
      flush();
      timer = schedule(flush, delayMs);
    },
    flush,
    discard() {
      if (timer !== null) {
        cancel(timer);
        timer = null;
      }
      pending = [];
    },
  };
}
