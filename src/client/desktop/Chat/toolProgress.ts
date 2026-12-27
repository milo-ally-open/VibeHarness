import { translate } from "../I18n/i18n.js";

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
    return translate("toolProgress.preparingSubagents", { count: total });
  }

  if (names.length === total && new Set(names).size === 1) {
    if (names[0] === "write") return translate("toolProgress.preparingWrite");
    if (names[0] === "edit" || names[0] === "multi_edit") return translate("toolProgress.preparingEdit");
  }

  return translate("toolProgress.preparingTools", { count: total });
}

export function toolProgressTarget(progress: ToolProgressSummary): string | undefined {
  return progress.path ? `${toolPreparingLabel(progress)} · ${progress.path}` : undefined;
}

/** Collapse whitespace and markdown emphasis, keeping the newest trailing window for live single-line previews. */
export function formatReasoningPreview(text: unknown, maxChars = 240): string {
  if (typeof text !== "string") return "";
  return text.replace(/\s+/gu, " ").replaceAll("**", "").trim().slice(-maxChars);
}
