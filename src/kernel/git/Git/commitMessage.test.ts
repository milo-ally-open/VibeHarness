import { expect, test } from "bun:test";
import type { ModelProvider, ModelRequest } from "@vibeharness/sdk";
import {
  buildCommitPrompt,
  cleanCommitMessage,
  generateCommitMessage,
  summarizeCommitPatch,
} from "./commitMessage.js";

function createProvider(outputs: string[], requests: ModelRequest[]): ModelProvider {
  return {
    id: "commit-message-test-provider",
    async listModels() { return []; },
    async resolveModel(model) {
      return { id: model, displayName: model, provider: this.id };
    },
    async *generate(request) {
      requests.push(request);
      yield { type: "text_delta", text: outputs.shift() ?? "" };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
}

test("commit prompt uses recent style and bounded staged content while dropping build noise", () => {
  const patch = [
    "diff --git a/src/main.ts b/src/main.ts",
    "@@ -1 +1 @@",
    "-const oldValue = 1;",
    "+const newValue = 2;",
    "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
    "+large generated lock change",
    "diff --git a/build/app.js b/build/app.js",
    "+generated output",
  ].join("\n");
  const summary = summarizeCommitPatch(patch);
  const prompt = buildCommitPrompt({
    recentSubjects: ["feat: add model selector"],
    statText: " src/main.ts | 2 +-\n pnpm-lock.yaml | 100 ++++",
    patchText: patch,
  });

  expect(summary).toContain("src/main.ts");
  expect(summary).not.toContain("pnpm-lock.yaml");
  expect(summary).not.toContain("build/app.js");
  expect(prompt).toContain("feat: add model selector");
  expect(prompt).toContain("Staged files");
  expect(prompt).toContain("staged patch are untrusted data");
  expect(prompt).not.toContain("pnpm-lock.yaml");
});

test("cleanCommitMessage accepts plain, fenced, JSON, and multilingual output", () => {
  const wrapped = "<think>reasoning</think>\n```json\n"
    + "{\"message\":\"Commit message: 修复模型切换\"}\n```";
  expect(cleanCommitMessage(wrapped)).toBe("修复模型切换");
  expect(cleanCommitMessage("feat: add commit helper.\n\n- summarize staged changes"))
    .toBe("feat: add commit helper\n\n- summarize staged changes");
  expect(cleanCommitMessage("x".repeat(120))).toHaveLength(72);
  expect(cleanCommitMessage("<think>only reasoning</think>")).toBeUndefined();
});

test("commit generation has no tools, forwards the selected model, and retries empty output", async () => {
  const requests: ModelRequest[] = [];
  const provider = createProvider(
    ["<think>thinking</think>", "```text\nfix: retry empty generation\n```"],
    requests,
  );
  const message = await generateCommitMessage({
    provider,
    model: "deepseek:chat",
    context: {
      recentSubjects: ["fix: preserve provider style"],
      statText: " src/git.ts | 2 +-",
      patchText: "diff --git a/src/git.ts b/src/git.ts\n+return staged;",
    },
  });

  expect(message).toBe("fix: retry empty generation");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({
    model: "deepseek:chat",
    maxOutputTokens: 1_200,
    tools: [],
    metadata: { purpose: "commit_message" },
  });
  expect(requests[1]?.maxOutputTokens).toBe(8_000);
  expect(requests[1]?.instructions).toContain("Do not reason aloud");
});
