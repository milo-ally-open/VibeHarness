import { expect, test } from "bun:test";
import { ProviderError } from "@vibeharness/sdk";
import { readSseEvents } from "./sse.js";

function streamFrom(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

test("reassembles SSE frames split across chunks and stops at DONE", async () => {
  const events = [];
  for await (const event of readSseEvents(streamFrom([
    "data: {\"type\":\"response.output_text.",
    "delta\",\"delta\":\"Hello\"}\r\n\r\ndata: [DONE]\n\n",
    "data: {\"type\":\"ignored\"}\n\n",
  ]))) events.push(event);

  expect(events).toEqual([{ type: "response.output_text.delta", delta: "Hello" }]);
});

test("aborts a pending read and cancels the provider stream", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    cancel() { cancelled = true; },
  });
  const iterator = readSseEvents(stream, { signal: controller.signal })[Symbol.asyncIterator]();
  const pending = iterator.next();
  controller.abort(new DOMException("Stopped", "AbortError"));

  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(cancelled).toBe(true);
});

test("times out when no new progress arrives", async () => {
  const stream = new ReadableStream<Uint8Array>({ start() {} });
  const iterator = readSseEvents(stream, {
    firstProgressTimeoutMs: 40,
    noProgressTimeoutMs: 40,
    isProgress: () => true,
  })[Symbol.asyncIterator]();

  await expect(iterator.next()).rejects.toBeInstanceOf(ProviderError);
});

test("resets the no-progress deadline only for content events", async () => {
  let cancelled = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode("data: {\"type\":\"usage\"}\n\n"));
      closeTimer = setTimeout(() => controller.close(), 60);
    },
    cancel() {
      cancelled = true;
      if (closeTimer !== undefined) clearTimeout(closeTimer);
    },
  });
  const iterator = readSseEvents(stream, {
    firstProgressTimeoutMs: 200,
    noProgressTimeoutMs: 20,
    isProgress: (event) => event.type === "text_delta",
  })[Symbol.asyncIterator]();

  await expect(iterator.next()).resolves.toMatchObject({
    value: { type: "usage" },
    done: false,
  });
  await expect(iterator.next()).rejects.toBeInstanceOf(ProviderError);
  expect(cancelled).toBe(true);
});

test("keeps a slow stream alive while content continues to arrive", async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let index = 0;
      const push = () => {
        index += 1;
        controller.enqueue(encoder.encode(
          `data: ${JSON.stringify({ type: "text_delta", text: String(index) })}\n\n`,
        ));
        if (index === 3) controller.close();
        else setTimeout(push, 15);
      };
      push();
    },
  });
  const events = [];
  for await (const event of readSseEvents(stream, {
    firstProgressTimeoutMs: 100,
    idleTimeoutMs: 100,
    noProgressTimeoutMs: 25,
    isProgress: (event) => event.type === "text_delta",
  })) events.push(event);

  expect(events).toHaveLength(3);
});
