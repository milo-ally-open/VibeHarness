import type { IncomingMessage, ServerResponse } from "node:http";
import type { ModelProvider } from "@vibeharness/model";
import { readJson, sendJson } from "../Http/module.js";

const MAX_PROMPT_LENGTH = 12_000;
const MAX_OUTPUT_TOKENS = 2_048;
const POLISH_INSTRUCTIONS = [
  "Improve the user's task prompt so an AI coding agent can execute it clearly.",
  "Preserve the original intent, constraints, names, and language.",
  "Do not perform the task or add requirements that the user did not ask for.",
  "Return only the improved prompt, without a preface or explanation.",
].join(" ");

export async function handlePromptRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly provider: ModelProvider;
}): Promise<boolean> {
  const { request, response, provider } = input;
  if (request.method !== "POST" || request.url?.split("?", 1)[0] !== "/api/prompts/polish") {
    return false;
  }

  const body = await readJson(request);
  if (typeof body.text !== "string" || !body.text.trim()) {
    sendJson(response, 400, { error: "A non-empty prompt is required." });
    return true;
  }
  if (body.text.length > MAX_PROMPT_LENGTH) {
    sendJson(response, 413, { error: `Prompt text must be at most ${MAX_PROMPT_LENGTH} characters.` });
    return true;
  }
  if (body.model !== undefined && (typeof body.model !== "string" || body.model.length > 300)) {
    sendJson(response, 400, { error: "Invalid model id." });
    return true;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  try {
    let text = "";
    for await (const event of provider.generate({
      ...(typeof body.model === "string" ? { model: body.model } : {}),
      instructions: POLISH_INSTRUCTIONS,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      messages: [{ role: "user", content: body.text.trim() }],
    }, { signal: controller.signal })) {
      if (event.type === "text_delta") text += event.text;
      if (event.type === "error") throw event.error;
    }
    if (!text.trim()) throw new Error("The model returned an empty improved prompt.");
    sendJson(response, 200, { text: text.trim() });
  } catch (error) {
    sendJson(response, 502, {
      error: controller.signal.aborted
        ? "Prompt optimization timed out. Try again or shorten the prompt."
        : error instanceof Error ? error.message : String(error),
    });
  } finally {
    clearTimeout(timeout);
  }
  return true;
}
