import { AsyncLocalStorage } from "node:async_hooks";

const selectedFolder = new AsyncLocalStorage<string>();

export function currentWorkspaceFolderId(): string | undefined {
  return selectedFolder.getStore();
}

/** Scope each iterator step to the run, including cleanup after cancellation. */
export async function* withWorkspaceFolder<T>(
  folderId: string | undefined,
  source: AsyncIterable<T>,
): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  const run = <R>(operation: () => R): R => folderId
    ? selectedFolder.run(folderId, operation)
    : operation();
  try {
    while (true) {
      const next = await run(() => iterator.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    if (iterator.return) await run(() => iterator.return!());
  }
}
