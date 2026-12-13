export interface DirectoryItem {
  readonly kind: "dir" | "file";
  readonly name: string;
}

export interface SearchMatch {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export interface WebSearchItem {
  readonly title: string;
  readonly url: string;
  readonly excerpt?: string;
}

export interface WebFetchDocument {
  readonly url?: string;
  readonly status?: number;
  readonly body: string;
  readonly truncated: boolean;
}

export function parseDirectoryOutput(output: string): {
  readonly entries: DirectoryItem[];
  readonly notes: string[];
} {
  const entries: DirectoryItem[] = [];
  const notes: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^(dir|file) (.+)$/.exec(line);
    if (match) entries.push({ kind: match[1] as DirectoryItem["kind"], name: match[2]! });
    else if (line.trim()) notes.push(line.trim());
  }
  return { entries, notes };
}

export function parsePathOutput(output: string): {
  readonly paths: string[];
  readonly notes: string[];
} {
  const paths: string[] = [];
  const notes: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const value = line.trim();
    if (!value) continue;
    if (value.startsWith("...") || (value.startsWith("(") && value.endsWith(")"))) {
      notes.push(value);
    } else {
      paths.push(value);
    }
  }
  return { paths, notes };
}

export function parseGrepOutput(output: string): {
  readonly matches: SearchMatch[];
  readonly notes: string[];
} {
  const matches: SearchMatch[] = [];
  const notes: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^(.*):(\d+): ?(.*)$/.exec(line);
    if (match) {
      matches.push({ file: match[1]!, line: Number(match[2]), text: match[3]! });
    } else if (line.trim()) {
      notes.push(line.trim());
    }
  }
  return { matches, notes };
}

export function parseWebSearchOutput(output: string): {
  readonly results: WebSearchItem[];
  readonly notes: string[];
} {
  const results: WebSearchItem[] = [];
  const notes: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const value = line.trim();
    const result = /^- \[(.+?)\]\((https?:\/\/[^)\s]+)\)(?:\s+—\s+(.*))?$/.exec(value);
    if (result) {
      results.push({
        title: result[1]!,
        url: result[2]!,
        ...(result[3] ? { excerpt: result[3] } : {}),
      });
    } else if (value && !value.startsWith("External web content follows")
      && !value.startsWith("Web search results for")) {
      notes.push(value);
    }
  }
  return { results, notes };
}

export function parseWebFetchOutput(output: string): WebFetchDocument {
  const body: string[] = [];
  let url: string | undefined;
  let status: number | undefined;
  let headerSeen = false;
  let truncated = false;

  for (const line of output.split(/\r?\n/)) {
    if (!headerSeen && line.startsWith("External web content follows")) continue;
    const header = /^Fetched: (.+) \(HTTP (\d+)\)$/.exec(line.trim());
    if (!headerSeen && header) {
      url = header[1];
      status = Number(header[2]);
      headerSeen = true;
      continue;
    }
    if (line.trim().startsWith("(Content truncated at ")) {
      truncated = true;
      continue;
    }
    body.push(line);
  }

  return {
    ...(url ? { url } : {}),
    ...(status === undefined ? {} : { status }),
    body: body.join("\n").trim(),
    truncated,
  };
}
