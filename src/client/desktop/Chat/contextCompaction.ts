import { translate } from "../I18n/i18n.js";

export function isTransientCompactionTransportFailure(error: unknown): boolean {
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);

    const record = typeof current === "object"
      ? current as { readonly status?: unknown; readonly message?: unknown; readonly cause?: unknown }
      : undefined;
    const message = current instanceof Error
      ? current.message
      : typeof record?.message === "string" ? record.message : String(current);
    // A response from the BFF is authoritative. Retry only gateway failures;
    // a provider reset inside HTTP 500 must take the local-compaction path,
    // not repeat the same upstream request eight times.
    if (typeof record?.status === "number") {
      if ([502, 503, 504].includes(record.status)) return true;
      if (record.status < 200 || record.status >= 400) return false;
    }
    if (/ECONNRESET|ECONNREFUSED|EPIPE|socket|failed to fetch|network error|fetch failed|unexpected end of (?:json|input)|incomplete (?:json|response|body)|premature (?:close|eof)|connection (?:closed|reset)/i.test(message)) return true;
    if (record?.cause) pending.push(record.cause);
    if (current instanceof AggregateError) pending.push(...current.errors);
  }
  return false;
}

export function isProviderCompactionTransportFailure(error: unknown): boolean {
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    const record = typeof current === "object"
      ? current as { readonly status?: unknown; readonly message?: unknown; readonly cause?: unknown }
      : undefined;
    const message = current instanceof Error
      ? current.message
      : typeof record?.message === "string" ? record.message : String(current);
    const transportFailure = /ECONNRESET|ECONNREFUSED|EPIPE|socket|failed to fetch|network error|fetch failed|unexpected end of (?:json|input)|incomplete (?:json|response|body)|premature (?:close|eof)|connection (?:closed|reset)/i
      .test(message);
    if ((record?.status === undefined
      || (typeof record.status === "number" && [500, 502, 503, 504].includes(record.status)))
      && transportFailure) {
      return true;
    }
    if (record?.cause) pending.push(record.cause);
    if (current instanceof AggregateError) pending.push(...current.errors);
  }
  return false;
}

export function formatManualCompactionError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (isTransientCompactionTransportFailure(error)
    || isProviderCompactionTransportFailure(error)) {
    return translate("compaction.transportError", { detail });
  }
  return detail;
}

/**
 * A provider reset can arrive either as an HTTP 500 from the Agent BFF or as a
 * dropped loopback socket. In both cases switch to local extraction. Manual
 * compaction may start on that path directly; if a local request races a
 * backend restart, retry only the local path and never replay provider work.
 */
export async function requestManualCompaction<T>(
  request: (local: boolean) => Promise<T>,
  options: {
    readonly delay?: (milliseconds: number) => Promise<void>;
    readonly retries?: number;
    /** Skip the provider endpoint and use the server's deterministic local extract. */
    readonly localOnly?: boolean;
  } = {},
): Promise<T> {
  const retries = Math.max(0, Math.trunc(options.retries ?? 7));
  const delay = options.delay ?? ((milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let local = options.localOnly ?? false;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await request(local);
    } catch (error) {
      if (!local && (
        isProviderCompactionTransportFailure(error)
        // A dropped loopback response cannot tell the client whether the
        // provider or the BFF socket reset. Switch to the deterministic local
        // endpoint immediately; retrying the provider endpoint just repeats
        // the same failing request and can leave compaction unusable.
        || isTransientCompactionTransportFailure(error)
      )) {
        local = true;
        lastError = error;
      } else if (local && (
        isTransientCompactionTransportFailure(error)
        // Once `local=1` is requested the BFF must not contact the model
        // provider. A 500 carrying a socket reset is therefore a transient
        // failure in the local fallback path and can be retried safely.
        || isProviderCompactionTransportFailure(error)
      )) {
        lastError = error;
      } else if (!local && isTransientCompactionTransportFailure(error)) {
        lastError = error;
      } else {
        throw error;
      }

      if (attempt >= retries) throw lastError;
      await delay(Math.min(500 * (2 ** attempt), 4_000));
    }
  }

  throw lastError ?? new Error(translate("compaction.incomplete"));
}
