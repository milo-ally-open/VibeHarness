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

export interface GitStatusEntry {
  readonly index: string;
  readonly worktree: string;
  readonly path: string;
}

export interface GitDiffLine {
  readonly kind: "meta" | "context" | "added" | "removed" | "hunk";
  readonly text: string;
  readonly oldLine?: number;
  readonly newLine?: number;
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

export function parseGitStatusOutput(output: string): {
  readonly header: string;
  readonly staged: GitStatusEntry[];
  readonly unstaged: GitStatusEntry[];
  readonly untracked: GitStatusEntry[];
  readonly conflicted: GitStatusEntry[];
  readonly clean: boolean;
  readonly notes: string[];
} {
  const lines = output.split(/\r?\n/).filter((line) => line.trim());
  const header = lines[0] ?? "";
  const staged: GitStatusEntry[] = [];
  const unstaged: GitStatusEntry[] = [];
  const untracked: GitStatusEntry[] = [];
  const conflicted: GitStatusEntry[] = [];
  const notes: string[] = [];

  for (const line of lines.slice(1)) {
    const match = /^([ MADRCU?!]{2}) (.+)$/.exec(line);
    if (!match) {
      notes.push(line);
      continue;
    }

    const entry: GitStatusEntry = {
      index: match[1]![0]!,
      worktree: match[1]![1]!,
      path: match[2]!,
    };
    if (entry.index === "?" && entry.worktree === "?") {
      untracked.push(entry);
    } else if (entry.index === "U" || entry.worktree === "U"
      || entry.index === "A" && entry.worktree === "A"
      || entry.index === "D" && entry.worktree === "D") {
      conflicted.push(entry);
    } else {
      if (entry.index !== " ") staged.push(entry);
      if (entry.worktree !== " ") unstaged.push(entry);
    }
  }

  return {
    header,
    staged,
    unstaged,
    untracked,
    conflicted,
    clean: lines.length === 1,
    notes,
  };
}

export function parseGitDiffOutput(output: string): {
  readonly lines: GitDiffLine[];
  readonly added: number;
  readonly removed: number;
} {
  const lines: GitDiffLine[] = [];
  let added = 0;
  let removed = 0;
  let oldLine = 0;
  let newLine = 0;

  const source = output.replace(/(?:\r?\n)+$/, "");
  for (const text of source.split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      lines.push({ kind: "hunk", text });
      continue;
    }
    if (text.startsWith("+") && !text.startsWith("+++")) {
      lines.push({ kind: "added", text, newLine });
      added += 1;
      newLine += 1;
      continue;
    }
    if (text.startsWith("-") && !text.startsWith("---")) {
      lines.push({ kind: "removed", text, oldLine });
      removed += 1;
      oldLine += 1;
      continue;
    }
    if (text.startsWith("diff ") || text.startsWith("index ")
      || text.startsWith("---") || text.startsWith("+++")) {
      lines.push({ kind: "meta", text });
      continue;
    }
    lines.push({ kind: "context", text, oldLine, newLine });
    oldLine += 1;
    newLine += 1;
  }

  return { lines, added, removed };
}
