import { expect, test } from "bun:test";
import { parseSseFrame } from "./sseFrame.js";

test("parses a server agent event after the frame delimiter was removed", () => {
  expect(parseSseFrame('event: agent\ndata: {"type":"text_delta","text":"hello"}'))
    .toEqual({
      event: "agent",
      data: '{"type":"text_delta","text":"hello"}',
    });
});

test("preserves streamed reasoning deltas as Agent events", () => {
  expect(parseSseFrame('event: agent\ndata: {"type":"reasoning_delta","text":"Thinking."}'))
    .toEqual({
      event: "agent",
      data: '{"type":"reasoning_delta","text":"Thinking."}',
    });
});

test("parses CRLF, comments, and multiline data fields", () => {
  expect(parseSseFrame("event: approval\r\n: heartbeat\r\ndata: first\r\ndata: second"))
    .toEqual({ event: "approval", data: "first\nsecond" });
});

test("ignores frames without data", () => {
  expect(parseSseFrame("event: heartbeat\n: keep-alive")).toBeUndefined();
});
