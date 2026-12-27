import { createServiceToken } from "./service-token.js";

export interface EvolutionDescription {
  readonly toolId: string;
  readonly version: string;
  readonly capabilities: readonly string[];
  readonly constraints: readonly string[];
}

export interface EvolutionCandidate {
  readonly toolId: string;
  readonly baseVersion: string;
  readonly candidateVersion: string;
  readonly state: unknown;
}

export interface ProgrammableTarget {
  describe(): EvolutionDescription;
  inspect(): unknown;
  propose(change: unknown): EvolutionCandidate | Promise<EvolutionCandidate>;
  validate(candidate: EvolutionCandidate): { readonly valid: boolean; readonly issues: readonly string[] } | Promise<{ readonly valid: boolean; readonly issues: readonly string[] }>;
}

export interface EvolutionManager {
  list(): readonly EvolutionDescription[];
  inspect(toolId: string): unknown;
  evolve(toolId: string, change: unknown): Promise<{ readonly toolId: string; readonly version: string; readonly committed: true }>;
  register(toolId: string, program: ProgrammableTarget, commit: (candidate: EvolutionCandidate) => Promise<void> | void): { dispose(): void };
}

export const EvolutionManagerToken = createServiceToken<EvolutionManager>("system.evolution-manager");

export interface WorkspaceProcessSandbox {
  readonly isolation: "os-enforced";
  run(request: { readonly command: string; readonly cwd: string; readonly workspaceRoot: string; readonly protectedRoots: readonly string[]; readonly signal?: AbortSignal; readonly onOutput?: (stream: "stdout" | "stderr", chunk: Uint8Array) => void }): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;
}

export const WorkspaceProcessSandboxToken = createServiceToken<WorkspaceProcessSandbox>("system.workspace-process-sandbox");

/** Host-owned candidate gate. Tool code can propose and validate; only this service can commit. */
export class SystemEvolutionManager implements EvolutionManager {
  readonly #targets = new Map<string, { readonly program: ProgrammableTarget; readonly commit: (candidate: EvolutionCandidate) => Promise<void> | void }>();
  readonly #locks = new Set<string>();

  register(toolId: string, program: ProgrammableTarget, commit: (candidate: EvolutionCandidate) => Promise<void> | void): { dispose(): void } {
    if (this.#targets.has(toolId)) throw new Error(`Evolution target '${toolId}' is already registered.`);
    const entry = { program, commit };
    this.#targets.set(toolId, entry);
    return { dispose: () => { if (this.#targets.get(toolId) === entry) this.#targets.delete(toolId); } };
  }

  list(): readonly EvolutionDescription[] {
    return [...this.#targets.values()].map(({ program }) => program.describe());
  }

  inspect(toolId: string): unknown {
    return this.#target(toolId).program.inspect();
  }

  async evolve(toolId: string, change: unknown): Promise<{ readonly toolId: string; readonly version: string; readonly committed: true }> {
    if (this.#locks.has(toolId)) throw new Error(`Evolution of '${toolId}' is already in progress.`);
    const target = this.#target(toolId);
    this.#locks.add(toolId);
    try {
      const description = target.program.describe();
      const candidate = await target.program.propose(change);
      if (candidate.toolId !== toolId || candidate.baseVersion !== description.version) throw new Error("Candidate does not match the active tool version.");
      const validation = await target.program.validate(candidate);
      if (!validation.valid) throw new Error(`Candidate rejected: ${validation.issues.join("; ") || "validation failed"}`);
      await target.commit(candidate);
      return { toolId, version: candidate.candidateVersion, committed: true };
    } finally {
      this.#locks.delete(toolId);
    }
  }

  #target(toolId: string) {
    const target = this.#targets.get(toolId);
    if (!target) throw new Error(`Tool '${toolId}' does not expose an evolution interface.`);
    return target;
  }
}
