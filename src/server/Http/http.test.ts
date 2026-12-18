import { expect, test } from "bun:test";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { readJson } from "./http.js";

function requestWithBody(body: string): IncomingMessage {
  return Readable.from([body]) as unknown as IncomingMessage;
}

test("readJson accepts an empty body and reads JSON objects", async () => {
  expect(await readJson(requestWithBody(""))).toEqual({});
  expect(await readJson(requestWithBody('{"enabled":true}'))).toEqual({ enabled: true });
});

test("readJson rejects non-object bodies and requests over the size limit", async () => {
  await expect(readJson(requestWithBody("[]"))).rejects.toThrow("must be a JSON object");
  await expect(readJson(requestWithBody(`{"value":"${"x".repeat(1_048_576)}"}`)))
    .rejects.toThrow("exceeds the 1 MiB limit");
});

test("readJson accepts an endpoint-specific body limit", async () => {
  const body = `{"image":"${"x".repeat(1_100_000)}"}`;
  expect((await readJson(requestWithBody(body), 1_200_000)).image).toHaveLength(1_100_000);
});
