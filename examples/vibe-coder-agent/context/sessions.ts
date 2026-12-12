import { createSessionStore } from "@vibeharness/sdk";

/** In-memory sessions come from the SDK; swap this factory for a persistent store when needed. */
export const sessionStore = createSessionStore({
  name: "@vibeharness/vibe-coder-agent.sessions",
  version: "0.1.0",
});
