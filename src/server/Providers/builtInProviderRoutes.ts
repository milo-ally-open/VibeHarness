import type { IncomingMessage, ServerResponse } from "node:http";
import type { BuiltInManagedProvider, ReasoningSummaryMode } from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";

const REASONING_SUMMARIES = ["none", "auto", "concise", "detailed"] as const;

export type BuiltInRouteProvider = Pick<
  BuiltInManagedProvider,
  "clearApiKey" | "getProfile" | "listModels" | "setApiKey" | "updateReasoningSettings"
> & Partial<Pick<BuiltInManagedProvider, "signIn" | "signOut">>;

export async function handleBuiltInProviderRoutes(input: {
  readonly vendor: "openai" | "google" | "anthropic" | "deepseek";
  readonly label: string;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly provider: BuiltInRouteProvider;
  readonly requireReasoningSummary?: boolean;
  readonly preserveNullProfile?: boolean;
}): Promise<boolean> {
  const {
    vendor,
    label,
    request,
    response,
    pathname,
    provider,
    requireReasoningSummary = false,
    preserveNullProfile = false,
  } = input;
  const base = `/api/${vendor}`;

  if (request.method === "GET" && pathname === `${base}/profile`) {
    const profile = await provider.getProfile();
    sendJson(response, 200, {
      profile: profile ?? (preserveNullProfile ? undefined : {
        connected: false,
        authMode: "none",
        hasApiKey: false,
        supportsOAuth: Boolean(provider.signIn),
      }),
    });
    return true;
  }

  if (request.method === "POST" && pathname === `${base}/sign-in`) {
    if (!provider.signIn) {
      sendJson(response, 400, { error: `${label} does not support OAuth sign-in.` });
      return true;
    }
    sendJson(response, 200, { profile: await provider.signIn() });
    return true;
  }

  if (request.method === "POST" && pathname === `${base}/sign-out`) {
    if (!provider.signOut) {
      sendJson(response, 400, { error: `${label} does not support OAuth sign-out.` });
      return true;
    }
    await provider.signOut();
    const profile = await provider.getProfile();
    sendJson(response, 200, {
      signedOut: true,
      ...(profile ? { profile } : {}),
    });
    return true;
  }

  if (request.method === "POST" && pathname === `${base}/api-key`) {
    const body = await readJson(request);
    if (typeof body.apiKey !== "string" || !body.apiKey.trim()) {
      sendJson(response, 400, { error: `A non-empty ${label} API key is required.` });
      return true;
    }
    sendJson(response, 200, { profile: await provider.setApiKey(body.apiKey) });
    return true;
  }

  if (request.method === "DELETE" && pathname === `${base}/api-key`) {
    const profile = await provider.clearApiKey();
    sendJson(response, 200, {
      profile: profile ?? {
        connected: false,
        authMode: "none",
        hasApiKey: false,
        supportsOAuth: Boolean(provider.signIn),
      },
    });
    return true;
  }

  if (request.method === "POST" && pathname === `${base}/reasoning`) {
    const body = await readJson(request);
    const validEffort = typeof body.reasoningEffort === "string" && body.reasoningEffort.length <= 50;
    const summaryValid = body.reasoningSummary === undefined
      ? !requireReasoningSummary
      : typeof body.reasoningSummary === "string"
        && REASONING_SUMMARIES.includes(body.reasoningSummary as ReasoningSummaryMode);
    if (!validEffort || !summaryValid) {
      sendJson(response, 400, {
        error: "A reasoning effort and supported summary level are required.",
      });
      return true;
    }
    const profile = await provider.updateReasoningSettings({
      reasoningEffort: body.reasoningEffort as string,
      ...(typeof body.reasoningSummary === "string"
        ? { reasoningSummary: body.reasoningSummary as ReasoningSummaryMode }
        : {}),
    });
    sendJson(response, 200, { profile });
    return true;
  }

  if (request.method === "GET" && pathname === `${base}/models`) {
    const models = await provider.listModels();
    sendJson(response, 200, {
      models: models.map((model) => ({
        ...model,
        id: `${vendor}/${model.id}`,
        provider: vendor,
      })),
    });
    return true;
  }

  return false;
}
