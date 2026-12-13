import {
  ModelProviderToken,
  createServiceToken,
  definePlugin,
  type ModelProvider,
  type ServiceToken,
} from "@vibeharness/sdk";
import { homedir } from "node:os";
import { z } from "zod";
import { learnFromTurn, type LearningTurnInput, type LearningTurnResult } from "./learner.js";

export interface LearningService {
  afterTurn(input: Omit<LearningTurnInput, "provider"> & {
    readonly provider?: ModelProvider;
  }): Promise<LearningTurnResult | undefined>;
}

export const LearningServiceToken: ServiceToken<LearningService> = createServiceToken(
  "vibeharness.agent.learning",
);

const configSchema = z.object({
  enabled: z.boolean().default(process.env.VIBEHARNESS_SELF_LEARNING === "1"),
  workspaceRoot: z.string().min(1).optional(),
  homeDirectory: z.string().min(1).optional(),
  maxSkills: z.number().int().positive().max(200).default(20),
  dailyBudget: z.number().int().nonnegative().max(1_000).default(40),
});

export const learning = definePlugin({
  name: "@vibeharness/agent.learning",
  version: "0.1.0",
  configSchema,
  inject: [ModelProviderToken],
  provides: [LearningServiceToken],
}, (context) => {
  const workspace = context.config.workspaceRoot
    ?? process.env.VIBEHARNESS_WORKSPACE_ROOT
    ?? process.cwd();
  const homeDirectory = context.config.homeDirectory ?? homedir();
  const provider = context.get(ModelProviderToken);
  let busy = false;

  context.provide(LearningServiceToken, {
    async afterTurn(input) {
      if (!context.config.enabled || busy || input.signal?.aborted) return undefined;
      busy = true;
      try {
        return await learnFromTurn({
          ...input,
          provider: input.provider ?? provider,
        }, {
          workspace,
          homeDirectory,
          maxSkills: context.config.maxSkills,
          dailyBudget: context.config.dailyBudget,
        });
      } catch {
        // Learning is a background enhancement; failure cannot fail a user turn.
        return undefined;
      } finally {
        busy = false;
      }
    },
  });
});
