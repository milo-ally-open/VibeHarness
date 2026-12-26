import { expect, test } from "bun:test";
import type { ModelEvent, ModelProvider, SessionStore } from "@vibeharness/sdk";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPersistentSessionTitle, writePersistentSessionTitle } from "@vibeharness/agent";
import { generateAndSaveSessionTitle } from "./sessionTitle.js";

test("stores a generated title only for an existing untitled session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-title-service-"));
  try {
    const sessions = sessionStore(true);
    const title = await generateAndSaveSessionTitle({
      sessionId: "session-title",
      directory,
      sessions,
      provider: titleProvider('{"title":"Repair calculator"}'),
      userMessage: "Repair the calculator tool.",
      signal: new AbortController().signal,
    });

    expect(title).toBe("Repair calculator");
    expect(await readPersistentSessionTitle(directory, "session-title"))
      .toBe("Repair calculator");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not overwrite a manual title or create metadata for a deleted session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-title-service-"));
  try {
    const sessions = sessionStore(true);
    await writePersistentSessionTitle(directory, "session-title", "Manual title");
    expect(await generateAndSaveSessionTitle({
      sessionId: "session-title",
      directory,
      sessions,
      provider: titleProvider('{"title":"Generated title"}'),
      userMessage: "Create a title.",
      signal: new AbortController().signal,
    })).toBeUndefined();
    expect(await readPersistentSessionTitle(directory, "session-title")).toBe("Manual title");

    expect(await generateAndSaveSessionTitle({
      sessionId: "deleted-session",
      directory,
      sessions: sessionStore(false),
      provider: titleProvider('{"title":"Orphan title"}'),
      userMessage: "Create a title.",
      signal: new AbortController().signal,
    })).toBeUndefined();
    expect(await readPersistentSessionTitle(directory, "deleted-session")).toBeUndefined();

    await writePersistentSessionTitle(directory, "legacy-session", '{"title":"用 computer-use');
    expect(await readPersistentSessionTitle(directory, "legacy-session")).toBe("用 computer-use");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function titleProvider(response: string): ModelProvider {
  return {
    id: "title-test",
    async listModels() { return []; },
    async resolveModel() { throw new Error("not used"); },
    async *generate(): AsyncIterable<ModelEvent> {
      yield { type: "text_delta", text: response };
      yield { type: "done" };
    },
  };
}

function sessionStore(exists: boolean): SessionStore {
  return {
    async get(id) {
      return exists
        ? { id, createdAt: new Date(), updatedAt: new Date(), messages: [] }
        : undefined;
    },
    async getOrCreate(id) {
      return { id, createdAt: new Date(), updatedAt: new Date(), messages: [] };
    },
    async append(id) {
      return { id, createdAt: new Date(), updatedAt: new Date(), messages: [] };
    },
    async setPlan(id, plan) {
      return { id, createdAt: new Date(), updatedAt: new Date(), messages: [], ...(plan === undefined ? {} : { plan }) };
    },
  };
}
