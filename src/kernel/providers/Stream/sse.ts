import { ProviderError } from "@vibeharness/sdk";

export interface SseReadOptions {
  readonly signal?: AbortSignal;
  readonly firstProgressTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly noProgressTimeoutMs?: number;
  readonly isProgress?: (event: Readonly<Record<string, unknown>>) => boolean;
}

const DEFAULT_FIRST_PROGRESS_TIMEOUT_MS = 300_000;
const DEFAULT_IDLE_TIMEOUT_MS = 90_000;
const DEFAULT_NO_PROGRESS_TIMEOUT_MS = 600_000;
type StreamReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

function parseEvent(data: string): Record<string, unknown> | undefined {
  if (!data || data === "[DONE]") return undefined;
  const value: unknown = JSON.parse(data);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function frameData(frame: string): string {
  return frame.split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
}

function readWithDeadline(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<StreamReadResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      action();
    };
    const timer = setTimeout(() => {
      void reader.cancel().catch(() => undefined);
      finish(() => reject(new ProviderError(
        "timeout",
        `Model stream stalled for ${Math.ceil(timeoutMs / 1_000)}s without progress.`,
      )));
    }, timeoutMs);
    const abort = () => {
      void reader.cancel().catch(() => undefined);
      finish(() => reject(signal?.reason ?? new DOMException("Aborted", "AbortError")));
    };

    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    reader.read().then(
      (result) => finish(() => resolve(result)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

/** Read provider SSE JSON events with progress-aware deadlines and cancellation. */
export async function* readSseEvents(
  stream: ReadableStream<Uint8Array>,
  options: SseReadOptions = {},
): AsyncIterable<Record<string, unknown>> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const firstProgressTimeoutMs = options.firstProgressTimeoutMs
    ?? DEFAULT_FIRST_PROGRESS_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const noProgressTimeoutMs = options.noProgressTimeoutMs
    ?? DEFAULT_NO_PROGRESS_TIMEOUT_MS;
  let receivedProgress = false;
  let lastProgressAt = Date.now();
  let buffer = "";

  const processFrame = (frame: string): Record<string, unknown> | undefined => {
    const data = frameData(frame);
    if (data === "[DONE]") return { type: "[DONE]" };
    const event = parseEvent(data);
    if (event && options.isProgress?.(event)) {
      receivedProgress = true;
      lastProgressAt = Date.now();
    }
    return event;
  };

  try {
    while (true) {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      const timeoutMs = receivedProgress ? idleTimeoutMs : firstProgressTimeoutMs;
      const remainingProgressMs = noProgressTimeoutMs > 0
        ? noProgressTimeoutMs - (Date.now() - lastProgressAt)
        : Number.POSITIVE_INFINITY;
      const readTimeoutMs = Math.max(1, Math.min(timeoutMs, remainingProgressMs));
      const { done, value } = await readWithDeadline(reader, readTimeoutMs, options.signal);
      buffer += decoder.decode(value, { stream: !done });

      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        const delimiter = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] ?? "\n\n";
        buffer = buffer.slice(boundary + delimiter.length);
        const event = processFrame(frame);
        if (event?.type === "[DONE]") return;
        if (event) yield event;
        boundary = buffer.search(/\r?\n\r?\n/);
      }

      if (done) {
        if (buffer.trim()) {
          const event = processFrame(buffer);
          if (event && event.type !== "[DONE]") yield event;
        }
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
