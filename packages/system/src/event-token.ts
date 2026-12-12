export type EventMode = "emit" | "serial" | "parallel" | "waterfall" | "bail";

const eventTokenBrand: unique symbol = Symbol("vibeharness.event-token");

export interface EventToken<Payload, Result = void, Mode extends EventMode = EventMode> {
  readonly id: string;
  readonly mode: Mode;
  readonly key: symbol;
  readonly [eventTokenBrand]?: (payload: Payload) => Result;
}

export type EventHandler<Payload, Result, Mode extends EventMode> = Mode extends "waterfall"
  ? (payload: Payload, next: (payload?: Payload) => Promise<Result>) => Result | Promise<Result>
  : (payload: Payload) => Result | Promise<Result>;

export function createEventToken<Payload>(id: string): EventToken<Payload, void, "emit">;
export function createEventToken<Payload>(id: string, mode: "emit"): EventToken<Payload, void, "emit">;
export function createEventToken<Payload>(id: string, mode: "serial"): EventToken<Payload, void, "serial">;
export function createEventToken<Payload>(id: string, mode: "parallel"): EventToken<Payload, void, "parallel">;
export function createEventToken<Payload, Result>(id: string, mode: "bail"): EventToken<Payload, Result, "bail">;
export function createEventToken<Payload, Result>(id: string, mode: "waterfall"): EventToken<Payload, Result, "waterfall">;
export function createEventToken<Payload, Result, Mode extends EventMode>(id: string, mode: Mode): EventToken<Payload, Result, Mode>;
export function createEventToken<Payload, Result, Mode extends EventMode>(
  id: string,
  mode: Mode = "emit" as Mode,
): EventToken<Payload, Result, Mode> {
  if (!id.trim()) throw new TypeError("An event token requires a non-empty id.");
  return Object.freeze({ id, mode, key: Symbol.for(`@vibeharness/event-token:${mode}:${id}`) }) as EventToken<Payload, Result, Mode>;
}
