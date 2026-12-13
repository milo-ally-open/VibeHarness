import {
  CompactionUnavailableError,
  definePlugin,
  ModelProviderToken,
  type ModelEvent,
  type ModelInfo,
  type ModelProvider,
  type ModelRequest,
  type ModelRequestOptions,
} from "@vibeharness/sdk";
import { DeepSeekModelToken } from "./DeepSeek/deepSeek.js";
import { OpenAISubscriptionModelToken } from "./OpenAI/openAISubscription.js";
import { OpenAIResponsesProvider } from "./OpenAI/openAIResponses.js";
import { readProviderSettings } from "./OpenAI/providerSettings.js";

type ProviderName = "deepseek" | "openai";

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

  const match = /^(deepseek|openai)\/(.+)$/.exec(model);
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
      const provider = new OpenAIResponsesProvider(profile);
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
      const resolved = await new OpenAIResponsesProvider(profile).resolveModel(selection.model);
      return {
        ...resolved,
        id: modelId,
        provider: profile.name,
      };
    }

    const providerName = selection?.provider ?? this.#defaultProvider;
    const provider = this.#requireProvider(providerName);
    const resolved = await provider.resolveModel(selection?.model ?? modelId);
    return { ...resolved, id: `${providerName}/${resolved.id}`, provider: providerName };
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
      yield* new OpenAIResponsesProvider(profile).generate({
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
      return new OpenAIResponsesProvider(profile).compact({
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

export const modelRouter = definePlugin({
  name: "@vibeharness/agent.model-router",
  version: "0.1.0",
  optionalInject: [DeepSeekModelToken, OpenAISubscriptionModelToken],
  provides: [ModelProviderToken],
}, (context) => {
  const providers: RoutedProvider[] = [];
  if (context.has(DeepSeekModelToken)) {
    providers.push({ name: "deepseek", provider: context.get(DeepSeekModelToken) });
  }
  if (context.has(OpenAISubscriptionModelToken)) {
    providers.push({ name: "openai", provider: context.get(OpenAISubscriptionModelToken) });
  }
  const configuredDefault = process.env.VIBEHARNESS_DEFAULT_PROVIDER;
  const defaultProvider = configuredDefault === "openai" ? "openai" : "deepseek";
  context.provide(ModelProviderToken, new ModelRouter(providers, defaultProvider));
});
