export type RunCompletionStatus = "completed" | "failed" | "budget_exhausted" | "aborted";

export type RunCompletion = {
  readonly status: RunCompletionStatus;
};

/** Convert Agent terminal events to concise, generic desktop notification copy. */
export function runCompletionFromEvent(event: {
  readonly type?: unknown;
  readonly error?: unknown;
}): RunCompletion | undefined {
  if (event.type === "done") {
    return { status: "completed" };
  }
  if (event.type === "budget_exhausted") {
    return { status: "budget_exhausted" };
  }
  if (event.type !== "error") return undefined;

  const error = event.error && typeof event.error === "object"
    ? event.error as { readonly name?: unknown }
    : undefined;
  if (error?.name === "AbortError") return { status: "aborted" };
  return { status: "failed" };
}
