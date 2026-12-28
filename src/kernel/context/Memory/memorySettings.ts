import { createServiceToken, definePlugin, type ServiceToken } from "@vibeharness/sdk";
import { z } from "zod";

export interface MemorySettings {
  readonly enabled: boolean;
  readonly autoExtract: boolean;
}

export interface MemorySettingsService {
  getSettings(): MemorySettings;
  setSettings(settings: MemorySettings): MemorySettings;
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = Object.freeze({
  enabled: true,
  autoExtract: true,
});

export const MemorySettingsServiceToken: ServiceToken<MemorySettingsService> =
  createServiceToken("vibeharness.agent.memory-settings");

const configSchema = z.object({
  enabled: z.boolean().default(DEFAULT_MEMORY_SETTINGS.enabled),
  autoExtract: z.boolean().default(DEFAULT_MEMORY_SETTINGS.autoExtract),
});

export const memorySettings = definePlugin({
  name: "@vibeharness/agent.memory-settings",
  version: "0.1.0",
  configSchema,
  provides: [MemorySettingsServiceToken],
}, (context) => {
  let settings: MemorySettings = Object.freeze({
    enabled: context.config.enabled,
    autoExtract: context.config.autoExtract,
  });
  context.provide(MemorySettingsServiceToken, {
    getSettings: () => ({ ...settings }),
    setSettings(next) {
      settings = Object.freeze({ enabled: next.enabled, autoExtract: next.autoExtract });
      return { ...settings };
    },
  });
});

export function memoryIsEnabled(service?: MemorySettingsService): boolean {
  return service?.getSettings().enabled ?? DEFAULT_MEMORY_SETTINGS.enabled;
}
