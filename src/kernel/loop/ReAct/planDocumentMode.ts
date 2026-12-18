import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const PLAN_DOCUMENT_WRITERS = new Set(["write", "edit", "multi_edit"]);

export function isPlanModeToolAllowed(
  tool: {
    readonly id: string;
    readonly definition: {
      readonly name: string;
      readonly readOnly?: boolean;
    };
  },
  hasExistingChecklist: boolean,
): boolean {
  if (tool.definition.name === "update_plan") return hasExistingChecklist;
  return (tool.definition.readOnly === true && !tool.id.startsWith("mcp:"))
    || isPlanDocumentWriter(tool.definition.name);
}

export function isPlanDocumentWriter(tool: string): boolean {
  return PLAN_DOCUMENT_WRITERS.has(tool);
}

/** Return every target path from a supported plan writer, or null for malformed calls. */
export function planDocumentPaths(tool: string, input: unknown): string[] | null {
  if (!isPlanDocumentWriter(tool) || !input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  const args = input as Record<string, unknown>;
  const paths: string[] = [];
  const add = (value: unknown): boolean => {
    if (typeof value !== "string" || !value.trim()) return false;
    const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "");
    const segments = normalized.split("/");
    if (isAbsolute(value) || normalized.startsWith("/") || segments.includes("..")) return false;
    if (segments[0]?.toLowerCase() !== "plans" || segments.length < 2) return false;
    paths.push(normalized);
    return true;
  };

  if (tool === "write" || tool === "edit") {
    return add(args.path) ? paths : null;
  }
  if (!Array.isArray(args.edits) || args.edits.length === 0) return null;
  for (const edit of args.edits) {
    if (!edit || typeof edit !== "object" || Array.isArray(edit)) return null;
    const editPath = (edit as Record<string, unknown>).path ?? args.path;
    if (!add(editPath)) return null;
  }
  return paths;
}

/**
 * Plan mode may create or edit only documents below the workspace plans/ directory.
 * Resolve the nearest existing ancestor so missing plan files are supported while
 * rejecting symlink/junction escapes before a writer tool can mutate anything.
 */
export async function validatePlanDocumentPaths(
  workspaceRoot: string,
  paths: readonly string[],
): Promise<boolean> {
  if (!paths.length) return false;
  let root: string;
  try {
    root = await realpath(resolve(workspaceRoot));
  } catch {
    return false;
  }
  const plansRoot = resolve(root, "plans");
  try {
    const plansInfo = await lstat(plansRoot);
    if (plansInfo.isSymbolicLink()) return false;
    const actualPlansRoot = await realpath(plansRoot);
    if (!within(plansRoot, actualPlansRoot) || !within(root, actualPlansRoot)) return false;
  } catch (error) {
    if (!isMissing(error)) return false;
  }

  for (const path of paths) {
    const target = resolve(root, path);
    if (!within(root, target) || !within(plansRoot, target)) return false;
    let actual: string | undefined;
    let ancestor = target;
    while (!actual) {
      try {
        const info = await lstat(ancestor);
        if (info.isSymbolicLink()) return false;
        actual = await realpath(ancestor);
      } catch (error) {
        if (!isMissing(error)) return false;
        const parent = resolve(ancestor, "..");
        if (parent === ancestor) return false;
        ancestor = parent;
      }
    }
    const resolvedTarget = resolve(actual, relative(ancestor, target));
    if (!within(root, resolvedTarget) || !within(plansRoot, resolvedTarget)) return false;
  }
  return true;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
