import type { ZodType } from "zod";
import type { EventHandler, EventMode, EventToken } from "./event-token.js";
import type { PluginContext } from "./plugin-context.js";
import type { ServiceToken } from "./service-token.js";

export type Disposer = () => void | Promise<void>;

export interface PluginIdentity {
  readonly name: string;
  readonly version: string;
  readonly instanceId: string;
}

export type FiberState = "pending" | "loading" | "active" | "quiescing" | "unloading" | "disposed" | "failed";

export interface PluginDefinition<Config = unknown> {
  readonly name: string;
  readonly version: string;
  readonly configSchema?: ZodType<Config>;
  readonly inject?: readonly ServiceToken<unknown>[];
  readonly optionalInject?: readonly ServiceToken<unknown>[];
  readonly provides?: readonly ServiceToken<unknown>[];
  apply(context: PluginContext<Config>): void | Disposer | Promise<void | Disposer>;
  dispose?(): void | Promise<void>;
}

export function definePlugin<Config>(
  metadata: Omit<PluginDefinition<Config>, "apply">,
  apply: PluginDefinition<Config>["apply"],
): PluginDefinition<Config> {
  return Object.freeze({ ...metadata, apply });
}

export type PluginConfig<Plugin> = Plugin extends PluginDefinition<infer Config> ? Config : never;

export interface HandlerRegistration<Payload = unknown, Result = unknown, Mode extends EventMode = EventMode> {
  readonly event: EventToken<Payload, Result, Mode>;
  readonly handler: EventHandler<Payload, Result, Mode>;
}
