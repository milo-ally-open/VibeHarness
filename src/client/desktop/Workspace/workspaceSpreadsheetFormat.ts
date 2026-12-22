function decodeDelimited(bytes: Uint8Array, delimiter: string): string[][] {
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && field.length === 0) quoted = true;
    else if (character === delimiter) {
      row.push(field);
      field = "";
    } else if (character === "\r" || character === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (character === "\r" && text[index + 1] === "\n") index += 1;
    } else field += character;
  }
  if (field.length > 0 || row.length > 0 || (text.length > 0 && !/[\r\n]$/.test(text))) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function encodeDelimited(rows: readonly (readonly string[])[], delimiter: string): Uint8Array {
  const text = rows.map((row) => row.map((value) => {
    if (value.includes('"') || value.includes(delimiter) || /[\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
    return value;
  }).join(delimiter)).join("\n");
  return new TextEncoder().encode(text);
}

export function tsvToCsv(bytes: Uint8Array): Uint8Array {
  return encodeDelimited(decodeDelimited(bytes, "\t"), ",");
}

export function csvToTsv(bytes: Uint8Array): Uint8Array {
  return encodeDelimited(decodeDelimited(bytes, ","), "\t");
}
