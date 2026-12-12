import type { EventHandler, EventMode, EventToken } from "./event-token.js";
import type { Disposer } from "./plugin.js";

export interface EventOwner {
  readonly identity: { readonly name: string };
  readonly state: string;
}

interface HandlerRecord {
  readonly event: EventToken<unknown, unknown, EventMode>;
  readonly owner: EventOwner;
  readonly handler: (payload: unknown, next?: (payload?: unknown) => Promise<unknown>) => unknown;
  readonly order: number;
}

export class EventBus {
  #handlers = new Map<symbol, HandlerRecord[]>();
  #nextOrder = 0;

  add<Payload, Result, Mode extends EventMode>(
    event: EventToken<Payload, Result, Mode>,
    owner: EventOwner,
    handler: EventHandler<Payload, Result, Mode>,
  ): Disposer {
    const record: HandlerRecord = {
      event: event as EventToken<unknown, unknown, EventMode>,
      owner,
      handler: handler as HandlerRecord["handler"],
      order: this.#nextOrder++,
    };
    const entries = this.#handlers.get(event.key) ?? [];
    entries.push(record);
    this.#handlers.set(event.key, entries);
    return () => this.#remove(record);
  }

  removeOwner(owner: EventOwner): void {
    for (const [key, records] of this.#handlers) {
      const next = records.filter((record) => record.owner !== owner);
      if (next.length) this.#handlers.set(key, next);
      else this.#handlers.delete(key);
    }
  }

  replaceOwner(oldOwner: EventOwner, newOwner: EventOwner, registrations: readonly { event: EventToken<unknown, unknown, EventMode>; handler: HandlerRecord["handler"] }[]): void {
    const prepared = registrations.map((registration): HandlerRecord => ({
      ...registration,
      owner: newOwner,
      order: this.#nextOrder++,
    }));
    this.removeOwner(oldOwner);
    for (const record of prepared) {
      const entries = this.#handlers.get(record.event.key) ?? [];
      entries.push(record);
      this.#handlers.set(record.event.key, entries);
    }
  }

  async dispatch<Payload, Result, Mode extends EventMode>(event: EventToken<Payload, Result, Mode>, payload: Payload): Promise<unknown> {
    const handlers = [...(this.#handlers.get(event.key) ?? [])]
      .filter((record) => record.owner.state === "active")
      .sort((a, b) => a.order - b.order);
    switch (event.mode) {
      case "emit":
      case "serial": {
        let result: unknown;
        for (const record of handlers) {
          if (record.owner.state !== "active") continue;
          result = await record.handler(payload);
        }
        return result;
      }
      case "parallel":
        return Promise.all(handlers.map((record) => record.owner.state === "active" ? record.handler(payload) : undefined));
      case "bail": {
        for (const record of handlers) {
          if (record.owner.state !== "active") continue;
          const result = await record.handler(payload);
          if (result !== undefined) return result;
        }
        return undefined;
      }
      case "waterfall": {
        const invoke = async (index: number, current: unknown): Promise<unknown> => {
          const record = handlers[index];
          if (!record || record.owner.state !== "active") {
            if (index + 1 < handlers.length) return invoke(index + 1, current);
            return current;
          }
          let called = false;
          let nextValue: unknown;
          const next = async (replacement?: unknown): Promise<unknown> => {
            if (called) throw new Error(`Waterfall event '${event.id}' called next() more than once.`);
            called = true;
            nextValue = await invoke(index + 1, replacement === undefined ? current : replacement);
            return nextValue;
          };
          const result = await record.handler(current, next);
          return called ? (result === undefined ? nextValue : result) : result;
        };
        return invoke(0, payload);
      }
    }
  }

  #remove(target: HandlerRecord): void {
    const records = this.#handlers.get(target.event.key);
    if (!records) return;
    const next = records.filter((record) => record !== target);
    if (next.length) this.#handlers.set(target.event.key, next);
    else this.#handlers.delete(target.event.key);
  }
}
