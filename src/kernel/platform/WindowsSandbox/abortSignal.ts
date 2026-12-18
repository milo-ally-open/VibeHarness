export function onAbort(signal: AbortSignal | undefined, action: () => void): () => void {
  if (!signal) return () => undefined;
  const handler = () => action();
  signal.addEventListener("abort", handler, { once: true });
  // AbortSignal does not replay an abort dispatched before listener registration.
  if (signal.aborted) handler();
  return () => signal.removeEventListener("abort", handler);
}
