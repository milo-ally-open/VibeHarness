import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  LuAlarmClock,
  LuAtSign,
  LuArrowUp,
  LuBlocks,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuCircleHelp,
  LuDownload,
  LuFileText,
  LuFolder,
  LuFolderPlus,
  LuGitBranch,
  LuHouse,
  LuLoaderCircle,
  LuMinus,
  LuPanelRight,
  LuPencil,
  LuPlus,
  LuSearch,
  LuSettings,
  LuShieldAlert,
  LuSparkles,
  LuSquarePen,
  LuSquare,
  LuTrash2,
  LuWorkflow,
  LuX,
} from "react-icons/lu";
import emptyLogo from "./Renderer/logo-vibe.svg";
import {
  SettingsContent,
  SettingsNavigation,
  type SettingsSection,
  type ThemePreference,
} from "./Settings/module.js";
import {
  PluginNavigation,
  PluginView,
  type PluginCategory,
} from "./Plugins/module.js";
import { AutomationNavigation, AutomationView } from "./Automations/module.js";
import {
  ArchitectureNavigation,
  ArchitectureView,
  type WorkflowProfileId,
} from "./Workflow/module.js";
import {
  Markdown,
  flattenSessionSearchRows,
  groupToolActivityEvents,
  mergeToolLifecycleEvents,
  createStreamDeltaBatch,
  toolPreparingLabel,
  toolProgressTarget,
  type StreamDeltaBatch,
  type ToolProgressSummary,
} from "./Chat/module.js";
import { ToolEventCard, ToolPreparationCard } from "./Chat/toolEventCard.js";
import { ToolActivityGroup } from "./Chat/toolActivityGroup.js";
import { parseSseFrame } from "./Chat/sseFrame.js";
import {
  filterSlashCommands,
  encodePluginCommandPrompt,
  encodeSkillReferencePrompt,
  encodeTypedPluginCommand,
  filterSlashSkills,
  findSlashCommandQuery,
  isPluginCommand,
  insertSlashCommand,
  type SlashCommandSuggestion,
  parsePluginCommandPrompt,
  parseSkillReferencePrompt,
  type SlashSkillSuggestion,
} from "./Chat/slashCommands.js";
import { TrajectoryView } from "./Chat/trajectoryView.js";
import type {
  TrajectoryMessage,
  TrajectoryTurn,
} from "./Chat/trajectoryRows.js";
import { WorkspacePanel } from "./Workspace/module.js";
import { SubagentsPanel, type SubagentActivity } from "./Subagents/module.js";
import { ModelSelector } from "./Models/module.js";
import { AskUserCard, type AskUserCardRequest } from "./Renderer/AskUserCard";
import type {
  ApprovalRule,
  CommandRisk,
  SubagentProgressEvent,
  WorkspaceEntry,
} from "@vibeharness/agent";
import "./styles.css";
import "./Renderer/renderer.css";

type Session = {
  id: string;
  createdAt: string;
  updatedAt: string;
  title?: string;
  preview?: string;
  model?: string;
  traceId?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    cacheReported: boolean;
    calls: number;
    bySource: Record<"chat" | "web_search" | "tool" | "compaction" | "learning", {
      calls: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      cacheReported: boolean;
      requests: number;
      recentSpeed: number[];
    }>;
    latestChat?: {
      timestamp: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      contextWindow?: number;
      model: string;
    };
    contextUsage?: {
      usedTokens: number;
      source: "usage" | "estimate";
      contextWindow?: number;
      latestRequestAt?: string;
    };
    recent: Array<{
      timestamp: string;
      source: "chat" | "web_search" | "tool" | "compaction" | "learning";
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      contextWindow?: number;
      model: string;
    }>;
  };
  queuedPrompts?: QueuedPrompt[];
  turns?: Array<TrajectoryTurn & {
    model?: string;
    error?: string;
    recovered?: boolean;
    approvals?: Array<{
      approvalId: string;
      tool: string;
      requestedAt: string;
      approved?: boolean;
      resolvedAt?: string;
      reason?: "user" | "timeout" | "cancelled" | "interrupted" | "error";
    }>;
  }>;
  compactions?: Array<{
    id: string;
    startedAt: string;
    providerId: string;
    model?: string;
    status?: "completed" | "failed" | "interrupted";
    mode?: "provider" | "summary";
    endedAt?: string;
    error?: string;
  }>;
  messages?: TrajectoryMessage[];
};
type QueuedPrompt = { id: string; text: string; queuedAt: string };
type MentionQuery = {
  readonly start: number;
  readonly caret: number;
  readonly query: string;
  readonly quoted: boolean;
};

function findMentionQuery(value: string, caret: number): MentionQuery | null {
  const start = value.lastIndexOf("@", Math.max(0, caret - 1));
  if (start < 0) return null;
  const previous = value[start - 1];
  if (previous && /[\w.+-]/.test(previous)) return null;

  const quoted = value[start + 1] === '"';
  const queryStart = start + (quoted ? 2 : 1);
  const query = value.slice(queryStart, caret);
  if (query.includes('"') || (!quoted && /\s/.test(query))) return null;
  return { start, caret, query, quoted };
}

function highlightedSnippet(
  text: string,
  ranges: readonly { readonly start: number; readonly end: number }[],
): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const [index, range] of ranges.entries()) {
    const start = Math.max(cursor, Math.min(text.length, range.start));
    const end = Math.max(start, Math.min(text.length, range.end));
    if (start > cursor) parts.push(text.slice(cursor, start));
    if (end > start) {
      parts.push(
        <mark className="mc-sesssearch__mark" key={`match-${index}`}>
          {text.slice(start, end)}
        </mark>,
      );
    }
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

type SessionCheckpoint = {
  id: string;
  runId?: string;
  createdAt: string;
  status: "pending" | "complete" | "restored";
  files: Array<{
    path: string;
    restorable: boolean;
    changed?: boolean;
    added?: number;
    removed?: number;
  }>;
};
type SessionSearchHit = {
  sessionId: string;
  title: string;
  updatedAt: string;
  titleMatch: boolean;
  totalMatches: number;
  snippets: Array<{
    text: string;
    ranges: Array<{ start: number; end: number }>;
    messageIndex: number;
    role: "user" | "assistant";
    prefix: boolean;
    suffix: boolean;
  }>;
};
type Model = {
  id: string;
  provider: string;
  displayName: string;
  contextWindow?: number;
};
type RunMetrics = {
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  cache?: {
    requestCount: number;
    states: { warm: number; cold: number; no_hit: number; unknown: number };
    hitRate: number | null;
    latest: {
      state: "warm" | "cold" | "no_hit" | "unknown";
      reason: string;
      prefixChanged: boolean;
      changedSegments: string[];
      hadSamePrefixBefore: boolean;
      idleMs: number;
    };
  } | null;
  durationMs: number;
  timeToFirstTokenMs: number | null;
};

function cacheDiagnosticText(cache: NonNullable<RunMetrics["cache"]>): string {
  const diagnostic = cache.latest;
  if (diagnostic.state === "warm") return "服务商报告了缓存命中。";
  if (diagnostic.state === "cold" && diagnostic.prefixChanged) {
    return `缓存前缀发生变化：${diagnostic.changedSegments.join("、")}。`;
  }
  if (diagnostic.state === "cold") return "这是此前缀的首次请求，尚无可复用缓存。";
  if (diagnostic.reason === "cache_write_without_readback") {
    return "服务商报告写入缓存，但本次没有缓存读取。";
  }
  if (diagnostic.reason === "not_reported") return "服务商未提供缓存读取用量。";
  if (diagnostic.state === "no_hit") return "此前缀未读到缓存；缓存保留时间由服务商管理。";
  return "当前用量不足以判断缓存状态。";
}
type ProviderProfile = {
  id: string;
  name: string;
  baseUrl: string;
  reasoningEffort?: string;
  reasoningSummary?: "none" | "auto" | "concise" | "detailed";
  models: Array<{ id: string; displayName?: string }>;
  hasApiKey: boolean;
};
type Approval = {
  approvalId: string;
  tool: string;
  arguments: unknown;
  preview?: string;
  risk?: CommandRisk;
  remember?: { kind: "command-exact" | "command-prefix"; value: string };
};

function ApprovalDiff({ content }: { readonly content: string }) {
  const lines = content.split("\n");
  return <pre className="approval-diff">{lines.map((line, index) => (
    <span
      className={line.startsWith("+ ")
        ? "approval-diff__added"
        : line.startsWith("- ")
          ? "approval-diff__removed"
          : undefined}
      key={`diff-${index}`}
    >{line}{index < lines.length - 1 ? "\n" : ""}</span>
  ))}</pre>;
}

type AskUserRequest = AskUserCardRequest & { readonly runId: string };
type AgentEvent = Record<string, unknown> & { type?: string };
type GitStatus = {
  root: string;
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  files: Array<{
    path: string;
    index: string;
    worktree: string;
    untracked: boolean;
  }>;
};
type GitConfirmation =
  | { readonly action: "discard"; readonly paths: string[] }
  | { readonly action: "pull" }
  | { readonly action: "push"; readonly force: boolean; readonly step: 1 | 2 };
type GitCommit = {
  hash: string;
  shortHash: string;
  author: string;
  timestamp: number;
  subject: string;
};
type GitBranch = { name: string; hash: string; upstream: string; current: boolean };

const api = async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value as T;
};

function workspaceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function sessionTitle(session: Session | null | undefined): string {
  return session?.title?.trim()
    || session?.preview
    || session?.messages?.find((message) => message.role === "user")?.content.slice(0, 60)
    || "新对话";
}

function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [workflowProfile, setWorkflowProfile] = useState<WorkflowProfileId>("standard");
  const [workflowNodeId, setWorkflowNodeId] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<SessionCheckpoint[]>([]);
  const [checkpointLoading, setCheckpointLoading] = useState(false);
  const [checkpointError, setCheckpointError] = useState("");
  const [checkpointRestoreId, setCheckpointRestoreId] = useState<string | null>(null);
  const [sessionToDelete, setSessionToDelete] = useState<Session | null>(null);
  const [sessionToRename, setSessionToRename] = useState<Session | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<ProviderProfile[]>([]);
  const [model, setModel] = useState(localStorage.getItem("vibeharness.model") ?? "");
  const [draft, setDraft] = useState("");
  const [draftQueueId, setDraftQueueId] = useState<string | null>(null);
  const [mentionQuery, setMentionQuery] = useState<MentionQuery | null>(null);
  const [mentionEntries, setMentionEntries] = useState<WorkspaceEntry[]>([]);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [slashCommands, setSlashCommands] = useState<SlashCommandSuggestion[]>([]);
  const [slashSkills, setSlashSkills] = useState<SlashSkillSuggestion[]>([]);
  const [slashCommandActiveIndex, setSlashCommandActiveIndex] = useState(0);
  const [selectedSlashCommand, setSelectedSlashCommand] =
    useState<SlashCommandSuggestion | null>(null);
  const [selectedSlashSkills, setSelectedSlashSkills] = useState<SlashSkillSuggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("正在连接 Agent…");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [toolProgress, setToolProgress] = useState<ToolProgressSummary | null>(null);
  const [runMetrics, setRunMetrics] = useState<RunMetrics | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [askRequests, setAskRequests] = useState<AskUserRequest[]>([]);
  const [approvalRules, setApprovalRules] = useState<ApprovalRule[]>([]);
  const [approvalRulesLoading, setApprovalRulesLoading] = useState(false);
  const [approvalRulesError, setApprovalRulesError] = useState("");
  const [subagentRuns, setSubagentRuns] = useState<SubagentActivity[]>([]);
  const [inspector, setInspector] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<"session" | "workspace" | "subagents">("session");
  const [view, setView] = useState("chat");
  const [pluginCategory, setPluginCategory] = useState<PluginCategory>("plugins");
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [openAI, setOpenAI] = useState(false);
  const [openAIReasoningEffort, setOpenAIReasoningEffort] = useState("");
  const [openAIReasoningSummary, setOpenAIReasoningSummary] = useState<
    "none" | "auto" | "concise" | "detailed"
  >("none");
  const [openAIConnecting, setOpenAIConnecting] = useState(false);
  const [openAIConnectionError, setOpenAIConnectionError] = useState("");
  const [openAIModelError, setOpenAIModelError] = useState("");
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem("vibeharness.theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchResults, setSearchResults] = useState<SessionSearchHit[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [searchTarget, setSearchTarget] = useState<{
    sessionId: string;
    messageIndex: number;
  } | null>(null);
  const searchRequestRef = useRef(0);
  const checkpointRequestRef = useRef(0);
  const textDeltaBatchRef = useRef<StreamDeltaBatch<AgentEvent> | null>(null);
  if (!textDeltaBatchRef.current) {
    textDeltaBatchRef.current = createStreamDeltaBatch((pending) => {
      setEvents((items) => [...items, ...pending]);
    });
  }
  const [maximized, setMaximized] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitDiff, setGitDiff] = useState("");
  const [gitFile, setGitFile] = useState("");
  const [gitError, setGitError] = useState("");
  const [gitLoading, setGitLoading] = useState(false);
  const [gitCommits, setGitCommits] = useState<GitCommit[]>([]);
  const [gitBranches, setGitBranches] = useState<GitBranch[]>([]);
  const [gitTab, setGitTab] = useState<"changes" | "history">("changes");
  const [commitMessage, setCommitMessage] = useState("");
  const [commitMessageGenerating, setCommitMessageGenerating] = useState(false);
  const [gitConfirmation, setGitConfirmation] = useState<GitConfirmation | null>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const sessionModelRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const slashQuery = findSlashCommandQuery(draft);
  const slashSuggestions = slashQuery === null
    ? []
    : filterSlashCommands(slashCommands, slashQuery);
  const slashSkillSuggestions = slashQuery === null
    ? []
    : filterSlashSkills(slashSkills, slashQuery);
  const slashChoiceCount = slashSuggestions.length + slashSkillSuggestions.length;

  useEffect(() => setSlashCommandActiveIndex(0), [slashQuery]);
  useEffect(() => {
    setSelectedSlashCommand(null);
    setSelectedSlashSkills([]);
  }, [session?.id]);

  useEffect(() => {
    void refreshSessions();
    const refreshSlashCommands = () => {
      void api<{ commands: SlashCommandSuggestion[] }>("/api/commands")
        .then(({ commands }) => setSlashCommands(commands))
        .catch(() => undefined);
    };
    refreshSlashCommands();
    window.addEventListener("vibe-harness:extensions-changed", refreshSlashCommands);
    void loadModels();
    void loadProviders();
    void window.vibeHarness?.listWorkspaces()
      .then(setWorkspaces)
      .catch(() => undefined);
    void api<{ path: string }>("/api/workspace")
      .then(({ path }) => {
        setWorkspace(path);
        if (!window.vibeHarness) setWorkspaces([path]);
      })
      .catch(() => undefined);
    void api<{ profile: {
      reasoningEffort?: string;
      reasoningSummary?: "none" | "auto" | "concise" | "detailed";
    } | null }>("/api/openai/profile")
      .then(({ profile }) => {
        const connected = Boolean(profile);
        setOpenAI(connected);
        if (profile) {
          setOpenAIReasoningEffort(profile.reasoningEffort ?? "");
          setOpenAIReasoningSummary(profile.reasoningSummary ?? "none");
          void loadModels(true);
        }
      })
      .catch(() => {});
    void window.vibeHarness?.getWindowState().then((state) => setMaximized(state.maximized));
    const disposeWindowListener = window.vibeHarness?.onWindowStateChange(setMaximized);
    return () => {
      window.removeEventListener("vibe-harness:extensions-changed", refreshSlashCommands);
      disposeWindowListener?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      api<{ skills: Array<{ name: string; description: string; source: string }> }>("/api/skills"),
      api<{ entries: Array<{
        id: string;
        type: string;
        name: string;
        description: string;
        source: string;
        installed: boolean;
        installable: boolean;
      }> }>("/api/marketplace"),
      api<{ entries: Array<{
        id: string;
        type: string;
        name: string;
        description: string;
        source: string;
        installed: boolean;
        installable: boolean;
      }> }>("/api/marketplace?channel=community"),
    ]).then(([installedResult, officialResult, communityResult]) => {
      if (cancelled) return;
      const choices = new Map<string, SlashSkillSuggestion>();
      if (installedResult.status === "fulfilled") {
        for (const skill of installedResult.value.skills) {
          choices.set(skill.name, {
            id: skill.name,
            name: skill.name,
            description: skill.description,
            source: skill.source,
            installed: true,
          });
        }
      }
      const catalogs = [
        ...(officialResult.status === "fulfilled"
          ? officialResult.value.entries.map((entry) => ({ entry, channel: undefined }))
          : []),
        ...(communityResult.status === "fulfilled"
          ? communityResult.value.entries.map((entry) => ({ entry, channel: "community" as const }))
          : []),
      ];
      for (const { entry, channel } of catalogs) {
        if (entry.type !== "skill" || !entry.installable) continue;
        const installed = choices.get(entry.id)?.installed === true || entry.installed;
        choices.set(entry.id, {
          id: entry.id,
          name: entry.name,
          description: entry.description,
          source: entry.source,
          installed,
          ...(channel ? { channel } : {}),
        });
      }
      setSlashSkills([...choices.values()]);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const openDiagnosticFile = (event: Event) => {
      const path = (event as CustomEvent<{ path?: unknown }>).detail?.path;
      if (typeof path !== "string" || !path.trim()) return;
      setInspector(true);
      setInspectorTab("workspace");
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent("vibe-open-workspace-file", {
          detail: { path },
        }));
      }, 0);
    };
    window.addEventListener("vibe-request-workspace-file", openDiagnosticFile);
    return () => window.removeEventListener("vibe-request-workspace-file", openDiagnosticFile);
  }, []);

  useEffect(() => {
    let current = true;
    setApprovalRulesLoading(true);
    void api<{ rules: ApprovalRule[] }>("/api/approval-rules")
      .then(({ rules }) => {
        if (current) {
          setApprovalRules(rules);
          setApprovalRulesError("");
        }
      })
      .catch((error) => {
        if (current) setApprovalRulesError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (current) setApprovalRulesLoading(false);
      });
    return () => { current = false; };
  }, [workspace]);

  useEffect(() => {
    if (!session?.id) {
      setWorkflowProfile("standard");
      return;
    }
    let current = true;
    void api<{ profile: string }>(
      `/api/workflow/selection?sessionId=${encodeURIComponent(session.id)}`,
    ).then(({ profile }) => {
      if (current) setWorkflowProfile(profile as WorkflowProfileId);
    }).catch(() => {
      if (current) setWorkflowProfile("standard");
    });
    return () => { current = false; };
  }, [session?.id]);

  useEffect(() => {
    if (!mentionQuery || !workspace) {
      setMentionEntries([]);
      return;
    }
    let current = true;
    const separator = mentionQuery.query.lastIndexOf("/");
    const directory = separator >= 0 ? mentionQuery.query.slice(0, separator) : "";
    const prefix = separator >= 0 ? mentionQuery.query.slice(separator + 1) : mentionQuery.query;
    void api<{ entries: WorkspaceEntry[] }>(
      `/api/workspace/files?path=${encodeURIComponent(directory)}`,
    ).then(({ entries }) => {
      if (!current) return;
      setMentionEntries(entries
        .filter((entry) => entry.name.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase()))
        .slice(0, 12));
      setMentionActiveIndex(0);
    }).catch(() => {
      if (current) setMentionEntries([]);
    });
    return () => { current = false; };
  }, [mentionQuery?.query, workspace]);

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.addEventListener("session-title", (event) => {
      const update = JSON.parse((event as MessageEvent<string>).data) as {
        sessionId: string;
        title: string;
      };
      setSessions((items) => items.map((item) => item.id === update.sessionId
        ? { ...item, title: update.title }
        : item));
      setSession((current) => current?.id === update.sessionId
        ? { ...current, title: update.title }
        : current);
    });
    source.addEventListener("approval", (event) => {
      const approval = JSON.parse((event as MessageEvent<string>).data) as Approval;
      setApprovals((items) => items.some((item) => item.approvalId === approval.approvalId)
        ? items
        : [...items, approval]);
      setView("chat");
      setStatus(`等待批准：${approval.tool}`);
    });
    source.addEventListener("ask_user", (event) => {
      const ask = JSON.parse((event as MessageEvent<string>).data) as AskUserRequest;
      setAskRequests((items) => [
        ...items.filter((item) => item.callId !== ask.callId),
        ask,
      ]);
      setView("chat");
      setStatus("Agent 正在等待你的回答");
    });
    source.addEventListener("ask_user_resolved", (event) => {
      const resolved = JSON.parse((event as MessageEvent<string>).data) as { callId: string };
      setAskRequests((items) => items.filter((item) => item.callId !== resolved.callId));
    });
    source.addEventListener("subagent", (event) => {
      const progress = JSON.parse((event as MessageEvent<string>).data) as SubagentProgressEvent;
      setSubagentRuns((current) => {
        const existing = current.find((run) => run.childSessionId === progress.childSessionId);
        const base: SubagentActivity = existing ?? {
          parentSessionId: progress.parentSessionId,
          childSessionId: progress.childSessionId,
          runId: progress.runId,
          role: "子 Agent",
          task: "",
            background: false,
          status: "running",
          startedAt: new Date().toISOString(),
          output: "",
          toolCalls: 0,
        };
        let next: SubagentActivity = base;

        if (progress.phase === "started") {
          next = {
            ...base,
            runId: progress.runId,
            role: progress.role,
            task: progress.task,
            background: progress.background,
            startedAt: progress.startedAt,
            status: "running",
            preparing: undefined,
            output: "",
            toolCalls: 0,
            durationMs: undefined,
            usage: undefined,
            error: undefined,
            childResult: undefined,
          };
        } else if (progress.phase === "event") {
          const childEvent = progress.event;
          next = {
            ...base,
            preparing: childEvent.type === "tool_call_progress"
              ? toolProgressTarget(childEvent) ?? toolPreparingLabel(childEvent) ?? undefined
              : childEvent.type === "tool_start"
                ? undefined
                : base.preparing,
            toolCalls: base.toolCalls + (childEvent.type === "tool_start" ? 1 : 0),
            output: childEvent.type === "text_delta"
              ? `${base.output}${childEvent.text}`.slice(-12_000)
              : base.output,
          };
        } else if (progress.phase === "completed") {
          next = {
            ...base,
            status: "completed",
            preparing: undefined,
            output: progress.summary,
            toolCalls: progress.toolCalls,
            durationMs: progress.durationMs,
            usage: progress.usage,
            ...(progress.childResult === undefined
              ? {}
              : { childResult: progress.childResult }),
          };
        } else if (progress.phase === "failed") {
          next = {
            ...base,
            status: progress.status,
            preparing: undefined,
            error: progress.error.message,
            output: progress.summary,
            toolCalls: progress.toolCalls,
            usage: progress.usage,
            durationMs: progress.durationMs,
            ...(progress.childResult === undefined
              ? {}
              : { childResult: progress.childResult }),
          };
        }

        return existing
          ? current.map((run) => run.childSessionId === progress.childSessionId ? next : run)
          : [...current, next];
      });
    });
    source.addEventListener("automation-session-complete", () => {
      void refreshSessions();
    });
    source.addEventListener("workspace-changed", (event) => {
      const change = JSON.parse((event as MessageEvent<string>).data) as {
        root: string;
        paths: string[];
        git: boolean;
        degraded: boolean;
      };
      window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: change }));
    });
    return () => source.close();
  }, []);

  useEffect(() => {
    if (!session?.id) return;
    let current = true;
    void api<{ asks: AskUserRequest[] }>(
      `/api/ask-user/pending?sessionId=${encodeURIComponent(session.id)}`,
    ).then(({ asks }) => {
      if (!current) return;
      setAskRequests((items) => [
        ...items.filter((item) => item.sessionId !== session.id),
        ...asks,
      ]);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [session?.id]);

  useEffect(() => {
    if (view === "git") void refreshGit();
  }, [view]);

  useEffect(() => {
    if (view !== "git") return;
    const refresh = () => { void refreshGit(); };
    window.addEventListener("vibe-workspace-changed", refresh);
    return () => window.removeEventListener("vibe-workspace-changed", refresh);
  }, [view]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      document.documentElement.dataset.theme = theme === "system"
        ? (media.matches ? "dark" : "light")
        : theme;
    };
    applyTheme();
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [theme]);

  useEffect(() => {
    streamRef.current?.scrollTo({ top: streamRef.current.scrollHeight, behavior: "smooth" });
  }, [session?.messages?.length, events]);

  useEffect(() => {
    if (!searchTarget || session?.id !== searchTarget.sessionId) return;
    const target = streamRef.current?.querySelector<HTMLElement>(
      `[data-message-index="${searchTarget.messageIndex}"]`,
    );
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
    setSearchTarget(null);
  }, [searchTarget, session?.id, session?.messages?.length]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchQuery("");
        setSearchOpen(true);
      }
      if (event.key === "Escape") {
        setSearchOpen(false);
        setSessionToDelete(null);
        setSessionToRename(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    const query = searchQuery.trim();
    const requestId = ++searchRequestRef.current;
    if (!query) {
      setSearchResults([]);
      setSearchError(false);
      setSearchLoading(false);
      return;
    }

    setSearchLoading(true);
    setSearchError(false);
    const timer = setTimeout(() => {
      void api<{ hits: SessionSearchHit[] }>(
        `/api/sessions/search?q=${encodeURIComponent(query)}&limit=20`,
      ).then(({ hits }) => {
        if (searchRequestRef.current === requestId) setSearchResults(hits);
      }).catch(() => {
        if (searchRequestRef.current === requestId) {
          setSearchResults([]);
          setSearchError(true);
        }
      }).finally(() => {
        if (searchRequestRef.current === requestId) setSearchLoading(false);
      });
    }, 160);

    return () => {
      clearTimeout(timer);
      searchRequestRef.current += 1;
    };
  }, [searchOpen, searchQuery]);

  useEffect(() => {
    setSearchIndex(0);
  }, [searchResults]);

  useEffect(() => {
    checkpointRequestRef.current += 1;
    setCheckpoints([]);
    setCheckpointRestoreId(null);
    if (session?.id) void loadCheckpoints(session.id);
    else setCheckpointLoading(false);
  }, [session?.id]);

  useEffect(() => {
    const sessionId = session?.id;
    if (!sessionId) return;
    let current = true;
    void api<{ runs: SubagentActivity[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/subagents`,
    ).then(({ runs }) => {
      if (!current) return;
      setSubagentRuns((existing) => {
        const parentRuns = existing.filter((run) => run.parentSessionId === sessionId);
        const liveRuns = new Map(parentRuns
          .filter((run) => run.status === "running")
          .map((run) => [run.childSessionId, run]));
        const restored = runs.map((run) => liveRuns.get(run.childSessionId) ?? run);
        const restoredIds = new Set(restored.map((run) => run.childSessionId));
        return [
          ...existing.filter((run) => run.parentSessionId !== sessionId),
          ...restored,
          ...parentRuns.filter((run) => run.status === "running"
            && !restoredIds.has(run.childSessionId)),
        ];
      });
    }).catch(() => undefined);
    return () => { current = false; };
  }, [session?.id]);

  async function refreshSessions(selectId?: string) {
    try {
      const result = await api<{ sessions: Session[] }>("/api/sessions");
      setSessions(result.sessions);
      const wanted = selectId ?? session?.id ?? localStorage.getItem("vibeharness.session");
      const selected = result.sessions.find((item) => item.id === wanted) ?? result.sessions[0];
      if (selected) await selectSession(selected.id);
      else await createSession();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function loadCheckpoints(sessionId: string) {
    const requestId = ++checkpointRequestRef.current;
    setCheckpointLoading(true);
    setCheckpointError("");
    try {
      const result = await api<{ checkpoints: SessionCheckpoint[] }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
      );
      if (checkpointRequestRef.current === requestId) setCheckpoints(result.checkpoints);
    } catch (error) {
      if (checkpointRequestRef.current === requestId) {
        setCheckpoints([]);
        setCheckpointError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (checkpointRequestRef.current === requestId) setCheckpointLoading(false);
    }
  }

  async function restoreCheckpoint(checkpoint: SessionCheckpoint) {
    if (!session) return;
    if (checkpointRestoreId !== checkpoint.id) {
      setCheckpointRestoreId(checkpoint.id);
      return;
    }
    try {
      await api(
        `/api/sessions/${encodeURIComponent(session.id)}/checkpoints/${encodeURIComponent(checkpoint.id)}/restore`,
        { method: "POST", body: "{}" },
      );
      setCheckpointRestoreId(null);
      await loadCheckpoints(session.id);
      setStatus("文件已恢复到本轮开始前的状态");
    } catch (error) {
      setCheckpointError(error instanceof Error ? error.message : String(error));
      setCheckpointRestoreId(null);
    }
  }

  async function selectSession(id: string) {
    const result = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`);
    setSession(result.session);
    setDraftQueueId(null);
    sessionModelRef.current = result.session.model ?? null;
    setModel(result.session.model ?? localStorage.getItem("vibeharness.model") ?? "");
    setCheckpointRestoreId(null);
    localStorage.setItem("vibeharness.session", id);
    textDeltaBatchRef.current?.discard();
    setEvents([]);
  }

  async function openSubagentSession(id: string) {
    try {
      await selectSession(id);
      setView("chat");
      setStatus("已打开子 Agent 会话");
    } catch (error) {
      setStatus(`无法打开子 Agent 会话：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function stopSubagent(id: string) {
    try {
      const result = await api<{ aborted: boolean }>(
        `/api/sessions/${encodeURIComponent(id)}/abort`,
        { method: "POST", body: "{}" },
      );
      setStatus(result.aborted ? "正在停止子 Agent" : "子 Agent 已结束");
    } catch (error) {
      setStatus(`无法停止子 Agent：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function steerSubagent(id: string, message: string) {
    await api(`/api/sessions/${encodeURIComponent(id)}/steer`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
    setStatus("子 Agent 已收到追加指令，将在当前工具步骤结束后处理");
  }

  async function continueSubagent(id: string, message: string) {
    await api(`/api/sessions/${encodeURIComponent(id)}/subagent-continue`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
    setStatus("子 Agent 已继续运行");
  }

  async function createSession() {
    try {
      const result = await api<{ session: Session }>("/api/sessions", { method: "POST", body: "{}" });
      setSession(result.session);
      setDraftQueueId(null);
      sessionModelRef.current = null;
      setModel(localStorage.getItem("vibeharness.model") ?? "");
      localStorage.setItem("vibeharness.session", result.session.id);
      setSessions((items) => [result.session, ...items.filter((item) => item.id !== result.session.id)]);
      textDeltaBatchRef.current?.discard();
      setEvents([]);
      setStatus("新会话已就绪");
      textareaRef.current?.focus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(`无法新建对话：${message}`);
    }
  }

  async function deleteSession(target: Session) {
    try {
      const result = await api<{ deleted: boolean; activeSessionId?: string }>(
        `/api/sessions/${encodeURIComponent(target.id)}`,
        {
          method: "DELETE",
          body: JSON.stringify({ activeSessionId: session?.id }),
        },
      );
      setSessionToDelete(null);
      await refreshSessions(result.activeSessionId ?? session?.id);
      setStatus("会话已删除");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function branchSession(source: Session) {
    try {
      const result = await api<{ session: Session }>(
        `/api/sessions/${encodeURIComponent(source.id)}/branch`,
        { method: "POST", body: "{}" },
      );
      setSessions((items) => [
        result.session,
        ...items.filter((item) => item.id !== result.session.id),
      ]);
      setSession(result.session);
      sessionModelRef.current = result.session.model ?? null;
      setModel(result.session.model ?? localStorage.getItem("vibeharness.model") ?? "");
      localStorage.setItem("vibeharness.session", result.session.id);
      textDeltaBatchRef.current?.discard();
      setEvents([]);
      setStatus("已从当前对话创建分支");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function renameSession(target: Session) {
    const title = renameDraft.trim();
    if (!title) return;
    try {
      await api(`/api/sessions/${encodeURIComponent(target.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      setSessions((items) => items.map((item) =>
        item.id === target.id ? { ...item, title } : item,
      ));
      setSession((current) => current?.id === target.id
        ? { ...current, title }
        : current);
      setSessionToRename(null);
      setStatus("会话标题已更新");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function exportSession() {
    if (!session) return;
    try {
      const exported = await api<{ filename: string; content: string }>(
        `/api/sessions/${encodeURIComponent(session.id)}/export`,
      );
      if (window.vibeHarness) {
        const result = await window.vibeHarness.saveSessionExport(
          exported.filename,
          exported.content,
        );
        if (!result.cancelled) setStatus(`已导出到 ${result.filePath ?? exported.filename}`);
        return;
      }

      const blob = new Blob([exported.content], {
        type: "text/markdown;charset=utf-8",
      });
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = exported.filename;
      link.click();
      URL.revokeObjectURL(objectUrl);
      setStatus("对话已导出为 Markdown");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function loadModels(includeOpenAI = openAI) {
    try {
      const result = await api<{ models: Model[] }>("/api/models");
      let availableModels = result.models;
      setOpenAIModelError("");
      if (includeOpenAI) {
        try {
          const accountModels = await api<{ models: Model[] }>("/api/openai/models");
          const merged = new Map(availableModels.map((item) => [item.id, item]));
          for (const item of accountModels.models) merged.set(item.id, item);
          availableModels = [...merged.values()];
        } catch (error) {
          setOpenAIModelError(error instanceof Error ? error.message : String(error));
        }
      }
      setModels(availableModels);
      const preferred = sessionModelRef.current;
      const current = availableModels.find((item) => item.id === preferred)
        ?? availableModels.find((item) => item.id === model)
        ?? availableModels.find((item) => item.displayName === model)
        ?? availableModels.find((item) => item.id.endsWith(`/${model}`));
      if (current) {
        setModel(current.id);
        localStorage.setItem("vibeharness.model", current.id);
      } else if (!preferred && availableModels[0]) {
        setModel(availableModels[0].id);
        localStorage.setItem("vibeharness.model", availableModels[0].id);
      }
      return availableModels;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
      return [];
    }
  }

  async function loadProviders() {
    try {
      const result = await api<{ providers: ProviderProfile[] }>("/api/providers");
      setProviders(result.providers);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveProvider(input: {
    id?: string;
    name: string;
    baseUrl: string;
    apiKey?: string;
    reasoningEffort?: string;
    reasoningSummary?: "none" | "auto" | "concise" | "detailed";
    models: Array<{ id: string; displayName?: string }>;
  }) {
    await api("/api/providers", {
      method: "POST",
      body: JSON.stringify(input),
    });
    await Promise.all([loadProviders(), loadModels()]);
  }

  async function deleteProvider(id: string) {
    await api(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" });
    await Promise.all([loadProviders(), loadModels()]);
  }

  async function discoverProviderModels(baseUrl: string, apiKey: string) {
    return api<{ models: Array<{ id: string; displayName?: string }> }>(
      "/api/providers/discover",
      { method: "POST", body: JSON.stringify({ baseUrl, apiKey }) },
    );
  }

  function selectModel(modelId: string) {
    setModel(modelId);
    sessionModelRef.current = modelId;
    localStorage.setItem("vibeharness.model", modelId);
    if (session?.id) {
      void api(`/api/sessions/${encodeURIComponent(session.id)}/model`, {
        method: "PUT",
        body: JSON.stringify({ model: modelId }),
      }).catch((error) => {
        setStatus(error instanceof Error ? error.message : String(error));
      });
    }
  }

  function selectTheme(value: ThemePreference) {
    setTheme(value);
    localStorage.setItem("vibeharness.theme", value);
  }

  function insertMention(entry: WorkspaceEntry) {
    if (!mentionQuery) return;
    const isDirectory = entry.type === "directory";
    const pathText = `${entry.path}${isDirectory ? "/" : ""}`;
    const quoted = mentionQuery.quoted || pathText.includes(" ");
    const inserted = quoted
      ? `@"${pathText}${isDirectory ? "" : '" '}`
      : `@${pathText}${isDirectory ? "" : " "}`;
    const nextDraft = draft.slice(0, mentionQuery.start)
      + inserted
      + draft.slice(mentionQuery.caret);
    const caret = mentionQuery.start + inserted.length;

    setDraft(nextDraft);
    if (isDirectory) {
      setMentionQuery({
        start: mentionQuery.start,
        caret,
        query: pathText,
        quoted,
      });
    } else {
      setMentionQuery(null);
    }
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(caret, caret));
  }

  function insertSlashSuggestion(command: SlashCommandSuggestion) {
    if (isPluginCommand(command)) {
      setSelectedSlashCommand(command);
      setDraft("");
      setDraftQueueId(null);
      setMentionQuery(null);
      requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    setSelectedSlashCommand(null);
    setDraft(insertSlashCommand(command.name));
    setDraftQueueId(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(
        insertSlashCommand(command.name).length,
        insertSlashCommand(command.name).length,
      );
    });
  }

  async function selectSlashSkill(skill: SlashSkillSuggestion) {
    if (!skill.installed) {
      try {
        await api("/api/marketplace/install", {
          method: "POST",
          body: JSON.stringify({
            type: "skill",
            id: skill.id,
            ...(skill.channel ? { channel: skill.channel } : {}),
          }),
        });
        setSlashSkills((items) => items.map((item) => item.id === skill.id
          ? { ...item, installed: true }
          : item));
      } catch (error) {
        setStatus(`无法安装 Skill：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    setSelectedSlashSkills((items) => items.some((item) => item.id === skill.id)
      ? items
      : [...items, { ...skill, installed: true }]);
    setSelectedSlashCommand(null);
    setDraft("");
    setDraftQueueId(null);
    setMentionQuery(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  async function send() {
    const text = selectedSlashCommand
      ? encodePluginCommandPrompt(selectedSlashCommand, draft.trim())
      : selectedSlashSkills.length > 0
        ? encodeSkillReferencePrompt(selectedSlashSkills, draft.trim())
        : encodeTypedPluginCommand(draft.trim(), slashCommands);
    const queuedPromptId = draftQueueId;
    if (!session || !text || (selectedSlashSkills.length > 0 && !draft.trim())) return;
    if (busy) {
      try {
        const result = await api<{ queued: boolean; queueId: string }>(
          `/api/sessions/${encodeURIComponent(session.id)}/steer`,
          {
            method: "POST",
            body: JSON.stringify({
              message: text,
              ...(queuedPromptId ? { queueId: queuedPromptId } : {}),
            }),
          },
        );
        setDraft("");
        setSelectedSlashCommand(null);
        setSelectedSlashSkills([]);
        setDraftQueueId(null);
        setMentionQuery(null);
        setSession((current) => current?.id !== session.id ? current : {
          ...current,
          queuedPrompts: [
            ...(current.queuedPrompts ?? []).filter((item) => item.id !== result.queueId),
            { id: result.queueId, text, queuedAt: new Date().toISOString() },
          ],
        });
        setStatus("已加入当前回合，Agent 将在合适的步骤处理");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    const sentSessionId = session.id;
    setSession((current) => current?.id !== sentSessionId ? current : {
      ...current,
      messages: [
        ...(current.messages ?? []),
        { role: "user", content: text, createdAt: new Date().toISOString() },
      ],
    });
    setDraft("");
    setSelectedSlashCommand(null);
    setSelectedSlashSkills([]);
    setDraftQueueId(null);
    setMentionQuery(null);
    setBusy(true);
    setStatus("Agent 正在思考…");
    textDeltaBatchRef.current?.discard();
    setEvents([]);
    setToolProgress(null);
    setRunMetrics(null);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message: text,
          model: model || undefined,
          ...(queuedPromptId ? { queuedPromptId } : {}),
        }),
      });
      if (!response.ok || !response.body) throw new Error((await response.text()) || `HTTP ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) processFrame(frame);
        if (done) break;
      }
      await refreshSessions(session.id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
      try {
        const result = await api<{ session: Session }>(
          `/api/sessions/${encodeURIComponent(sentSessionId)}`,
        );
        setSession((current) => current?.id === sentSessionId ? result.session : current);
      } catch {
        // Keep the submitted message visible if the session cannot be reloaded.
      }
    } finally {
      textDeltaBatchRef.current?.flush();
      setBusy(false);
      textareaRef.current?.focus();
    }
  }

  async function useQueuedPrompt(prompt: QueuedPrompt) {
    if (!session) return;
    if (busy) {
      try {
        await api(`/api/sessions/${encodeURIComponent(session.id)}/steer`, {
          method: "POST",
          body: JSON.stringify({ message: prompt.text, queueId: prompt.id }),
        });
        setStatus("已恢复到当前回合的待处理队列");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    setDraft(prompt.text);
    setDraftQueueId(prompt.id);
    textareaRef.current?.focus();
  }

  async function discardQueuedPrompt(prompt: QueuedPrompt) {
    if (!session) return;
    try {
      await api(
        `/api/sessions/${encodeURIComponent(session.id)}/queued-prompts/${encodeURIComponent(prompt.id)}`,
        { method: "DELETE" },
      );
      setSession((current) => current?.id !== session.id ? current : {
        ...current,
        queuedPrompts: (current.queuedPrompts ?? []).filter((item) => item.id !== prompt.id),
      });
      if (draftQueueId === prompt.id) {
        setDraftQueueId(null);
        setDraft("");
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function stopRun() {
    if (!session || !busy) return;
    setStatus("正在停止本轮…");
    try {
      await api(`/api/sessions/${encodeURIComponent(session.id)}/abort`, {
        method: "POST",
        body: "{}",
      });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function answerAsk(callId: string, answers: readonly string[]) {
    try {
      const result = await api<{ answered: boolean }>("/api/ask-user/answer", {
        method: "POST",
        body: JSON.stringify({ callId, answers }),
      });
      if (!result.answered) throw new Error("这个问题已不再等待回答。");
      setAskRequests((items) => items.filter((item) => item.callId !== callId));
      setStatus("回答已提交，Agent 将继续处理");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  function processFrame(frame: string) {
    const parsed = parseSseFrame(frame);
    if (!parsed) return;
    const data = {
      ...JSON.parse(parsed.data),
      receivedAt: Date.now(),
    } as AgentEvent;
    if (data.type === "text_delta" || data.type === "reasoning_delta") {
      textDeltaBatchRef.current?.push(data);
      return;
    }
    textDeltaBatchRef.current?.flush();
    if (parsed.event === "approval") {
      setApprovals((items) => [...items, data as unknown as Approval]);
      setStatus(`等待批准：${String(data.tool)}`);
      return;
    }
    if (parsed.event === "server_error") {
      setStatus(String(data.error ?? "服务端错误"));
      return;
    }
    if (data.type === "run_metrics") {
      setRunMetrics(data as unknown as RunMetrics);
      return;
    }
    if (data.type === "tool_call_progress") {
      const progress: ToolProgressSummary = {
        count: typeof data.count === "number" ? data.count : 0,
        ...(Array.isArray(data.names)
          ? { names: data.names.filter((name): name is string => typeof name === "string") }
          : {}),
        ...(typeof data.path === "string" ? { path: data.path } : {}),
      };
      setToolProgress(progress);
      setStatus(toolProgressTarget(progress) ?? toolPreparingLabel(progress) ?? "正在准备工具调用…");
      return;
    }
    if (data.type === "tool_result" && data.tool === "ask_user") {
      setAskRequests((items) => items.filter((item) => item.callId !== data.callId));
    }
    if (data.type === "file_changed") {
      if (session?.id) void loadCheckpoints(session.id);
      if (view === "git") void refreshGit();
    }
    setEvents((items) => [...items, data]);
    if (data.type === "tool_start") {
      setToolProgress(null);
      setStatus(`正在运行 ${String(data.tool)}…`);
    }
    if (data.type === "done") {
      setToolProgress(null);
      setStatus("就绪");
    }
    if (data.type === "budget_exhausted") setStatus(`已达到预算上限：${String(data.reason)}`);
    if (data.type === "error") {
      setToolProgress(null);
      const error = data.error as { message?: string; name?: string } | undefined;
      setStatus(error?.name === "AbortError"
        ? "本轮已停止"
        : String(error?.message ?? "Agent 错误"));
    }
  }

  async function decide(item: Approval, approved: boolean, remember = false) {
    await api(`/api/approvals/${encodeURIComponent(item.approvalId)}`, {
      method: "POST",
      body: JSON.stringify({ approved, ...(remember ? { remember: true } : {}) }),
    });
    setApprovals((items) => items.filter((candidate) => candidate.approvalId !== item.approvalId));
    setStatus(approved
      ? remember ? `已记住并批准 ${item.tool}` : `已批准 ${item.tool}`
      : `已拒绝 ${item.tool}`);
    if (remember) await refreshApprovalRules();
  }

  async function refreshApprovalRules() {
    setApprovalRulesLoading(true);
    try {
      const result = await api<{ rules: ApprovalRule[] }>("/api/approval-rules");
      setApprovalRules(result.rules);
      setApprovalRulesError("");
    } catch (error) {
      setApprovalRulesError(error instanceof Error ? error.message : String(error));
    } finally {
      setApprovalRulesLoading(false);
    }
  }

  async function removeApprovalRule(id: string) {
    await api(`/api/approval-rules?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshApprovalRules();
  }

  async function clearApprovalRules() {
    if (!window.confirm("清除当前工作区的全部审批规则？之后这些操作会再次要求批准。")) return;
    await api("/api/approval-rules?all=1", { method: "DELETE" });
    await refreshApprovalRules();
  }

  async function login() {
    setOpenAIConnecting(true);
    setOpenAIConnectionError("");
    setStatus("正在打开 OpenAI 登录…");
    try {
      const { profile } = await api<{ profile: {
        reasoningEffort?: string;
        reasoningSummary?: "none" | "auto" | "concise" | "detailed";
      } }>("/api/openai/sign-in", { method: "POST", body: "{}" });
      setOpenAI(true);
      setOpenAIReasoningEffort(profile.reasoningEffort ?? "");
      setOpenAIReasoningSummary(profile.reasoningSummary ?? "none");
      const availableModels = await loadModels(true);
      const accountModels = availableModels.filter((item) => item.provider === "openai");
      setStatus(accountModels.length > 0 ? "OpenAI 已连接" : "OpenAI 已连接，但没有返回可选模型");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setOpenAIConnectionError(message);
      setStatus(message);
    } finally {
      setOpenAIConnecting(false);
    }
  }

  async function refreshOpenAIModels() {
    setOpenAIModelError("");
    await loadModels(true);
  }

  async function saveOpenAIReasoning(settings: {
    reasoningEffort: string;
    reasoningSummary: "none" | "auto" | "concise" | "detailed";
  }) {
    const result = await api<{ profile: {
      reasoningEffort?: string;
      reasoningSummary: "none" | "auto" | "concise" | "detailed";
    } }>("/api/openai/reasoning", {
      method: "POST",
      body: JSON.stringify(settings),
    });
    setOpenAIReasoningEffort(result.profile.reasoningEffort ?? "");
    setOpenAIReasoningSummary(result.profile.reasoningSummary);
  }

  async function refreshGit() {
    setGitLoading(true);
    setGitError("");
    try {
      const result = await api<GitStatus>("/api/git/status");
      setGitStatus(result);
      const [history, branches] = await Promise.all([
        api<{ commits: GitCommit[] }>("/api/git/log?limit=30"),
        api<{ branches: GitBranch[] }>("/api/git/branches"),
      ]);
      setGitCommits(history.commits);
      setGitBranches(branches.branches);
      const selectedPath = result.files.some((file) => file.path === gitFile)
        ? gitFile
        : result.files[0]?.path ?? "";
      setGitFile(selectedPath);
      if (selectedPath) {
        const selected = result.files.find((file) => file.path === selectedPath);
        await loadGitDiff(selectedPath, Boolean(selected?.index.trim() && !selected.worktree.trim()));
      }
      else setGitDiff("");
    } catch (error) {
      setGitStatus(null);
      setGitError(error instanceof Error ? error.message : String(error));
    } finally {
      setGitLoading(false);
    }
  }

  async function loadGitDiff(filePath: string, staged = false) {
    setGitFile(filePath);
    setGitError("");
    try {
      const result = await api<{ diff: string }>(
        `/api/git/diff?path=${encodeURIComponent(filePath)}&staged=${staged}`,
      );
      setGitDiff(result.diff);
    } catch (error) {
      setGitDiff("");
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function updateGitStage(filePath: string, staged: boolean) {
    try {
      await api(`/api/git/${staged ? "stage" : "unstage"}`, {
        method: "POST",
        body: JSON.stringify({ paths: [filePath] }),
      });
      await refreshGit();
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function stageAllGit() {
    try {
      await api("/api/git/stage-all", { method: "POST", body: "{}" });
      await refreshGit();
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function createGitCommit() {
    if (!commitMessage.trim()) return;
    try {
      await api("/api/git/commit", {
        method: "POST",
        body: JSON.stringify({ message: commitMessage }),
      });
      setCommitMessage("");
      await refreshGit();
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function generateGitCommitMessage() {
    setCommitMessageGenerating(true);
    setGitError("");
    try {
      const result = await api<{ message: string }>("/api/git/commit-message", {
        method: "POST",
        body: JSON.stringify({
          ...(session?.id ? { sessionId: session.id } : {}),
          ...(model ? { model } : {}),
        }),
      });
      setCommitMessage(result.message);
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    } finally {
      setCommitMessageGenerating(false);
    }
  }

  async function changeGitBranch(action: "create" | "switch", name: string) {
    try {
      await api("/api/git/branch", {
        method: "POST",
        body: JSON.stringify({ action, name }),
      });
      await refreshGit();
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function confirmGitAction() {
    const confirmation = gitConfirmation;
    if (!confirmation) return;
    if (confirmation.action === "push" && confirmation.force && confirmation.step === 1) {
      setGitConfirmation({ ...confirmation, step: 2 });
      return;
    }
    setGitConfirmation(null);
    try {
      if (confirmation.action === "discard") {
        await api("/api/git/discard", {
          method: "POST",
          body: JSON.stringify({ paths: confirmation.paths }),
        });
      } else if (confirmation.action === "pull") {
        const result = await api<{ summary: string }>("/api/git/pull", {
          method: "POST",
          body: "{}",
        });
        setGitError("");
        setStatus(result.summary);
      } else {
        const result = await api<{ summary: string }>("/api/git/push", {
          method: "POST",
          body: JSON.stringify({ force: confirmation.force }),
        });
        setGitError("");
        setStatus(result.summary);
      }
      await refreshGit();
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function chooseWorkspace() {
    if (!window.vibeHarness) {
      setStatus("工作区选择需要桌面宿主提供目录选择器。");
      return;
    }
    try {
      const result = await window.vibeHarness.selectWorkspace();
      if (result.cancelled || !result.workspace) return;
      setWorkspace(result.workspace);
      if (result.workspaces) setWorkspaces(result.workspaces);
      if (result.serverUrl) window.location.assign(result.serverUrl);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function activateWorkspace(path: string) {
    if (!window.vibeHarness) {
      setStatus("切换工作区需要桌面宿主提供工作区服务。");
      return;
    }
    try {
      const result = await window.vibeHarness.activateWorkspace(path);
      if (result.workspace) setWorkspace(result.workspace);
      if (result.workspaces) setWorkspaces(result.workspaces);
      if (result.serverUrl) window.location.assign(result.serverUrl);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  const empty = !session?.messages?.length
    && events.length === 0
    && !busy
    && !toolProgress;
  const activeSubagentCount = subagentRuns.filter(
    (run) => run.parentSessionId === session?.id && run.status === "running",
  ).length;
  const openSearch = () => {
    setSearchQuery("");
    setSearchIndex(0);
    setSearchOpen(true);
  };

  const searchRows = useMemo(() => flattenSessionSearchRows(searchResults), [searchResults]);
  const chooseSearchResult = (row: ReturnType<typeof flattenSessionSearchRows>[number]) => {
    setSearchOpen(false);
    setSearchTarget(row.snippet === null
      ? null
      : { sessionId: row.hit.sessionId, messageIndex: row.snippet.messageIndex });
    void selectSession(row.hit.sessionId);
  };
  const navItems = [
    ["chat", LuHouse, "对话"], ["architecture", LuWorkflow, "Agent 架构"],
    ["git", LuGitBranch, "Git"], ["plugins", LuBlocks, "插件"],
    ["automation", LuAlarmClock, "自动化"], ["settings", LuSettings, "设置"],
  ] as const;

  return <div className="mc-root">
    <header className={`mc-titlebar${window.vibeHarness ? " is-electron" : ""}`}>
      <div className="mc-titlebar__brand"><span className="mc-titlebar__wordmark wordmark">VibeHarness</span></div>
      <div className="titlebar-status"><span className="status-dot" /> Agent Runtime</div>
      <div className="mc-titlebar__plugins">
        <button className="mc-pill" onClick={login}>{openAI ? "OpenAI 已连接" : "连接 OpenAI"}</button>
      </div>
      {window.vibeHarness && <div className="mc-titlebar__controls">
        <button className="mc-winbtn" title="最小化" aria-label="最小化" onClick={() => window.vibeHarness?.controlWindow("minimize")}><LuMinus size={15} /></button>
        <button className="mc-winbtn" title={maximized ? "还原" : "最大化"} aria-label={maximized ? "还原" : "最大化"} onClick={() => window.vibeHarness?.controlWindow("toggle-maximize")}><LuSquare size={12} /></button>
        <button className="mc-winbtn mc-winbtn--close" title="关闭" aria-label="关闭" onClick={() => window.vibeHarness?.controlWindow("close")}><LuX size={15} /></button>
      </div>}
    </header>
    <div className="mc-body">
      <nav className="mc-rail" aria-label="主导航">
        {navItems.map(([id, Icon, label]) => <button key={id} className="mc-rail__btn" data-active={view === id} title={label} aria-label={label} onClick={() => setView(id)}><Icon size={18} /></button>)}
        <div className="mc-rail__foot"><button className="mc-rail__btn" title="帮助" aria-label="帮助"><LuCircleHelp size={18} /></button></div>
      </nav>
      <div className="mc-columns">
        <aside className="mc-listcol">
          {view === "architecture" ? <ArchitectureNavigation
            sessionId={session?.id}
            profile={workflowProfile}
            onSelectProfile={(nextProfile) => {
              setWorkflowProfile(nextProfile);
              setWorkflowNodeId(null);
            }}
            selectedNodeId={workflowNodeId}
            onSelectNode={setWorkflowNodeId}
          /> : view === "settings" ? <SettingsNavigation
            section={settingsSection}
            onSection={setSettingsSection}
          /> : view === "plugins" ? <PluginNavigation
            category={pluginCategory}
            onSelect={setPluginCategory}
          /> : view === "automation" ? <AutomationNavigation /> : <section className="mc-panel mc-panel--conversations mc-convpanel">
            <div className="mc-convpanel__top">
              <button className="mc-convpanel__new" onClick={() => void createSession()}>
                <LuSquarePen size={14} />
                <span>新建对话</span>
              </button>
            </div>
            <div className="mc-convpanel__scroll">
              <div className="mc-convpanel__sectionbar">
                <p className="mc-convpanel__section">工作区</p>
                <button
                  className="mc-convpanel__add-workspace"
                  type="button"
                  title="添加工作区"
                  aria-label="添加工作区"
                  onClick={() => void chooseWorkspace()}
                >
                  <LuFolderPlus size={15} />
                  <span>添加</span>
                </button>
              </div>
              {(workspaces.length > 0 ? workspaces : workspace ? [workspace] : []).map((path) => {
                const active = path === workspace;
                return (
                  <div className="mc-convpanel__group" key={path}>
                    <div className="mc-convpanel__grouprow" data-active={active}>
                      <button
                        className="mc-convpanel__groupname"
                        data-collapsed={!active}
                        title={path}
                        onClick={() => void activateWorkspace(path)}
                      >
                        <LuChevronDown className="mc-convpanel__chevron" size={13} />
                        <LuFolder className="mc-convpanel__folder" size={14} />
                        <span className="mc-truncate">{workspaceName(path)}</span>
                        {active ? <span className="mc-convpanel__groupcount">{sessions.length}</span> : null}
                      </button>
                    </div>
                    {active ? <div className="mc-convpanel__collapse" data-open="true">
                      <div className="mc-convpanel__collapse-inner">
                        <ul className="mc-convpanel__items">
                          {sessions.map((item) => <li className="mc-convpanel__itemrow" key={item.id}>
                            <button
                              className="mc-convpanel__item"
                              data-active={item.id === session?.id}
                              onClick={() => void selectSession(item.id)}
                            >
                              <span className="mc-convpanel__itemtitle">{sessionTitle(item)}</span>
                              <span className="mc-convpanel__itemtime">
                                {new Date(item.updatedAt).toLocaleDateString()}
                              </span>
                            </button>
                            <button
                              className="mc-convpanel__rowbtn mc-convpanel__rowbtn--rename"
                              type="button"
                              title="重命名会话"
                              aria-label={`重命名会话：${sessionTitle(item)}`}
                              onClick={() => {
                                setSessionToRename(item);
                                setRenameDraft(sessionTitle(item));
                              }}
                            >
                              <LuPencil size={13} />
                            </button>
                            <button
                              className="mc-convpanel__rowbtn mc-convpanel__rowbtn--branch"
                              type="button"
                              title="从此对话创建分支"
                              aria-label="从此对话创建分支"
                              onClick={() => void branchSession(item)}
                            >
                              <LuGitBranch size={13} />
                            </button>
                            <button
                              className="mc-convpanel__rowbtn"
                              type="button"
                              title="删除会话"
                              aria-label={`删除会话：${sessionTitle(item)}`}
                              onClick={() => setSessionToDelete(item)}
                            >
                              <LuTrash2 size={13} />
                            </button>
                          </li>)}
                        </ul>
                      </div>
                    </div> : null}
                  </div>
                );
              })}
            </div>
            <div className="session-footer"><span className="avatar">V</span><span>VibeHarness</span><button className="icon-btn" title="设置" onClick={() => setView("settings")}><LuSettings size={16} /></button></div>
          </section>}
        </aside>
        <main className="mc-panel mc-panel--content">
          {view === "chat" ? <>
            <header className="mc-header"><div className="mc-header__bar">
              <div className="mc-header__title"><div className="mc-header__titles"><span className="mc-header__name">{sessionTitle(session)}</span><span className="mc-header__cwd">{workspace || status}</span></div></div>
              <div className="mc-header__right">
                <div className="mc-header__actions">
                  <ModelSelector
                    models={models}
                    selectedId={model}
                    onSelect={selectModel}
                    onManage={() => {
                      setSettingsSection("models");
                      setView("settings");
                    }}
                  />
                  <button
                    className="icon-btn"
                    title="导出对话为 Markdown"
                    aria-label="导出对话为 Markdown"
                    onClick={() => void exportSession()}
                  >
                    <LuDownload size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title="搜索对话（Ctrl+K）"
                    aria-label="搜索对话"
                    onClick={openSearch}
                  >
                    <LuSearch size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title="切换检查器"
                    onClick={() => setInspector((value) => !value)}
                  >
                    <LuPanelRight size={16} />
                  </button>
                </div>
              </div>
            </div></header>
            <div className="mc-chatflow" data-empty={empty}>
              <div className="mc-streamwrap">
                <div className="mc-stream" ref={streamRef}>
                  <div className="mc-stream__inner">
                    {empty ? <div className="mc-empty"><img className="mc-empty__logo" src={emptyLogo} alt="" draggable={false} /><p className="mc-empty__text">今天想构建什么？</p><span className="empty-description">描述任务，Agent 会使用当前工作区中的工具协助你。</span></div> : <div className="mc-stream__list">
                      {session?.messages?.map((message, index) => {
                        const pluginCommand = message.role === "user"
                          ? parsePluginCommandPrompt(message.content)
                          : null;
                        const skillReferences = message.role === "user"
                          ? parseSkillReferencePrompt(message.content)
                          : null;
                        return <div
                        className="mc-turn"
                        data-message-index={index}
                        key={`${index}-${message.role}`}
                      >
                        <div className="mc-turn__body">
                          {message.reasoning ? <details className="message-reasoning">
                            <summary>
                              思考过程 · {message.reasoning
                                .replace(/\s+/g, " ")
                                .trim()
                                .slice(-160)}
                            </summary>
                            <div>{message.reasoning}</div>
                          </details> : null}
                          <article className={`message message--${message.role}`}>
                            <div className="message-author">{message.role === "user" ? "你" : message.role === "assistant" ? "VibeHarness" : `工具 · ${message.name ?? "result"}`}</div>
                            <div className="message-content">
                              {message.role === "assistant"
                                ? <Markdown content={message.content} />
                                : pluginCommand
                                  ? <>
                                    <span className="mc-message-command">
                                      <LuBlocks size={14} />
                                      <strong>{pluginCommand.label}</strong>
                                      <code>/{pluginCommand.command}</code>
                                    </span>
                                    <div>{pluginCommand.body}</div>
                                  </>
                                  : skillReferences
                                    ? <>
                                      <span className="mc-message-skills">
                                        {skillReferences.skills.map((skill) => <span
                                          className="mc-message-command"
                                          key={skill.id}
                                        >
                                          <LuSparkles size={14} />
                                          <strong>{skill.name}</strong>
                                        </span>)}
                                      </span>
                                      {skillReferences.body
                                        ? <div>{skillReferences.body}</div>
                                        : null}
                                    </>
                                  : message.content}
                            </div>
                          </article>
                        </div>
                      </div>;
                      })}
                      {groupToolActivityEvents(mergeToolLifecycleEvents(events)).map((item) =>
                        item.kind === "activity"
                          ? <ToolActivityGroup
                            key={item.key}
                            events={item.events}
                            running={busy}
                            renderEvent={(event) => <EventCard
                              event={event as AgentEvent}
                            />}
                          />
                          : <EventCard
                            key={item.key}
                            event={item.event as AgentEvent}
                          />,
                      )}
                      {busy && toolProgress && (
                        <ToolPreparationCard progress={toolProgress} />
                      )}
                      {busy && !toolProgress && <div className="thinking"><span /> Agent 正在处理</div>}
                    </div>}
                  </div>
                </div>
              </div>
              {approvals.length > 0 && <div className="approval-stack">
                {approvals.map((approval) => <section className="approval-card" key={approval.approvalId}>
                  <div className="approval-title">
                    <LuShieldAlert size={17} />
                    <strong>需要批准：{approval.tool}</strong>
                  </div>
                  {approval.risk && <div className="approval-risk">
                    <strong>{approval.risk.level === "high" ? "高风险命令" : "敏感命令"}</strong>
                    <span>{approval.risk.reasons.join("；")}</span>
                  </div>}
                  {approval.preview
                    ? <ApprovalDiff content={approval.preview} />
                    : <pre>{JSON.stringify(approval.arguments, null, 2)}</pre>}
                  <div className="approval-actions">
                    <button className="btn-quiet" onClick={() => void decide(approval, false)}>
                      拒绝
                    </button>
                    {approval.remember && <button
                      className="btn-quiet"
                      onClick={() => void decide(approval, true, true)}
                    >记住此命令</button>}
                    <button className="btn-primary" onClick={() => void decide(approval, true)}>
                      <LuCheck size={14} />允许一次
                    </button>
                  </div>
                </section>)}
              </div>}
              <div className="mc-composerwrap"><div className="mc-composerstack"><div className="mc-composer-host"><div className="mc-composer">
                {askRequests
                  .filter((ask) => ask.sessionId === session?.id)
                  .map((ask) => <AskUserCard
                    key={ask.callId}
                    request={ask}
                    onAnswer={answerAsk}
                  />)}
                {session?.queuedPrompts?.length ? <div className="mc-queuedlist mc-queuedlist--recovered">
                  <div className="mc-queuedlist__head">待发送消息 · 重启恢复后不会自动执行</div>
                  {session.queuedPrompts.map((prompt) => <div className="mc-queued" key={prompt.id}>
                    <span className="mc-queued__text" title={prompt.text}>{prompt.text}</span>
                    <div className="mc-queued__actions">
                      <button
                        className="mc-queued__action mc-queued__action--steer"
                        type="button"
                        onClick={() => void useQueuedPrompt(prompt)}
                      >{busy ? "加入本轮" : "放入输入框"}</button>
                      <button
                        className="mc-queued__action mc-queued__action--danger"
                        type="button"
                        aria-label="删除待发送消息"
                        onClick={() => void discardQueuedPrompt(prompt)}
                      >删除</button>
                    </div>
                  </div>)}
                </div> : null}
                {mentionQuery && <div className="mc-mention" role="listbox" aria-label="工作区文件">
                  <div className="mc-mention__head">
                    <LuAtSign size={14} />选择工作区文件
                    <span className="mc-mention__hint">↑↓ 选择 · Enter 插入</span>
                  </div>
                  {mentionEntries.length > 0 ? <ul className="mc-mention__list">
                    {mentionEntries.map((entry, index) => {
                      const Icon = entry.type === "directory" ? LuFolder : LuFileText;
                      return <li key={entry.path}>
                        <button
                          id={`mention-entry-${index}`}
                          className="mc-mention__item"
                          type="button"
                          role="option"
                          aria-selected={mentionActiveIndex === index}
                          data-active={mentionActiveIndex === index}
                          title={entry.path}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertMention(entry)}
                        >
                          <Icon className="mc-mention__icon" size={14} />
                          <span className="mc-mention__name">{entry.name}</span>
                          {entry.type === "directory" && <LuChevronRight className="mc-mention__chevron" size={13} />}
                        </button>
                      </li>;
                    })}
                  </ul> : <p className="mc-mention__empty">未找到匹配的工作区文件</p>}
                </div>}
                {slashQuery !== null && <div
                  className="mc-mention mc-slash-commands"
                  role="listbox"
                  aria-label="斜杠命令与技能"
                >
                  <div className="mc-mention__head">
                    <LuWorkflow size={14} />命令与技能
                    <span className="mc-mention__hint">↑↓ 选择 · Enter 插入</span>
                  </div>
                  {slashChoiceCount > 0 ? <ul className="mc-mention__list">
                    {slashSuggestions.map((command, index) => {
                      const pluginCommand = isPluginCommand(command);
                      const previous = slashSuggestions[index - 1];
                      const startsPluginGroup = pluginCommand
                        && (!previous || !isPluginCommand(previous));
                      return <React.Fragment key={command.name}>
                        {startsPluginGroup && <li
                          className="mc-mention__group"
                          role="presentation"
                        >插件命令</li>}
                        {!pluginCommand && index === 0 && <li
                          className="mc-mention__group"
                          role="presentation"
                        >Markdown 命令</li>}
                        <li>
                          <button
                            id={`slash-command-${index}`}
                            className="mc-mention__item"
                            type="button"
                            role="option"
                            aria-selected={slashCommandActiveIndex === index}
                            data-active={slashCommandActiveIndex === index}
                            onMouseEnter={() => setSlashCommandActiveIndex(index)}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => insertSlashSuggestion(command)}
                          >
                            <span className="mc-mention__name">/{command.name}</span>
                            <span className="mc-mention__crumb">
                              {command.description
                                ?? (pluginCommand ? command.pluginName : command.source)}
                            </span>
                          </button>
                        </li>
                      </React.Fragment>;
                    })}
                    {slashSkillSuggestions.length > 0 && <li
                      className="mc-mention__group"
                      role="presentation"
                    >技能</li>}
                    {slashSkillSuggestions.map((skill, index) => {
                      const activeIndex = slashSuggestions.length + index;
                      return <li key={`skill:${skill.id}`}>
                        <button
                          id={`slash-skill-${index}`}
                          className="mc-mention__item"
                          type="button"
                          role="option"
                          aria-selected={slashCommandActiveIndex === activeIndex}
                          data-active={slashCommandActiveIndex === activeIndex}
                          onMouseEnter={() => setSlashCommandActiveIndex(activeIndex)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void selectSlashSkill(skill)}
                        >
                          <LuSparkles className="mc-mention__icon" size={14} />
                          <span className="mc-mention__name">{skill.name}</span>
                          <span className="mc-mention__crumb">
                            {skill.description || (skill.installed ? "已安装" : "选择后安装")}
                          </span>
                        </button>
                      </li>;
                    })}
                  </ul> : <p className="mc-mention__empty">没有匹配的命令或技能</p>}
                </div>}
                {selectedSlashCommand && <div className="mc-composer__skillrow">
                  <span className="mc-skillchip">
                    <LuBlocks className="mc-skillchip__icon" size={14} />
                    <span className="mc-skillchip__name">
                      {selectedSlashCommand.pluginName ?? selectedSlashCommand.source.slice(7)}
                    </span>
                    <code className="mc-skillchip__cmd">/{selectedSlashCommand.name}</code>
                    <button
                      className="mc-skillchip__x"
                      type="button"
                      aria-label="移除命令"
                      onClick={() => setSelectedSlashCommand(null)}
                    ><LuX size={12} /></button>
                  </span>
                </div>}
                {selectedSlashSkills.length > 0 && <div className="mc-composer__skillrow">
                  {selectedSlashSkills.map((skill) => <span
                    className="mc-skillchip"
                    key={skill.id}
                  >
                    <LuSparkles className="mc-skillchip__icon" size={14} />
                    <span className="mc-skillchip__name">{skill.name}</span>
                    <button
                      className="mc-skillchip__x"
                      type="button"
                      aria-label={`移除 Skill：${skill.name}`}
                      onClick={() => setSelectedSlashSkills((items) =>
                        items.filter((item) => item.id !== skill.id))}
                    ><LuX size={12} /></button>
                  </span>)}
                </div>}
                <textarea
                  className="mc-composer__input"
                  ref={textareaRef}
                  value={draft}
                  aria-expanded={Boolean(mentionQuery) || slashChoiceCount > 0}
                  aria-activedescendant={mentionQuery
                    ? `mention-entry-${mentionActiveIndex}`
                    : slashCommandActiveIndex < slashSuggestions.length
                      ? `slash-command-${slashCommandActiveIndex}`
                      : slashCommandActiveIndex < slashChoiceCount
                        ? `slash-skill-${slashCommandActiveIndex - slashSuggestions.length}`
                      : undefined}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setDraftQueueId(null);
                    setSlashCommandActiveIndex(0);
                    setMentionQuery(findMentionQuery(
                      event.target.value,
                      event.target.selectionStart,
                    ));
                  }}
                  onBlur={() => setMentionQuery(null)}
                  onKeyDown={(event) => {
                    if (!mentionQuery && slashChoiceCount > 0
                      && event.key === "ArrowDown") {
                      event.preventDefault();
                      setSlashCommandActiveIndex((index) =>
                        (index + 1) % slashChoiceCount,
                      );
                      return;
                    }
                    if (!mentionQuery && slashChoiceCount > 0
                      && event.key === "ArrowUp") {
                      event.preventDefault();
                      setSlashCommandActiveIndex((index) =>
                        (index - 1 + slashChoiceCount) % slashChoiceCount,
                      );
                      return;
                    }
                    if (!mentionQuery && slashChoiceCount > 0
                      && (event.key === "Enter" || event.key === "Tab")) {
                      event.preventDefault();
                      if (slashCommandActiveIndex < slashSuggestions.length) {
                        const command = slashSuggestions[slashCommandActiveIndex];
                        if (command) insertSlashSuggestion(command);
                      } else {
                        const skill = slashSkillSuggestions[
                          slashCommandActiveIndex - slashSuggestions.length
                        ];
                        if (skill) void selectSlashSkill(skill);
                      }
                      return;
                    }
                    if (mentionQuery && event.key === "ArrowDown" && mentionEntries.length > 0) {
                      event.preventDefault();
                      setMentionActiveIndex((index) => (index + 1) % mentionEntries.length);
                      return;
                    }
                    if (mentionQuery && event.key === "ArrowUp" && mentionEntries.length > 0) {
                      event.preventDefault();
                      setMentionActiveIndex((index) =>
                        (index - 1 + mentionEntries.length) % mentionEntries.length,
                      );
                      return;
                    }
                    if (mentionQuery && (event.key === "Enter" || event.key === "Tab")) {
                      event.preventDefault();
                      const entry = mentionEntries[mentionActiveIndex];
                      if (entry) insertMention(entry);
                      return;
                    }
                    if (mentionQuery && event.key === "Escape") {
                      event.preventDefault();
                      setMentionQuery(null);
                      return;
                    }
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  placeholder="描述你想完成的任务…"
                  rows={3}
                />
                <div className="mc-composer__bar">
                  <div className="mc-composer__left">
                    <span className="composer-helper">
                      <LuFileText size={14} /> 工具调用需要审批
                    </span>
                  </div>
                  <div className="mc-composer__right">
                    {busy && <button
                      className="mc-sendbtn"
                      aria-label="停止本轮"
                      title="停止本轮"
                      onClick={() => void stopRun()}
                    >
                      <LuSquare size={13} />
                    </button>}
                    <button
                      className="mc-sendbtn"
                      disabled={!draft.trim()}
                      onClick={() => void send()}
                      title={busy ? "加入当前回合" : "发送"}
                      aria-label={busy ? "加入当前回合" : "发送"}
                    >
                      <LuArrowUp size={17} />
                    </button>
                  </div>
                </div>
              </div></div><div className="composer-hint">Enter 发送 · Shift + Enter 换行</div></div></div>
            </div>
          </> : view === "git" ? <section className="git-view">
            <header className="git-view__header">
              <div>
                <span className="inspector-eyebrow">WORKSPACE SOURCE CONTROL</span>
                <h1>Git</h1>
                <p>{gitStatus?.root ?? workspace}{gitStatus?.upstream ? ` · ${gitStatus.upstream}` : ""}</p>
              </div>
              <div className="git-header-actions">
                <button className="btn-quiet" disabled={gitLoading || !gitStatus?.upstream}
                  onClick={() => setGitConfirmation({ action: "pull" })}>拉取</button>
                <button className="btn-quiet" disabled={gitLoading || gitStatus?.branch === "HEAD"}
                  onClick={() => setGitConfirmation({ action: "push", force: false, step: 1 })}>推送</button>
                {gitStatus?.upstream && <button className="btn-quiet git-force-push" disabled={gitLoading}
                  onClick={() => setGitConfirmation({ action: "push", force: true, step: 1 })}>强制推送</button>}
                <button className="btn-quiet" onClick={() => void refreshGit()} disabled={gitLoading}>
                  {gitLoading ? "刷新中…" : "刷新状态"}
                </button>
              </div>
            </header>
            {gitError && <div className="git-error">{gitError}</div>}
            {gitStatus && <>
              <div className="git-summary">
                <div><span>当前分支</span><strong><LuGitBranch size={14} />{gitStatus.branch}{gitStatus.upstream ? ` → ${gitStatus.upstream}` : ""}</strong></div>
                <div><span>更改</span><strong>{gitStatus.files.length}</strong></div>
                <div><span>领先 / 落后</span><strong>{gitStatus.ahead} / {gitStatus.behind}</strong></div>
              </div>
              <div className="git-toolbar">
                <div className="git-tabs" role="tablist" aria-label="Git 视图">
                  <button data-active={gitTab === "changes"} onClick={() => setGitTab("changes")}>更改</button>
                  <button data-active={gitTab === "history"} onClick={() => setGitTab("history")}>历史</button>
                </div>
                <label className="git-branch-select"><LuGitBranch size={13} />
                  <select aria-label="切换分支" value={gitStatus.branch}
                    onChange={(event) => void changeGitBranch("switch", event.target.value)}>
                    {gitBranches.map((branch) => <option key={branch.name} value={branch.name}>{branch.name}</option>)}
                  </select>
                </label>
                <button className="btn-quiet" onClick={() => {
                  const name = window.prompt("新分支名称");
                  if (name?.trim()) void changeGitBranch("create", name);
                }}>新建分支</button>
              </div>
              {gitTab === "history" ? <div className="git-history">
                {gitCommits.length === 0 ? <p className="muted-note">还没有提交记录。</p> : gitCommits.map((commit) => <article className="git-history__item" key={commit.hash}>
                  <code>{commit.shortHash}</code>
                  <div><strong>{commit.subject}</strong><small>{commit.author} · {new Date(commit.timestamp * 1000).toLocaleString()}</small></div>
                </article>)}
              </div> : <>
                <section className="git-commitbox">
                  <input aria-label="提交说明" value={commitMessage} maxLength={8_000}
                    onChange={(event) => setCommitMessage(event.target.value)} placeholder="提交说明" />
                  <button className="btn-quiet" disabled={commitMessageGenerating || gitLoading
                    || !gitStatus.files.some((file) => file.index.trim())}
                    onClick={() => void generateGitCommitMessage()}>
                    {commitMessageGenerating ? "生成中…" : "AI 生成"}
                  </button>
                  <button className="btn-primary" disabled={!commitMessage.trim() || !gitStatus.files.some((file) => file.index.trim())}
                    onClick={() => void createGitCommit()}>提交暂存更改</button>
                </section>
                <div className="git-browser">
                  <section className="git-files">
                    <div className="git-files__heading"><h2>更改文件</h2>
                      <button className="btn-quiet" disabled={!gitStatus.files.length} onClick={() => void stageAllGit()}>暂存全部</button>
                    </div>
                    {gitStatus.files.length === 0
                      ? <p className="muted-note">工作区干净，没有待查看的更改。</p>
                      : gitStatus.files.map((file) => <div className="git-file-row" key={file.path}>
                        <button className="git-file" data-active={gitFile === file.path}
                          onClick={() => void loadGitDiff(file.path, Boolean(file.index.trim() && !file.worktree.trim()))}>
                          <span>{file.path}</span>
                          <small>{file.untracked ? "未跟踪" : `${file.index}${file.worktree}`.trim()}</small>
                        </button>
                        {file.worktree.trim() || file.untracked ? <button className="git-file-action" title="暂存文件"
                          onClick={() => void updateGitStage(file.path, true)}>暂存</button> : null}
                        {file.index.trim() ? <button className="git-file-action" title="取消暂存"
                          onClick={() => void updateGitStage(file.path, false)}>撤销</button> : null}
                        {file.worktree.trim() || file.untracked ? <button className="git-file-action git-file-action--danger" title="丢弃工作区更改"
                          onClick={() => setGitConfirmation({ action: "discard", paths: [file.path] })}>丢弃</button> : null}
                      </div>)}
                  </section>
                  <section className="git-diff">
                    <h2>{gitFile || "差异预览"}</h2>
                    <pre>{gitFile
                      ? gitDiff || "此文件暂无可显示的文本差异（可能是二进制文件）。"
                      : "选择一个更改文件以查看差异。"}</pre>
                  </section>
                </div>
              </>}
            </>}
            {gitConfirmation && <div className="git-confirm-backdrop" role="presentation">
              <section className="git-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="git-confirm-title">
                <span className="inspector-eyebrow">确认 Git 操作</span>
                <h2 id="git-confirm-title">{gitConfirmation.action === "discard"
                  ? "丢弃选中的工作区更改？"
                  : gitConfirmation.action === "pull"
                    ? "从上游拉取更改？"
                    : gitConfirmation.force
                      ? gitConfirmation.step === 1 ? "强制推送会覆盖远端历史" : "再次确认强制推送"
                      : "推送当前分支？"}</h2>
                <p>{gitConfirmation.action === "discard"
                  ? gitConfirmation.paths.join("、")
                  : gitConfirmation.action === "pull"
                    ? "仅执行 fast-forward；如果本地与远端分叉，Git 会拒绝这次拉取。"
                    : gitConfirmation.force
                      ? "使用 --force-with-lease。第二次确认后才会开始操作。"
                      : "提交将发送到当前分支的上游。首次推送会设置 origin 上游。"}</p>
                <div className="git-confirm-dialog__actions">
                  <button className="btn-quiet" onClick={() => setGitConfirmation(null)}>取消</button>
                  <button className={gitConfirmation.action === "discard" || (gitConfirmation.action === "push" && gitConfirmation.force) ? "btn-danger" : "btn-primary"}
                    onClick={() => void confirmGitAction()}>
                    {gitConfirmation.action === "push" && gitConfirmation.force && gitConfirmation.step === 1
                      ? "继续确认"
                      : "确认操作"}
                  </button>
                </div>
              </section>
            </div>}
          </section> : view === "settings" ? <SettingsContent
            section={settingsSection}
            onSection={setSettingsSection}
            workspace={workspace}
            model={model}
            models={models}
            providers={providers}
            connected={openAI}
            openAIReasoningEffort={openAIReasoningEffort}
            openAIReasoningSummary={openAIReasoningSummary}
            connecting={openAIConnecting}
            connectionError={openAIConnectionError}
            modelError={openAIModelError}
            theme={theme}
            onTheme={selectTheme}
            onModel={selectModel}
            onConnect={() => void login()}
            onRefreshModels={() => void refreshOpenAIModels()}
            onSaveOpenAIReasoning={saveOpenAIReasoning}
            onSaveProvider={saveProvider}
            onDeleteProvider={deleteProvider}
            onDiscoverProviderModels={discoverProviderModels}
            onWorkspace={() => void chooseWorkspace()}
            approvalRules={approvalRules}
            approvalRulesLoading={approvalRulesLoading}
            approvalRulesError={approvalRulesError}
            onRemoveApprovalRule={removeApprovalRule}
            onClearApprovalRules={clearApprovalRules}
            sessionId={session?.id}
          /> : view === "plugins" ? <PluginView category={pluginCategory} /> : view === "automation" ? <AutomationView /> : view === "architecture" ? <ArchitectureView
            profile={workflowProfile}
            selectedNodeId={workflowNodeId}
            onSelectNode={setWorkflowNodeId}
          /> : <section className="feature-view"><div className="feature-icon"><LuWorkflow /></div><h1>{navItems.find(([id]) => id === view)?.[2]}</h1><p>管理 VibeHarness Agent 的运行能力与工作区配置。</p><div className="feature-card"><strong>Agent Runtime 在线</strong><span>当前 Agent 由独立运行时 package 与对应 BFF 服务提供。</span></div></section>}
        </main>
        {inspector && view === "chat" && <aside className="mc-panel mc-panel--inspector">
          <div className="inspector-head">
            <div className="inspector-tabs" role="tablist" aria-label="右侧面板">
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "session"}
                onClick={() => setInspectorTab("session")}
              >
                会话
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "workspace"}
                onClick={() => setInspectorTab("workspace")}
              >
                工作区
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "subagents"}
                onClick={() => setInspectorTab("subagents")}
              >
                子 Agent
                {activeSubagentCount > 0 && (
                  <span className="inspector-tabs__count">
                    {activeSubagentCount}
                  </span>
                )}
              </button>
            </div>
            <button className="icon-btn" title="关闭检查器" onClick={() => setInspector(false)}>
              <LuX size={16} />
            </button>
          </div>
          {inspectorTab === "workspace" ? <WorkspacePanel /> : inspectorTab === "subagents" ? (
            <SubagentsPanel
              runs={subagentRuns.filter((run) => run.parentSessionId === session?.id)}
              onOpen={(id) => void openSubagentSession(id)}
              onStop={(id) => void stopSubagent(id)}
              onSteer={steerSubagent}
              onContinue={continueSubagent}
            />
          ) : <div className="inspector-session-content">
            <section className="inspector-section">
              <h3>模型</h3>
              <div className="inspector-row">
                <span>Provider</span>
                <strong>{model.split("/")[0] || "未选择"}</strong>
              </div>
              <div className="inspector-row">
                <span>Model</span>
                <strong>
                  {models.find((item) => item.id === model)?.displayName ?? model ?? "—"}
                </strong>
              </div>
              <div className="inspector-row">
                <span>上下文窗口</span>
                <strong>
                  {models.find((item) => item.id === model)?.contextWindow?.toLocaleString()
                    ?? "未报告"}
                </strong>
              </div>
              <div className="inspector-row">
                <span>Trace ID</span>
                <strong title={session?.traceId}>{session?.traceId ?? "—"}</strong>
              </div>
            </section>
            <section className="inspector-section">
              <h3>上下文占用</h3>
              <ContextUsage usage={session?.usage} />
            </section>
            <section className="inspector-section">
              <h3>最近运行</h3>
              {session?.turns?.length ? (() => {
                const turn = session.turns.at(-1)!;
                const labels = {
                  completed: "已完成",
                  aborted: "已停止",
                  error: "出错",
                  interrupted: "应用关闭时中断",
                  budget_exhausted: "预算耗尽",
                } as const;
                return <>
                  <div className="inspector-row">
                    <span>状态</span>
                    <strong>{turn.status ? labels[turn.status] : "进行中"}</strong>
                  </div>
                  <div className="inspector-row">
                    <span>开始时间</span>
                    <strong>{new Date(turn.startedAt).toLocaleString()}</strong>
                  </div>
                  {turn.model && <div className="inspector-row">
                    <span>运行模型</span>
                    <strong>{models.find((item) => item.id === turn.model)?.displayName ?? turn.model}</strong>
                  </div>}
                  {turn.error && <p className="checkpoint-error">{turn.error}</p>}
                  {turn.recovered && <p className="muted-note">该中断状态由会话恢复记录。</p>}
                  {turn.approvals?.map((approval) => (
                    <div className="inspector-row" key={approval.approvalId}>
                      <span>{approval.tool}</span>
                      <strong>{approval.approved === true
                        ? "已批准"
                        : approval.approved === undefined
                          ? "等待中"
                          : approval.reason === "timeout"
                            ? "超时拒绝"
                            : approval.reason === "interrupted"
                              ? "恢复时拒绝"
                              : approval.reason === "cancelled"
                                ? "已取消"
                                : approval.reason === "error"
                                  ? "处理失败"
                                  : "已拒绝"}</strong>
                    </div>
                  ))}
                </>;
              })() : (
                <p className="muted-note">会话运行记录将在本轮结束后显示。</p>
              )}
            </section>
            <section className="inspector-section">
              <h3>上下文压缩</h3>
              {session?.compactions?.length ? session.compactions.slice(-5).reverse().map((compaction) => (
                <div className="inspector-compaction" key={compaction.id}>
                  <div className="inspector-row">
                    <span>{compaction.status === "completed"
                      ? "已完成"
                      : compaction.status === "failed"
                        ? "失败"
                        : compaction.status === "interrupted"
                          ? "中断"
                          : "进行中"}</span>
                    <strong>{compaction.mode === "provider"
                      ? "Provider 原生"
                      : compaction.mode === "summary"
                        ? "摘要回退"
                        : "—"}</strong>
                  </div>
                  <div className="inspector-row">
                    <span>模型</span>
                    <strong>{compaction.model
                      ? models.find((item) => item.id === compaction.model)?.displayName ?? compaction.model
                      : compaction.providerId}</strong>
                  </div>
                  <div className="inspector-row">
                    <span>开始时间</span>
                    <strong>{new Date(compaction.startedAt).toLocaleString()}</strong>
                  </div>
                  {compaction.error && <p className="checkpoint-error">{compaction.error}</p>}
                </div>
              )) : (
                <p className="muted-note">触发上下文压缩后，这里会显示处理结果。</p>
              )}
            </section>
            <section className="inspector-section">
              <h3>运行概览</h3>
              {runMetrics ? (
                <>
                  <div className="run-metrics-grid">
                    <Metric label="输入 Token" value={runMetrics.usage.inputTokens} />
                    <Metric label="输出 Token" value={runMetrics.usage.outputTokens} />
                    <Metric label="运行时长" value={`${(runMetrics.durationMs / 1000).toFixed(1)} 秒`} />
                    <Metric
                      label="首 Token"
                      value={runMetrics.timeToFirstTokenMs === null
                        ? "未产生文本"
                        : `${(runMetrics.timeToFirstTokenMs / 1000).toFixed(1)} 秒`}
                    />
                    <Metric
                      label="缓存读取"
                      value={runMetrics.usage.cacheReadTokens?.toLocaleString() ?? "未报告"}
                    />
                    <Metric
                      label="缓存命中率"
                      value={runMetrics.cache?.hitRate === null || runMetrics.cache?.hitRate === undefined
                        ? "未报告"
                        : `${(runMetrics.cache.hitRate * 100).toFixed(1)}%`}
                    />
                    <Metric
                      label="缓存状态"
                      value={runMetrics.cache?.latest.state === "warm"
                        ? "已命中"
                        : runMetrics.cache?.latest.state === "cold"
                          ? "冷前缀"
                          : runMetrics.cache?.latest.state === "no_hit"
                            ? "本次未命中"
                            : "无法归因"}
                    />
                  </div>
                  {runMetrics.cache ? (
                    <p className="muted-note">{cacheDiagnosticText(runMetrics.cache)}</p>
                  ) : null}
                </>
              ) : (
                <p className="muted-note">
                  {busy ? "正在收集本轮模型用量与响应时间…" : "完成一轮对话后显示真实模型用量。"}
                </p>
              )}
            </section>
            <section className="inspector-section">
              <h3>会话累计用量</h3>
              {session?.usage?.calls ? (
                <>
                  <div className="run-metrics-grid">
                    <Metric
                      label="主对话输入"
                      value={session.usage.bySource.chat.inputTokens}
                    />
                    <Metric
                      label="主对话输出"
                      value={session.usage.bySource.chat.outputTokens}
                    />
                    <Metric
                      label="缓存读取"
                      value={session.usage.bySource.chat.cacheReported
                        ? session.usage.bySource.chat.cacheReadTokens
                        : "未报告"}
                    />
                    <Metric
                      label="缓存写入"
                      value={session.usage.bySource.chat.cacheWriteTokens}
                    />
                    <Metric
                      label="联网搜索"
                      value={`${session.usage.bySource.web_search.requests} 请求 · ${(
                        session.usage.bySource.web_search.inputTokens
                        + session.usage.bySource.web_search.outputTokens
                      ).toLocaleString()} Token`}
                    />
                    <Metric
                      label="上下文压缩"
                      value={`${session.usage.bySource.compaction.calls} 次 · ${(
                        session.usage.bySource.compaction.inputTokens
                        + session.usage.bySource.compaction.outputTokens
                      ).toLocaleString()} Token`}
                    />
                    <Metric
                      label="经验学习"
                      value={`${session.usage.bySource.learning.calls} 次 · ${(
                        session.usage.bySource.learning.inputTokens
                        + session.usage.bySource.learning.outputTokens
                      ).toLocaleString()} Token`}
                    />
                  </div>
                  <p className="muted-note">
                    共 {session.usage.calls} 条记录；工具旁路调用不会计入主对话缓存统计。
                  </p>
                  <div className="usage-speed">
                    <div className="inspector-row">
                      <span>生成速度 · Token/s</span>
                      <strong>{session.usage.bySource.chat.recentSpeed.at(-1)?.toFixed(1) ?? "—"}</strong>
                    </div>
                    <UsageSpeedChart samples={session.usage.bySource.chat.recentSpeed} />
                  </div>
                </>
              ) : (
                <p className="muted-note">本会话还没有可恢复的模型用量。</p>
              )}
            </section>
            <section className="inspector-section">
              <h3>文件检查点</h3>
              {checkpointLoading ? (
                <p className="muted-note">正在读取本会话的文件检查点…</p>
              ) : checkpointError ? (
                <p className="checkpoint-error">{checkpointError}</p>
              ) : checkpoints.length ? (
                <div className="checkpoint-list">
                  {checkpoints.map((checkpoint) => {
                    const canRestore = checkpoint.status === "complete"
                      && checkpoint.files.length > 0
                      && checkpoint.files.every((file) => file.restorable);
                    const confirming = checkpointRestoreId === checkpoint.id;
                    return (
                      <article className="checkpoint-card" key={checkpoint.id}>
                        <div className="checkpoint-card__meta">
                          <strong>{new Date(checkpoint.createdAt).toLocaleString()}</strong>
                          <span>{checkpoint.files.length} 个文件 · {checkpoint.status === "restored" ? "已恢复" : checkpoint.status === "pending" ? "未完成" : "可恢复"}</span>
                        </div>
                        <ul>
                          {checkpoint.files.slice(0, 4).map((file) => (
                            <li key={file.path}>{file.path}</li>
                          ))}
                          {checkpoint.files.length > 4 && (
                            <li>另有 {checkpoint.files.length - 4} 个文件</li>
                          )}
                        </ul>
                        {canRestore && (
                          <div className="checkpoint-card__actions">
                            <button
                              type="button"
                              className={confirming ? "btn-primary" : "btn-quiet"}
                              disabled={busy}
                              onClick={() => void restoreCheckpoint(checkpoint)}
                            >
                              {confirming ? "再次点击确认恢复" : "恢复本轮之前"}
                            </button>
                            {confirming && (
                              <button
                                type="button"
                                className="btn-quiet"
                                onClick={() => setCheckpointRestoreId(null)}
                              >
                                取消
                              </button>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className="muted-note">
                  {busy ? "本轮文件变更完成后会生成检查点。" : "write/edit 工具产生的文件变更会记录在这里。"}
                </p>
              )}
            </section>
            <section className="inspector-section">
              <h3>执行轨迹</h3>
              <TrajectoryView
                events={events}
                messages={session?.messages ?? []}
                turns={session?.turns ?? []}
                compactions={session?.compactions ?? []}
                checkpoints={checkpoints}
                running={busy}
              />
            </section>
            <section className="inspector-section">
              <h3>安全策略</h3>
              <div className="policy-row">
                <LuShieldAlert size={15} />
                <span>写入与执行操作需要宿主批准</span>
              </div>
            </section>
          </div>}
        </aside>}
      </div>
    </div>
    {searchOpen && (
      <div
        className="mc-sesssearch-backdrop"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSearchOpen(false);
        }}
      >
        <section
          className="mc-dialog mc-sesssearch"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mc-sesssearch-title"
        >
          <span className="mc-dialog__title" id="mc-sesssearch-title">
            搜索对话
          </span>
          <div className="mc-sesssearch__search">
            <LuSearch size={14} />
            <input
              autoFocus
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setSearchIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setSearchIndex((current) =>
                    Math.min(current + 1, Math.max(searchRows.length - 1, 0)),
                  );
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setSearchIndex((current) => Math.max(current - 1, 0));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const row = searchRows[searchIndex];
                  if (row) chooseSearchResult(row);
                }
              }}
              placeholder="搜索历史对话内容…"
            />
            <span className="mc-sesssearch__count">
              {searchLoading ? "…" : searchQuery.trim() ? searchResults.length : "Ctrl+K"}
            </span>
          </div>
          {searchError ? (
            <p className="mc-sesssearch__empty">搜索失败，请重试。</p>
          ) : searchLoading ? (
            <p className="mc-sesssearch__empty">正在搜索历史对话…</p>
          ) : !searchQuery.trim() ? (
            <p className="mc-sesssearch__empty">
              输入关键词搜索所有对话中的消息。
            </p>
          ) : searchResults.length === 0 ? (
            <p className="mc-sesssearch__empty">没有找到匹配的消息。</p>
          ) : (
            <ul className="mc-sesssearch__list">
              {searchRows.map((row, index) => row.snippet === null ? (
                <li key={row.key}>
                  <button
                    className="mc-sesssearch__item mc-sesssearch__item--header"
                    data-active={index === searchIndex}
                    onMouseEnter={() => setSearchIndex(index)}
                    onClick={() => chooseSearchResult(row)}
                  >
                    <span className="mc-sesssearch__title">{row.hit.title}</span>
                    <span className="mc-sesssearch__time">
                      {new Date(row.hit.updatedAt).toLocaleDateString()}
                    </span>
                  </button>
                </li>
              ) : (
                <li key={row.key}>
                  <button
                    className="mc-sesssearch__item mc-sesssearch__item--snippet"
                    data-active={index === searchIndex}
                    onMouseEnter={() => setSearchIndex(index)}
                    onClick={() => chooseSearchResult(row)}
                  >
                    <span
                      className={`mc-sesssearch__role mc-sesssearch__role--${row.snippet.role}`}
                    >
                      {row.snippet.role === "user" ? "你" : "AI"}
                    </span>
                    <span className="mc-sesssearch__snippet">
                      {row.snippet.prefix ? "…" : ""}
                      {highlightedSnippet(row.snippet.text, row.snippet.ranges)}
                      {row.snippet.suffix ? "…" : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mc-sesssearch__hint">
            <span>Esc 关闭 · 点击结果跳转到对话</span>
          </div>
        </section>
      </div>
    )}
    {sessionToDelete && (
      <div
        className="mc-sesssearch-backdrop"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSessionToDelete(null);
        }}
      >
        <section
          className="mc-dialog mc-session-delete-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="mc-session-delete-title"
        >
          <span className="mc-dialog__title" id="mc-session-delete-title">
            删除这段对话？
          </span>
          <p>删除后无法恢复。正在运行的会话需要先停止。</p>
          <div className="mc-session-delete-dialog__actions">
            <button className="btn-quiet" onClick={() => setSessionToDelete(null)}>
              取消
            </button>
            <button
              className="btn-danger"
              disabled={busy && sessionToDelete.id === session?.id}
              onClick={() => void deleteSession(sessionToDelete)}
            >
              删除对话
            </button>
          </div>
        </section>
      </div>
    )}
    {sessionToRename && (
      <div
        className="mc-sesssearch-backdrop"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSessionToRename(null);
        }}
      >
        <section
          className="mc-dialog mc-session-delete-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mc-session-rename-title"
        >
          <span className="mc-dialog__title" id="mc-session-rename-title">
            重命名对话
          </span>
          <input
            className="mc-session-rename-input"
            autoFocus
            maxLength={100}
            value={renameDraft}
            onChange={(event) => setRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void renameSession(sessionToRename);
            }}
            aria-label="会话标题"
          />
          <div className="mc-session-delete-dialog__actions">
            <button className="btn-quiet" onClick={() => setSessionToRename(null)}>
              取消
            </button>
            <button
              className="btn-primary"
              disabled={!renameDraft.trim() || renameDraft.trim() === sessionTitle(sessionToRename)}
              onClick={() => void renameSession(sessionToRename)}
            >
              保存
            </button>
          </div>
        </section>
      </div>
    )}
  </div>;
}

function Metric({ label, value }: { label: string; value: number | string }) {
  const formatted = typeof value === "number" ? value.toLocaleString() : value;
  return (
    <div className="run-metric">
      <span>{label}</span>
      <strong>{formatted}</strong>
    </div>
  );
}

function ContextUsage({ usage }: { usage: Session["usage"] }) {
  const latest = usage?.latestChat
    ?? usage?.recent.find((entry) => entry.source === "chat");
  const contextUsage = usage?.contextUsage;
  if (!latest && !contextUsage) {
    return <p className="muted-note">完成一轮模型请求后显示服务商报告的输入用量。</p>;
  }

  const usedTokens = contextUsage?.usedTokens
    ?? (latest
      ? latest.inputTokens
        + (latest.cacheReadTokens ?? 0)
        + (latest.cacheWriteTokens ?? 0)
      : 0);
  const contextWindow = contextUsage?.source === "estimate"
    ? undefined
    : contextUsage?.contextWindow ?? latest?.contextWindow;
  const ratio = contextWindow
    ? Math.min(1, usedTokens / contextWindow)
    : undefined;

  return (
    <>
      <div className="inspector-row">
        <span>{contextUsage ? "估算上下文占用" : "最近请求输入"}</span>
        <strong>
          {usedTokens.toLocaleString()}
          {contextWindow
            ? ` / ${contextWindow.toLocaleString()} Token`
            : " Token"}
        </strong>
      </div>
      {contextWindow !== undefined && ratio !== undefined && (
        <div
          className="context-usage-meter"
          role="meter"
          aria-label="最近模型请求的上下文用量"
          aria-valuemin={0}
          aria-valuemax={contextWindow}
          aria-valuenow={Math.min(usedTokens, contextWindow)}
        >
          <span style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      <p className="muted-note">
        {contextUsage?.source === "usage"
          ? "以最近一次 Provider 用量为锚点，估算其后的新增消息"
          : contextUsage?.source === "estimate"
            ? "按会话消息估算，不含系统提示和工具定义"
            : "最近请求 Provider 用量"}
        {latest && ` · ${latest.model} · ${new Date(latest.timestamp).toLocaleString()}`}
      </p>
      {latest
        && (latest.cacheReadTokens !== undefined || latest.cacheWriteTokens !== undefined) && (
        <p className="muted-note">
          未缓存输入 {latest.inputTokens.toLocaleString()}
          {" · 缓存命中 "}{latest.cacheReadTokens?.toLocaleString() ?? "0"}
          {" · 缓存写入 "}{latest.cacheWriteTokens?.toLocaleString() ?? "0"} Token
        </p>
      )}
    </>
  );
}

function UsageSpeedChart({ samples }: { samples: readonly number[] }) {
  if (samples.length < 2) {
    return <p className="muted-note">完成更多模型调用后显示速度曲线。</p>;
  }

  const width = 320;
  const height = 76;
  const inset = 6;
  const max = Math.max(...samples);
  const path = samples.map((sample, index) => {
    const x = inset + (index / (samples.length - 1)) * (width - inset * 2);
    const y = height - inset - (sample / max) * (height - inset * 2);
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");

  return (
    <svg
      className="usage-speed-chart__line"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="最近模型调用的生成速度曲线"
    >
      <path d={path} />
    </svg>
  );
}

function EventCard({ event, compact = false }: { event: AgentEvent; compact?: boolean }) {
  const type = String(event.type ?? "event");
  if (type === "assistant_reasoning_stream") {
    const text = String(event.text ?? "");
    const preview = text.replace(/\s+/g, " ").trim().slice(-160);
    return <details className="message-reasoning">
      <summary>{event.streaming ? "思考中" : "思考过程"}{preview ? ` · ${preview}` : ""}</summary>
      <div>{text}</div>
    </details>;
  }
  if (type === "text_delta" || type === "assistant_stream") {
    return <div className="message message--assistant">
      <div className="message-author">VibeHarness</div>
      <div className="message-content">
        <Markdown
          content={String(event.text ?? "")}
          streaming={event.streaming === true}
        />
      </div>
    </div>;
  }
  if (type === "tool_result" || type === "tool_start") {
    return <ToolEventCard event={event} compact={compact} />;
  }
  if (type === "file_changed") return null;
  if (type === "error") {
    const error = event.error as { message?: string; name?: string } | undefined;
    if (error?.name === "AbortError") return <div className="event-note">本轮已停止</div>;
    return <div className="error-event">{String(error?.message ?? "运行错误")}</div>;
  }
  if (type === "model_fallback") {
    return <div className="event-note">模型暂时不可用，已切换到 {String(event.toModel ?? "备用模型")}。</div>;
  }
  if (type === "provider_retry") {
    const phase = String(event.phase ?? "");
    if (phase === "started") {
      const reason = typeof event.reason === "string" ? `：${event.reason}` : "";
      return <div className="event-note">
        模型连接中断，将在 {Math.ceil(Number(event.delayMs ?? 0) / 1_000)} 秒后重试
        （{String(event.attempt ?? "?")}/{String(event.maxAttempts ?? "?")}）{reason}
      </div>;
    }
    if (phase === "recovered") return <div className="event-note">模型连接已恢复。</div>;
    if (phase === "stopped") return <div className="event-note">模型自动重试已停止。</div>;
  }
  return <div className="event-note">{type === "done" ? "本轮完成" : type === "budget_exhausted" ? "已达到预算限制" : type}</div>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
