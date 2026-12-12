import { MissingServiceError, VibeHarnessError } from "./errors.js";
import type { EventMode, EventToken } from "./event-token.js";
import type { EventOwner } from "./event-bus.js";
import type { Disposer, FiberState, PluginDefinition, PluginIdentity } from "./plugin.js";
import { PluginContextImpl } from "./plugin-context.js";
import type { ServiceBinding, ServiceOwner } from "./service-registry.js";
import type { ServiceToken } from "./service-token.js";
import type { PluginKernel } from "./kernel.js";

export class PluginFiber<Config = unknown> implements ServiceOwner, EventOwner {
  readonly kernel: PluginKernel;
  readonly definition: PluginDefinition<Config>;
  readonly identity: PluginIdentity;
  readonly parent?: PluginFiber;
  readonly config: Config;
  state: FiberState = "pending";
  error?: unknown;
  context!: PluginContextImpl<Config>;
  readonly #cleanups: Disposer[] = [];
  readonly #effects: (() => void | Disposer | Promise<Disposer>)[] = [];
  readonly #events: { event: EventToken<unknown, unknown, EventMode>; handler: (payload: unknown, next?: (payload?: unknown) => Promise<unknown>) => unknown }[] = [];
  readonly #children = new Set<PluginFiber>();
  #preparePromise?: Promise<void>;
  #disposePromise?: Promise<void>;
  #operations = 0;
  #idleResolvers: (() => void)[] = [];

  constructor(kernel: PluginKernel, definition: PluginDefinition<Config>, rawConfig: unknown, parent: PluginFiber | undefined, instanceId: string) {
    this.kernel = kernel;
    this.definition = definition;
    this.identity = Object.freeze({ name: definition.name, version: definition.version, instanceId });
    if (parent) this.parent = parent;
    const parsed = definition.configSchema ? definition.configSchema.parse(rawConfig) : rawConfig;
    this.config = parsed as Config;
    this.context = new PluginContextImpl(this, parent?.context as PluginContextImpl<unknown> | undefined);
  }

  get children(): readonly PluginFiber[] {
    return [...this.#children];
  }

  async prepare(): Promise<void> {
    if (this.state === "active" || this.state === "quiescing") return;
    if (this.#preparePromise) return this.#preparePromise;
    if (this.state !== "pending") throw new VibeHarnessError("INVALID_LIFECYCLE", `Cannot prepare plugin '${this.identity.name}' from state '${this.state}'.`, { plugin: this.identity.name });
    this.#preparePromise = this.#prepare();
    return this.#preparePromise;
  }

  async commit(replacing?: PluginFiber): Promise<void> {
    if (this.state !== "loading") throw new VibeHarnessError("INVALID_LIFECYCLE", `Cannot commit plugin '${this.identity.name}' from state '${this.state}'.`, { plugin: this.identity.name });
    const bindings = this.#publishableBindings();
    this.validateCommit(replacing);
    this.state = "active";
    try {
      const serviceBindings: ServiceBinding[] = bindings.map((entry) => ({
        token: entry.token,
        value: entry.value,
        owner: this,
        ...(entry.version === undefined ? {} : { version: entry.version }),
      }));
      this.kernel.services.publish(this, serviceBindings, replacing);
      const events = this.context._localEventRegistrations();
      if (replacing) {
        this.kernel.events.replaceOwner(replacing, this, events);
      } else {
        for (const entry of events) this.kernel.events.add(entry.event, this, entry.handler as never);
      }
    } catch (error) {
      this.state = "loading";
      throw error;
    }
  }

  validateCommit(replacing?: PluginFiber): void {
    if (this.state !== "loading") throw new VibeHarnessError("INVALID_LIFECYCLE", `Cannot validate plugin '${this.identity.name}' from state '${this.state}'.`, { plugin: this.identity.name });
    const bindings: ServiceBinding[] = this.#publishableBindings().map((entry) => ({
      token: entry.token,
      value: entry.value,
      owner: this,
      ...(entry.version === undefined ? {} : { version: entry.version }),
    }));
    this.kernel.services.validate(this, bindings, replacing);
  }

  async dispose(): Promise<void> {
    if (this.#disposePromise) return this.#disposePromise;
    this.#disposePromise = this.#cleanup("disposed");
    return this.#disposePromise;
  }

  async quiesce(timeoutMs = 5_000): Promise<void> {
    if (this.state !== "active") throw new VibeHarnessError("INVALID_LIFECYCLE", `Cannot quiesce plugin '${this.identity.name}' from state '${this.state}'.`, { plugin: this.identity.name });
    this.state = "quiescing";
    if (this.#operations === 0) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        new Promise<void>((resolve) => this.#idleResolvers.push(resolve)),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new VibeHarnessError("QUIESCE_TIMEOUT", `Plugin '${this.identity.name}' did not become idle within ${timeoutMs}ms.`, { plugin: this.identity.name })), timeoutMs);
        }),
      ]);
    } catch (error) {
      this.state = "active";
      throw error;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  resume(): void {
    if (this.state !== "quiescing") throw new VibeHarnessError("INVALID_LIFECYCLE", `Cannot resume plugin '${this.identity.name}' from state '${this.state}'.`, { plugin: this.identity.name });
    this.state = "active";
  }

  async withOperation<T>(operation: () => T | Promise<T>): Promise<T> {
    const release = this.acquireOperation();
    try {
      return await operation();
    } finally {
      release();
    }
  }

  acquireOperation(): Disposer {
    if (this.state !== "active") throw new VibeHarnessError("INVALID_LIFECYCLE", `Plugin '${this.identity.name}' is not accepting operations in state '${this.state}'.`, { plugin: this.identity.name });
    this.#operations++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#operations--;
      if (this.#operations === 0) {
        const resolvers = this.#idleResolvers.splice(0);
        for (const resolve of resolvers) resolve();
      }
    };
  }

  /** @internal */
  assertAcceptingRegistrations(): void {
    if (this.state !== "pending" && this.state !== "loading") throw new VibeHarnessError("INVALID_LIFECYCLE", `Plugin '${this.identity.name}' cannot register resources in state '${this.state}'.`, { plugin: this.identity.name });
  }

  /** @internal */
  addCleanup(disposer: Disposer): void {
    this.assertAcceptingRegistrations();
    this.#cleanups.push(disposer);
  }

  /** @internal */
  queueEffect(setup: () => void | Disposer | Promise<Disposer>): void {
    this.#effects.push(setup);
  }

  /** @internal */
  addEventRegistration(registration: { event: EventToken<unknown, unknown, EventMode>; handler: (payload: unknown, next?: (payload?: unknown) => Promise<unknown>) => unknown }): void {
    this.#events.push(registration);
  }

  /** @internal */
  removeEventRegistration(registration: { event: EventToken<unknown, unknown, EventMode>; handler: (payload: unknown, next?: (payload?: unknown) => Promise<unknown>) => unknown }): void {
    const index = this.#events.indexOf(registration);
    if (index >= 0) this.#events.splice(index, 1);
    if (this.state === "active") this.kernel.events.removeOwner(this);
    if (this.state === "active") {
      for (const entry of this.#events) this.kernel.events.add(entry.event, this, entry.handler as never);
    }
  }

  /** @internal */
  eventRegistrations(): readonly { event: EventToken<unknown, unknown, EventMode>; handler: (payload: unknown, next?: (payload?: unknown) => Promise<unknown>) => unknown }[] {
    return this.#events;
  }

  /** @internal */
  attachChild(child: PluginFiber): void {
    if (this.#children.has(child)) return;
    this.#children.add(child);
    this.#cleanups.push(async () => {
      await child.dispose();
      this.#children.delete(child);
    });
  }

  async #prepare(): Promise<void> {
    this.state = "loading";
    try {
      for (const token of this.definition.inject ?? []) {
        if (!this.context.has(token)) throw new MissingServiceError(token.id, this.identity.name);
      }
      if (this.definition.dispose) this.#cleanups.push(() => this.definition.dispose?.());
      const result = await this.definition.apply(this.context);
      if (typeof result === "function") this.#cleanups.push(result);
      for (const setup of this.#effects) {
        const disposer = await setup();
        if (typeof disposer === "function") this.#cleanups.push(disposer);
      }
      const declared = this.definition.provides ?? [];
      const provided = new Set(this.context._localBindings().map((entry) => entry.token.key));
      const missing = declared.find((token) => !provided.has(token.key));
      if (missing) throw new VibeHarnessError("INVALID_PLUGIN", `Plugin '${this.identity.name}' declared '${missing.id}' but did not provide it.`, { plugin: this.identity.name });
    } catch (error) {
      this.error = error;
      await this.#cleanup("failed");
      throw new VibeHarnessError("PLUGIN_ACTIVATION", `Plugin '${this.identity.name}' failed during activation.`, { plugin: this.identity.name, cause: error });
    }
  }

  #publishableBindings(): readonly { token: ServiceToken<unknown>; value: unknown; version?: string }[] {
    const entries = this.context._localBindings();
    return entries.filter((entry) => !this.#hasAncestorLocal(entry.token));
  }

  #hasAncestorLocal(token: ServiceToken<unknown>): boolean {
    let parent = this.parent?.context;
    while (parent) {
      if (parent._local(token).found) return true;
      parent = parent.parent;
    }
    return false;
  }

  async #cleanup(finalState: "disposed" | "failed"): Promise<void> {
    if (this.state !== "failed") this.state = "unloading";
    const errors: unknown[] = [];
    const cleanups = this.#cleanups.splice(0).reverse();
    this.#effects.length = 0;
    for (const cleanup of cleanups) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(cleanup),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new VibeHarnessError("PLUGIN_DISPOSAL", `Cleanup for '${this.identity.name}' exceeded ${this.kernel.cleanupTimeoutMs}ms.`, { plugin: this.identity.name })), this.kernel.cleanupTimeoutMs);
          }),
        ]);
      } catch (error) {
        errors.push(error);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }
    this.kernel.services.removeOwner(this);
    this.kernel.events.removeOwner(this);
    this.#events.length = 0;
    this.#children.clear();
    this.state = finalState;
    if (errors.length) {
      const aggregate = new AggregateError(errors, `One or more cleanup actions failed for plugin '${this.identity.name}'.`);
      if (finalState === "failed") this.error = new AggregateError([this.error, aggregate], `Plugin '${this.identity.name}' failed to activate and rollback was incomplete.`);
      else throw aggregate;
    }
  }
}
