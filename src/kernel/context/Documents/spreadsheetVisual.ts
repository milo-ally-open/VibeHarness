import { posix } from "node:path";
import { unzipSync } from "fflate";
import { validateZipSize } from "./officeDocument.js";

const MAX_RELATIONSHIP_XML_BYTES = 256 * 1024;

function xmlValue(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, code: string) => {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (code[0] !== "#") return named[code.toLowerCase()] ?? entity;
    const point = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return Number.isSafeInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of tag.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gs)) result[match[1]!] = xmlValue(match[3]!);
  return result;
}

function xmlPart(bytes: Uint8Array, path: string): string {
  const parts = unzipSync(bytes, { filter: (entry) => entry.name === path && entry.originalSize <= MAX_RELATIONSHIP_XML_BYTES });
  return parts[path] ? new TextDecoder().decode(parts[path]) : "";
}

function relationshipPath(part: string): string {
  return posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`);
}

function resolvePart(part: string, target: string): string | undefined {
  if (/[\\?#]/.test(target) || /^[a-z][a-z\d+.-]*:/i.test(target)) return undefined;
  const path = posix.normalize(target.startsWith("/") ? target.slice(1) : posix.join(posix.dirname(part), target));
  return path.startsWith("xl/") && !path.includes("../") ? path : undefined;
}

function relationships(bytes: Uint8Array, part: string) {
  const xml = xmlPart(bytes, relationshipPath(part));
  return [...xml.matchAll(/<(?:[\w.-]+:)?Relationship\b[^>]*>/g)].flatMap(([tag]) => {
    const attr = attributes(tag);
    const path = attr.Target && attr.TargetMode?.toLowerCase() !== "external" ? resolvePart(part, attr.Target) : undefined;
    return path && attr.Id && attr.Type ? [{ id: attr.Id, type: attr.Type, path }] : [];
  });
}

/** Follow OOXML relationships so a selected sheet never exposes another sheet's pictures. */
export function spreadsheetImageNames(bytes: Uint8Array, sheet?: string): ReadonlySet<string> | undefined {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return undefined;
  validateZipSize(bytes);
  const workbook = "xl/workbook.xml";
  const sheets = [...xmlPart(bytes, workbook).matchAll(/<(?:[\w.-]+:)?sheet\b[^>]*>/g)].map(([tag]) => attributes(tag));
  const selected = sheet === undefined ? sheets[0] : sheets.find((entry) => entry.name === sheet);
  if (!selected?.["r:id"]) return new Set();
  const sheetPart = relationships(bytes, workbook).find((rel) => rel.id === selected["r:id"] && rel.type.endsWith("/worksheet"))?.path;
  if (!sheetPart) return new Set();
  const drawings = relationships(bytes, sheetPart).filter((rel) => rel.type.endsWith("/drawing")).slice(0, 8);
  return new Set(drawings.flatMap(({ path }) => relationships(bytes, path)
    .filter((rel) => rel.type.endsWith("/image") && rel.path.startsWith("xl/media/"))
    .map((rel) => rel.path)));
}
