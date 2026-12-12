import {
  createServiceToken,
  definePlugin,
  SessionStoreToken,
  type ConversationMessage,
  type Session,
  type SessionStore,
  type ServiceToken,
} from "@vibeharness/sdk";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

const configSchema = z.object({ directory: z.string().min(1).optional() });
type SessionConfig = z.infer<typeof configSchema>;

export const SessionDirectoryToken: ServiceToken<string> = createServiceToken(
  "vibeharness.agent.session-directory",
);

function defaultDirectory(): string {
  const dataRoot = process.env.XDG_DATA_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".local", "share");
  const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd());
  const applicationRoot = process.env.VIBEHARNESS_PROJECT_ROOT
    ? resolve(process.env.VIBEHARNESS_PROJECT_ROOT)
    : undefined;
  if (applicationRoot === workspace) {
    return join(dataRoot, "VibeHarness", "sessions");
  }

  const identity = process.platform === "win32" ? workspace.toLocaleLowerCase() : workspace;
  const workspaceKey = createHash("sha256").update(identity).digest("hex").slice(0, 24);
  return join(dataRoot, "VibeHarness", "workspaces", workspaceKey, "sessions");
}

function fileKey(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

function restoreSession(value: unknown, sessionId: string): Session {
  if (typeof value !== "object" || value === null || !Array.isArray((value as { messages?: unknown }).messages)) {
    throw new Error(`Session file for '${sessionId}' is malformed.`);
  }
  const record = value as { id?: unknown; createdAt?: unknown; updatedAt?: unknown; messages: unknown[] };
  if (record.id !== sessionId || typeof record.createdAt !== "string" || typeof record.updatedAt !== "string") {
    throw new Error(`Session file for '${sessionId}' has invalid metadata.`);
  }
  return {
    id: sessionId,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    messages: record.messages as ConversationMessage[],
  };
}

export async function listPersistentSessions(directory: string): Promise<Session[]> {
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }

  const sessions = await Promise.all(files
    .filter((file) => /^[a-f0-9]{64}\.json$/.test(file))
    .map(async (file) => {
      const value: unknown = JSON.parse(await readFile(join(directory, file), "utf8"));
      const sessionId = typeof value === "object" && value !== null
        ? (value as { id?: unknown }).id
        : undefined;
      if (typeof sessionId !== "string") return undefined;
      return restoreSession(value, sessionId);
    }));

  return sessions
    .filter((session): session is Session => session !== undefined)
    .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
}

export interface PersistentSessionSearchHit {
  readonly sessionId: string;
  readonly title: string;
  readonly updatedAt: Date;
  readonly messageIndex: number | null;
  readonly role: "user" | "assistant";
  readonly snippet: string;
  readonly matchStart: number;
  readonly matchEnd: number;
  readonly prefix: boolean;
  readonly suffix: boolean;
  readonly titleMatch: boolean;
}

export async function searchPersistentSessions(
  directory: string,
  query: string,
  limit = 20,
): Promise<PersistentSessionSearchHit[]> {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return [];
  const maxHits = Number.isFinite(limit)
    ? Math.max(1, Math.min(50, Math.trunc(limit)))
    : 20;

  const sessions = await listPersistentSessions(directory);
  const sessionsWithTitles = await Promise.all(sessions.map(async (session) => ({
    session,
    customTitle: await readPersistentSessionTitle(directory, session.id),
  })));
  const hits: PersistentSessionSearchHit[] = [];
  for (const { session, customTitle } of sessionsWithTitles) {
    if (session.id.startsWith("subagent-")) continue;
    const fallbackTitle = session.messages.find((message) => message.role === "user")?.content;
    const title = customTitle ?? fallbackTitle?.slice(0, 60) ?? "新对话";

    if (customTitle) {
      const titleMatchIndex = customTitle.toLocaleLowerCase().indexOf(normalizedQuery);
      if (titleMatchIndex >= 0) {
        const snippetStart = Math.max(0, titleMatchIndex - 45);
        const snippetEnd = Math.min(
          customTitle.length,
          titleMatchIndex + normalizedQuery.length + 65,
        );
        hits.push({
          sessionId: session.id,
          title,
          updatedAt: session.updatedAt,
          messageIndex: null,
          role: "user",
          snippet: customTitle.slice(snippetStart, snippetEnd),
          matchStart: titleMatchIndex - snippetStart,
          matchEnd: titleMatchIndex - snippetStart + normalizedQuery.length,
          prefix: snippetStart > 0,
          suffix: snippetEnd < customTitle.length,
          titleMatch: true,
        });
        if (hits.length >= maxHits) return hits;
      }
    }

    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
      const message = session.messages[index];
      if (message?.role !== "user" && message?.role !== "assistant") continue;
      const text = message.content;
      const matchStart = text.toLocaleLowerCase().indexOf(normalizedQuery);
      if (matchStart < 0) continue;

      const snippetStart = Math.max(0, matchStart - 45);
      const snippetEnd = Math.min(text.length, matchStart + normalizedQuery.length + 65);
      hits.push({
        sessionId: session.id,
        title,
        updatedAt: session.updatedAt,
        messageIndex: index,
        role: message.role,
        snippet: text.slice(snippetStart, snippetEnd),
        matchStart: matchStart - snippetStart,
        matchEnd: matchStart - snippetStart + normalizedQuery.length,
        prefix: snippetStart > 0,
        suffix: snippetEnd < text.length,
        titleMatch: false,
      });
      if (hits.length >= maxHits) return hits;
    }
  }
  return hits;
}

export async function readPersistentSessionTitle(
  directory: string,
  sessionId: string,
): Promise<string | undefined> {
  try {
    const value: unknown = JSON.parse(
      await readFile(sessionMetadataPath(directory, sessionId), "utf8"),
    );
    if (typeof value !== "object" || value === null || !("title" in value)) {
      return undefined;
    }
    const title = (value as { title?: unknown }).title;
    return typeof title === "string" && title.trim() ? title.trim() : undefined;
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export async function writePersistentSessionTitle(
  directory: string,
  sessionId: string,
  title: string,
): Promise<void> {
  const root = resolve(directory);
  const target = sessionMetadataPath(root, sessionId);
  const temporary = `${target}.${randomUUID()}.tmp`;
  await mkdir(root, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify({ title: title.trim() }), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function deletePersistentSession(
  directory: string,
  sessionId: string,
): Promise<boolean> {
  try {
    await unlink(join(resolve(directory), `${fileKey(sessionId)}.json`));
    await unlink(sessionMetadataPath(directory, sessionId)).catch(() => undefined);
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

export async function branchPersistentSession(
  directory: string,
  source: Session,
): Promise<Session> {
  const now = new Date();
  const branch: Session = {
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
    messages: [...source.messages],
  };
  const root = resolve(directory);
  const target = join(root, `${fileKey(branch.id)}.json`);
  const temporary = `${target}.${randomUUID()}.tmp`;

  await mkdir(root, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(branch), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  const sourceTitle = await readPersistentSessionTitle(root, source.id);
  if (sourceTitle) {
    await writePersistentSessionTitle(root, branch.id, `${sourceTitle}（分支）`.slice(0, 100));
  }
  return branch;
}

function sessionMetadataPath(directory: string, sessionId: string): string {
  return join(resolve(directory), `${fileKey(sessionId)}.meta.json`);
}

class JsonSessionStore implements SessionStore {
  readonly #directory: string;
  readonly #tails = new Map<string, Promise<void>>();

  constructor(directory: string) {
    this.#directory = resolve(directory);
  }

  async get(sessionId: string): Promise<Session | undefined> {
    try {
      const json = await readFile(this.#path(sessionId), "utf8");
      return restoreSession(JSON.parse(json) as unknown, sessionId);
    } catch (error) {
      if (isMissingFile(error)) return undefined;
      throw error;
    }
  }

  async getOrCreate(sessionId: string): Promise<Session> {
    return this.#exclusive(sessionId, async () => {
      const existing = await this.get(sessionId);
      if (existing) return existing;
      const now = new Date();
      const session: Session = { id: sessionId, createdAt: now, updatedAt: now, messages: [] };
      await this.#write(session);
      return session;
    });
  }

  async append(sessionId: string, message: ConversationMessage): Promise<Session> {
    return this.#exclusive(sessionId, async () => {
      const current = await this.get(sessionId);
      const now = new Date();
      const session: Session = {
        id: sessionId,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
        messages: [...(current?.messages ?? []), message],
      };
      await this.#write(session);
      return session;
    });
  }

  #path(sessionId: string): string {
    return join(this.#directory, `${fileKey(sessionId)}.json`);
  }

  async #write(session: Session): Promise<void> {
    await mkdir(this.#directory, { recursive: true });
    const target = this.#path(session.id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(session), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, target);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async #exclusive<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(sessionId) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
    const tail = previous.then(() => gate);
    this.#tails.set(sessionId, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#tails.get(sessionId) === tail) this.#tails.delete(sessionId);
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export const persistentSessions = definePlugin<SessionConfig>({
  name: "@vibeharness/agent.sessions",
  version: "0.1.0",
  configSchema,
  provides: [SessionStoreToken, SessionDirectoryToken],
}, (context) => {
  const directory = resolve(context.config.directory ?? defaultDirectory());
  context.provide(SessionStoreToken, new JsonSessionStore(directory));
  context.provide(SessionDirectoryToken, directory);
});
