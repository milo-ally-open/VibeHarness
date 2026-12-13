import { DuplicateServiceError } from "./errors.js";
import type { ServiceToken } from "./service-token.js";

export interface ServiceOwner {
  readonly identity: { readonly name: string };
}

export interface ServiceBinding {
  readonly token: ServiceToken<unknown>;
  readonly value: unknown;
  readonly owner: ServiceOwner;
  readonly version?: string;
}

export class ServiceRegistry {
  #bindings = new Map<symbol, ServiceBinding>();

  get<T>(token: ServiceToken<T>): T | undefined {
    return this.#bindings.get(token.key)?.value as T | undefined;
  }

  has(token: ServiceToken<unknown>): boolean {
    return this.#bindings.has(token.key);
  }

  ownerOf(token: ServiceToken<unknown>): ServiceOwner | undefined {
    return this.#bindings.get(token.key)?.owner;
  }

  publish(owner: ServiceOwner, bindings: readonly ServiceBinding[], replacing?: ServiceOwner): void {
    this.validate(owner, bindings, replacing);
    if (replacing) this.removeOwner(replacing);
    for (const binding of bindings) this.#bindings.set(binding.token.key, { ...binding, owner });
  }

  validate(owner: ServiceOwner, bindings: readonly ServiceBinding[], replacing?: ServiceOwner): void {
    for (const binding of bindings) {
      const previous = this.#bindings.get(binding.token.key);
      if (previous && previous.owner !== owner && previous.owner !== replacing) throw new DuplicateServiceError(binding.token.id);
    }
  }

  remove(owner: ServiceOwner, token: ServiceToken<unknown>): void {
    if (this.#bindings.get(token.key)?.owner === owner) this.#bindings.delete(token.key);
  }

  removeOwner(owner: ServiceOwner): void {
    for (const [token, binding] of this.#bindings) {
      if (binding.owner === owner) this.#bindings.delete(token);
    }
  }
}
