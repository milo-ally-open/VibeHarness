type Confirmation = { readonly message: string; readonly title?: string; readonly danger?: boolean };
type Pending = Confirmation & { readonly resolve: (accepted: boolean) => void };

const queue: Pending[] = [];
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

export function subscribeConfirmations(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function currentConfirmation() { return queue[0] ?? null; }

export function requestConfirmation(options: Confirmation): Promise<boolean> {
  return new Promise((resolve) => {
    queue.push({ ...options, resolve });
    notify();
  });
}

export function finishConfirmation(accepted: boolean) {
  const pending = queue.shift();
  if (!pending) return;
  notify();
  pending.resolve(accepted);
}
