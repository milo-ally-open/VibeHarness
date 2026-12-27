import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_BODY_BYTES = 1_048_576;
const INFLIGHT_BY_SCOPE = new WeakMap<object, Map<string, Promise<unknown>>>();

/** Share identical concurrent read work on a server instance without caching stale results. */
export function coalesceServerWork<T>(
  request: IncomingMessage,
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  const scope: object | undefined = (request.socket as unknown as { server?: object } | null)?.server;
  if (!scope) return work();
  let inflight = INFLIGHT_BY_SCOPE.get(scope);
  if (!inflight) {
    inflight = new Map();
    INFLIGHT_BY_SCOPE.set(scope, inflight);
  }
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = work().finally(() => {
    inflight?.delete(key);
  });
  inflight.set(key, promise);
  return promise;
}

export function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

export async function readJson(
  request: IncomingMessage,
  maxBodyBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.byteLength;
    if (length > maxBodyBytes) {
      const limit = maxBodyBytes === MAX_BODY_BYTES
        ? "1 MiB"
        : `${(maxBodyBytes / (1024 * 1024)).toFixed(1)} MiB`;
      throw new RangeError(`Request body exceeds the ${limit} limit.`);
    }
    chunks.push(buffer);
  }
  if (length === 0) return {};
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
}
