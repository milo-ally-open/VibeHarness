/**
 * Per-key serialized async write-behind queue.
 *
 * Allows callers to update in-memory state immediately and enqueue disk/DB
 * persistence in strict per-key order without blocking latency-sensitive
 * loops (such as SSE streaming), while providing `flush()` barriers at
 * turn boundaries or shutdown.
 */
export class AsyncKeyedWriteQueue {
  readonly #tails = new Map<string, Promise<void>>();
  readonly #pendingCounts = new Map<string, number>();

  /** Enqueue an async write operation for `key`. */
  enqueue(key: string, operation: () => Promise<void>): Promise<void> {
    this.#pendingCounts.set(key, (this.#pendingCounts.get(key) ?? 0) + 1);
    const previous = this.#tails.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(operation)
      .finally(() => {
        const remaining = (this.#pendingCounts.get(key) ?? 1) - 1;
        if (remaining <= 0) {
          this.#pendingCounts.delete(key);
        } else {
          this.#pendingCounts.set(key, remaining);
        }
        if (this.#tails.get(key) === next) {
          this.#tails.delete(key);
        }
      });
    this.#tails.set(key, next);
    return next;
  }

  /** Return true if `key` currently has queued or running writes. */
  hasPending(key: string): boolean {
    return (this.#pendingCounts.get(key) ?? 0) > 0;
  }

  /** Wait for all queued writes for `key` (or all keys if omitted) to settle. */
  async flush(key?: string): Promise<void> {
    if (key !== undefined) {
      await (this.#tails.get(key) ?? Promise.resolve());
      return;
    }
    while (this.#tails.size > 0) {
      await Promise.all([...this.#tails.values()]);
    }
  }
}
