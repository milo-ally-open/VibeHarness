/**
 * Ported from deepseek-harness packages/sandbox/sandbox-windows-acl/src/path-boundary.ts
 * (MIT License, Copyright (c) 2026 DeepSeek). VibeHarness: OS-level run_command isolation.
 */

import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

function normalizeForCompare(value: string): string {
  const resolved = resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideOrEqual(child: string, parent: string): boolean {
  const rel = relative(normalizeForCompare(parent), normalizeForCompare(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** 私有 temp 根不能落在工作区里，否则临时目录反过来扩大了可写面。 */
export function assertTempRootOutsideWorkspace(workspace: string, tempRoot: string): void {
  if (isInsideOrEqual(tempRoot, workspace)) {
    throw new Error(`sandbox temp root is inside the workspace: ${tempRoot}`);
  }
}

/** 私有 temp 与任一可写根不得互相包含。 */
export function assertPrivateTempDisjoint(writableDirs: readonly string[], tempDir: string): void {
  for (const dir of writableDirs) {
    if (isInsideOrEqual(tempDir, dir) || isInsideOrEqual(dir, tempDir)) {
      throw new Error(`sandbox temp dir and writable root overlap: ${tempDir} vs ${dir}`);
    }
  }
}

/** Cancellation markers are host control files and may only live in the temp root. */
export function assertCancelMarkerInsideTempRoot(tempRoot: string, cancelFile: string): void {
  const canonicalRoot = realpathSync(tempRoot);
  const privateTemp = realpathSync(dirname(resolve(cancelFile)));
  const canonicalParent = realpathSync(dirname(privateTemp));
  if (normalizeForCompare(canonicalParent) !== normalizeForCompare(canonicalRoot)
    || !basename(privateTemp).startsWith("mb-")
    || basename(cancelFile) !== "cancel") {
    throw new Error(`sandbox cancel marker must be inside a private temp directory: ${cancelFile}`);
  }
  try {
    const marker = lstatSync(cancelFile);
    if (marker.isSymbolicLink() || !marker.isFile()) {
      throw new Error(`sandbox cancel marker is not a regular file: ${cancelFile}`);
    }
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
  }
}
