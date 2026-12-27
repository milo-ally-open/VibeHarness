export type SessionRunState<TEvent, TProgress, TMetrics> = {
  readonly busy: boolean;
  readonly events: TEvent[];
  readonly toolProgress: TProgress | null;
  readonly metrics: TMetrics | null;
  readonly status: string;
  readonly turnIndex?: number;
  readonly runAttemptId?: string;
  readonly mode?: "default" | "plan" | "goal" | "learn";
  readonly previousTurnEvents?: TEvent[];
};

/** Terminal events must end the busy indicator for every completion outcome. */
export function finishSessionRun<TEvent, TProgress, TMetrics>(
  current: SessionRunState<TEvent, TProgress, TMetrics>,
  status: string,
): SessionRunState<TEvent, TProgress, TMetrics> {
  return {
    ...current,
    busy: false,
    toolProgress: null,
    status,
  };
}

/** Ignore late activity from an ended SSE stream while allowing trailing metrics/diagnostics. */
export function shouldIgnoreRunEventAfterTerminal(
  terminalSeen: boolean,
  eventType: unknown,
): boolean {
  if (!terminalSeen) return false;
  return eventType !== "run_metrics"
    && eventType !== "session_usage"
    && eventType !== "turn_journal_error";
}

export function updateSessionRunState<TEvent, TProgress, TMetrics>(
  states: Readonly<Record<string, SessionRunState<TEvent, TProgress, TMetrics>>>,
  sessionId: string,
  empty: SessionRunState<TEvent, TProgress, TMetrics>,
  update: (current: SessionRunState<TEvent, TProgress, TMetrics>) => SessionRunState<TEvent, TProgress, TMetrics>,
): Record<string, SessionRunState<TEvent, TProgress, TMetrics>> {
  return {
    ...states,
    [sessionId]: update(states[sessionId] ?? empty),
  };
}
