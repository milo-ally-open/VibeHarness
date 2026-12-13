import { createHash } from "node:crypto";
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
import {
  appendOutcome,
  learningRootFor,
  learningRoots,
  readOutcomes,
  readState,
  recordEffect,
  writeState,
} from "./store.js";
import {
  buildOutcomeRecord,
  computeImplicitScore,
  isControlGroupHoldout,
  isUserCorrection,
  type TurnTrace,
} from "./signals.js";

export interface LearningService {
  beginTurn(input: { readonly sessionId: string; readonly userText: string }): Promise<{
    readonly turnIndex: number;
    readonly holdout: boolean;
  }>;
  endTurn(input: {
    readonly sessionId: string;
    readonly turnIndex: number;
    readonly status: "completed" | "error" | "aborted";
    readonly trace: TurnTrace;
    readonly recalledIds: readonly string[];
    readonly holdout: boolean;
  }): Promise<void>;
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

  const attribute = async (
    workspaceRoot: string,
    homeDirectory: string,
    ids: readonly string[],
    effect: "helped" | "hurt",
  ): Promise<void> => {
    for (const scope of ["project", "user"] as const) {
      const scopedIds = ids.filter((id) => id.startsWith(`${scope}:`));
      if (scopedIds.length === 0) continue;
      await recordEffect(
        learningRootFor(scope, workspaceRoot, homeDirectory),
        [...scopedIds],
        effect,
      );
    }
  };

  context.provide(LearningServiceToken, {
    async beginTurn(input) {
      if (!context.config.enabled) return { turnIndex: 0, holdout: false };
      const roots = learningRoots(workspace, homeDirectory);
      const outcomes = await readOutcomes(roots.project);
      const previous = outcomes
        .filter((outcome) => outcome.sessionId === input.sessionId)
        .at(-1);
      const state = await readState(roots.project);
      const sessionKey = createHash("sha256")
        .update(input.sessionId)
        .digest("hex")
        .slice(0, 32);
      const watermarkKey = `turn:${sessionKey}`;
      const lastOutcomeTurn = previous
        && Number.isSafeInteger(previous.turnIndex)
        && previous.turnIndex >= 0
        ? previous.turnIndex
        : 0;
      const savedWatermark = state.watermarks[watermarkKey];
      const lastSavedTurn = savedWatermark !== undefined
        && Number.isSafeInteger(savedWatermark)
        && savedWatermark >= 0
        ? savedWatermark
        : 0;
      const turnIndex = Math.max(
        lastOutcomeTurn,
        lastSavedTurn,
      ) + 1;
      await writeState(roots.project, {
        ...state,
        watermarks: { ...state.watermarks, [watermarkKey]: turnIndex },
      }).catch(() => undefined);

      if (previous?.recalledIds.length && isUserCorrection(input.userText)) {
        await attribute(workspace, homeDirectory, previous.recalledIds, "hurt")
          .catch(() => undefined);
      }

      return {
        turnIndex,
        holdout: isControlGroupHoldout(input.sessionId, turnIndex),
      };
    },
    async endTurn(input) {
      if (!context.config.enabled || input.turnIndex < 1) return;
      const roots = learningRoots(workspace, homeDirectory);
      const userCorrected = input.trace.userTexts.some(isUserCorrection);
      const outcome = buildOutcomeRecord({ ...input, userCorrected });

      try {
        await appendOutcome(roots.project, outcome);
        const score = computeImplicitScore({
          status: input.status,
          toolErrors: input.trace.toolErrors,
          userCorrected,
        });
        if (input.recalledIds.length > 0) {
          if (score > 0) {
            await attribute(workspace, homeDirectory, input.recalledIds, "helped");
          } else if (score < 0 && !input.holdout) {
            await attribute(workspace, homeDirectory, input.recalledIds, "hurt");
          }
        }
      } catch {
        // Learning outcomes must never fail a user turn.
      }
    },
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
