export interface StreamDeltaBatch<T> {
  push(event: T): void;
  flush(): void;
  discard(): void;
}

export function createStreamDeltaBatch<T>(
  onFlush: (events: readonly T[]) => void,
  delayMs = 50,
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
