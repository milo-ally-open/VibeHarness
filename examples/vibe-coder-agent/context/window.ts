import { createContextWindow } from "@vibeharness/sdk";

/** Recent-message windowing comes from the SDK; `maxMessages` stays configurable via the manifest. */
export const contextWindow = createContextWindow({
  name: "@vibeharness/vibe-coder-agent.context-window",
  version: "0.1.0",
});
