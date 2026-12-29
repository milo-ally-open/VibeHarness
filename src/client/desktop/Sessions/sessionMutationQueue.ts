/** Serialize session metadata writes without blocking writes to other sessions. */
export function createSessionMutationQueue() {
  const tails = new Map<string, Promise<void>>();
  return {
    hasPending(sessionId: string): boolean {
      return tails.has(sessionId);
    },
    run<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
      const result = (tails.get(sessionId) ?? Promise.resolve()).then(operation);
      const tail = result.then(() => undefined, () => undefined);
      tails.set(sessionId, tail);
      void tail.then(() => {
        if (tails.get(sessionId) === tail) tails.delete(sessionId);
      });
      return result;
    },
    async waitForIdle(sessionId: string): Promise<void> {
      let tail = tails.get(sessionId);
      while (tail) {
        await tail;
        const next = tails.get(sessionId);
        if (next === tail) return;
        tail = next;
      }
    },
  };
}
