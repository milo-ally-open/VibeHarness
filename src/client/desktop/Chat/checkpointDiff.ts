import { isBinaryWorkspaceKind, workspaceFileKind } from "../Workspace/workspaceFileKind.js";
import type { TrajectoryMessage, TrajectoryTurn } from "./trajectoryRows.js";

export type CheckpointFileEntry = {
  readonly path: string;
  readonly originalPath?: string;
  readonly before?: string | null | "skipped";
  readonly after?: string | null | "skipped";
  readonly restorable: boolean;
  readonly changed?: boolean;
  readonly added?: number;
  readonly removed?: number;
};

export type CheckpointEntry = {
  readonly id: string;
  readonly runId?: string;
  readonly createdAt: string;
  readonly status: "pending" | "complete" | "restoring" | "restored";
  readonly files: readonly CheckpointFileEntry[];
};

/** Only code and plain-text files participate in diff statistics and changed-files views. */
export function isCodeDiffFile(filePath: string): boolean {
  return !isBinaryWorkspaceKind(workspaceFileKind(filePath));
}

export function changedCheckpointFiles(checkpoint: CheckpointEntry): readonly CheckpointFileEntry[] {
  return checkpoint.files.filter((file) => file.changed !== false && isCodeDiffFile(file.path));
}

export type AggregatedChangedFile = {
  readonly checkpointId: string;
  readonly path: string;
  readonly added?: number;
  readonly removed?: number;
};

/**
 * Aggregate unique changed code files across session checkpoints (newest checkpoint wins per path).
 */
export function aggregateChangedCheckpointFiles(
  checkpoints: readonly CheckpointEntry[],
): readonly AggregatedChangedFile[] {
  const byPath = new Map<string, AggregatedChangedFile>();
  const ordered = [...checkpoints].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  for (const checkpoint of ordered) {
    if (checkpoint.status === "restored") continue;
    for (const file of changedCheckpointFiles(checkpoint)) {
      if (byPath.has(file.path)) continue;
      byPath.set(file.path, {
        checkpointId: checkpoint.id,
        path: file.path,
        ...(typeof file.added === "number" ? { added: file.added } : {}),
        ...(typeof file.removed === "number" ? { removed: file.removed } : {}),
      });
    }
  }
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}

export type ChangedFileTreeNode =
  | {
    readonly kind: "dir";
    readonly name: string;
    readonly path: string;
    readonly children: readonly ChangedFileTreeNode[];
  }
  | {
    readonly kind: "file";
    readonly name: string;
    readonly path: string;
    readonly file: AggregatedChangedFile;
  };

/** Build a compact folder tree for the right-side Changed files explorer section. */
export function buildChangedFileTree(
  files: readonly AggregatedChangedFile[],
): readonly ChangedFileTreeNode[] {
  type MutableDir = { dirs: Map<string, MutableDir>; files: AggregatedChangedFile[] };
  const root: MutableDir = { dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i]!;
      let next = cursor.dirs.get(seg);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        cursor.dirs.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push(file);
  }

  const freeze = (dir: MutableDir, prefix: string): ChangedFileTreeNode[] => {
    const dirNodes: ChangedFileTreeNode[] = [...dir.dirs.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, sub]) => {
        const path = prefix ? `${prefix}/${name}` : name;
        return { kind: "dir", name, path, children: freeze(sub, path) };
      });
    const fileNodes: ChangedFileTreeNode[] = [...dir.files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file) => ({
        kind: "file",
        name: splitCheckpointPath(file.path).name,
        path: file.path,
        file,
      }));
    return [...dirNodes, ...fileNodes];
  };

  return freeze(root, "");
}

export function splitCheckpointPath(filePath: string): { readonly dir: string; readonly name: string } {
  const normalized = filePath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) return { dir: "", name: normalized };
  return {
    dir: normalized.slice(0, lastSlash + 1),
    name: normalized.slice(lastSlash + 1),
  };
}

/**
 * Associate each non-empty checkpoint with a 0-based user turn index in ChatTimeline.
 */
export function groupCheckpointsByTurn(
  turns: readonly TrajectoryTurn[],
  messages: readonly TrajectoryMessage[],
  checkpoints: readonly CheckpointEntry[],
  totalChatTurns: number,
): Map<number, CheckpointEntry[]> {
  const result = new Map<number, CheckpointEntry[]>();
  if (totalChatTurns <= 0 || checkpoints.length === 0) return result;

  const userMessages = messages.filter(
    (message) => message.role === "user" && message.metadata?.["vibeharness.context-note"] !== "session-mode",
  );
  const userTurnCount = userMessages.length;
  const firstUserTs = userMessages[0]?.createdAt ? Date.parse(userMessages[0].createdAt) : Number.NaN;

  for (const checkpoint of checkpoints) {
    if (changedCheckpointFiles(checkpoint).length === 0) continue;

    const journalTurn = checkpoint.runId
      ? turns.find((turn) => turn.runId === checkpoint.runId)
      : undefined;
    const journalIndex = journalTurn ? turns.indexOf(journalTurn) : -1;

    let chatTurnIndex = -1;
    if (journalIndex >= 0 && turns.length === userTurnCount && userTurnCount === totalChatTurns) {
      chatTurnIndex = journalIndex;
    } else if (journalIndex >= 0 && journalIndex === turns.length - 1 && totalChatTurns > 0) {
      chatTurnIndex = totalChatTurns - 1;
    } else {
      // Use checkpoint.createdAt (written during tool execution, after the user message)
      // rather than journalTurn.startedAt, which can predate the persisted/optimistic user message.
      const targetTs = Date.parse(checkpoint.createdAt);
      if (Number.isFinite(targetTs) && Number.isFinite(firstUserTs) && targetTs < firstUserTs) {
        // Checkpoint predates the visible tail window of user turns; do not dump it onto the latest turn.
        continue;
      }
      if (Number.isFinite(targetTs) && userTurnCount > 0) {
        let matched = -1;
        for (let i = 0; i < userMessages.length; i += 1) {
          const msgTs = userMessages[i]?.createdAt ? Date.parse(userMessages[i]!.createdAt!) : Number.NaN;
          if (Number.isFinite(msgTs) && msgTs <= targetTs) matched = i;
        }
        if (matched >= 0) {
          chatTurnIndex = Math.min(totalChatTurns - 1, matched);
        }
      }
      if (chatTurnIndex < 0) {
        if (journalIndex >= 0) {
          chatTurnIndex = Math.max(0, Math.min(totalChatTurns - 1, journalIndex));
        } else if (!Number.isFinite(firstUserTs)) {
          chatTurnIndex = totalChatTurns - 1;
        } else {
          continue;
        }
      }
    }

    const bucket = result.get(chatTurnIndex) ?? [];
    bucket.push(checkpoint);
    result.set(chatTurnIndex, bucket);
  }

  return result;
}

/**
 * Build a unified diff patch string from checkpoint before/after snapshots for GitDiffView.
 * Returns null when either side was skipped or unavailable.
 */
export function buildCheckpointFilePatch(file: CheckpointFileEntry): string | null {
  if (file.before === "skipped" || file.after === "skipped") return null;
  if (file.before === undefined && file.after === undefined) return null;

  const beforeText = file.before ?? "";
  const afterText = file.after ?? "";
  if (beforeText === afterText) return "";

  const oldLines = beforeText === "" ? [] : beforeText.replace(/\r\n/g, "\n").split("\n");
  const newLines = afterText === "" ? [] : afterText.replace(/\r\n/g, "\n").split("\n");

  const header = `@@ -1,${oldLines.length} +1,${newLines.length} @@`;
  if (oldLines.length * newLines.length <= 250_000) {
    const m = oldLines.length;
    const n = newLines.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i * stride + j] = oldLines[i] === newLines[j]
          ? dp[(i + 1) * stride + (j + 1)]! + 1
          : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + (j + 1)]!);
      }
    }
    const body: string[] = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        body.push(` ${oldLines[i]}`);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        body.push(`-${oldLines[i]}`);
        i += 1;
      } else {
        body.push(`+${newLines[j]}`);
        j += 1;
      }
    }
    while (i < m) {
      body.push(`-${oldLines[i]}`);
      i += 1;
    }
    while (j < n) {
      body.push(`+${newLines[j]}`);
      j += 1;
    }
    return [header, ...body].join("\n");
  }

  // Fallback for very large files: trim common prefix/suffix and emit one hunk.
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const body: string[] = [];
  for (let i = 0; i < prefix; i += 1) body.push(` ${oldLines[i]}`);
  for (let i = prefix; i < oldLines.length - suffix; i += 1) body.push(`-${oldLines[i]}`);
  for (let j = prefix; j < newLines.length - suffix; j += 1) body.push(`+${newLines[j]}`);
  for (let i = oldLines.length - suffix; i < oldLines.length; i += 1) body.push(` ${oldLines[i]}`);
  return [header, ...body].join("\n");
}
