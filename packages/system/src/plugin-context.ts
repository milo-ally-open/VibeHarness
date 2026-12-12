import { MissingServiceError, VibeHarnessError } from "./errors.js";
import type { EventMode, EventToken, EventHandler } from "./event-token.js";
import type { Disposer, PluginDefinition, PluginIdentity } from "./plugin.js";
import type { PluginFiber } from "./plugin-fiber.js";
import type { ServiceToken } from "./service-token.js";

export interface Disposable {
  dispose(): void | Promise<void>;
}

export interface PluginContext<Config = unknown> {
  readonly plugin: PluginIdentity;
  readonly isActive: boolean;
  readonly config: Config;
  readonly parent?: PluginContext<unknown>;
  get<T>(token: ServiceToken<T>): T;
  has<T>(token: ServiceToken<T>): boolean;
  provide<T>(token: ServiceToken<T>, implementation: T, metadata?: { readonly version?: string }): Disposable;
  on<Payload, Result, Mode extends EventMode>(event: EventToken<Payload, Result, Mode>, handler: EventHandler<Payload, Result, Mode>): Disposable;
  emit<Payload>(event: EventToken<Payload, unknown, "emit">, payload: Payload): void;
  dispatch<Payload, Result, Mode extends EventMode>(event: EventToken<Payload, Result, Mode>, payload: Payload): Promise<unknown>;
  waterfall<Payload, Result>(event: EventToken<Payload, Result, "waterfall">, payload: Payload): Promise<unknown>;
  effect(setup: () => void | Disposer | Promise<Disposer>): void;
  acquireOperation(): Disposer;
  mount<ChildConfig>(plugin: PluginDefinition<ChildConfig>, config?: unknown): Promise<PluginFiber<ChildConfig>>;
}

export class PluginContextImpl<Config = unknown> implements PluginContext<Config> {
  readonly plugin: PluginIdentity;
  readonly config: Config;
  readonly parent?: PluginContextImpl<unknown>;
  readonly #fiber: PluginFiber<Config>;
  readonly #localServices = new Map<symbol, { token: ServiceToken<unknown>; value: unknown; version?: string }>();

  constructor(fiber: PluginFiber<Config>, parent?: PluginContextImpl<unknown>) {
    this.#fiber = fiber;
    this.plugin = fiber.identity;
    this.config = fiber.config;
    if (parent) this.parent = parent;
  }

  get isActive(): boolean {
    return this.#fiber.state === "active";
  }

  get<T>(token: ServiceToken<T>): T {
    const local = this.#findLocal(token as ServiceToken<unknown>);
    if (local.found) return local.value as T;
    const value = this.#fiber.kernel.services.get(token);
    if (value !== undefined) return value;
    throw new MissingServiceError(token.id, this.plugin.name);
  }

  has<T>(token: ServiceToken<T>): boolean {
    return this.#findLocal(token as ServiceToken<unknown>).found || this.#fiber.kernel.services.has(token as ServiceToken<unknown>);
  }

  provide<T>(token: ServiceToken<T>, implementation: T, metadata: { readonly version?: string } = {}): Disposable {
    this.#fiber.assertAcceptingRegistrations();
    if (!(this.#fiber.definition.provides ?? []).some((provided) => provided.key === token.key)) {
      throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${this.plugin.name}' registered undeclared service '${token.id}'.`, { plugin: this.plugin.name });
    }
    const key = token.key;
    if (this.#localServices.has(key)) throw new VibeHarnessError("DUPLICATE_SERVICE", `Plugin '${this.plugin.name}' registered service '${token.id}' twice.`, { plugin: this.plugin.name });
    const binding: { token: ServiceToken<unknown>; value: unknown; version?: string } = { token: token as ServiceToken<unknown>, value: implementation };
    if (metadata.version !== undefined) binding.version = metadata.version;
    this.#localServices.set(key, binding);
    let disposed = false;
    const handle: Disposable = {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.#localServices.delete(key);
        this.#fiber.kernel.services.remove(this.#fiber, token as ServiceToken<unknown>);
      },
    };
    this.#fiber.addCleanup(() => handle.dispose());
    return handle;
  }

  on<Payload, Result, Mode extends EventMode>(
    event: EventToken<Payload, Result, Mode>,
    handler: EventHandler<Payload, Result, Mode>,
  ): Disposable {
    this.#fiber.assertAcceptingRegistrations();
    const registration = { event, handler };
    this.#fiber.addEventRegistration(registration as never);
    let disposed = false;
    const handle: Disposable = {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.#fiber.removeEventRegistration(registration as never);
      },
    };
    this.#fiber.addCleanup(() => handle.dispose());
    return handle;
  }

  emit<Payload>(event: EventToken<Payload, unknown, "emit">, payload: Payload): void {
    void this.dispatch(event, payload).catch((error: unknown) => this.#fiber.kernel.onError(error));
  }

  dispatch<Payload, Result, Mode extends EventMode>(event: EventToken<Payload, Result, Mode>, payload: Payload): Promise<unknown> {
    return this.#fiber.kernel.events.dispatch(event, payload);
  }

  waterfall<Payload, Result>(event: EventToken<Payload, Result, "waterfall">, payload: Payload): Promise<unknown> {
    return this.dispatch(event, payload);
  }

  effect(setup: () => void | Disposer | Promise<Disposer>): void {
    this.#fiber.assertAcceptingRegistrations();
    this.#fiber.queueEffect(setup);
  }

  acquireOperation(): Disposer {
    return this.#fiber.acquireOperation();
  }

  mount<ChildConfig>(plugin: PluginDefinition<ChildConfig>, config?: unknown): Promise<PluginFiber<ChildConfig>> {
    this.#fiber.assertAcceptingRegistrations();
    return this.#fiber.kernel.mount(plugin, config, this.#fiber);
  }

  /** @internal */
  _local(token: ServiceToken<unknown>): { found: boolean; value?: unknown; version?: string } {
    const local = this.#localServices.get(token.key);
    if (local) return { found: true, value: local.value, ...(local.version === undefined ? {} : { version: local.version }) };
    return { found: false };
  }

  /** @internal */
  _localBindings(): readonly { token: ServiceToken<unknown>; value: unknown; version?: string }[] {
    return [...this.#localServices.values()];
  }

  /** @internal */
  _localEventRegistrations(): readonly { event: EventToken<unknown, unknown, EventMode>; handler: (payload: unknown, next?: (payload?: unknown) => Promise<unknown>) => unknown }[] {
    return this.#fiber.eventRegistrations();
  }

  #findLocal(token: ServiceToken<unknown>): { found: boolean; value?: unknown } {
    const own = this.#localServices.get(token.key);
    if (own) return { found: true, value: own.value };
    return this.parent?._findVisibleLocal(token) ?? { found: false };
  }

  /** @internal */
  _findVisibleLocal(token: ServiceToken<unknown>): { found: boolean; value?: unknown } {
    return this.#findLocal(token);
  }
}
