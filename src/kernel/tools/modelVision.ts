import type { ModelProvider } from "@vibeharness/sdk";

type Entry = { readonly expiresAt: number; readonly result: Promise<boolean> };

/** Shares concurrent capability lookups and refreshes after provider settings change. */
export class ModelVisionCache {
  readonly #entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  supports(provider: ModelProvider | undefined, modelId: string | undefined): Promise<boolean> {
    if (!provider) return Promise.resolve(false);
    const configured = process.env.VIBEHARNESS_DEFAULT_PROVIDER;
    const defaultProvider = configured === "openai" || configured === "anthropic" || configured === "google"
      ? configured : "deepseek";
    const key = modelId ?? `default:${defaultProvider}`;
    const cached = this.#entries.get(key);
    if (cached && cached.expiresAt > this.now()) return cached.result;
    this.#entries.delete(key);
    if (this.#entries.size >= 64) this.#entries.delete(this.#entries.keys().next().value!);
    const result: Promise<boolean> = (modelId
      ? provider.resolveModel(modelId)
      : provider.listModels().then((models) => models.find((model) => model.provider === defaultProvider)))
      .then((model) => model?.vision === true)
      .catch(() => {
        if (this.#entries.get(key)?.result === result) this.#entries.delete(key);
        return false;
      });
    this.#entries.set(key, { expiresAt: this.now() + 30_000, result });
    return result;
  }
}
