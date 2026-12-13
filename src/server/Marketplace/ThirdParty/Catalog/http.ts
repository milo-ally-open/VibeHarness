import { MarketplaceStoreError } from "../../marketplaceStore.js";
import type { FetchLike } from "./catalogTypes.js";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export async function fetchText(input: {
  readonly fetch: FetchLike;
  readonly retries: number;
  readonly wait: (milliseconds: number) => Promise<void>;
  readonly url: string;
  readonly passThroughStatuses?: readonly number[];
}): Promise<string> {
  let lastError: unknown;
  const attempts = Number.isSafeInteger(input.retries) && input.retries >= 0
    ? Math.min(input.retries, 5)
    : 3;

  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    if (attempt > 0) await input.wait(attempt * 1_500);
    try {
      const response = await input.fetch(input.url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (input.passThroughStatuses?.includes(response.status)) {
        return readBoundedText(response);
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`Third-party source returned HTTP ${response.status}.`);
        continue;
      }
      if (!response.ok) {
        throw new Error(`Third-party source request failed (HTTP ${response.status}).`);
      }
      return await readBoundedText(response);
    } catch (error) {
      if (error instanceof MarketplaceStoreError) throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchJson<T>(input: Parameters<typeof fetchText>[0]): Promise<T> {
  const text = await fetchText(input);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new MarketplaceStoreError("Third-party source returned invalid JSON.", 502);
  }
}

export function skillBody(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n");
  const frontmatterEnd = normalized.startsWith("---\n") ? normalized.indexOf("\n---", 4) : -1;
  const body = (frontmatterEnd >= 0 ? normalized.slice(frontmatterEnd + 4) : normalized)
    .replace(/^\n+/, "")
    .trim();
  return body.length > 59_999 ? `${body.slice(0, 59_999)}…` : body;
}

async function readBoundedText(response: Response): Promise<string> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    throw new MarketplaceStoreError("Third-party source response exceeds the size limit.", 502);
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
    throw new MarketplaceStoreError("Third-party source response exceeds the size limit.", 502);
  }
  return text;
}
