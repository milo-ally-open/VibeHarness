import { isContextOverflowError, ProviderError, type ProviderErrorKind } from "@vibeharness/sdk";

export type ProviderStreamErrorSource = "google" | "anthropic" | "openai";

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
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function httpStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599
    ? value
    : undefined;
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
): ProviderError {
  const record = isRecord(error) ? error : undefined;
  const message = typeof record?.message === "string" && record.message.trim()
    ? record.message
    : fallbackMessage;
  const directStatus = httpStatus(record?.code) ?? httpStatus(record?.status);
  const providerCode = source === "google"
    ? (typeof record?.status === "string" ? record.status : "")
    : source === "anthropic"
      ? (typeof record?.type === "string" ? record.type : "")
      : (typeof record?.code === "string" ? record.code : typeof record?.type === "string" ? record.type : "");
  const mappedStatus = STATUS_BY_PROVIDER_CODE[source][providerCode];
  const status = directStatus ?? mappedStatus;
  const kind = status === undefined
    ? isContextOverflowError(`${providerCode} ${message}`) ? "overflow" : "unknown"
    : kindForStatus(status, `${providerCode} ${message}`);

  return new ProviderError(kind, message, status === undefined ? {} : { status });
}
