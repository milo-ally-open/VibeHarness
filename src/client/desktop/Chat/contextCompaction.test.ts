import { expect, test } from "bun:test";
import {
  isProviderCompactionTransportFailure,
  isTransientCompactionTransportFailure,
  requestManualCompaction,
} from "./contextCompaction.js";

test("retries compaction after transport resets and gateway errors", () => {
  expect(isTransientCompactionTransportFailure(new TypeError("ECONNRESET: socket closed"))).toBe(true);
  expect(isTransientCompactionTransportFailure(new TypeError(
    "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass 'verbose: true' in the second argument to fetch()",
  ))).toBe(true);
  expect(isTransientCompactionTransportFailure(Object.assign(
    new Error("ECONNRESET: The socket connection was closed unexpectedly."),
    { status: 500 },
  ))).toBe(false);
  expect(isTransientCompactionTransportFailure({
    message: "Request failed",
    status: 502,
  })).toBe(true);
});

test("does not retry ordinary client or server errors", () => {
  expect(isTransientCompactionTransportFailure(Object.assign(new Error("Session not found."), {
    status: 404,
  }))).toBe(false);
  expect(isTransientCompactionTransportFailure(Object.assign(new Error("Snapshot is invalid."), {
    status: 500,
  }))).toBe(false);
  expect(isProviderCompactionTransportFailure(Object.assign(
    new Error("ECONNRESET: The socket connection was closed unexpectedly."),
    { status: 500 },
  ))).toBe(true);
  expect(isProviderCompactionTransportFailure(Object.assign(
    new Error("Snapshot is invalid."),
    { status: 500 },
  ))).toBe(false);
});

test("finds a reset inside nested fetch causes", () => {
  expect(isTransientCompactionTransportFailure(new Error("Compaction request failed", {
    cause: new AggregateError([new TypeError("ECONNRESET: socket closed")]),
  }))).toBe(true);
});

test("treats a truncated compaction response as a transport failure", async () => {
  const calls: boolean[] = [];
  const result = await requestManualCompaction(async (local) => {
    calls.push(local);
    if (!local) throw new SyntaxError("Unexpected end of JSON input");
    return { success: true, usedLocalFallback: true };
  }, { delay: async () => undefined });

  expect(result).toEqual({ success: true, usedLocalFallback: true });
  expect(calls).toEqual([false, true]);
});

test("manual local-only compaction never calls the provider path", async () => {
  const calls: boolean[] = [];
  const result = await requestManualCompaction(async (local) => {
    calls.push(local);
    return { success: true, usedLocalFallback: local };
  }, { delay: async () => undefined, localOnly: true });

  expect(result).toEqual({ success: true, usedLocalFallback: true });
  expect(calls).toEqual([true]);
});

test("uses local compaction when a gateway response carries a provider socket reset", async () => {
  const calls: boolean[] = [];
  const providerFailure = Object.assign(new Error("Upstream compact failed", {
    cause: new TypeError("ECONNRESET: socket closed"),
  }), { status: 503 });
  const result = await requestManualCompaction(async (local) => {
    calls.push(local);
    if (!local) throw providerFailure;
    return { success: true, usedLocalFallback: true };
  }, { delay: async () => undefined });

  expect(result).toEqual({ success: true, usedLocalFallback: true });
  expect(calls).toEqual([false, true]);
});

test("retries local extraction if its first request races a loopback reset", async () => {
  const calls: boolean[] = [];
  let localAttempts = 0;
  const result = await requestManualCompaction(async (local) => {
    calls.push(local);
    if (!local) throw new TypeError("ECONNRESET: socket closed");
    localAttempts += 1;
    if (localAttempts === 1) throw new TypeError("ECONNRESET: socket closed");
    return { success: true };
  }, { delay: async () => undefined });

  expect(result).toEqual({ success: true });
  expect(calls).toEqual([false, true, true]);
});

test("retries a local fallback when the server reports a socket reset as HTTP 500", async () => {
  const calls: boolean[] = [];
  const fallbackReset = Object.assign(
    new Error("ECONNRESET: The socket connection was closed unexpectedly."),
    { status: 500 },
  );
  let localAttempts = 0;
  const result = await requestManualCompaction(async (local) => {
    calls.push(local);
    if (!local) throw fallbackReset;
    localAttempts += 1;
    if (localAttempts === 1) throw fallbackReset;
    return { success: true, usedLocalFallback: true };
  }, { delay: async () => undefined });

  expect(result).toEqual({ success: true, usedLocalFallback: true });
  expect(calls).toEqual([false, true, true]);
});

test("does not retry ordinary compaction errors", async () => {
  const calls: boolean[] = [];
  const failure = Object.assign(new Error("Session not found."), { status: 404 });
  await expect(requestManualCompaction(async (local) => {
    calls.push(local);
    throw failure;
  }, { delay: async () => undefined })).rejects.toBe(failure);
  expect(calls).toEqual([false]);
});
