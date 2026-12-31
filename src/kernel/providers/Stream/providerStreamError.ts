import { isContextOverflowError, ProviderError, type ProviderErrorKind } from "@vibeharness/sdk";

export type ProviderStreamErrorSource = "google" | "anthropic" | "openai" | "deepseek";

const STATUS_BY_PROVIDER_CODE: Readonly<Record<ProviderStreamErrorSource, Readonly<Record<string, number>>>> = {
  google: {
    RESOURCE_EXHAUSTED: 429,
    UNAVAILABLE: 503,
    UNAUTHENTICATED: 401,
    PERMISSION_DENIED: 403,
    DEADLINE_EXCEEDED: 408,
    INVALID_ARGUMENT: 400,
    FAILED_PRECONDITION: 400,
    NOT_FOUND: 404,
    ALREADY_EXISTS: 409,
    ABORTED: 409,
    OUT_OF_RANGE: 400,
    UNIMPLEMENTED: 501,
    INTERNAL: 500,
    DATA_LOSS: 500,
  },
  anthropic: {
    rate_limit_error: 429,
    overloaded_error: 529,
    authentication_error: 401,
    permission_error: 403,
    invalid_request_error: 400,
    request_too_large: 413,
    not_found_error: 404,
    api_error: 500,
  },
  openai: {
    rate_limit_exceeded: 429,
    insufficient_quota: 429,
    server_error: 500,
    context_length_exceeded: 400,
    invalid_prompt: 400,
    invalid_request_error: 400,
    authentication_error: 401,
    invalid_api_key: 401,
    permission_error: 403,
    model_not_found: 404,
  },
  deepseek: {
    rate_limit_error: 429,
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function httpStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599
    ? value
    : undefined;
}

function isGoogleDailyQuotaFailure(error: Record<string, unknown> | undefined): boolean {
  if (!Array.isArray(error?.details)) return false;
  return error.details.some((detail) => {
    if (!isRecord(detail) || typeof detail["@type"] !== "string"
      || !detail["@type"].endsWith("google.rpc.QuotaFailure")
      || !Array.isArray(detail.violations)) return false;
    return detail.violations.some((violation) => {
      if (!isRecord(violation)) return false;
      const quotaId = typeof violation.quotaId === "string"
        ? violation.quotaId
        : typeof violation.quota_id === "string" ? violation.quota_id : "";
      const quotaMetric = typeof violation.quotaMetric === "string"
        ? violation.quotaMetric
        : typeof violation.quota_metric === "string" ? violation.quota_metric : "";
      const identifiers = `${quotaId} ${quotaMetric}`.toLowerCase().replace(/[^a-z0-9]/gu, "");
      return identifiers.includes("perday")
        && (identifiers.includes("request") || identifiers.includes("token"));
    });
  });
}

function kindForStatus(status: number, message: string): ProviderErrorKind {
  if (status === 413 || (status === 400 && isContextOverflowError(message))) return "overflow";
  if (status === 401 || status === 403) return "auth";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server";
  return "invalid_request";
}

/** Normalize provider-specific SSE error envelopes into the runtime's retryable error contract. */
export function providerStreamError(
  source: ProviderStreamErrorSource,
  error: unknown,
  fallbackMessage: string,
  responseStatus?: number,
): ProviderError {
  const record = isRecord(error) ? error : undefined;
  const message = typeof record?.message === "string" && record.message.trim()
    ? record.message
    : fallbackMessage;
  const directStatus = httpStatus(record?.code) ?? httpStatus(record?.status) ?? httpStatus(responseStatus);
  const providerCode = source === "google"
    ? (typeof record?.status === "string" ? record.status : "")
    : source === "anthropic"
      ? (typeof record?.type === "string" ? record.type : "")
      : (typeof record?.code === "string" ? record.code : typeof record?.type === "string" ? record.type : "");
  const mappedStatus = STATUS_BY_PROVIDER_CODE[source][providerCode];
  const status = directStatus ?? mappedStatus;
  const codeKind = (source === "openai" && providerCode === "insufficient_quota")
    || (source === "deepseek" && directStatus === 402)
    ? "quota"
    : source === "google" && status === 429 && isGoogleDailyQuotaFailure(record)
      ? "quota"
    : undefined;
  const kind = codeKind ?? (status === undefined
    ? isContextOverflowError(`${providerCode} ${message}`) ? "overflow" : "unknown"
    : kindForStatus(status, `${providerCode} ${message}`));

  return new ProviderError(kind, message, status === undefined ? {} : { status });
}

/** Normalize a provider's non-success HTTP response while preserving its structured error code. */
export function providerResponseError(
  source: ProviderStreamErrorSource,
  responseStatus: number,
  body: string,
  fallbackMessage: string,
  requestId?: string | null,
): ProviderError {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    payload = undefined;
  }
  const record = isRecord(payload) ? payload : undefined;
  const envelope = isRecord(record?.error) ? record.error : record;
  const detail = typeof envelope?.message === "string" && envelope.message.trim()
    ? undefined
    : typeof record?.error === "string" && record.error.trim()
      ? record.error.trim().slice(0, 1_000)
      : typeof record?.detail === "string" && record.detail.trim()
        ? record.detail.trim().slice(0, 1_000)
        : typeof record?.message === "string" && record.message.trim()
          ? record.message.trim().slice(0, 1_000)
          : body.trim().slice(0, 1_000) || undefined;
  const error = providerStreamError(
    source,
    envelope,
    detail === undefined ? fallbackMessage : `${fallbackMessage} ${detail}`,
    responseStatus,
  );
  const id = requestId?.trim().replace(/[\r\n]+/g, " ").slice(0, 200);
  if (!id) return error;
  return new ProviderError(
    error.kind,
    `${error.message} (request ID: ${id})`,
    error.status === undefined ? {} : { status: error.status },
  );
}
