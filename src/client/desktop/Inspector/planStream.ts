type PlanStreamEvent = {
  readonly type?: string;
  readonly text?: unknown;
};

/** Only the text after the most recent tool interaction can be the current plan. */
export function currentPlanStream(events: readonly PlanStreamEvent[]): string {
  let text = "";
  for (const event of events) {
    if (event.type === "tool_start" || event.type === "tool_result") {
      text = "";
    } else if (event.type === "text_delta" && typeof event.text === "string") {
      text += event.text;
    }
  }
  return text;
}
