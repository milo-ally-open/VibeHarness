export const MAX_QUICK_OPEN_RESULTS = 200;

export function filterQuickOpenFiles(
  files: readonly string[],
  query: string,
): readonly string[] {
  const needle = query.trim().toLocaleLowerCase();
  return files
    .map((file) => {
      const normalized = file.replace(/\\/g, "/").toLocaleLowerCase();
      const name = normalized.split("/").at(-1) ?? normalized;
      const score = !needle ? 0 : name.includes(needle) ? 2 : normalized.includes(needle) ? 1 : -1;
      return { file, score };
    })
    .filter((item) => item.score >= 0)
    .sort((left, right) =>
      right.score - left.score
      || left.file.localeCompare(right.file, undefined, { sensitivity: "base" }),
    )
    .slice(0, MAX_QUICK_OPEN_RESULTS)
    .map((item) => item.file);
}

export function splitQuickOpenPath(path: string): { directory: string; name: string } {
  const normalized = path.replace(/\\/g, "/");
  const separator = normalized.lastIndexOf("/");
  return separator < 0
    ? { directory: "", name: normalized }
    : { directory: normalized.slice(0, separator), name: normalized.slice(separator + 1) };
}
