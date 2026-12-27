export class ActiveRuns {
  readonly #controllers = new Map<string, AbortController>();

  register(sessionId: string, controller: AbortController): boolean {
    if (this.#controllers.has(sessionId)) return false;
    this.#controllers.set(sessionId, controller);
    return true;
  }

  abort(sessionId: string, message: string): boolean {
    const controller = this.#controllers.get(sessionId);
    if (!controller) return false;

    controller.abort(new DOMException(message, "AbortError"));
    return true;
  }

  has(sessionId: string): boolean {
    return this.#controllers.has(sessionId);
  }

  get size(): number {
    return this.#controllers.size;
  }

  finish(sessionId: string, controller: AbortController): void {
    if (this.#controllers.get(sessionId) === controller) {
      this.#controllers.delete(sessionId);
    }
  }

  abortAll(message: string): void {
    for (const controller of this.#controllers.values()) {
      controller.abort(new DOMException(message, "AbortError"));
    }
    this.#controllers.clear();
  }
}
