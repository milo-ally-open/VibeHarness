import type { PluginReplacementTransaction, ReloadResult } from "../plugin-replacement.js";

export type ReloadTransactionState = "new" | "prepared" | "validated" | "committed" | "rolled_back";

export interface ReloadTransaction {
  readonly state: ReloadTransactionState;
  prepare(): Promise<void>;
  validate(): Promise<void>;
  commit(): Promise<ReloadResult>;
  rollback(): Promise<void>;
}

export class ManagedReloadTransaction implements ReloadTransaction {
  #state: ReloadTransactionState = "new";
  readonly #inner: PluginReplacementTransaction;

  constructor(inner: PluginReplacementTransaction) {
    this.#inner = inner;
  }

  get state(): ReloadTransactionState {
    return this.#state;
  }

  async prepare(): Promise<void> {
    this.#assert("new", "prepare");
    try {
      await this.#inner.prepare();
      this.#state = "prepared";
    } catch (error) {
      await this.#inner.rollback();
      this.#state = "rolled_back";
      throw error;
    }
  }

  async validate(): Promise<void> {
    this.#assert("prepared", "validate");
    try {
      await this.#inner.validate();
      this.#state = "validated";
    } catch (error) {
      await this.#inner.rollback();
      this.#state = "rolled_back";
      throw error;
    }
  }

  async commit(): Promise<ReloadResult> {
    this.#assert("validated", "commit");
    try {
      const result = await this.#inner.commit();
      this.#state = "committed";
      return result;
    } catch (error) {
      await this.#inner.rollback();
      this.#state = "rolled_back";
      throw error;
    }
  }

  async rollback(): Promise<void> {
    if (this.#state === "committed" || this.#state === "rolled_back") return;
    await this.#inner.rollback();
    this.#state = "rolled_back";
  }

  #assert(expected: ReloadTransactionState, operation: string): void {
    if (this.#state !== expected) throw new Error(`Cannot ${operation} reload transaction while it is '${this.#state}'.`);
  }
}
