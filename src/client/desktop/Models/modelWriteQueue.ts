export type ModelSelectionSnapshot<TUsage> = { readonly model: string; readonly usage?: TUsage };

/** Serialize writes per session and report only the latest selection's outcome. */
export function createModelWriteQueue<TUsage>() {
  type Snapshot = ModelSelectionSnapshot<TUsage>;
  const sessions = new Map<string, { committed: Snapshot; tail: Promise<void> }>();
  return {
    /** Wait for all selections currently being saved, including ones queued while waiting. */
    async waitForIdle(sessionId: string): Promise<Snapshot | undefined> {
      let state = sessions.get(sessionId);
      if (!state) return undefined;
      while (true) {
        const tail = state.tail;
        await tail.catch(() => undefined);
        const next = sessions.get(sessionId);
        if (!next || (next === state && next.tail === tail)) return state.committed;
        state = next;
      }
    },
    enqueue(
      sessionId: string,
      initialModel: string,
      write: () => Promise<Snapshot>,
      settled: (result: { readonly committed: Snapshot; readonly failure?: { readonly error: unknown } }) => void,
    ): Promise<void> {
      const state = sessions.get(sessionId) ?? { committed: { model: initialModel }, tail: Promise.resolve() };
      sessions.set(sessionId, state);
      const task = state.tail.catch(() => undefined).then(async () => {
        let failure: { error: unknown } | undefined;
        try {
          state.committed = await write();
        } catch (error) {
          failure = { error };
        }
        if (state.tail === task) settled({ committed: state.committed, ...(failure ? { failure } : {}) });
      }).finally(() => {
        if (state.tail === task) sessions.delete(sessionId);
      });
      state.tail = task;
      return task;
    },
  };
}
