import { definePlugin } from "@vibeharness/system";
import { ContextManagerToken } from "@vibeharness/context";
import type { ContextManager } from "@vibeharness/context";
import { z } from "zod";

const configSchema = z.object({ maxMessages: z.number().int().min(2).max(10_000).default(80) });
type ContextWindowConfig = z.infer<typeof configSchema>;

/** Deterministic window: keeps the newest N messages, leaves pairing to the loop. */
class RecentMessagesContextManager implements ContextManager {
  constructor(readonly maxMessages: number) {}

  prepare(context: Parameters<ContextManager["prepare"]>[0]): ReturnType<ContextManager["prepare"]> {
    if (context.messages.length <= this.maxMessages) return context;
    return { ...context, messages: context.messages.slice(-this.maxMessages) };
  }
}

export interface DefaultContextWindowOptions {
  readonly name: string;
  readonly version: string;
}

export function createContextWindow(options: DefaultContextWindowOptions) {
  return definePlugin<ContextWindowConfig>({
    name: options.name,
    version: options.version,
    configSchema,
    provides: [ContextManagerToken],
  }, (context) => {
    context.provide(ContextManagerToken, new RecentMessagesContextManager(context.config.maxMessages));
  });
}
