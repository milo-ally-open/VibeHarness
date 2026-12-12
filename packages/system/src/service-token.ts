const serviceTokenBrand: unique symbol = Symbol("vibeharness.service-token");

export interface ServiceToken<T> {
  readonly id: string;
  readonly key: symbol;
  readonly [serviceTokenBrand]?: T;
}

export interface ServiceVersion {
  readonly version?: string;
}

/** Keeps token identity stable across separately bundled plugin modules and HMR revisions. */
export function createServiceToken<T>(id: string): ServiceToken<T> {
  if (!id.trim()) throw new TypeError("A service token requires a non-empty id.");
  return Object.freeze({ id, key: Symbol.for(`@vibeharness/service-token:${id}`) }) as ServiceToken<T>;
}

export type ServiceValue<TToken> = TToken extends ServiceToken<infer T> ? T : never;
