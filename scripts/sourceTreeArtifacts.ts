/** Recognize compiler output without treating handwritten JavaScript as generated. */
export function sourceArtifactKind(name: string, siblings: ReadonlySet<string>): "generated" | "paired" | undefined {
  if ([".tsbuildinfo", ".js.map", ".jsx.map", ".mjs.map", ".cjs.map", ".d.ts.map", ".d.mts.map", ".d.cts.map"]
    .some((suffix) => name.endsWith(suffix))
    || /^\.vibeharness-runtime-\d+-[0-9a-f-]+\.json$/i.test(name)) return "generated";

  const output = /^(.*?)(\.d\.ts|\.d\.mts|\.d\.cts|\.js|\.jsx|\.mjs|\.cjs)$/.exec(name);
  if (!output) return undefined;
  const [, stem, extension] = output;
  const sources: Record<string, readonly string[]> = {
    ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"],
    ".d.ts": [".ts", ".tsx"], ".d.mts": [".mts"], ".d.cts": [".cts"],
  };
  return sources[extension!]?.some((suffix) => siblings.has(`${stem}${suffix}`)) ? "paired" : undefined;
}
