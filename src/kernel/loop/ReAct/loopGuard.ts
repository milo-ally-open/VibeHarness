import { createHash } from "node:crypto";

export const LOOP_REMIND_AT = 3;
export const LOOP_WARN_AT = 5;
export const LOOP_BLOCK_AFTER = 8;
export const ERROR_LOOP_BLOCK_AFTER = 2;

const REMIND =
  "[vibeharness] This exact tool call has returned the same result 3 times. "
  + "Change the arguments or continue with the information you have.";
const WARN =
  "[vibeharness] This exact tool call has returned the same result 5 times. "
  + "You may be stuck in a loop; change approach or continue with the information you have.";
const STRONG_WARNING =
  "[vibeharness] This exact tool call has returned the same result 8 times. "
  + "The next identical call will be blocked.";

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}

function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Detects only consecutive calls with identical tool, arguments, and output. */
export class LoopGuard {
  #last: { readonly call: string; readonly output: string; readonly isError: boolean; count: number } | undefined;

  blockNotice(tool: string, input: unknown): string | undefined {
    const call = `${tool}:${stableJson(input)}`;
    const limit = this.#last?.isError ? ERROR_LOOP_BLOCK_AFTER : LOOP_BLOCK_AFTER;
    return this.#last?.call === call && this.#last.count >= limit
      ? `[vibeharness] Blocked '${tool}': the same arguments returned an identical result `
        + `${limit} times. Change the arguments, use another tool, `
        + "or continue without repeating it."
      : undefined;
  }

  record(tool: string, input: unknown, output: string, isError = false): string | undefined {
    const call = `${tool}:${stableJson(input)}`;
    const outputHash = fingerprint(output);
    if (this.#last?.call === call && this.#last.output === outputHash && this.#last.isError === isError) {
      this.#last.count += 1;
    } else {
      this.#last = { call, output: outputHash, isError, count: 1 };
    }

    if (isError && this.#last.count >= ERROR_LOOP_BLOCK_AFTER) {
      return "[vibeharness] The same call failed twice with the same error. Correct its arguments or change approach before retrying.";
    }
    if (this.#last.count >= LOOP_BLOCK_AFTER) return STRONG_WARNING;
    if (this.#last.count >= LOOP_WARN_AT) return WARN;
    if (this.#last.count >= LOOP_REMIND_AT) return REMIND;
    return undefined;
  }
}
