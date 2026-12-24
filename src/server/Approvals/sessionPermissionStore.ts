import { createHash } from "node:crypto";
import { join } from "node:path";
import { readJsonFile, writeJsonAtomic } from "@vibeharness/agent";
import type { HostPermissionMode } from "./permissionMode.js";

type StoredPermission = HostPermissionMode | "inherit";

/** Retain explicit choices across server restarts. Missing entries inherit. */
export class SessionPermissionStore {
  private readonly loaded = new Set<string>();
  private readonly writes = new Map<string, Promise<void>>();

  constructor(
    private readonly directory: string,
    private readonly modes: Map<string, HostPermissionMode>,
  ) {}

  private path(id: string): string {
    return join(this.directory, `${createHash("sha256").update(id).digest("hex")}.json`);
  }

  async load(id: string): Promise<void> {
    await this.writes.get(id);
    if (this.loaded.has(id)) return;
    if (this.modes.has(id)) {
      this.loaded.add(id);
      return;
    }
    const data = await readJsonFile<{ mode?: unknown }>(this.path(id));
    if (this.loaded.has(id)) return;
    if (data?.mode === "read-only" || data?.mode === "ask" || data?.mode === "auto" || data?.mode === "full") {
      this.modes.set(id, data.mode);
    }
    this.loaded.add(id);
  }

  async set(id: string, mode: StoredPermission): Promise<void> {
    const previous = this.writes.get(id) ?? Promise.resolve();
    const write = previous.catch(() => undefined).then(async () => {
      await writeJsonAtomic(this.path(id), { mode }, { mode: 0o600 });
      if (mode === "inherit") this.modes.delete(id);
      else this.modes.set(id, mode);
      this.loaded.add(id);
    });
    this.writes.set(id, write);
    try { await write; }
    finally { if (this.writes.get(id) === write) this.writes.delete(id); }
  }
}
