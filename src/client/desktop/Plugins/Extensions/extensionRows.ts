export type ExtensionRow = {
  readonly id: string;
  readonly name: string;
  readonly source: "user" | "workspace" | "builtin";
  readonly tools: readonly string[];
};

export type ExtensionChannel = "official" | "community" | "mine";

export function filterExtensionRows<T extends ExtensionRow>(
  extensions: readonly T[],
  channel: ExtensionChannel,
  searchText: string,
): T[] {
  const query = searchText.trim().toLowerCase();
  return extensions.filter((extension) => {
    if (channel === "official" && extension.source !== "builtin") return false;
    if (channel === "community") return false;
    if (channel === "mine" && extension.source === "builtin") return false;
    const searchable = `${extension.name} ${extension.id} ${extension.tools.join(" ")}`;
    return !query || searchable.toLowerCase().includes(query);
  });
}
