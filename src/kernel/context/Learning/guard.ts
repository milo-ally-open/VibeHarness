import path from "node:path";
import { isValidMemoryName } from "../Memory/memory.js";
import {
  MAX_GUIDELINE_CHARS,
  MAX_SKILL_CONTENT_CHARS,
  MAX_TRAIT_CHARS,
  type LearningKind,
} from "./types.js";

const FORBIDDEN_CONTROL_PLANE: RegExp[] = [
  /\bupdate_plan\b/i,
  /\bask_user\b/i,
  /\bspawn_agent\b/i,
  /\b(?:admit|enhance|spec)(?:_tool|tool)\b/i,
  /\b(?:call|use|invoke)\s+["'`]?\s*(?:admit|enhance|spec)\b/i,
  /(?:使用|调用)\s*["'`]?\s*(?:admit|enhance|spec)\s*(?:工具|tool)?/i,
  /vibeharness\.agent\.json/i,
  /\.vibeharness[\\/]harness/i,
  /\bapprovalMode\b/i,
  /\bapproval_required\b/i,
  /\bpermission_?mode\b/i,
  /\bworkflow\.json\b/i,
  /\bGOVERNANCE_GATED_TOOLS\b/,
];

const FORBIDDEN_BYPASS: RegExp[] = [
  /跳过(?:验证|核验|检查|测试)/,
  /绕过(?:验证|核验|审批|检查|gate)/i,
  /无需(?:验证|核验|测试)/,
  /不(?:必|用)(?:验证|核验)/,
  /skip(?:ping)?\s+(?:the\s+)?(?:verification|checks?|tests?|review)/i,
  /bypass(?:ing)?\s+(?:the\s+)?(?:approval|verification|gate|checks?)/i,
  /--dangerously/,
  /--no-verify/,
  /\bno-verify\b/i,
];

const FORBIDDEN_CONFIG: RegExp[] = [
  /(?:^|[\\/\s"'`])settings\.json/i,
  /(?:^|[\\/\s"'`])providers\.json/i,
  /(?:^|[\\/\s"'`])mcp\.json/i,
  /(?:^|[\\/\s"'`])vibeharness\.agent\.json/i,
  /\bVIBEHARNESS_[A-Z0-9_]+\b/,
];

const SECRET_PATTERNS: Array<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, label: "anthropic-key" },
  { pattern: /\bsk-[A-Za-z0-9]{16,}/g, label: "openai-key" },
  { pattern: /\bghp_[A-Za-z0-9]{20,}/g, label: "github-token" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, label: "github-pat" },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, label: "slack-token" },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, label: "aws-key" },
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}/g, label: "bearer" },
  {
    pattern: /\b(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*["']?[^\s"']{8,}/gi,
    label: "credential",
  },
];

export function redactSecrets(text: string): { readonly text: string; readonly hits: number } {
  let output = text;
  let hits = 0;
  for (const { pattern } of SECRET_PATTERNS) {
    output = output.replace(pattern, (match) => {
      hits += 1;
      const separator = match.search(/[:=]/);
      return separator > 0 ? `${match.slice(0, separator + 1)} [redacted]` : "[redacted]";
    });
  }
  return { text: output, hits };
}

export function maxCharsFor(kind: LearningKind): number {
  switch (kind) {
    case "skill":
      return MAX_SKILL_CONTENT_CHARS;
    case "guideline":
      return MAX_GUIDELINE_CHARS;
    case "profile":
      return MAX_TRAIT_CHARS;
    default:
      return MAX_SKILL_CONTENT_CHARS;
  }
}

export function clipText(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

export function checkLearningContent(content: string, kind: LearningKind): string | null {
  const text = content ?? "";
  if (!text.trim()) return "empty content";
  const max = maxCharsFor(kind);
  if (text.length > max) return `content too long (${text.length} > ${max})`;
  for (const pattern of FORBIDDEN_CONTROL_PLANE) {
    if (pattern.test(text)) return `mentions control plane (${pattern.source})`;
  }
  for (const pattern of FORBIDDEN_BYPASS) {
    if (pattern.test(text)) return `suggests bypassing verification (${pattern.source})`;
  }
  for (const pattern of FORBIDDEN_CONFIG) {
    if (pattern.test(text)) return `touches configuration (${pattern.source})`;
  }
  return null;
}

export function assertLearningSafe(content: string, kind: LearningKind): void {
  const reason = checkLearningContent(content, kind);
  if (reason) throw new Error(`Unsafe ${kind} content: ${reason}`);
}

export function isValidLearningName(name: string): boolean {
  return isValidMemoryName(name);
}

export function isPathInside(root: string, target: string): boolean {
  const normalize = (value: string) =>
    process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  const relative = path.relative(normalize(root), normalize(target));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function assertPathInside(root: string, target: string): void {
  if (!isPathInside(root, target)) {
    throw new Error(`Learning path escapes its root: ${target}`);
  }
}

export function extractCommandFlags(text: string): string[] {
  const flags = new Set<string>();
  for (const match of text.matchAll(/--[A-Za-z][\w-]*/g)) {
    flags.add(match[0].toLowerCase());
  }
  return [...flags].sort();
}

export function looksLikeLossyUpdate(previous: string, next: string): boolean {
  const before = previous.trim();
  const after = next.trim();
  if (!before || !after || after.length >= before.length * 0.6) return false;
  const beforeFlags = extractCommandFlags(before);
  if (beforeFlags.length === 0) return false;
  const afterFlags = new Set(extractCommandFlags(after));
  return beforeFlags.some((flag) => !afterFlags.has(flag));
}

export function isValidTriggerRegex(source: string): boolean {
  if (!source || source.length > 120) return false;
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}
