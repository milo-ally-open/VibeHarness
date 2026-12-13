export interface ToolProgressSummary {
  readonly count: number;
  readonly names?: readonly string[];
  readonly path?: string;
}

export interface ToolProgressPlaceholder {
  readonly tool: "write" | "edit";
  readonly path?: string;
}

export function toolProgressPlaceholder(
  progress: ToolProgressSummary,
): ToolProgressPlaceholder | null {
  const names = progress.names ?? [];
  const total = Math.max(progress.count, names.length);
  if (names.length === 0 || names.length !== total) return null;

  if (names.every((name) => name === "write")) {
    return {
      tool: "write",
      ...(progress.path ? { path: progress.path } : {}),
    };
  }

  if (names.every((name) => name === "edit" || name === "multi_edit")) {
    return {
      tool: "edit",
      ...(progress.path ? { path: progress.path } : {}),
    };
  }

  return null;
}

export function toolPreparingLabel(progress: ToolProgressSummary): string | null {
  const total = Math.max(progress.count, progress.names?.length ?? 0);
  if (total === 0) return null;

  const names = progress.names ?? [];
  if (names.length > 0 && names.every((name) => name === "task")) {
    return `正在准备 ${total} 个子 Agent`;
  }

  if (names.length === total && new Set(names).size === 1) {
    if (names[0] === "write") return "正在准备写入";
    if (names[0] === "edit" || names[0] === "multi_edit") return "正在准备修改";
  }

  return `正在准备 ${total} 个工具调用`;
}

export function toolProgressTarget(progress: ToolProgressSummary): string | undefined {
  return progress.path ? `${toolPreparingLabel(progress)} · ${progress.path}` : undefined;
}
