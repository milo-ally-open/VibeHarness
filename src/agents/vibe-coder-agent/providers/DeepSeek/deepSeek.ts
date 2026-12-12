import {
  createServiceToken,
  definePlugin,
  type ModelProvider,
  type ServiceToken,
} from "@vibeharness/sdk";
import { z } from "zod";
import { OpenAICompatibleProvider } from "../OpenAI/openAICompatible.js";

const configSchema = z.object({
  apiKey: z.string().min(1).optional(),
  baseUrl: z.string().url().default("https://api.deepseek.com"),
  model: z.string().min(1).default("deepseek-flash"),
}).default({
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",
});

type DeepSeekConfig = z.infer<typeof configSchema>;

export interface DeepSeekModelProvider extends ModelProvider {
  readonly model: string;
}

export const DeepSeekModelToken: ServiceToken<DeepSeekModelProvider> = createServiceToken(
  "vibeharness.agent.model.deepseek",
);

class DeepSeekProvider extends OpenAICompatibleProvider implements DeepSeekModelProvider {
  readonly model: string;

  constructor(config: DeepSeekConfig) {
    super({
      id: "deepseek",
      name: "DeepSeek",
      baseUrl: config.baseUrl,
      ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
      models: [{
        id: config.model,
        displayName: config.model,
        contextWindow: 128_000,
        enabled: true,
      }],
    });
    this.model = config.model;
  }
}

export const deepSeek = definePlugin<DeepSeekConfig>({
  name: "@vibeharness/agent.deepseek",
  version: "0.1.0",
  configSchema,
  provides: [DeepSeekModelToken],
}, (context) => {
  context.provide(DeepSeekModelToken, new DeepSeekProvider(context.config));
});
