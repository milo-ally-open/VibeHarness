import { posix } from "node:path";
import { unzipSync } from "fflate";
import { validateZipSize, type OfficeDocumentCache } from "./officeDocument.js";

const MAX_RELATIONSHIP_XML_BYTES = 256 * 1024;
// ODS content.xml contains both sheet data and drawing references. Keep visual
// discovery bounded even when the containing archive is near its larger limit.
const MAX_ODS_CONTENT_XML_BYTES = 16 * 1024 * 1024;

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

function xmlPart(bytes: Uint8Array, path: string, maxBytes = MAX_RELATIONSHIP_XML_BYTES): string {
  const parts = unzipSync(bytes, { filter: (entry) => entry.name === path && entry.originalSize <= maxBytes });
  return parts[path] ? new TextDecoder().decode(parts[path]) : "";
}

function attributeByLocalName(attributes: Record<string, string>, name: string): string | undefined {
  return Object.entries(attributes).find(([key]) => key === name || key.endsWith(`:${name}`))?.[1];
}

function normalizeOdsImageReference(href: string | undefined): string | undefined {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href) || /[\\?#\u0000-\u001f]/.test(href)) return undefined;
  let decoded: string;
  try { decoded = decodeURIComponent(href); } catch { return undefined; }
  if (decoded.startsWith("/") || /[\\?#\u0000-\u001f]/.test(decoded)) return undefined;
  const path = posix.normalize(decoded);
  const segments = path.split("/");
  if (segments.length !== 2 || segments[0]?.toLowerCase() !== "pictures"
    || !segments[1] || segments[1] === "." || segments[1] === "..") return undefined;
  return path;
}

function odsSheetImages(xml: string, sheet?: string): ReadonlySet<string> {
  const tableTag = /<(\/?)\s*(?:[\w.-]+:)?table(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const images = new Set<string>();
  let depth = 0;
  let selectedTable = false;
  let selectedTableStart = 0;
  let selectedTableFound = false;

  for (const match of xml.matchAll(tableTag)) {
    const closing = match[1] === "/";
    const attributesText = match[2] ?? "";
    const selfClosing = !closing && /\/\s*$/.test(attributesText);
    if (closing) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && selectedTable) {
        const imageTag = /<(?:[\w.-]+:)?image(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
        const tableEnd = match.index ?? selectedTableStart;
        imageTag.lastIndex = selectedTableStart;
        let imageMatch: RegExpExecArray | null;
        while ((imageMatch = imageTag.exec(xml)) && imageMatch.index < tableEnd) {
          const href = attributeByLocalName(attributes(imageMatch[1] ?? ""), "href");
          const path = normalizeOdsImageReference(href);
          if (path) images.add(path);
        }
        return images;
      }
      continue;
    }

    if (depth === 0) {
      const tableName = attributeByLocalName(attributes(attributesText), "name");
      selectedTable = !selectedTableFound && (sheet === undefined || tableName === sheet);
      if (selectedTable) {
        selectedTableFound = true;
        selectedTableStart = (match.index ?? 0) + match[0].length;
      }
      if (selfClosing) {
        if (selectedTable) return images;
        continue;
      }
      depth = 1;
      continue;
    }
    if (!selfClosing) depth += 1;
  }
  return images;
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
export function spreadsheetImageNames(
  bytes: Uint8Array,
  sheet?: string,
  cache?: OfficeDocumentCache,
): ReadonlySet<string> | undefined {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return undefined;
  validateZipSize(bytes, cache);
  const odsContent = xmlPart(bytes, "content.xml", MAX_ODS_CONTENT_XML_BYTES);
  if (odsContent) return odsSheetImages(odsContent, sheet);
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
