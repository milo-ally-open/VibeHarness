import { definePlugin } from "@vibeharness/system";
import { ContextManagerToken, type ContextManager } from "@vibeharness/context";
import { z } from "zod";

const configSchema = z.object({ maxMessages: z.number().int().min(2).max(10_000).default(80) });
type ContextWindowConfig = z.infer<typeof configSchema>;

class RecentMessagesContextManager implements ContextManager {
  constructor(readonly maxMessages: number) {}

  prepare(context: Parameters<ContextManager["prepare"]>[0]): ReturnType<ContextManager["prepare"]> {
    if (context.messages.length <= this.maxMessages) return context;
    return { ...context, messages: context.messages.slice(-this.maxMessages) };
  }
}

export const contextWindowPlugin = definePlugin<ContextWindowConfig>({
  name: "@vibeharness/vibe-coder-agent.context-window",
  version: "0.1.0",
  configSchema,
  provides: [ContextManagerToken],
}, (context) => {
  context.provide(ContextManagerToken, new RecentMessagesContextManager(context.config.maxMessages));
});
