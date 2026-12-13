import type { ModelProvider, SessionStore } from "@vibeharness/sdk";
import {
  generateSessionTitle,
  writePersistentSessionTitleIfMissing,
} from "@vibeharness/agent";

export async function generateAndSaveSessionTitle(options: {
  readonly sessionId: string;
  readonly directory: string;
  readonly sessions: SessionStore;
  readonly provider: ModelProvider;
  readonly model?: string;
  readonly userMessage: string;
  readonly signal: AbortSignal;
}): Promise<string | undefined> {
  const title = await generateSessionTitle({
    provider: options.provider,
    ...(options.model === undefined ? {} : { model: options.model }),
    userMessage: options.userMessage,
    signal: options.signal,
  });
  if (!title || !(await options.sessions.get(options.sessionId))) return undefined;

  const saved = await writePersistentSessionTitleIfMissing(
    options.directory,
    options.sessionId,
    title,
  );
  return saved ? title : undefined;
}
