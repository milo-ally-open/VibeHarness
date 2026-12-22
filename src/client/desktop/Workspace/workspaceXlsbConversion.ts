/** Converts binary Excel workbooks to the editable OOXML format used by the workspace editor. */
export async function convertXlsbToXlsx(bytes: Uint8Array): Promise<Uint8Array> {
  const XLSX = await import("@e965/xlsx");
  const workbook = XLSX.read(bytes, { type: "array", cellDates: true, cellStyles: true, cellNF: true, cellFormula: true });
  const output = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  return output instanceof Uint8Array ? output : new Uint8Array(output);
}
