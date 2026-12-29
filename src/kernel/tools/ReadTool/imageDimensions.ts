/** Read dimensions from common image headers without decoding the bitmap. */
export function imageDimensions(bytes: Buffer, mime: string): { width: number; height: number } | undefined {
  const dimensions = (width: number, height: number) => width > 0 && height > 0 ? { width, height } : undefined;
  if (mime === "image/png" && bytes.length >= 24) return dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (mime === "image/gif" && bytes.length >= 10) return dimensions(bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  if (mime === "image/bmp" && bytes.length >= 26 && bytes.subarray(0, 2).toString("ascii") === "BM") {
    const headerSize = bytes.readUInt32LE(14);
    if (headerSize === 12 && bytes.length >= 26) return dimensions(bytes.readUInt16LE(18), bytes.readUInt16LE(20));
    if (headerSize >= 40 && bytes.length >= 26) return dimensions(bytes.readInt32LE(18), Math.abs(bytes.readInt32LE(22)));
  }
  if (mime === "image/x-icon" && bytes.length >= 22 && bytes[2] === 1 && bytes[3] === 0) {
    return dimensions(bytes[6] || 256, bytes[7] || 256);
  }
  if (mime === "image/avif") {
    const type = Buffer.from("ispe");
    const boxType = bytes.indexOf(type);
    if (boxType >= 4 && boxType + 16 <= bytes.length) {
      const boxSize = bytes.readUInt32BE(boxType - 4);
      if (boxSize >= 20 && boxType - 4 + boxSize <= bytes.length) {
        return dimensions(bytes.readUInt32BE(boxType + 8), bytes.readUInt32BE(boxType + 12));
      }
    }
  }
  if (mime === "image/tiff" && bytes.length >= 14) {
    const littleEndian = bytes[0] === 0x49 && bytes[1] === 0x49;
    const bigEndian = bytes[0] === 0x4d && bytes[1] === 0x4d;
    if (!littleEndian && !bigEndian) return undefined;
    const read16 = littleEndian ? (offset: number) => bytes.readUInt16LE(offset) : (offset: number) => bytes.readUInt16BE(offset);
    const read32 = littleEndian ? (offset: number) => bytes.readUInt32LE(offset) : (offset: number) => bytes.readUInt32BE(offset);
    if (read16(2) !== 42) return undefined;
    const ifdOffset = read32(4);
    if (ifdOffset + 2 > bytes.length) return undefined;
    const count = Math.min(read16(ifdOffset), Math.floor((bytes.length - ifdOffset - 2) / 12));
    let width: number | undefined;
    let height: number | undefined;
    for (let index = 0; index < count; index += 1) {
      const entry = ifdOffset + 2 + index * 12;
      const tag = read16(entry);
      if (tag !== 256 && tag !== 257) continue;
      const type = read16(entry + 2);
      const valueCount = read32(entry + 4);
      if (valueCount !== 1) continue;
      const value = type === 3 ? read16(entry + 8) : type === 4 ? read32(entry + 8) : undefined;
      if (tag === 256) width = value;
      else height = value;
    }
    if (width && height) return dimensions(width, height);
  }
  if (mime === "image/webp" && bytes.length >= 30) {
    const kind = bytes.toString("ascii", 12, 16);
    if (kind === "VP8X") return dimensions(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
    if (kind === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (kind === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return dimensions(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
    }
  }
  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset++] !== 0xff) return undefined;
      while (bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset++];
      if (marker === undefined || marker === 0xda || marker === 0xd9) return undefined;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return undefined;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) return undefined;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 7) {
        return dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
      }
      offset += length;
    }
  }
  return undefined;
}
