import { translate } from "../I18n/i18n.js";

export interface DirectoryItem {
  readonly kind: "dir" | "file";
  readonly name: string;
}

export interface SearchMatch {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export interface DiagnosticItem {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly severity: "error" | "warning";
  readonly code?: string;
  readonly message: string;
}

export interface DiagnosticOutput {
  readonly diagnostics: readonly DiagnosticItem[];
  readonly notes: readonly string[];
}

export function parseDiagnosticOutput(output: string): DiagnosticOutput {
  const diagnostics: DiagnosticItem[] = [];
  const notes: string[] = [];
  const pattern = /^(.+)\((\d+),(\d+)\): (error|warning)(?: ([^:]+))?: (.*)$/;

  for (const line of output.split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (match) {
      diagnostics.push({
        file: match[1]!,
        line: Number(match[2]),
        column: Number(match[3]),
        severity: match[4] as DiagnosticItem["severity"],
        ...(match[5] ? { code: match[5] } : {}),
        message: match[6]!,
      });
    } else if (line.trim()) {
      notes.push(line);
    }
  }

  return { diagnostics, notes };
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

export interface EditPreview {
  readonly path: string;
  readonly edits: { readonly oldText: string; readonly newText: string; readonly replaceAll: boolean }[];
}

export interface PatchPreview {
  readonly operations: {
    readonly kind: "update" | "add" | "delete";
    readonly path: string;
    readonly hunks: { readonly oldText: string; readonly newText: string }[];
    readonly addedLines: string[];
  }[];
  readonly error?: string;
}

export interface AskQuestionPreview {
  readonly question: string;
  readonly options: readonly string[];
  readonly descriptions: readonly string[];
}

export interface NumberedOutput {
  readonly lines: { readonly number: number; readonly text: string }[];
  readonly notes: string[];
}

export interface ReadManySection {
  readonly path: string;
  readonly output: string;
}

export interface AdmissionPreview {
  readonly tier: string;
  readonly taskShape: string;
  readonly lanes: readonly {
    readonly id: string;
    readonly objective: string;
    readonly ownedPaths: readonly string[];
    readonly verificationCommands: readonly string[];
  }[];
}

export type SpecPreview =
  | {
      readonly kind: "tool";
      readonly tool: Record<string, unknown>;
      readonly program: Record<string, unknown>;
      readonly programmable: boolean;
      readonly state: unknown;
      readonly observations: readonly Record<string, unknown>[];
    }
  | {
      readonly kind: "catalog";
      readonly tools: readonly Record<string, unknown>[];
      readonly recentCalls: readonly Record<string, unknown>[];
    };

export interface EnhancementPreview {
  readonly toolId: string;
  readonly version: string;
  readonly committed: boolean;
}

export interface VideoFrameLabel {
  readonly index: number;
  readonly timestamp: string;
  readonly failed: boolean;
  readonly failure?: string;
}

export interface BrowserPageSummary {
  readonly message: string;
  readonly url?: string;
  readonly title?: string;
  readonly notes: readonly string[];
}

export interface BrowserSnapshotNode {
  readonly ref: string;
  readonly tag: string;
  readonly inputType?: string;
  readonly role?: string;
  readonly name?: string;
  readonly href?: string;
  readonly value?: string;
  readonly bounds?: string;
}

export interface BrowserSnapshot {
  readonly url?: string;
  readonly title?: string;
  readonly viewport?: string;
  readonly nodes: readonly BrowserSnapshotNode[];
  readonly notes: readonly string[];
}

export function parseBrowserPageSummary(output: string): BrowserPageSummary {
  const lines = output.split(/\r?\n/);
  let url: string | undefined;
  let title: string | undefined;
  const notes: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith("url: ")) url = line.slice(5).trim();
    else if (line.startsWith("title: ")) title = line.slice(7).trim();
    else if (line.trim()) notes.push(line.trim());
  }
  return {
    message: lines[0]?.trim() ?? "",
    ...(url ? { url } : {}),
    ...(title ? { title } : {}),
    notes,
  };
}

export function parseBrowserSnapshot(output: string): BrowserSnapshot {
  let url: string | undefined;
  let title: string | undefined;
  let viewport: string | undefined;
  const nodes: BrowserSnapshotNode[] = [];
  const notes: string[] = [];

  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("url: ")) {
      url = line.slice(5).trim();
      continue;
    }
    if (line.startsWith("title: ")) {
      title = line.slice(7).trim();
      continue;
    }
    if (line.startsWith("viewport: ")) {
      viewport = line.slice(10).trim();
      continue;
    }
    const node = /^\[(e\d+)\]\s+<([\w-]+)(?:\s+type=([^>\s]+))?>\s*(.*)$/.exec(line);
    if (!node) {
      if (line.trim()) notes.push(line.trim());
      continue;
    }

    const details = node[4] ?? "";
    const bounds = /\s+@(\d+,\d+\s+\d+x\d+)$/.exec(details);
    const quoted = /"(?:\\.|[^"\\])*"/.exec(details)?.[0];
    let name: string | undefined;
    if (quoted) {
      try {
        const value: unknown = JSON.parse(quoted);
        if (typeof value === "string") name = value;
      } catch {
        name = quoted.slice(1, -1);
      }
    }
    const role = /(?:^|\s)role=([^\s]+)/.exec(details)?.[1];
    const href = /(?:^|\s)href=(?:"([^"]*)"|(\S+))/.exec(details);
    const value = /(?:^|\s)value=("(?:\\.|[^"\\])*"|\S+)/.exec(details)?.[1];
    let inputValue: string | undefined;
    if (value) {
      try {
        const parsed: unknown = JSON.parse(value);
        inputValue = typeof parsed === "string" ? parsed : value;
      } catch {
        inputValue = value;
      }
    }
    nodes.push({
      ref: node[1]!,
      tag: node[2]!,
      ...(node[3] ? { inputType: node[3] } : {}),
      ...(role ? { role } : {}),
      ...(name ? { name } : {}),
      ...(href ? { href: href[1] ?? href[2] } : {}),
      ...(inputValue ? { value: inputValue } : {}),
      ...(bounds ? { bounds: bounds[1] } : {}),
    });
  }

  return {
    ...(url ? { url } : {}),
    ...(title ? { title } : {}),
    ...(viewport ? { viewport } : {}),
    nodes,
    notes,
  };
}

export function parseVideoFrameLabels(output: string): VideoFrameLabel[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = /^frame\s+(\d+)\s*=\s*(.*)$/.exec(line.trim());
    if (!match) return [];
    const index = Number(match[1]);
    const value = match[2] ?? "";
    const failure = /\s+—\s+FAILED:\s*(.*)$/.exec(value);
    return [{
      index,
      timestamp: failure ? value.slice(0, failure.index).trim() : value.trim(),
      failed: failure !== null,
      ...(failure ? { failure: failure[1]!.trim() } : {}),
    }];
  });
}

export function parseSpecOutput(output: string): SpecPreview | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  const value = asRecord(parsed);
  if (value.tool && typeof value.tool === "object" && !Array.isArray(value.tool)) {
    return {
      kind: "tool",
      tool: asRecord(value.tool),
      program: asRecord(value.program),
      programmable: value.programmable === true,
      state: value.state,
      observations: recordList(value.observations),
    };
  }
  if (Array.isArray(value.tools)) {
    return {
      kind: "catalog",
      tools: recordList(value.tools),
      recentCalls: recordList(value.recentCalls),
    };
  }
  return undefined;
}

export function parseEnhancementOutput(output: string): EnhancementPreview | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  const value = asRecord(parsed);
  if (typeof value.toolId !== "string" || typeof value.version !== "string") {
    return undefined;
  }
  return {
    toolId: value.toolId,
    version: value.version,
    committed: value.committed === true,
  };
}

function recordList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> =>
      item !== null && typeof item === "object" && !Array.isArray(item))
    : [];
}

export function parseAdmissionInput(input: unknown): AdmissionPreview {
  const args = asRecord(input);
  const lanes = Array.isArray(args.lanes) ? args.lanes : [];
  return {
    tier: typeof args.tier === "string" ? args.tier : "",
    taskShape: typeof args.taskShape === "string" ? args.taskShape : "",
    lanes: lanes.flatMap((value) => {
      const lane = asRecord(value);
      if (typeof lane.id !== "string" && typeof lane.objective !== "string") return [];
      return [{
        id: typeof lane.id === "string" ? lane.id : "",
        objective: typeof lane.objective === "string" ? lane.objective : "",
        ownedPaths: stringList(lane.ownedPaths),
        verificationCommands: stringList(lane.verificationCommands),
      }];
    }),
  };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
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

export function parseMultiEditInput(input: unknown): {
  readonly groups: EditPreview[];
  readonly error?: string;
} {
  const args = asRecord(input);
  const fallbackPath = typeof args.path === "string" ? args.path.trim() : "";
  const rawEdits = Array.isArray(args.edits) ? args.edits : [];
  if (rawEdits.length === 0) return { groups: [], error: translate("toolOutput.noEdits") };

  const groups = new Map<string, { path: string; edits: EditPreview["edits"][number][] }>();
  for (const value of rawEdits) {
    const edit = asRecord(value);
    const path = typeof edit.path === "string" ? edit.path.trim() : fallbackPath;
    if (!path) return { groups: [], error: translate("toolOutput.missingPath") };
    if (typeof edit.oldText !== "string" || edit.oldText.length === 0) {
      return { groups: [], error: translate("toolOutput.missingOldText", { path }) };
    }
    const current = groups.get(path) ?? { path, edits: [] };
    current.edits.push({
      oldText: edit.oldText,
      newText: typeof edit.newText === "string" ? edit.newText : "",
      replaceAll: edit.replaceAll === true,
    });
    groups.set(path, current);
  }

  return { groups: [...groups.values()] };
}

export function parsePatchPreview(patch: string): PatchPreview {
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const operations: {
    kind: "update" | "add" | "delete";
    path: string;
    hunks: { oldText: string[]; newText: string[] }[];
    addedLines: string[];
  }[] = [];
  let current: (typeof operations)[number] | null = null;
  let hunk: { oldText: string[]; newText: string[] } | null = null;
  let started = false;
  let ended = false;

  const finishHunk = () => {
    if (current && hunk) current.hunks.push(hunk);
    hunk = null;
  };
  const finishOperation = () => {
    finishHunk();
    if (current) operations.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line === "*** Begin Patch") {
      started = true;
      continue;
    }
    if (line === "*** End Patch") {
      finishOperation();
      ended = true;
      break;
    }
    const file = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line);
    if (file) {
      finishOperation();
      current = {
        kind: file[1]!.toLowerCase() as "update" | "add" | "delete",
        path: file[2]!.trim(),
        hunks: [],
        addedLines: [],
      };
      continue;
    }
    if (!current || current.kind === "delete" || line === "") continue;
    if (current.kind === "add") {
      if (!rawLine.startsWith("+")) {
        return { operations: [], error: translate("toolOutput.invalidAdd", { path: current.path }) };
      }
      current.addedLines.push(rawLine.slice(1));
      continue;
    }
    if (line.startsWith("@@")) {
      finishHunk();
      hunk = { oldText: [], newText: [] };
      continue;
    }
    if (!hunk) return { operations: [], error: translate("toolOutput.missingHunk", { path: current.path }) };
    if (rawLine.startsWith("+")) hunk.newText.push(rawLine.slice(1));
    else if (rawLine.startsWith("-")) hunk.oldText.push(rawLine.slice(1));
    else if (rawLine.startsWith(" ")) {
      const context = rawLine.slice(1);
      hunk.oldText.push(context);
      hunk.newText.push(context);
    } else {
      hunk.oldText.push(rawLine);
      hunk.newText.push(rawLine);
    }
  }

  if (!started || !ended || operations.length === 0) {
    return { operations: [], error: translate("toolOutput.invalidPatch") };
  }
  return {
    operations: operations.map((operation) => ({
      ...operation,
      hunks: operation.hunks.map((part) => ({
        oldText: part.oldText.join("\n"),
        newText: part.newText.join("\n"),
      })),
    })),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function parseAskQuestions(input: unknown): AskQuestionPreview[] {
  const args = asRecord(input);
  const entries: unknown[] = Array.isArray(args.questions)
    ? args.questions
    : typeof args.question === "string" ? [args] : [];

  return entries.flatMap((entry) => {
    const questionRecord = asRecord(entry);
    const question = typeof questionRecord.question === "string"
      ? questionRecord.question.trim()
      : "";
    if (!question) return [];

    const options: string[] = [];
    const descriptions: string[] = [];
    for (const raw of Array.isArray(questionRecord.options) ? questionRecord.options : []) {
      const option = typeof raw === "string" || typeof raw === "number"
        ? { label: String(raw) }
        : asRecord(raw);
      const label = ["label", "text", "title", "value", "option", "name"]
        .map((key) => option[key])
        .find((value) => typeof value === "string" && value.trim());
      if (label === undefined) continue;
      options.push(String(label).trim());
      const description = ["description", "detail", "hint", "desc", "note", "explanation"]
        .map((key) => option[key])
        .find((value) => typeof value === "string" && value.trim());
      descriptions.push(description === undefined ? "" : String(description).trim());
    }
    return [{ question, options, descriptions }];
  });
}

export function parseAskAnswers(output: string): string[] {
  const answers: string[] = [];
  let current = -1;
  for (const line of output.split(/\r?\n/)) {
    const numbered = /^(\d+)\.\s/.exec(line);
    if (numbered) {
      current = Number(numbered[1]) - 1;
      continue;
    }
    const answer = /^\s*→\s*(.*)$/.exec(line);
    if (!answer || current < 0) continue;
    const value = answer[1]!.trim();
    answers[current] = (
      value === "（未回答）"
      || value === "(Unanswered)"
      || value === "(응답 없음)"
      || value === "（응답 없음）"
    ) ? "" : value;
  }
  return answers;
}

export function parseNumberedOutput(output: string): NumberedOutput {
  const lines: NumberedOutput["lines"][number][] = [];
  const notes: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^(\d+): ?(.*)$/.exec(line);
    if (match) lines.push({ number: Number(match[1]), text: match[2]! });
    else if (line.trim()) notes.push(line);
  }
  return { lines, notes };
}

export function parseReadManyOutput(output: string): ReadManySection[] {
  const sections: ReadManySection[] = [];
  let current: { path: string; lines: string[] } | null = null;
  for (const line of output.split(/\r?\n/)) {
    const header = /^=== (.+) ===$/.exec(line);
    if (header) {
      if (current) sections.push({ path: current.path, output: current.lines.join("\n").trim() });
      current = { path: header[1]!, lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push({ path: current.path, output: current.lines.join("\n").trim() });
  if (sections.length === 0 && output.trim()) {
    sections.push({ path: "", output: output.trim() });
  }
  return sections;
}
