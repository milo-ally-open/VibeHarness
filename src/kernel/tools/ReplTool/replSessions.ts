import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import type { ToolCatalog, ToolExecutionContext } from "@vibeharness/tool";
import type { BackgroundJobs } from "../../runtimes/backgroundJobs.js";
import { workerCommand } from "./replWorkers.js";

interface CellResult {
  readonly id: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly failed: boolean;
}

interface ReplSession {
  readonly socket: Socket;
  readonly jobId: string;
  readonly owner: string;
  queue: Promise<unknown>;
  pending?: { readonly id: string; readonly resolve: (value: CellResult) => void; readonly reject: (error: Error) => void };
  idle?: ReturnType<typeof setTimeout>;
}

function equalToken(value: unknown, token: string): boolean {
  if (typeof value !== "string") return false;
  const a = Buffer.from(value), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Workers run through exec's existing permissions and OS sandbox. The loopback
 * channel carries cells only after a per-worker random handshake. */
export class ReplSessions {
  readonly #sessions = new Map<string, Promise<ReplSession>>();

  constructor(
    private readonly catalog: ToolCatalog,
    private readonly backgroundJobs: BackgroundJobs,
  ) {}

  async execute(language: "python" | "node", code: string, folder: string | undefined,
    name: string, reset: boolean, context: ToolExecutionContext): Promise<CellResult> {
    const key = JSON.stringify([context.sessionId, folder ?? "", language, name]);
    if (reset) await this.close(key);
    let opening = this.#sessions.get(key);
    if (!opening) {
      if (this.#sessions.size >= 16) throw new Error("Too many active REPL sessions. Reset an unused session first.");
      opening = this.open(language, folder, context);
      this.#sessions.set(key, opening);
      void opening.catch(() => { if (this.#sessions.get(key) === opening) this.#sessions.delete(key); });
    }
    const session = await opening;
    const operation = session.queue.then(async () => {
      if (session.socket.destroyed) throw new Error("REPL worker disconnected. Reset the session and retry.");
      if (session.idle) clearTimeout(session.idle);
      const id = randomUUID();
      return await new Promise<CellResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("REPL cell timed out."));
          void this.close(key);
        }, 60_000);
        const abort = () => { reject(new Error("REPL cell cancelled.")); void this.close(key); };
        if (context.signal?.aborted) { clearTimeout(timer); abort(); return; }
        context.signal?.addEventListener("abort", abort, { once: true });
        const cleanup = () => {
          clearTimeout(timer);
          context.signal?.removeEventListener("abort", abort);
          delete session.pending;
          session.idle = setTimeout(() => void this.close(key), 600_000);
          session.idle.unref?.();
        };
        session.pending = {
          id,
          resolve: (value) => { cleanup(); resolve(value); },
          reject: (error) => { cleanup(); reject(error); },
        };
        session.socket.write(JSON.stringify({ id, code }) + "\n");
      });
    });
    session.queue = operation.catch(() => undefined);
    return await operation;
  }

  private async open(language: "python" | "node", folder: string | undefined,
    context: ToolExecutionContext): Promise<ReplSession> {
    const token = randomUUID() + randomUUID();
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") { server.close(); throw new Error("Cannot open REPL channel."); }
    let jobId: string | undefined;
    let connectionTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const connected = new Promise<Socket>((resolve, reject) => {
        connectionTimer = setTimeout(() => reject(new Error("REPL worker did not connect. Check runtime and sandbox availability.")), 20_000);
        server.on("connection", (socket) => {
          socket.setTimeout(5_000, () => socket.destroy());
          let handshakeBytes = 0;
          const limitHandshake = (chunk: Buffer) => {
            handshakeBytes += chunk.length;
            if (handshakeBytes > 1024) socket.destroy();
          };
          socket.on("data", limitHandshake);
          const lines = createInterface({ input: socket });
          lines.once("line", (line) => {
            try {
              if (!equalToken((JSON.parse(line) as { token?: unknown }).token, token)) { socket.destroy(); return; }
              lines.close();
              socket.removeListener("data", limitHandshake);
              socket.setTimeout(0);
              if (connectionTimer) clearTimeout(connectionTimer);
              server.close();
              resolve(socket);
            } catch { socket.destroy(); }
          });
          socket.on("error", () => undefined);
        });
      });
      // The launch itself may fail before the connection is awaited.
      void connected.catch(() => undefined);
      const result = await this.catalog.execute("exec", {
        command: workerCommand(language, address.port, token), background: true,
        ...(folder === undefined ? {} : { folder }),
      }, context);
      if (result.isError) throw new Error(result.content);
      jobId = (JSON.parse(result.content) as { id: string }).id;
      const socket = await connected;
      const session: ReplSession = { socket, jobId, owner: context.sessionId, queue: Promise.resolve() };
      const lines = createInterface({ input: socket });
      lines.on("line", (line) => {
        try {
          const value = JSON.parse(line) as CellResult;
          if (session.pending?.id === value.id) session.pending.resolve(value);
        } catch { socket.destroy(); }
      });
      socket.once("close", () => session.pending?.reject(new Error("REPL worker disconnected.")));
      return session;
    } catch (error) {
      if (jobId) await this.backgroundJobs.operate(context.sessionId, jobId, "cancel").catch(() => undefined);
      throw error;
    } finally {
      if (connectionTimer) clearTimeout(connectionTimer);
      server.close();
    }
  }

  private async close(key: string): Promise<void> {
    const opening = this.#sessions.get(key);
    this.#sessions.delete(key);
    if (!opening) return;
    const session = await opening.catch(() => undefined);
    if (!session) return;
    if (session.idle) clearTimeout(session.idle);
    session.socket.destroy();
    await this.backgroundJobs.operate(session.owner, session.jobId, "cancel").catch(() => undefined);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#sessions.keys()].map((key) => this.close(key)));
  }
}
