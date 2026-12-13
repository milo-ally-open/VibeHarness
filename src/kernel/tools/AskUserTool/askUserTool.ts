import {
  createNumericToolProgram,
  createServiceToken,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ServiceToken,
  type ToolCatalog,
  type ToolExecutionContext,
} from "@vibeharness/sdk";
import { z } from "zod";

export interface AskUserQuestion {
  readonly question: string;
  readonly options: readonly string[];
  readonly descriptions?: readonly string[];
}

export interface AskUserRequest {
  readonly callId: string;
  readonly runId: string;
  readonly sessionId: string;
  readonly questions: readonly AskUserQuestion[];
  readonly signal?: AbortSignal;
}

export interface AskUserInteraction {
  request(input: AskUserRequest): Promise<readonly string[]>;
}

export const AskUserInteractionToken: ServiceToken<AskUserInteraction> = createServiceToken(
  "vibeharness.agent.ask-user-interaction",
);

export function askUserInteractionPlugin(
  request: AskUserInteraction["request"],
) {
  return definePlugin({
    name: "@vibeharness/agent.host-ask-user",
    version: "0.1.0",
    provides: [AskUserInteractionToken],
  }, (context) => {
    context.provide(AskUserInteractionToken, { request });
  });
}

const LABEL_KEYS = ["label", "text", "title", "value", "option", "name"] as const;
const DESCRIPTION_KEYS = ["description", "detail", "hint", "desc", "note", "explanation"] as const;

function firstText(
  record: Record<string, unknown>,
  keys: readonly string[],
  limit: number,
): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, limit);
    if (typeof value === "number") return String(value);
  }
  return "";
}

export function askOptionLabel(raw: unknown, limit = 120): string {
  if (typeof raw === "string") return raw.trim().slice(0, limit);
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  return firstText(raw as Record<string, unknown>, LABEL_KEYS, limit);
}

export function askOptionDescription(raw: unknown, limit = 200): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  return firstText(raw as Record<string, unknown>, DESCRIPTION_KEYS, limit);
}

export function normalizeAskQuestions(raw: {
  readonly questions?: unknown;
  readonly question?: unknown;
  readonly options?: unknown;
}, maxQuestions = 4): AskUserQuestion[] {
  const entries: unknown[] = Array.isArray(raw.questions)
    ? raw.questions.slice(0, maxQuestions)
    : typeof raw.question === "string" && raw.question.trim()
      ? [raw]
      : [];

  return entries.flatMap((entry) => {
    const record = (entry ?? {}) as { question?: unknown; options?: unknown };
    const question = typeof record.question === "string"
      ? record.question.trim().slice(0, 500)
      : "";
    if (!question) return [];

    const options: string[] = [];
    const descriptions: string[] = [];
    for (const option of Array.isArray(record.options) ? record.options.slice(0, 4) : []) {
      const label = askOptionLabel(option);
      if (!label) continue;
      options.push(label);
      descriptions.push(askOptionDescription(option));
    }
    return [{
      question,
      options,
      ...(descriptions.some(Boolean) ? { descriptions } : {}),
    }];
  });
}

const inputSchema = z.object({
  questions: z.array(z.unknown()).optional(),
  question: z.string().optional(),
  options: z.unknown().optional(),
  // ReAct injects the provider call id; it is removed from the schema shown to the model.
  callId: z.string().optional(),
});

function unanswered(questions: readonly AskUserQuestion[]): string[] {
  return questions.map(() => "（未回答）");
}

function formatAnswers(questions: readonly AskUserQuestion[], answers: readonly string[]): string {
  return questions.map((item, index) =>
    `${index + 1}. ${item.question}\n   → ${answers[index]?.trim() || "（未回答）"}`,
  ).join("\n");
}

function normalizedInput(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export const askUser = definePlugin({
  name: "@vibeharness/agent.ask-user",
  version: "0.1.0",
  inject: [ToolCatalogToken, AskUserInteractionToken],
}, (context) => {
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const interaction = context.get(AskUserInteractionToken);
  const questionCountProgram = createNumericToolProgram({
    toolId: "ask_user",
    operation: "set_max_questions",
    setting: "maxQuestions",
    initialValue: 4,
    minimum: 1,
    maximum: 4,
    constraints: [
      "Ask at most 1 through 4 questions in one request; each question keeps its existing option and text bounds.",
      "The host interaction, call identity, and cancellation handling cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "ask_user",
      description: [
        "Ask the user concise clarification questions when ambiguity could change the result.",
        "Ask up to four questions at once, with up to four options per question.",
        "Do not ask about details that can be safely inferred or handled with a reversible default.",
      ].join(" "),
      inputSchema,
      permissions: ["user:input"],
      readOnly: true,
    },
    async execute(input, execution: ToolExecutionContext) {
      const values = normalizedInput(input);
      const callId = typeof values.callId === "string" ? values.callId : "";
      if (!callId) {
        return { content: "ask_user requires an Agent loop that supplies the tool call id.", isError: true };
      }
      let questions = normalizeAskQuestions(values, questionCountProgram.value());
      if (questions.length === 0) {
        questions = [{ question: "请补充说明你的需求", options: [] }];
      }
      const request: AskUserRequest = {
        callId,
        runId: execution.runId,
        sessionId: execution.sessionId,
        questions,
        ...(execution.signal === undefined ? {} : { signal: execution.signal }),
      };
      const answers = await interaction.request(request).catch((error: unknown) => {
        if (execution.signal?.aborted) return unanswered(questions);
        throw error;
      });
      return { content: formatAnswers(questions, answers) };
    },
    program: questionCountProgram.program,
    commitCandidate: questionCountProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
