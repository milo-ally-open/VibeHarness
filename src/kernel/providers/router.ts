import {
  CompactionUnavailableError,
  definePlugin,
  ModelProviderToken,
  ModelFallbackPolicyToken,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
  type ModelFallbackCandidate,
} from "@vibeharness/sdk";
import { AnthropicModelToken } from "./Anthropic/anthropic.js";
import { DeepSeekModelToken, DeepSeekProvider } from "./DeepSeek/deepSeek.js";
import { GoogleModelToken } from "./Google/google.js";
import { OpenAISubscriptionModelToken } from "./OpenAI/openAISubscription.js";
import { OpenAIResponsesProvider } from "./OpenAI/openAIResponses.js";
import { readProviderSettings } from "./OpenAI/providerSettings.js";
import { resolveModelReasoningCapabilities } from "./modelCapabilities.js";

type ProviderName = "deepseek" | "openai" | "anthropic" | "google";

type RoutedProvider = {
  readonly name: ProviderName;
  readonly provider: ModelProvider;
};

type ProviderSelection = {
  readonly provider: ProviderName | "custom";
  readonly model: string;
  readonly profileId?: string;
};

function parseSelection(model: string): ProviderSelection | undefined {
  const customMatch = /^custom\/([^/]+)\/(.+)$/.exec(model);
  if (customMatch) {
    return {
      provider: "custom",
      profileId: customMatch[1]!,
      model: customMatch[2]!,
    };
  }

  const match = /^(deepseek|openai|anthropic|google)\/(.+)$/.exec(model);
  if (!match) return undefined;
  return { provider: match[1] as ProviderName, model: match[2]! };
}

class ModelRouter implements ModelProvider {
  readonly id = "vibeharness.model-router";
  readonly #providers: ReadonlyMap<ProviderName, ModelProvider>;
  readonly #defaultProvider: ProviderName;

  constructor(providers: readonly RoutedProvider[], defaultProvider: ProviderName) {
    this.#providers = new Map(providers.map(({ name, provider }) => [name, provider]));
    this.#defaultProvider = defaultProvider;
  }

  async listModels(): Promise<readonly ModelInfo[]> {
    const configured = [...this.#providers].map(async ([providerName, provider]) => {
      try {
        const models = await provider.listModels();
        return models.map((model) => ({
          ...model,
          id: `${providerName}/${model.id}`,
          provider: providerName,
        }));
      } catch {
        return [];
      }
    });

    const custom = readProviderSettings().then((profiles) => profiles.flatMap((profile) => {
      const provider = configuredProvider(profile);
      return profile.models
        .filter((model) => model.enabled)
        .map((model) => ({
          id: `custom/${profile.id}/${model.id}`,
          displayName: model.displayName ?? model.id,
          provider: profile.name,
          supportsTools: true,
          contextWindow: model.contextWindow,
          ...(model.maxOutputTokens === undefined
            ? {}
            : { maxOutputTokens: model.maxOutputTokens }),
          ...(model.vision === undefined ? {} : { vision: model.vision }),
          ...resolveModelReasoningCapabilities(model.id, model),
        } satisfies ModelInfo));
    }));

    return (await Promise.all([...configured, custom])).flat();
  }

  async resolveModel(modelId: string): Promise<ModelInfo> {
    const selection = parseSelection(modelId);
    if (selection?.provider === "custom") {
      const profile = (await readProviderSettings())
        .find((candidate) => candidate.id === selection.profileId);
      if (!profile) throw new Error(`Custom model provider '${selection.profileId}' was not found.`);
      const configuredModel = profile.models.find((model) => model.id === selection.model && model.enabled);
      if (!configuredModel) throw new Error(`Custom model '${selection.model}' is not enabled for provider '${profile.name}'.`);
      const resolved = await configuredProvider(profile, selection.model).resolveModel(selection.model);
      return {
        ...resolved,
        id: modelId,
        provider: profile.name,
        contextWindow: configuredModel.contextWindow,
        ...(configuredModel.maxOutputTokens === undefined ? {} : { maxOutputTokens: configuredModel.maxOutputTokens }),
        ...(configuredModel.vision === undefined ? {} : { vision: configuredModel.vision }),
        ...(configuredModel.reasoningEffort === undefined ? {} : { reasoningEffort: configuredModel.reasoningEffort }),
        ...(configuredModel.reasoningSummary === undefined ? {} : { reasoningSummary: configuredModel.reasoningSummary }),
        ...resolveModelReasoningCapabilities(selection.model, configuredModel),
      };
    }

    const providerName = selection?.provider ?? this.#defaultProvider;
    const provider = this.#requireProvider(providerName);
    const resolved = await provider.resolveModel(selection?.model ?? modelId);
    return { ...resolved, id: `${providerName}/${resolved.id}`, provider: providerName };
  }

  async fallbackCandidates(input: {
    readonly request: ModelRequest;
    readonly currentModel: string;
    readonly triedModels: readonly string[];
  }): Promise<readonly ModelFallbackCandidate[]> {
    const currentSelection = parseSelection(input.currentModel);
    const currentProvider = currentSelection?.provider === "custom"
      ? `custom/${currentSelection.profileId}`
      : currentSelection?.provider ?? this.#defaultProvider;
    const currentInfo = await this.resolveModel(input.currentModel).catch(() => undefined);
    const needsVision = input.request.messages.some((message) => (message.images?.length ?? 0) > 0);
    const needsTools = (input.request.tools?.length ?? 0) > 0;
    const needsWebSearch = input.request.tools?.some((tool) => tool.name === "web_search") ?? false;
    const tried = new Set(input.triedModels);
    const candidates: ModelFallbackCandidate[] = [];

    for (const [providerName, provider] of this.#providers) {
      if (providerName === currentProvider) continue;
      if (needsWebSearch) {
        const searchProvider = provider as ModelProvider & {
          supportsWebSearch?: () => boolean | Promise<boolean>;
        };
        if (!searchProvider.supportsWebSearch || !(await searchProvider.supportsWebSearch())) continue;
      }
      const models = await provider.listModels().catch(() => []);
      for (const model of models) {
        const id = `${providerName}/${model.id}`;
        if (tried.has(id)) continue;
        if (!compatibleFallback(model, currentInfo, needsTools, needsVision, input.request.maxOutputTokens)) continue;
        candidates.push({ model: id, provider: providerName });
      }
    }

    const profiles = await readProviderSettings().catch(() => []);
    for (const profile of profiles) {
      const providerId = `custom/${profile.id}`;
      if (providerId === currentProvider || needsWebSearch) continue;
      for (const model of profile.models) {
        if (!model.enabled) continue;
        const id = `${providerId}/${model.id}`;
        if (tried.has(id)) continue;
        const info: ModelInfo = {
          id,
          displayName: model.displayName ?? model.id,
          provider: profile.name,
          supportsTools: true,
          contextWindow: model.contextWindow,
          ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
          ...(model.vision === undefined ? {} : { vision: model.vision }),
        };
        if (!compatibleFallback(info, currentInfo, needsTools, needsVision, input.request.maxOutputTokens)) continue;
        candidates.push({ model: id, provider: profile.name });
      }
    }

    return candidates;
  }

  async getCompactionReplayIdentity(modelId?: string): Promise<string | undefined> {
    const selection = modelId === undefined ? undefined : parseSelection(modelId);
    if (selection?.provider === "custom") {
      const profile = (await readProviderSettings())
        .find((candidate) => candidate.id === selection.profileId);
      if (!profile) return undefined;
      return new OpenAIResponsesProvider(profile)
        .getCompactionReplayIdentity(selection.model);
    }

    const providerName = selection?.provider ?? this.#defaultProvider;
    const provider = this.#providers.get(providerName);
    if (!provider) return undefined;
    return provider.getCompactionReplayIdentity?.(selection?.model ?? modelId);
  }

  async *generate(request: ModelRequest, options?: ModelRequestOptions): AsyncIterable<ModelEvent> {
    const selection = request.model === undefined ? undefined : parseSelection(request.model);
    if (selection?.provider === "custom") {
      const profile = (await readProviderSettings())
        .find((candidate) => candidate.id === selection.profileId);
      if (!profile) throw new Error(`Custom model provider '${selection.profileId}' was not found.`);
      yield* configuredProvider(profile, selection.model).generate({
        ...request,
        model: selection.model,
      }, options);
      return;
    }

    const providerName = selection?.provider ?? this.#defaultProvider;
    const provider = this.#requireProvider(providerName);
    const routedRequest = {
      ...request,
      ...(selection ? { model: selection.model } : {}),
    };
    yield* provider.generate(routedRequest, options);
  }

  async compact(request: ModelRequest, options?: ModelRequestOptions) {
    const selection = request.model === undefined ? undefined : parseSelection(request.model);
    if (selection?.provider === "custom") {
      const profile = (await readProviderSettings())
        .find((candidate) => candidate.id === selection.profileId);
      if (!profile) throw new CompactionUnavailableError(`Custom provider '${selection.profileId}' was not found.`);
      const provider = configuredProvider(profile, selection.model);
      if (!provider.compact) throw new CompactionUnavailableError(`${profile.name} does not expose native compaction.`);
      return provider.compact({
        ...request,
        model: selection.model,
      }, options);
    }
    const providerName = selection?.provider ?? this.#defaultProvider;
    const provider = this.#requireProvider(providerName);
    if (!provider.compact) {
      throw new CompactionUnavailableError(`${providerName} does not expose native compaction.`);
    }
    return provider.compact({
      ...request,
      ...(selection === undefined ? {} : { model: selection.model }),
    }, options);
  }

  #requireProvider(name: ProviderName): ModelProvider {
    const provider = this.#providers.get(name);
    if (!provider) {
      throw new Error(`Model provider '${name}' is not configured. Check the harness provider plugins.`);
    }
    return provider;
  }
}

function configuredProvider(
  profile: Awaited<ReturnType<typeof readProviderSettings>>[number],
  modelId?: string,
): ModelProvider {
  if (profile.apiFormat === "anthropic-messages") {
    const selected = profile.models.find((model) => model.id === modelId && model.enabled);
    return new DeepSeekProvider({
      apiKey: profile.apiKey,
      baseUrl: profile.baseUrl,
      model: modelId ?? profile.models.find((model) => model.enabled)?.id ?? profile.models[0]!.id,
      supportsVision: selected?.vision ?? true,
      useStoredProfile: false,
    });
  }
  return new OpenAIResponsesProvider(profile);
}

export const modelRouter = definePlugin({
  name: "@vibeharness/agent.model-router",
  version: "0.1.0",
  optionalInject: [DeepSeekModelToken, OpenAISubscriptionModelToken, AnthropicModelToken, GoogleModelToken],
  provides: [ModelProviderToken, ModelFallbackPolicyToken],
}, (context) => {
  const providers: RoutedProvider[] = [];
  if (context.has(DeepSeekModelToken)) {
    providers.push({ name: "deepseek", provider: context.get(DeepSeekModelToken) });
  }
  if (context.has(OpenAISubscriptionModelToken)) {
    providers.push({ name: "openai", provider: context.get(OpenAISubscriptionModelToken) });
  }
  if (context.has(AnthropicModelToken)) {
    providers.push({ name: "anthropic", provider: context.get(AnthropicModelToken) });
  }
  if (context.has(GoogleModelToken)) {
    providers.push({ name: "google", provider: context.get(GoogleModelToken) });
  }
  const configuredDefault = process.env.VIBEHARNESS_DEFAULT_PROVIDER;
  const defaultProvider: ProviderName = configuredDefault === "openai"
    || configuredDefault === "anthropic"
    || configuredDefault === "google"
    ? configuredDefault
    : "deepseek";
  const router = new ModelRouter(providers, defaultProvider);
  let fallbackEnabled = process.env.VIBEHARNESS_PROVIDER_FALLBACK === "true";
  context.provide(ModelProviderToken, router);
  context.provide(ModelFallbackPolicyToken, {
    enabled: () => fallbackEnabled,
    setEnabled: (enabled) => { fallbackEnabled = enabled; },
    candidates: (input) => router.fallbackCandidates(input),
  });
});

function compatibleFallback(
  candidate: ModelInfo,
  current: ModelInfo | undefined,
  needsTools: boolean,
  needsVision: boolean,
  maxOutputTokens: number | undefined,
): boolean {
  if (needsTools && candidate.supportsTools === false) return false;
  if (needsVision && candidate.vision !== true) return false;
  if (current?.contextWindow !== undefined
    && (candidate.contextWindow === undefined
      || candidate.contextWindow < current.contextWindow)) return false;
  if (maxOutputTokens !== undefined && (candidate.maxOutputTokens === undefined
    || candidate.maxOutputTokens < maxOutputTokens)) return false;
  return true;
}
