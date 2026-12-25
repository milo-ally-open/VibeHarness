import React, { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ErrorInfo } from "react";
import { GitDiffView } from "./Git/diffView.js";
import { BranchDialog } from "./Git/branchDialog.js";
import { createRoot, type Root } from "react-dom/client";
import { createPortal } from "react-dom";
import {
  LuAlarmClock,
  LuAtSign,
  LuArrowUp,
  LuBlocks,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuCircleHelp,
  LuCornerDownLeft,
  LuCopy,
  LuDownload,
  LuEllipsis,
  LuFileText,
  LuFolder,
  LuFolderOpen,
  LuFolderPlus,
  LuGitBranch,
  LuGlobe,
  LuHouse,
  LuImagePlus,
  LuPaperclip,
  LuListChecks,
  LuTarget,
  LuMessageSquare,
  LuPuzzle,
  LuLoaderCircle,
  LuMinus,
  LuPanelRight,
  LuPencil,
  LuPlus,
  LuRefreshCw,
  LuSearch,
  LuSettings,
  LuShieldAlert,
  LuSparkles,
  LuSquarePen,
  LuSquare,
  LuTerminal,
  LuTrash2,
  LuUsers,
  LuWorkflow,
  LuX,
} from "react-icons/lu";
import emptyLogo from "./Renderer/logo-vibe.png";
import { formatDate, formatNumber, translate, useLocale } from "./I18n/i18n.js";
import {
  SettingsContent,
  SettingsNavigation,
  type SettingsSection,
  type ThemePreference,
} from "./Settings/module.js";
import type { BuiltInAccountProfile } from "./Settings/Connections/module.js";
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
  ComposerFrame,
  Markdown,
  flattenSessionSearchRows,
  ChatTimeline,
  combinePersistedAndLiveToolEvents,
  mergeToolLifecycleEvents,
  appendCoalescedStreamEvents,
  createStreamDeltaBatch,
  toolPreparingLabel,
  toolProgressTarget,
  type StreamDeltaBatch,
  type ToolProgressSummary,
} from "./Chat/module.js";
import { removePersistedAssistantDuplicates } from "./Chat/toolEvents.js";
import { ComposerModeChip } from "./Chat/composerModeChip.js";
import { ApprovalDialog, type ApprovalPrompt } from "./Chat/approvalDialog.js";
import { pendingChildApprovalSessionId, selectVisibleApproval } from "./Chat/approvalSelection.js";
import { ConversationNavigator } from "./Chat/conversationNavigator.js";
import { anchorRunEventsToLatestTurn } from "./Chat/messageTurns.js";
import { ReasoningEventCard, ToolEventCard, ToolPreparationCard } from "./Chat/toolEventCard.js";
import { parseSseFrame } from "./Chat/sseFrame.js";
import { runCompletionFromEvent, type RunCompletionStatus } from "./Chat/runCompletion.js";
import {
  DEFAULT_SESSION_MESSAGE_TAIL,
  buildOptimisticSessionPlaceholder,
  createSessionDetailCache,
  sessionCacheKey,
  sessionDetailChanged,
} from "./Chat/sessionCache.js";
import {
  normalizeWorkspacePathKey,
  readComposerDraft,
  readUiViewState,
  readWorkspaceSessionId,
  resolveLoadedModelSelection,
  writeComposerDraft,
  writeUiViewState,
  writeWorkspaceSessionId,
  type PersistedAppView,
} from "./Renderer/uiStateStorage.js";
import {
  finishSessionRun,
  shouldIgnoreRunEventAfterTerminal,
  updateSessionRunState,
  type SessionRunState,
} from "./Chat/sessionRunState.js";
import {
  MAX_COMPOSER_IMAGES,
  prepareComposerImage,
  type ComposerImage,
} from "./Chat/composerImages.js";
import {
  INITIAL_INPUT_HISTORY_STATE,
  appendInputHistory,
  collectUserInputHistory,
  stepInputHistory,
  type InputHistoryState,
} from "./Chat/inputHistory.js";
import {
  MODE_SLASH_COMMANDS,
  filterSlashCommands,
  encodePluginCommandPrompt,
  encodeSkillReferencePrompt,
  encodeTypedPluginCommand,
  filterSlashSkills,
  findSlashCommandMatch,
  isPluginCommand,
  insertSlashCommand,
  modeChangesActiveRun,
  moveSlashCommandIndex,
  parseModeSlashCommand,
  parseGoalSlashCommand,
  replaceSlashCommandMatch,
  toggleComposerMode,
  visibleComposerMode,
  resolveComposerModeAfterSessionLoad,
  type ComposerMode,
  type SlashCommandSuggestion,
  type SlashSkillSuggestion,
} from "./Chat/slashCommands.js";
import { SlashCommandMenu } from "./Chat/slashCommandMenu.js";
import {
  formatManualCompactionError,
  requestManualCompaction,
} from "./Chat/contextCompaction.js";
import { TrajectoryView } from "./Chat/trajectoryView.js";
import { clampPanelWidth, resizedPanelWidth, type PanelResizeSide } from "./Renderer/panelSizing.js";
import {
  buildPersistedTrajectoryRows,
  type TrajectoryMessage,
  type TrajectoryTurn,
} from "./Chat/trajectoryRows.js";
import {
  createWorkspaceSessionSnapshotGate,
  WorkspacePanel,
  listWorkspaceSessionsForPath,
  workspaceSessionList,
  mergeWorkspaceSessionSnapshot,
} from "./Workspace/module.js";
import { QuickOpenDialog } from "./QuickOpen/module.js";
import { SubagentsPanel, type SubagentActivity } from "./Subagents/module.js";
import { resolveSubagentPermissionMode } from "./Subagents/subagentSettings.js";
import { GoalPanel, InspectorHome, latestPlanProgress, PlanReviewPanel, type GoalAction, type SessionGoal } from "./Inspector/module.js";
import { SideChatPanel, TerminalPanel } from "./Inspector/sideTools.js";
import { BrowserPanel } from "./Inspector/browserPanel.js";
import { buildPlanHandoffPrompt, latestPlanReplyMessageIndex } from "./Inspector/planReplyTarget.js";
import { ModelSelector } from "./Models/module.js";
import { AppBackground, wallpaperUrl, type WallpaperKind, type WallpaperSettings } from "./Background/module.js";
import { AskUserCard, type AskUserCardRequest } from "./Renderer/module.js";
import type {
  ApprovalRule,
  CommandRisk,
  SubagentProgressEvent,
  WorkspaceEntry,
} from "@vibeharness/agent";
import "./styles.css";
import "./Renderer/renderer.css";

class AppErrorBoundary extends Component<React.PropsWithChildren, { readonly error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    console.error("VibeHarness renderer crashed", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <main style={{ minHeight: "100vh", display: "grid", placeContent: "center", gap: 12, padding: 24, background: "#101216", color: "#e6e8ed", fontFamily: "system-ui, sans-serif" }}>
      <strong>{translate("main.renderError")}</strong>
      <span role="alert" style={{ maxWidth: 640, color: "#d99494", overflowWrap: "anywhere" }}>{this.state.error.message || translate("main.unknownError")}</span>
      <button type="button" onClick={() => window.location.reload()} style={{ justifySelf: "start", padding: "7px 12px", border: "1px solid #555", borderRadius: 6, background: "#222", color: "inherit", cursor: "pointer" }}>{translate("main.reload")}</button>
    </main>;
  }
}

type Session = {
  id: string;
  createdAt: string;
  updatedAt: string;
  title?: string;
  preview?: string;
  model?: string;
  mode?: "default" | "plan" | "goal";
  goal?: SessionGoal;
  traceId?: string;
  totalMessageCount?: number;
  hasMoreBefore?: boolean;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    cacheInputTokens: number;
    cacheReported: boolean;
    calls: number;
    bySource: Record<"chat" | "web_search" | "tool" | "compaction" | "learning", {
      calls: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      cacheInputTokens: number;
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
      breakdown?: {
        system: number;
        tools: number;
        skills: number;
        messages: number;
        other: number;
      };
      skillCount?: number;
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
type PermissionMode = "read-only" | "ask" | "auto" | "full";
type SubagentSettings = {
  model?: string;
  reasoningEffort?: string;
  permissionMode?: PermissionMode;
};
type WorkflowOption = { id: WorkflowProfileId; name: string };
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
  reasoningEfforts?: Array<{ value: string; label?: string }>;
  recommendedReasoningEffort?: string;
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
  estimated?: boolean;
  contextUsage?: NonNullable<Session["usage"]>["contextUsage"];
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
  apiFormat: "openai-responses" | "anthropic-messages";
  reasoningEffort?: string;
  reasoningSummary?: "none" | "auto" | "concise" | "detailed";
  models: Array<{ id: string; displayName?: string; reasoningEffort?: string; reasoningSummary?: "none" | "auto" | "concise" | "detailed"; reasoningEfforts?: Array<{ value: string; label?: string }>; recommendedReasoningEffort?: string }>;
  hasApiKey: boolean;
};
type Approval = ApprovalPrompt;

function approvalSourceSessionId(approval: Approval): string | undefined {
  return approval.sourceSessionId ?? approval.sessionId;
}

type AskUserRequest = AskUserCardRequest & { readonly runId: string; readonly workspacePath?: string };
type AgentEvent = Record<string, unknown> & { type?: string };

type SessionRunView = SessionRunState<AgentEvent, ToolProgressSummary, RunMetrics>;
const EMPTY_SESSION_RUN: SessionRunView = {
  busy: false,
  events: [],
  toolProgress: null,
  metrics: null,
  status: "就绪",
};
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

class ApiResponseError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiResponseError";
  }
}

const api = async <T,>(path: string, init: RequestInit = {}, workspacePath?: string): Promise<T> => {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  if (workspacePath) headers.set("x-vibeharness-workspace", workspacePath);
  const response = await fetch(path, {
    ...init,
    headers,
  });
  const value = await response.json();
  if (!response.ok) throw new ApiResponseError(value.error ?? `HTTP ${response.status}`, response.status);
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

function storedPanelWidth(key: string, fallback: number, minimum: number, maximum: number): number {
  const saved = Number(localStorage.getItem(key));
  return clampPanelWidth(Number.isFinite(saved) && saved > 0 ? saved : fallback, minimum, maximum);
}

function readCollapsedWorkspacePaths(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem("vibeharness.collapsedWorkspaces") ?? "[]");
    return new Set(Array.isArray(saved)
      ? saved.filter((item): item is string => typeof item === "string").map(workspaceDisclosureKey)
      : []);
  } catch {
    return new Set();
  }
}

function workspaceDisclosureKey(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "").replaceAll("\\", "/");
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//")
    ? normalized.toLocaleLowerCase()
    : normalized;
}

function sameWorkspacePath(left: string, right: string): boolean {
  return workspaceDisclosureKey(left) === workspaceDisclosureKey(right);
}

function WorkspaceDisclosure({
  path,
  onExpand,
  children,
}: {
  path: string;
  onExpand?: () => void;
  children: (state: { collapsed: boolean; toggle: () => void }) => React.ReactNode;
}) {
  const key = workspaceDisclosureKey(path);
  const [collapsed, setCollapsed] = useState(() => readCollapsedWorkspacePaths().has(key));
  const onExpandRef = useRef(onExpand);
  onExpandRef.current = onExpand;
  useEffect(() => {
    if (!collapsed) onExpandRef.current?.();
  }, [collapsed]);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const toggle = () => {
    const nextCollapsed = !collapsedRef.current;
    collapsedRef.current = nextCollapsed;
    setCollapsed(nextCollapsed);
    const paths = readCollapsedWorkspacePaths();
    if (nextCollapsed) paths.add(key);
    else paths.delete(key);
    localStorage.setItem("vibeharness.collapsedWorkspaces", JSON.stringify([...paths]));
  };
  return <>{children({ collapsed, toggle })}</>;
}

function App() {
  useLocale();
  const [sessions, setSessions] = useState<Session[]>([]);
  const workspaceSessionSnapshotGateRef = useRef(createWorkspaceSessionSnapshotGate());
  const sessionCacheRef = useRef(createSessionDetailCache<Session>({ maxEntries: 16 }));
  const hoverPrefetchTimerRef = useRef<number | null>(null);
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);
  const [loadingFullHistory, setLoadingFullHistory] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [workflowProfile, setWorkflowProfile] = useState<WorkflowProfileId>("standard");
  const [workflowNodeId, setWorkflowNodeId] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<SessionCheckpoint[]>([]);
  const [checkpointLoading, setCheckpointLoading] = useState(false);
  const [checkpointError, setCheckpointError] = useState("");
  const [checkpointRestoreId, setCheckpointRestoreId] = useState<string | null>(null);
  const [sessionToDelete, setSessionToDelete] = useState<Session | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deletingSession, setDeletingSession] = useState(false);
  const [sessionToRename, setSessionToRename] = useState<Session | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [workspaceSessions, setWorkspaceSessions] = useState<Record<string, Session[]>>({});
  const [loadingWorkspaceSessions, setLoadingWorkspaceSessions] = useState<Set<string>>(() => new Set());
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>({});
  const [workspaceMenu, setWorkspaceMenu] = useState<string | null>(null);
  const [workspaceToRename, setWorkspaceToRename] = useState<string | null>(null);
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() => {
    const saved = localStorage.getItem("vibeharness.permissionMode");
    return saved === "read-only" || saved === "auto" || saved === "full" ? saved : "ask";
  });

  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusFlyout, setPlusFlyout] = useState<"plugins" | "skills" | null>(null);
  const [composerMode, setComposerMode] = useState<ComposerMode>(() => {
    const pending = localStorage.getItem("vibeharness.pendingComposerMode");
    return pending === "plan" || pending === "goal" ? pending : "default";
  });
  const composerModeRef = useRef<ComposerMode>(composerMode);
  const composerModeRevisionRef = useRef(0);
  // A mode chosen before the first session exists belongs to the composer.
  // Keep it through the initial session-list refresh; otherwise that refresh
  // can replace the user's just-selected mode with the old session's default.
  const pendingComposerModeRef = useRef(composerMode !== "default");
  const [workflowMenuOpen, setWorkflowMenuOpen] = useState(false);
  const [workflowOptions, setWorkflowOptions] = useState<WorkflowOption[]>([
    { id: "standard", name: "标准 Agent" },
    { id: "minimal", name: "极简 Agent" },
    { id: "complex", name: "复杂 Agent" },
  ]);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [contextCompacting, setContextCompacting] = useState(false);
  const [contextActionMessage, setContextActionMessage] = useState("");
  const [polishing, setPolishing] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<ProviderProfile[]>([]);
  const [initialUiState] = useState(() => readUiViewState());
  const [model, setModel] = useState(localStorage.getItem("vibeharness.model") ?? "");
  const modelRef = useRef(model);
  modelRef.current = model;
  const [reasoningEfforts, setReasoningEfforts] = useState<Record<string, string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("vibeharness.reasoningEfforts") ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, string> : {};
    } catch { return {}; }
  });
  const [draft, setDraftState] = useState("");
  const composerDraftRevisionRef = useRef(0);
  const prevDraftScopeKeyRef = useRef("");
  function setDraft(next: string | ((current: string) => string)) {
    composerDraftRevisionRef.current += 1;
    setDraftState((current) => {
      const resolved = typeof next === "function" ? next(current) : next;
      if (workspaceRef.current) {
        writeComposerDraft(workspaceRef.current, sessionIdRef.current, resolved);
      }
      return resolved;
    });
  }
  useEffect(() => {
    if (!workspace) return;
    const scopeKey = `${normalizeWorkspacePathKey(workspace)}::${session?.id ?? ""}`;
    if (prevDraftScopeKeyRef.current === scopeKey) return;
    prevDraftScopeKeyRef.current = scopeKey;
    setDraftState(readComposerDraft(workspace, session?.id ?? null));
  }, [workspace, session?.id]);
  const [composerImages, setComposerImages] = useState<ComposerImage[]>([]);
  const [draftQueueId, setDraftQueueId] = useState<string | null>(null);
  const [reviewedPlanDraft, setReviewedPlanDraft] = useState<{
    readonly sessionId: string;
    readonly sourcePlan: string;
    readonly content: string;
  } | null>(null);
  const historyEditRef = useRef(false);
  const [sentInputHistory, setSentInputHistory] = useState<string[]>([]);
  const [inputHistoryState, setInputHistoryState] =
    useState<InputHistoryState>(INITIAL_INPUT_HISTORY_STATE);
  const [draftCaret, setDraftCaret] = useState<number | null>(null);
  const [mentionQuery, setMentionQuery] = useState<MentionQuery | null>(null);
  const [mentionEntries, setMentionEntries] = useState<WorkspaceEntry[]>([]);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [slashCommands, setSlashCommands] = useState<SlashCommandSuggestion[]>([]);
  const [slashSkills, setSlashSkills] = useState<SlashSkillSuggestion[]>([]);
  const [slashIcons, setSlashIcons] = useState<Record<string, string>>({});
  const [slashCommandActiveIndex, setSlashCommandActiveIndex] = useState(0);
  const [selectedSlashCommand, setSelectedSlashCommand] =
    useState<SlashCommandSuggestion | null>(null);
  const [selectedSlashSkills, setSelectedSlashSkills] = useState<SlashSkillSuggestion[]>([]);
  const [sessionRuns, setSessionRuns] = useState<Record<string, SessionRunView>>({});
  const [stoppingSessionIds, setStoppingSessionIds] = useState<Set<string>>(() => new Set());
  const currentRun = session ? sessionRuns[session.id] ?? EMPTY_SESSION_RUN : EMPTY_SESSION_RUN;
  const busy = currentRun.busy;
  const events = currentRun.events;
  const toolProgress = currentRun.toolProgress;
  const runMetrics = currentRun.metrics;
  const [status, setStatus] = useState("正在连接 Agent…");
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [approvalActions, setApprovalActions] = useState<Set<string>>(() => new Set());
  const [approvalErrors, setApprovalErrors] = useState<Record<string, string>>({});
  const [askRequests, setAskRequests] = useState<AskUserRequest[]>([]);
  const [approvalRules, setApprovalRules] = useState<ApprovalRule[]>([]);
  const [approvalRulesLoading, setApprovalRulesLoading] = useState(false);
  const [approvalRulesError, setApprovalRulesError] = useState("");
  const [subagentRuns, setSubagentRuns] = useState<SubagentActivity[]>([]);
  const subagentRunsRef = useRef(subagentRuns);
  subagentRunsRef.current = subagentRuns;
  const [inspector, setInspector] = useState(() =>
    localStorage.getItem("vibeharness.inspector") !== "false");
  type InspectorTabId = "session" | "workspace" | "browser" | "subagents" | "plan" | "goal" | "sidechat" | "terminal";
  const [openInspectorTabs, setOpenInspectorTabs] = useState<InspectorTabId[]>(() => [...initialUiState.openInspectorTabs]);
  const [inspectorTab, setInspectorTabState] = useState<InspectorTabId>(() => initialUiState.inspectorTab);
  const [browserPendingNav, setBrowserPendingNav] = useState<{ readonly id: number; readonly url: string } | null>(null);
  function setInspectorTab(tab: InspectorTabId) {
    setOpenInspectorTabs((current) => (current.includes(tab) ? current : [...current, tab]));
    setInspectorTabState(tab);
  }
  function openBrowserTab(url?: string) {
    setInspector(true);
    setInspectorTab("browser");
    if (url?.trim()) {
      setBrowserPendingNav({ id: Date.now(), url: url.trim() });
    }
  }
  useEffect(() => {
    const unsubscribe = window.vibeHarness?.browser?.onAgentOpen?.(() => {
      setView("chat");
      setInspector(true);
      setInspectorTab("browser");
    });
    return () => {
      unsubscribe?.();
    };
  }, []);
  useEffect(() => {
    const handleAnchorClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute("download")) return;
      const rawHref = anchor.getAttribute("href") || "";
      if (!/^https?:\/\//i.test(rawHref)) return;
      try {
        const parsed = new URL(anchor.href);
        if (parsed.origin === window.location.origin) return;
      } catch {
        return;
      }
      event.preventDefault();
      const browserBridge = window.vibeHarness?.browser;
      if (browserBridge?.getSettings) {
        void browserBridge.getSettings().then((settings) => {
          if (settings.openLinksInEmbeddedBrowser) {
            openBrowserTab(anchor.href);
          } else {
            void browserBridge.openExternal(anchor.href);
          }
        }).catch(() => {
          openBrowserTab(anchor.href);
        });
        return;
      }
      openBrowserTab(anchor.href);
    };
    document.addEventListener("click", handleAnchorClick);
    return () => document.removeEventListener("click", handleAnchorClick);
  }, []);
  function closeInspectorTab(tab: InspectorTabId) {
    setOpenInspectorTabs((current) => {
      const remaining = current.filter((item) => item !== tab);
      if (remaining.length === 0) {
        setInspectorTabState("session");
        return ["session"];
      }
      if (inspectorTab === tab) {
        const closedIndex = current.indexOf(tab);
        const fallback = remaining[Math.min(closedIndex, remaining.length - 1)] ?? remaining[0]!;
        setInspectorTabState(fallback);
      }
      return remaining;
    });
  }
  const [goalEditSignal, setGoalEditSignal] = useState(0);
  const [openedSubagentSession, setOpenedSubagentSession] = useState<Session | null>(null);
  const [openedSubagentLoading, setOpenedSubagentLoading] = useState(false);
  const [subagentDraft, setSubagentDraft] = useState("");
  const [subagentSentHistory, setSubagentSentHistory] = useState<string[]>([]);
  const [subagentHistoryState, setSubagentHistoryState] =
    useState<InputHistoryState>(INITIAL_INPUT_HISTORY_STATE);
  const [subagentDraftCaret, setSubagentDraftCaret] = useState<number | null>(null);
  const [subagentComposerMode, setSubagentComposerMode] = useState<"default" | "plan" | "goal">("default");
  const [subagentSettings, setSubagentSettings] = useState<Record<string, SubagentSettings>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("vibeharness.subagentSettings") ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved)
        ? saved as Record<string, SubagentSettings>
        : {};
    } catch { return {}; }
  });
  const [subagentSelectedCommand, setSubagentSelectedCommand] = useState<SlashCommandSuggestion | null>(null);
  const [subagentSelectedSkills, setSubagentSelectedSkills] = useState<SlashSkillSuggestion[]>([]);
  const [subagentSlashActiveIndex, setSubagentSlashActiveIndex] = useState(0);
  const [subagentPermissionMenuOpen, setSubagentPermissionMenuOpen] = useState(false);
  const subagentPermissionMenuRef = useRef<HTMLDivElement>(null);
  const subagentPermissionPopupRef = useRef<HTMLDivElement>(null);
  const [subagentPermissionPopupPosition, setSubagentPermissionPopupPosition] = useState({ left: 0, bottom: 0 });
  const subagentPermissionUpdatingRef = useRef(false);
  const [subagentInheritedPermission, setSubagentInheritedPermission] = useState<{
    sessionId: string; mode: PermissionMode;
  } | null>(null);
  const [subagentComposerError, setSubagentComposerError] = useState("");
  const subagentTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [contentTab, setContentTab] = useState<"chat" | "trajectory">(() => initialUiState.contentTab);
  const [view, setView] = useState<string>(() => initialUiState.view);
  const [pluginCategory, setPluginCategory] = useState<PluginCategory>(() => initialUiState.pluginCategory);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(() => initialUiState.settingsSection);
  const [openAI, setOpenAI] = useState(false);
  const [openAIReasoningEffort, setOpenAIReasoningEffort] = useState("");
  const [openAIReasoningSummary, setOpenAIReasoningSummary] = useState<
    "none" | "auto" | "concise" | "detailed"
  >("none");
  const [openAIConnecting, setOpenAIConnecting] = useState(false);
  const [openAIConnectionError, setOpenAIConnectionError] = useState("");
  const [openAIModelError, setOpenAIModelError] = useState("");
  const EMPTY_BUILT_IN_PROFILE: BuiltInAccountProfile = { connected: false, authMode: "none", hasApiKey: false, supportsOAuth: true };
  const [openAIProfile, setOpenAIProfile] = useState<BuiltInAccountProfile>(EMPTY_BUILT_IN_PROFILE);
  const [googleProfile, setGoogleProfile] = useState<BuiltInAccountProfile>(EMPTY_BUILT_IN_PROFILE);
  const [googleConnecting, setGoogleConnecting] = useState(false);
  const [googleError, setGoogleError] = useState("");
  const [anthropicProfile, setAnthropicProfile] = useState<BuiltInAccountProfile>(EMPTY_BUILT_IN_PROFILE);
  const [anthropicConnecting, setAnthropicConnecting] = useState(false);
  const [anthropicError, setAnthropicError] = useState("");
  const [deepSeekProfile, setDeepSeekProfile] = useState<BuiltInAccountProfile>(EMPTY_BUILT_IN_PROFILE);
  const [deepSeekError, setDeepSeekError] = useState("");
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem("vibeharness.theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [wallpaper, setWallpaper] = useState<WallpaperSettings | null>(() =>
    window.vibeHarness?.getStartupWallpaper() ?? null);
  const wallpaperRef = useRef<WallpaperSettings | null>(wallpaper);
  const wallpaperSaveTimer = useRef<number | null>(null);
  wallpaperRef.current = wallpaper;
  const [searchOpen, setSearchOpen] = useState(false);
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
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
  const textDeltaBatchesRef = useRef(new Map<string, StreamDeltaBatch<AgentEvent>>());
  const [maximized, setMaximized] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitDiff, setGitDiff] = useState("");
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitFile, setGitFile] = useState("");
  const [gitFileStaged, setGitFileStaged] = useState(false);
  const gitDiffRequest = useRef(0);
  const gitSelection = useRef({ path: "", staged: false });
  const gitRefreshRequest = useRef(0);
  const [gitError, setGitError] = useState("");
  const [gitLoading, setGitLoading] = useState(false);
  const [gitCommits, setGitCommits] = useState<GitCommit[]>([]);
  const [gitCommitDetail, setGitCommitDetail] = useState<{ commit: GitCommit; body: string; patch: string } | null>(null);
  const [gitCommitHash, setGitCommitHash] = useState("");
  const gitCommitRequest = useRef(0);
  const [gitBranches, setGitBranches] = useState<GitBranch[]>([]);
  const [branchDialogOpen, setBranchDialogOpen] = useState(false);
  const [gitTab, setGitTab] = useState<"changes" | "history">(() => initialUiState.gitTab);
  useEffect(() => {
    writeUiViewState({
      view: view as PersistedAppView,
      contentTab,
      gitTab,
      openInspectorTabs,
      inspectorTab,
      pluginCategory,
      settingsSection,
    });
  }, [view, contentTab, gitTab, openInspectorTabs, inspectorTab, pluginCategory, settingsSection]);
  const [commitMessage, setCommitMessage] = useState("");
  const [commitMessageGenerating, setCommitMessageGenerating] = useState(false);
  const [gitConfirmation, setGitConfirmation] = useState<GitConfirmation | null>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const panelResizeRef = useRef<{
    side: PanelResizeSide;
    pointerId: number;
    startX: number;
    startWidth: number;
    latestWidth: number;
  } | null>(null);
  const [listWidth, setListWidth] = useState(() => storedPanelWidth("vibeharness.listWidth", 300, 220, 900));
  const [inspectorWidth, setInspectorWidth] = useState(() => storedPanelWidth("vibeharness.inspectorWidth", 360, 260, 900));
  const listWidthRef = useRef(listWidth);
  const inspectorWidthRef = useRef(inspectorWidth);
  listWidthRef.current = listWidth;
  inspectorWidthRef.current = inspectorWidth;
  useLayoutEffect(() => {
    const columns = columnsRef.current;
    if (!columns || typeof ResizeObserver === "undefined") return;
    const fitPanels = () => {
      const total = columns.clientWidth;
      if (total < 1) return;
      const showInspector = inspector && view === "chat" && contentTab === "chat" && window.innerWidth > 1120;
      const preferredList = storedPanelWidth("vibeharness.listWidth", 300, 220, 900);
      const preferredInspector = storedPanelWidth("vibeharness.inspectorWidth", 360, 260, 900);
      const maxList = Math.max(220, total - (showInspector ? preferredInspector : 0) - 368);
      const fittedList = clampPanelWidth(preferredList, 220, maxList);
      const maxInspector = Math.max(260, total - fittedList - 368);
      const fittedInspector = clampPanelWidth(preferredInspector, 260, maxInspector);
      setListWidth((current) => current === fittedList ? current : fittedList);
      setInspectorWidth((current) => current === fittedInspector ? current : fittedInspector);
    };
    const observer = new ResizeObserver(fitPanels);
    observer.observe(columns);
    fitPanels();
    return () => observer.disconnect();
  }, [contentTab, inspector, view]);
  const stickToBottomRef = useRef(true);
  const scrolledSessionIdRef = useRef<string | null>(session?.id ?? null);
  const sessionModelRef = useRef<string | null>(null);
  const approvalEventsRevisionRef = useRef(new Map<string, number>());
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  const completionNotifiedRef = useRef(new Set<string>());
  const autoOpenedApprovalRef = useRef(new Set<string>());
  const notificationSessionHandlerRef = useRef((target: { sessionId: string; workspacePath: string }) => {});
  const sessionSelectionSequenceRef = useRef(0);
  const workspaceRef = useRef(workspace);
  const sessionWorkspaceRef = useRef(new Map<string, string>());
  const pendingSessionCreationRef = useRef<{
    readonly workspacePath: string;
    readonly promise: Promise<Session | undefined>;
  } | null>(null);
  const refreshSessionsRef = useRef<(selectId?: string, workspacePath?: string) => Promise<void>>(refreshSessions);
  sessionIdRef.current = session?.id ?? null;
  workspaceRef.current = workspace;
  refreshSessionsRef.current = refreshSessions;

  function updateSessionRun(sessionId: string, update: (current: SessionRunView) => SessionRunView) {
    setSessionRuns((current) => updateSessionRunState(
      current,
      sessionId,
      EMPTY_SESSION_RUN,
      update,
    ));
  }

  function setSessionRunStatus(sessionId: string, nextStatus: string) {
    updateSessionRun(sessionId, (current) => ({ ...current, status: nextStatus }));
    if (sessionIdRef.current === sessionId) setStatus(nextStatus);
  }

  function notifyAgentRunEnded(
    sessionId: string,
    workspacePath: string,
    status: RunCompletionStatus,
    dedupeKey: string,
  ) {
    if (completionNotifiedRef.current.has(dedupeKey)) return;
    completionNotifiedRef.current.add(dedupeKey);
    if (completionNotifiedRef.current.size > 200) {
      const oldest = completionNotifiedRef.current.values().next().value;
      if (oldest) completionNotifiedRef.current.delete(oldest);
    }
    void window.vibeHarness?.notifyAgentRunEnded({ sessionId, workspacePath, status })
      .catch(() => undefined);
  }

  function approvalRevision(workspacePath: string) {
    const entry = [...approvalEventsRevisionRef.current]
      .find(([path]) => sameWorkspacePath(path, workspacePath));
    return entry?.[1] ?? 0;
  }

  function bumpApprovalRevision(workspacePath: string) {
    approvalEventsRevisionRef.current.set(workspacePath, approvalRevision(workspacePath) + 1);
  }

  function textDeltaBatch(sessionId: string) {
    let batch = textDeltaBatchesRef.current.get(sessionId);
    if (!batch) {
      batch = createStreamDeltaBatch((pending) => {
        updateSessionRun(sessionId, (current) => ({
          ...current,
          events: appendCoalescedStreamEvents(current.events, pending),
        }));
      });
      textDeltaBatchesRef.current.set(sessionId, batch);
    }
    return batch;
  }
  const pendingWorkspaceChatRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const reasoningSaveTimerRef = useRef<number | null>(null);
  const slashMatch = findSlashCommandMatch(draft, draftCaret ?? draft.length);
  const slashQuery = slashMatch?.query ?? null;
  const slashSuggestions = slashQuery === null
    ? []
    : filterSlashCommands([...MODE_SLASH_COMMANDS, ...slashCommands], slashQuery);
  const slashSkillSuggestions = slashQuery === null
    ? []
    : filterSlashSkills(slashSkills, slashQuery);
  const slashChoiceCount = slashSuggestions.length + slashSkillSuggestions.length;
  const subagentSlashMatch = findSlashCommandMatch(
    subagentDraft,
    subagentDraftCaret ?? subagentDraft.length,
  );
  const subagentSlashQuery = subagentSlashMatch?.query ?? null;
  const subagentSlashSuggestions = subagentSlashQuery === null
    ? []
    : filterSlashCommands([...MODE_SLASH_COMMANDS, ...slashCommands], subagentSlashQuery);
  const subagentSlashSkillSuggestions = subagentSlashQuery === null
    ? []
    : filterSlashSkills(slashSkills, subagentSlashQuery);
  const subagentSlashChoiceCount = subagentSlashSuggestions.length + subagentSlashSkillSuggestions.length;
  const inputHistory = collectUserInputHistory(session?.messages ?? [], sentInputHistory);
  const subagentInputHistory = collectUserInputHistory(
    openedSubagentSession?.messages ?? [],
    subagentSentHistory,
  );
  const eventWorkspaceKey = [...new Set([
    workspace,
    ...Object.entries(sessionRuns)
      .filter(([, run]) => run.busy)
      .map(([id]) => sessionWorkspaceRef.current.get(id) ?? ""),
  ].filter(Boolean))].join("\n");
  notificationSessionHandlerRef.current = (target) => {
    void openWorkspaceSession(target.workspacePath, target.sessionId);
  };

  useEffect(() => setSlashCommandActiveIndex(0), [slashQuery]);
  useEffect(() => setOpenedSubagentSession(null), [session?.id]);
  useEffect(() => setSubagentComposerMode(openedSubagentSession?.mode ?? "default"), [openedSubagentSession?.id]);
  useEffect(() => {
    if (!session?.id || openedSubagentLoading) return;
    const childSessionId = pendingChildApprovalSessionId(approvals, session.id, autoOpenedApprovalRef.current);
    if (!childSessionId || openedSubagentSession?.id === childSessionId) return;
    const pendingChild = approvals.find((approval) => approval.sourceSessionId === childSessionId
      && approval.sessionId === session.id);
    if (!pendingChild) return;
    autoOpenedApprovalRef.current.add(pendingChild.approvalId);
    setInspectorTab("subagents");
    setInspector(true);
    void openSubagentSession(childSessionId);
  }, [approvals, openedSubagentLoading, openedSubagentSession?.id, session?.id]);
  const openedSubagentRunning = Boolean(openedSubagentSession
    && subagentRuns.some((run) => run.childSessionId === openedSubagentSession.id && run.status === "running"));
  useEffect(() => {
    if (!openedSubagentSession || !openedSubagentRunning) return;
    const childSessionId = openedSubagentSession.id;
    let active = true;
    const refreshChildSession = async () => {
      try {
        const result = await api<{ session: Session }>(
          `/api/sessions/${encodeURIComponent(childSessionId)}`,
          {},
          workspace,
        );
        if (active) setOpenedSubagentSession((current) =>
          current?.id === childSessionId ? result.session : current);
      } catch {
        // Keep the last readable transcript if a background refresh fails.
      }
    };
    const timer = window.setInterval(() => void refreshChildSession(), 1_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [openedSubagentSession?.id, openedSubagentRunning, workspace]);
  useEffect(() => window.vibeHarness?.onNotificationSession((target) =>
    notificationSessionHandlerRef.current(target)), []);
  useEffect(() => {
    setSelectedSlashCommand(null);
    setSelectedSlashSkills([]);
    setInputHistoryState(INITIAL_INPUT_HISTORY_STATE);
  }, [session?.id]);

  useEffect(() => {
    const requestedSession = new URL(window.location.href).searchParams.get("vibeharnessSession");
    if (requestedSession) {
      const url = new URL(window.location.href);
      url.searchParams.delete("vibeharnessSession");
      window.history.replaceState(null, "", url);
    }
    void refreshSessions(requestedSession ?? undefined);
    const refreshSlashCommands = () => {
      void api<{ commands: SlashCommandSuggestion[] }>("/api/commands")
        .then(({ commands }) => setSlashCommands(commands))
        .catch(() => undefined);
    };
    refreshSlashCommands();
    void api<{ profiles: WorkflowOption[] }>("/api/workflow/profiles")
      .then(({ profiles }) => setWorkflowOptions(profiles))
      .catch(() => undefined);
    window.addEventListener("vibe-harness:extensions-changed", refreshSlashCommands);
    void loadModels();
    void loadProviders();
    void window.vibeHarness?.listWorkspaces().then(setWorkspaces).catch(() => undefined);
    void window.vibeHarness?.getWorkspaceNames()
      .then(setWorkspaceNames)
      .catch(() => undefined);
    void api<{ path: string }>("/api/workspace")
      .then(({ path }) => {
        setWorkspace(path);
        if (!window.vibeHarness) setWorkspaces([path]);
      })
      .catch(() => undefined);
    void api<{ profile: (BuiltInAccountProfile & {
      reasoningEffort?: string;
      reasoningSummary?: "none" | "auto" | "concise" | "detailed";
    }) | null }>("/api/openai/profile")
      .then(({ profile }) => {
        const connected = Boolean(profile);
        setOpenAI(connected);
        if (profile) {
          setOpenAIProfile({
            connected: true,
            authMode: profile.authMode ?? "oauth",
            hasApiKey: Boolean(profile.hasApiKey),
            supportsOAuth: true,
            ...(profile.email === undefined ? {} : { email: profile.email }),
            ...(profile.reasoningEffort === undefined ? {} : { reasoningEffort: profile.reasoningEffort }),
            ...(profile.reasoningSummary === undefined ? {} : { reasoningSummary: profile.reasoningSummary }),
          });
          setOpenAIReasoningEffort(profile.reasoningEffort ?? "");
          setOpenAIReasoningSummary(profile.reasoningSummary ?? "none");
          void loadModels(true);
        }
      })
      .catch(() => {});
    void api<{ profile: BuiltInAccountProfile }>("/api/google/profile")
      .then(({ profile }) => {
        setGoogleProfile(profile);
        if (profile.connected) void loadModels(true);
      })
      .catch(() => {});
    void api<{ profile: BuiltInAccountProfile }>("/api/anthropic/profile")
      .then(({ profile }) => {
        setAnthropicProfile(profile);
        if (profile.connected) void loadModels(true);
      })
      .catch(() => {});
    void api<{ profile: BuiltInAccountProfile }>("/api/deepseek/profile")
      .then(({ profile }) => {
        setDeepSeekProfile(profile);
        if (profile.connected) void loadModels(true);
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
    localStorage.setItem("vibeharness.permissionMode", permissionMode);
  }, [permissionMode]);

  useEffect(() => {
    localStorage.setItem("vibeharness.subagentSettings", JSON.stringify(subagentSettings));
  }, [subagentSettings]);

  useEffect(() => {
    const id = openedSubagentSession?.id;
    if (!id) return;
    let cancelled = false;
    void api<{ inheritedPermissionMode: PermissionMode }>(
      `/api/sessions/${encodeURIComponent(id)}/child-permission`,
      {},
      sessionWorkspaceRef.current.get(id) ?? workspace,
    ).then((result) => {
      if (!cancelled) setSubagentInheritedPermission({ sessionId: id, mode: result.inheritedPermissionMode });
    }).catch(() => {
      if (!cancelled) setSubagentInheritedPermission(null);
    });
    return () => { cancelled = true; };
  }, [openedSubagentSession?.id, permissionMode, workspace]);

  useLayoutEffect(() => {
    if (!subagentPermissionMenuOpen) return;
    const position = () => {
      const rect = subagentPermissionMenuRef.current?.getBoundingClientRect();
      if (!rect) return;
      setSubagentPermissionPopupPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 296)),
        bottom: Math.max(8, window.innerHeight - rect.top + 8),
      });
    };
    position();
    const closeOutside = (event: PointerEvent) => {
      if (!subagentPermissionMenuRef.current?.contains(event.target as Node)
        && !subagentPermissionPopupRef.current?.contains(event.target as Node)) {
        setSubagentPermissionMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSubagentPermissionMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [subagentPermissionMenuOpen]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".mc-pluswrap")) {
        setPlusMenuOpen(false);
        setPlusFlyout(null);
      }
      if (!target.closest(".mc-composer__accesswrap")) setPermissionMenuOpen(false);
      if (!target.closest(".mc-composer__agentwrap")) setWorkflowMenuOpen(false);
      if (!target.closest(".mc-composer__ctxwrap")) setContextMenuOpen(false);
      if (!target.closest(".mc-composer__context")) {
        setProjectOpen(false);
        setBranchOpen(false);
      }
      if (!target.closest(".mc-convpanel__group")) setWorkspaceMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  useEffect(() => {
    if (!workspace || pendingWorkspaceChatRef.current) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("vibeharnessNewChat") !== "1") return;
    pendingWorkspaceChatRef.current = true;
    url.searchParams.delete("vibeharnessNewChat");
    window.history.replaceState(null, "", url);
    void createSession();
  }, [workspace]);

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
      }>; icons?: Record<string, string> }>("/api/marketplace"),
      api<{ entries: Array<{
        id: string;
        type: string;
        name: string;
        description: string;
        source: string;
        installed: boolean;
        installable: boolean;
      }>; icons?: Record<string, string> }>("/api/marketplace?channel=community"),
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
      setSlashIcons({
        ...(officialResult.status === "fulfilled" ? officialResult.value.icons : {}),
        ...(communityResult.status === "fulfilled" ? communityResult.value.icons : {}),
      });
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
  }, [workspace]);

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
    let current = true;
    const sources = eventWorkspaceKey.split("\n").filter(Boolean).map((path) => ({
      path,
      source: new EventSource(`/api/events?workspace=${encodeURIComponent(path)}`),
    }));
    for (const { path, source } of sources) {
    source.onopen = () => {
      // SSE can reconnect after the approval event was emitted. Reconcile from
      // the broker each time so the request stays actionable in the renderer.
      const revisionAtRequest = approvalRevision(path);
      void api<{ approvals: Approval[] }>("/api/approvals/pending", {}, path)
        .then(({ approvals: pending }) => {
          // An event received while the snapshot request was in flight is newer
          // than that snapshot (which could otherwise resurrect a resolved card).
          if (!current || approvalRevision(path) !== revisionAtRequest) return;
          const scopedPending = pending.map((item) => ({ ...item, workspacePath: path }));
          setApprovals((items) => [
            ...items.filter((item) => !sameWorkspacePath(item.workspacePath ?? path, path)),
            ...scopedPending,
          ]);
          if (pending.length > 0 && sameWorkspacePath(path, workspaceRef.current)) {
            setView("chat");
            setStatus("已恢复等待批准的工具请求");
          }
        })
        .catch(() => {});
    };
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
      const approval = {
        ...JSON.parse((event as MessageEvent<string>).data) as Approval,
        workspacePath: path,
      };
      bumpApprovalRevision(path);
      setApprovals((items) => items.some((item) => item.approvalId === approval.approvalId)
        ? items
        : [...items, approval]);
      if (sameWorkspacePath(path, workspaceRef.current)) {
        setView("chat");
        setStatus(`等待批准：${approval.tool}`);
      }
    });
    source.addEventListener("permission_blocked", (event) => {
      const blocked = JSON.parse((event as MessageEvent<string>).data) as {
        sessionId: string;
        runId: string;
        toolCallId?: string;
        tool: string;
        mode: string;
      };
      const message = `只读策略没有自动执行 ${blocked.tool}；如需继续，请切换到“每次询问”后重试。`;
      updateSessionRun(blocked.sessionId, (run) => {
        if (blocked.toolCallId && run.events.some((item) => item.type === "permission_blocked"
          && item.toolCallId === blocked.toolCallId)) return run;
        return {
          ...run,
          events: [...run.events, {
            type: "permission_blocked",
            runId: blocked.runId,
            ...(blocked.toolCallId === undefined ? {} : { toolCallId: blocked.toolCallId }),
            tool: blocked.tool,
            mode: blocked.mode,
            receivedAt: Date.now(),
          }],
        };
      });
      setSessionRunStatus(blocked.sessionId, message);
    });
    source.addEventListener("approval_resolved", (event) => {
      const resolved = JSON.parse((event as MessageEvent<string>).data) as { approvalId: string };
      bumpApprovalRevision(path);
      setApprovals((items) => items.filter((item) => item.approvalId !== resolved.approvalId));
      setApprovalErrors((items) => {
        const next = { ...items };
        delete next[resolved.approvalId];
        return next;
      });
      setApprovalActions((items) => {
        const next = new Set(items);
        next.delete(resolved.approvalId);
        return next;
      });
    });
    source.addEventListener("ask_user", (event) => {
      const ask = {
        ...JSON.parse((event as MessageEvent<string>).data) as AskUserRequest,
        workspacePath: path,
      };
      setAskRequests((items) => [
        ...items.filter((item) => item.callId !== ask.callId),
        ask,
      ]);
      if (sameWorkspacePath(path, workspaceRef.current)) {
        setView("chat");
        setStatus("Agent 正在等待你的回答");
      }
    });
    source.addEventListener("ask_user_resolved", (event) => {
      const resolved = JSON.parse((event as MessageEvent<string>).data) as { callId: string };
      setAskRequests((items) => items.filter((item) => item.callId !== resolved.callId));
    });
    source.addEventListener("subagent", (event) => {
      const progress = JSON.parse((event as MessageEvent<string>).data) as SubagentProgressEvent;
      if (progress.phase === "started") {
        updateSessionRun(progress.childSessionId, () => ({
          ...EMPTY_SESSION_RUN,
          busy: true,
          status: "子 Agent 正在处理…",
        }));
      } else if (progress.phase === "event") {
        const childEvent = { ...progress.event, receivedAt: Date.now() } as AgentEvent;
        const childProgress: ToolProgressSummary = {
          count: typeof childEvent.count === "number" ? childEvent.count : 0,
          ...(Array.isArray(childEvent.names)
            ? { names: childEvent.names.filter((name): name is string => typeof name === "string") }
            : {}),
          ...(typeof childEvent.path === "string" ? { path: childEvent.path } : {}),
        };
        updateSessionRun(progress.childSessionId, (current) => ({
          ...current,
          busy: true,
          events: [...current.events, childEvent].slice(-5_000),
          ...(childEvent.type === "tool_call_progress" ? {
            toolProgress: childProgress,
            status: toolProgressTarget(childProgress) ?? toolPreparingLabel(childProgress) ?? "正在准备工具调用…",
          } : {}),
        }));
      } else {
        setStoppingSessionIds((current) => {
          if (!current.has(progress.childSessionId)) return current;
          const next = new Set(current);
          next.delete(progress.childSessionId);
          return next;
        });
        updateSessionRun(progress.childSessionId, (current) => ({
          ...current,
          busy: false,
          toolProgress: null,
          status: progress.phase === "completed" ? "就绪" : progress.error.message,
        }));
      }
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
      if (sameWorkspacePath(path, workspaceRef.current)) {
        void refreshSessionsRef.current(undefined, path);
      } else if (window.vibeHarness) {
        const desktop = window.vibeHarness;
        const revision = workspaceSessionSnapshotGateRef.current.begin(path);
        void listWorkspaceSessionsForPath(path, (workspacePath) =>
          desktop.listWorkspaceSessions(workspacePath)).then((items) => {
          if (workspaceSessionSnapshotGateRef.current.isCurrent(path, revision)) {
            setWorkspaceSessions((current) => ({ ...current, [path]: items }));
          }
        }).catch(() => undefined);
      }
    });
    source.addEventListener("workspace-changed", (event) => {
      const change = JSON.parse((event as MessageEvent<string>).data) as {
        root: string;
        paths: string[];
        git: boolean;
        degraded: boolean;
      };
      if (sameWorkspacePath(path, workspaceRef.current)) {
        window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: change }));
      }
    });
    }
    return () => {
      current = false;
      for (const { source } of sources) source.close();
    };
  }, [eventWorkspaceKey]);

  useEffect(() => {
    if (!session?.id) return;
    let current = true;
    void api<{ asks: AskUserRequest[] }>(
      `/api/ask-user/pending?sessionId=${encodeURIComponent(session.id)}`,
      {},
      sessionWorkspaceRef.current.get(session.id) ?? workspace,
    ).then(({ asks }) => {
      if (!current) return;
      setAskRequests((items) => [
        ...items.filter((item) => item.sessionId !== session.id),
        ...asks.map((ask) => ({
          ...ask,
          workspacePath: sessionWorkspaceRef.current.get(session.id) ?? workspace,
        })),
      ]);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [session?.id, workspace]);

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
    localStorage.setItem("vibeharness.inspector", String(inspector));
  }, [inspector]);

  useLayoutEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    if (scrolledSessionIdRef.current !== (session?.id ?? null)) {
      scrolledSessionIdRef.current = session?.id ?? null;
      stickToBottomRef.current = true;
    }
    if (!stickToBottomRef.current) return;
    stream.scrollTop = stream.scrollHeight;
  }, [session?.id, session?.messages?.length, events, busy, toolProgress]);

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
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setQuickOpenOpen(true);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchQuery("");
        setSearchOpen(true);
      }
      if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        setInspector(true);
        setInspectorTab("sidechat");
      }
      if ((event.ctrlKey || event.metaKey) && (event.code === "Backquote" || event.key === "`")) {
        event.preventDefault();
        setInspector(true);
        setInspectorTab("terminal");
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

  async function refreshSessions(selectId?: string, workspacePath = workspace) {
    const modeRevisionAtLoadStart = composerModeRevisionRef.current;
    const requestedWorkspace = workspacePath || workspaceRef.current;
    const revision = workspaceSessionSnapshotGateRef.current.begin(requestedWorkspace);
    if (requestedWorkspace) {
      setLoadingWorkspaceSessions((current) => new Set(current).add(requestedWorkspace));
    }
    try {
      const result = await api<{ sessions: Session[] }>("/api/sessions?limit=200", {}, requestedWorkspace);
      const effectiveWorkspace = requestedWorkspace || workspaceRef.current;
      if (!workspaceSessionSnapshotGateRef.current.isCurrent(requestedWorkspace, revision)) return;
      for (const item of result.sessions) {
        if (effectiveWorkspace) sessionWorkspaceRef.current.set(item.id, effectiveWorkspace);
      }
      if (effectiveWorkspace) {
        setWorkspaceSessions((current) => ({ ...current, [effectiveWorkspace]: result.sessions }));
      }
      const isCurrentWorkspace = !requestedWorkspace || sameWorkspacePath(requestedWorkspace, workspaceRef.current);
      if (!isCurrentWorkspace) {
        if (window.vibeHarness) {
          const desktop = window.vibeHarness;
          void listWorkspaceSessionsForPath(requestedWorkspace, (validPath) =>
            desktop.listWorkspaceSessions(validPath)).then((items) => {
            if (workspaceSessionSnapshotGateRef.current.isCurrent(requestedWorkspace, revision)) {
              setWorkspaceSessions((current) => ({ ...current, [requestedWorkspace]: items }));
            }
          }).catch(() => undefined);
        }
        return;
      }
      setSessions(result.sessions);
      const currentId = sessionIdRef.current;
      const currentBelongsHere = currentId
        && sameWorkspacePath(sessionWorkspaceRef.current.get(currentId) ?? effectiveWorkspace, effectiveWorkspace);
      const wanted = selectId ?? (currentBelongsHere ? currentId : undefined)
        ?? (effectiveWorkspace ? readWorkspaceSessionId(effectiveWorkspace) : null)
        ?? localStorage.getItem("vibeharness.session");
      const selected = result.sessions.find((item) => item.id === wanted) ?? result.sessions[0];
      if (selected) await selectSession(
        selected.id,
        effectiveWorkspace,
        modeRevisionAtLoadStart,
        !currentBelongsHere && pendingComposerModeRef.current,
      );
      else {
        // Loading or switching to an empty workspace must not manufacture a
        // chat session. Session creation belongs to the explicit New Chat action.
        ++sessionSelectionSequenceRef.current;
        sessionIdRef.current = null;
        setSession(null);
        if (!pendingComposerModeRef.current
          && composerModeRevisionRef.current === modeRevisionAtLoadStart) {
          composerModeRef.current = "default";
          setComposerMode("default");
        }
        setDraftQueueId(null);
        sessionModelRef.current = null;
        localStorage.removeItem("vibeharness.session");
        if (effectiveWorkspace) writeWorkspaceSessionId(effectiveWorkspace, null);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      if (requestedWorkspace) {
        setLoadingWorkspaceSessions((current) => {
          if (!current.has(requestedWorkspace)) return current;
          const next = new Set(current);
          next.delete(requestedWorkspace);
          return next;
        });
      }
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

  function applyLoadedSession(
    loadedSession: Session,
    workspacePath: string,
    modeRevisionAtLoadStart: number,
    preservePendingComposerMode: boolean,
  ) {
    sessionWorkspaceRef.current.set(loadedSession.id, workspacePath);
    sessionIdRef.current = loadedSession.id;
    setSession(loadedSession);
    // A selected cross-workspace or newly branched session can be missing
    // from the sidebar snapshot while that workspace index catches up. Keep
    // the successfully loaded session visible in the active list.
    setSessions((items) => mergeWorkspaceSessionSnapshot(items, loadedSession));
    const modeResolution = preservePendingComposerMode
      ? { mode: composerModeRef.current, persistToLoadedSession: true }
      : resolveComposerModeAfterSessionLoad({
      loadedMode: loadedSession.mode ?? "default",
      currentMode: composerModeRef.current,
      modeRevisionAtLoadStart,
      currentModeRevision: composerModeRevisionRef.current,
    });
    if (!preservePendingComposerMode) pendingComposerModeRef.current = false;
    composerModeRef.current = modeResolution.mode;
    setComposerMode(modeResolution.mode);
    if (modeResolution.persistToLoadedSession) {
      void persistComposerMode(modeResolution.mode, loadedSession, true);
    } else {
      localStorage.removeItem("vibeharness.pendingComposerMode");
    }
    setDraftQueueId(null);
    sessionModelRef.current = loadedSession.model ?? null;
    setModel(loadedSession.model ?? localStorage.getItem("vibeharness.model") ?? "");
    setCheckpointRestoreId(null);
    localStorage.setItem("vibeharness.session", loadedSession.id);
    const persistedWorkspace = workspacePath || sessionWorkspaceRef.current.get(loadedSession.id) || workspaceRef.current;
    if (persistedWorkspace) writeWorkspaceSessionId(persistedWorkspace, loadedSession.id);
    const run = sessionRuns[loadedSession.id] ?? EMPTY_SESSION_RUN;
    setStatus(run.status);
  }

  async function fetchSessionDetail(
    id: string,
    workspacePath: string,
    tail: number,
  ): Promise<Session> {
    const requestKey = `${sessionCacheKey(workspacePath, id)}::tail=${tail}`;
    const result = await sessionCacheRef.current.getOrStartFetch(requestKey, async () => {
      const query = tail > 0 ? `?tail=${tail}` : "";
      const response = await api<{ session: Session }>(
        `/api/sessions/${encodeURIComponent(id)}${query}`,
        {},
        workspacePath,
      );
      return response.session;
    });
    sessionCacheRef.current.set(workspacePath, id, result, tail);
    return result;
  }

  function prefetchSession(workspacePath: string, sessionId: string) {
    if (!workspacePath || !sessionId || sessionId === sessionIdRef.current) return;
    if (sessionCacheRef.current.get(workspacePath, sessionId)) return;
    void fetchSessionDetail(sessionId, workspacePath, DEFAULT_SESSION_MESSAGE_TAIL).catch(() => undefined);
  }

  async function selectSession(
    id: string,
    workspacePath = workspace,
    modeRevisionAtLoadStart = composerModeRevisionRef.current,
    preservePendingComposerMode = false,
    options?: { readonly tail?: number; readonly summary?: Session; readonly forceRefresh?: boolean },
  ) {
    const selectionSequence = ++sessionSelectionSequenceRef.current;
    sessionIdRef.current = id;
    sessionWorkspaceRef.current.set(id, workspacePath);

    const cached = options?.forceRefresh ? undefined : sessionCacheRef.current.get(workspacePath, id);
    const requestedTail = options?.tail ?? (cached && cached.tailApplied === 0 ? 0 : DEFAULT_SESSION_MESSAGE_TAIL);
    const canUseCachedImmediately = Boolean(cached)
      && (requestedTail > 0 || cached!.tailApplied === 0);

    if (canUseCachedImmediately) {
      setLoadingSessionId(null);
      applyLoadedSession(
        cached!.session,
        workspacePath,
        modeRevisionAtLoadStart,
        preservePendingComposerMode,
      );
      if (Date.now() - cached!.cachedAt < 400 && !options?.forceRefresh) {
        return;
      }
      void fetchSessionDetail(id, workspacePath, requestedTail)
        .then((fresh) => {
          if (selectionSequence !== sessionSelectionSequenceRef.current
            || !sameWorkspacePath(workspacePath, workspaceRef.current)) return;
          if (sessionDetailChanged(cached!.session, fresh)) {
            applyLoadedSession(fresh, workspacePath, composerModeRevisionRef.current, false);
          }
        })
        .catch(() => undefined);
      return;
    }

    if (requestedTail > 0 || sessionIdRef.current !== id) {
      const summary = options?.summary
        ?? sessions.find((item) => item.id === id)
        ?? workspaceSessions[workspacePath]?.find((item) => item.id === id);
      const placeholder = buildOptimisticSessionPlaceholder<Session>(id, summary);
      setLoadingSessionId(id);
      setSession(placeholder);
      setDraftQueueId(null);
      sessionModelRef.current = placeholder.model ?? null;
      if (placeholder.model) setModel(placeholder.model);
      setCheckpointRestoreId(null);
      localStorage.setItem("vibeharness.session", id);
      if (workspacePath) writeWorkspaceSessionId(workspacePath, id);
      setStatus((sessionRuns[id] ?? EMPTY_SESSION_RUN).status);
    }

    let loadedSession: Session;
    try {
      loadedSession = await fetchSessionDetail(id, workspacePath, requestedTail);
    } catch (error) {
      if (selectionSequence === sessionSelectionSequenceRef.current) {
        setLoadingSessionId(null);
        sessionIdRef.current = session?.id ?? null;
        setStatus(`无法打开对话：${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    // A slower response from an earlier click must never replace the session
    // the user selected most recently.
    if (selectionSequence !== sessionSelectionSequenceRef.current
      || !sameWorkspacePath(workspacePath, workspaceRef.current)) return;
    setLoadingSessionId(null);
    applyLoadedSession(
      loadedSession,
      workspacePath,
      modeRevisionAtLoadStart,
      preservePendingComposerMode,
    );
  }

  async function loadFullSessionHistory() {
    const active = session;
    if (!active || loadingFullHistory || !active.hasMoreBefore) return;
    const targetWorkspace = sessionWorkspaceRef.current.get(active.id) ?? workspaceRef.current;
    setLoadingFullHistory(true);
    try {
      await selectSession(
        active.id,
        targetWorkspace,
        composerModeRevisionRef.current,
        false,
        { tail: 0, forceRefresh: true },
      );
    } finally {
      setLoadingFullHistory(false);
    }
  }

  async function persistComposerMode(
    next: ComposerMode,
    targetSession?: Session | null,
    preserveOnFailure = false,
  ): Promise<boolean> {
    const target = targetSession === undefined ? session : targetSession;
    const intentRevision = ++composerModeRevisionRef.current;
    composerModeRef.current = next;
    setComposerMode(next);
    if (!target) {
      pendingComposerModeRef.current = next !== "default";
      if (next === "default") localStorage.removeItem("vibeharness.pendingComposerMode");
      else localStorage.setItem("vibeharness.pendingComposerMode", next);
      return true;
    }
    pendingComposerModeRef.current = false;
    localStorage.removeItem("vibeharness.pendingComposerMode");
    if ((target.mode ?? "default") === next) return true;
    try {
      await api<{ mode: ComposerMode }>(`/api/sessions/${encodeURIComponent(target.id)}/mode`, {
        method: "PUT",
        body: JSON.stringify({ mode: next }),
      }, sessionWorkspaceRef.current.get(target.id) ?? workspace);
      setSession((current) => current?.id === target.id
        ? { ...current, mode: next }
        : current);
      if (composerModeRevisionRef.current === intentRevision) setComposerMode(next);
      return true;
    } catch (error) {
      if (composerModeRevisionRef.current !== intentRevision) return false;
      setStatus(`无法切换会话模式：${error instanceof Error ? error.message : String(error)}`);
      if (!preserveOnFailure) {
        const previousMode = target.mode ?? "default";
        composerModeRef.current = previousMode;
        setComposerMode(previousMode);
        setSession((current) => current?.id === target.id
          ? { ...current, mode: previousMode }
          : current);
      }
      return false;
    }
  }

  function toggleSessionComposerMode(requested: "plan" | "goal") {
    // The plus-menu is a toggle; keep its visible chip even if the session
    // metadata write is temporarily unavailable. The next send carries this
    // structured mode and retries persistence against its session.
    void persistComposerMode(toggleComposerMode(composerModeRef.current, requested), undefined, true);
  }

  function openGoalPanel() {
    setInspector(true);
    setInspectorTab("goal");
  }

  async function changeGoal(
    action: GoalAction,
    objective?: string,
    target: Session | undefined = session ?? undefined,
  ): Promise<Session | undefined> {
    const targetSession = target ?? await createSession(workspace);
    if (!targetSession) return undefined;
    try {
      const result = await api<{ goal?: SessionGoal }>(
        `/api/sessions/${encodeURIComponent(targetSession.id)}/goal`,
        {
          method: "PUT",
          body: JSON.stringify({ action, ...(objective === undefined ? {} : { objective }) }),
        },
        sessionWorkspaceRef.current.get(targetSession.id) ?? workspace,
      );
      const next: Session = {
        ...targetSession,
        goal: result.goal,
        ...(action === "set" || action === "edit" ? { mode: "goal" as const } : {}),
        ...(action === "clear" ? { mode: "default" as const } : {}),
      };
      setSession((current) => current?.id === targetSession.id ? { ...current, ...next } : current);
      setSessions((items) => items.map((item) => item.id === targetSession.id
        ? { ...item, ...(action === "set" || action === "edit" ? { mode: "goal" as const } : {}),
          ...(action === "clear" ? { mode: "default" as const } : {}) }
        : item));
      if (action === "set" || action === "edit") {
        composerModeRef.current = "goal";
        setComposerMode("goal");
        localStorage.removeItem("vibeharness.pendingComposerMode");
        openGoalPanel();
      } else if (action === "clear" && sessionIdRef.current === targetSession.id) {
        composerModeRevisionRef.current += 1;
        pendingComposerModeRef.current = false;
        composerModeRef.current = "default";
        setComposerMode("default");
        localStorage.removeItem("vibeharness.pendingComposerMode");
      }
      setStatus(action === "clear" ? "已清除会话目标。"
        : action === "pause" ? "目标已暂停。"
          : action === "resume" ? "目标已恢复。"
            : "目标已保存。");
      return next;
    } catch (error) {
      setStatus(`目标更新失败：${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  async function resumeGoal(target: Session | undefined = session ?? undefined) {
    if (!target?.goal) {
      setStatus("当前会话没有可恢复的目标。");
      return;
    }
    const updated = await changeGoal("resume", undefined, target);
    if (!updated?.goal) return;
    await send({
      content: "Resume the durable goal and continue working toward its original objective. Verify the remaining acceptance criteria and update the goal with concrete evidence.",
      mode: "goal",
      session: updated,
    });
  }

  async function implementLatestPlan(reviewedPlan?: string) {
    const messages = session?.messages ?? [];
    const planIndex = latestPlanReplyMessageIndex(messages, session?.turns ?? []);
    const sourcePlan = planIndex < 0 ? undefined : messages[planIndex]?.content.trim();
    const plan = reviewedPlan?.trim() || sourcePlan;
    if (!session || !plan) {
      setStatus("没有可交接的计划回复。");
      return;
    }
    const request = [...messages.slice(0, planIndex)].reverse()
      .find((message) => message.role === "user")?.content.trim();
    const executionSession = await createSession(sessionWorkspaceRef.current.get(session.id) ?? workspace);
    if (!executionSession) return;
    const content = buildPlanHandoffPrompt(request, plan);
    setStatus("已创建执行会话，正在交接完整计划…");
    await send({ content, mode: "default", session: executionSession });
  }

  async function compactSessionContext() {
    if (!session || contextCompacting) return;
    const sessionId = session.id;
    setContextCompacting(true);
    setContextActionMessage("正在压缩上下文…");
    setStatus("正在压缩上下文…");
    try {
      const compactRequest = (local = false) => api<{
        success: boolean;
        compactedMessages: number;
        durable?: boolean;
        usedLocalFallback?: boolean;
      }>(`/api/sessions/${encodeURIComponent(sessionId)}/compact${local ? "?local=1" : ""}`, {
        method: "POST",
        body: "{}",
      }, sessionWorkspaceRef.current.get(sessionId) ?? workspaceRef.current);
      const result = await requestManualCompaction(compactRequest, {
        // Prefer the configured provider summary. The server falls back to a
        // durable local extract if the provider resets its connection; if the
        // loopback gateway itself resets, retry the local-only endpoint.
        // Keep retries bounded but long enough for a workspace server restart.
        retries: 24,
        delay: async (milliseconds) => {
          setContextActionMessage("本地压缩连接中断，正在快速重试…");
          await new Promise((resolve) => window.setTimeout(resolve, Math.min(milliseconds, 1_000)));
        },
      });
      if (!result.success) throw new Error("服务端未确认上下文压缩结果。");
      const successMessage = result.usedLocalFallback
        ? `已使用本地摘录完成压缩（${result.compactedMessages} 条上下文消息）。`
        : result.durable === false
        ? `压缩已完成并应用于当前运行（${result.compactedMessages} 条上下文消息）；此 Provider 的状态不能写入可恢复快照。`
        : `压缩成功：已更新后续请求使用的上下文（${result.compactedMessages} 条消息）。`;
      setContextActionMessage(successMessage);
      setStatus("上下文已压缩");
      if (localStorage.getItem("vibeharness.session") === sessionId) {
        try {
          await selectSession(
            sessionId,
            sessionWorkspaceRef.current.get(sessionId) ?? workspaceRef.current,
            composerModeRevisionRef.current,
            false,
            { forceRefresh: true },
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setContextActionMessage(`压缩成功，但刷新会话信息失败：${message}`);
          setStatus(`上下文已压缩；会话刷新失败：${message}`);
        }
      }
    } catch (error) {
      const message = formatManualCompactionError(error);
      setContextActionMessage(`压缩失败：${message}`);
      setStatus(`上下文压缩失败：${message}`);
    } finally {
      setContextCompacting(false);
    }
  }

  async function openSubagentSession(id: string) {
    const parentWorkspace = workspaceRef.current;
    const parentSessionId = sessionIdRef.current;
    try {
      setOpenedSubagentLoading(true);
      const result = await api<{ session: Session }>(
        `/api/sessions/${encodeURIComponent(id)}`,
        {},
        parentWorkspace,
      );
      if (!sameWorkspacePath(parentWorkspace, workspaceRef.current)
        || sessionIdRef.current !== parentSessionId) return;
      setOpenedSubagentSession(result.session);
      setSubagentComposerMode(result.session.mode ?? "default");
      sessionWorkspaceRef.current.set(id, parentWorkspace);
      setSubagentDraft("");
      setSubagentSelectedCommand(null);
      setSubagentSelectedSkills([]);
      setSubagentSlashActiveIndex(0);
      setSubagentPermissionMenuOpen(false);
      setSubagentComposerError("");
      setInspectorTab("subagents");
      setInspector(true);
    } catch (error) {
      setStatus(`无法打开子 Agent 会话：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setOpenedSubagentLoading(false);
    }
  }

  function updateSubagentSettings(sessionId: string, patch: SubagentSettings) {
    setSubagentSettings((current) => ({
      ...current,
      [sessionId]: { ...current[sessionId], ...patch },
    }));
  }

  async function changeSubagentPermission(sessionId: string, mode: SubagentSettings["permissionMode"]) {
    setSubagentPermissionMenuOpen(false);
    if (subagentPermissionUpdatingRef.current) return;
    subagentPermissionUpdatingRef.current = true;
    try {
      await api(`/api/sessions/${encodeURIComponent(sessionId)}/child-permission`, {
        method: "PUT",
        body: JSON.stringify({ permissionMode: mode ?? "inherit" }),
      }, sessionWorkspaceRef.current.get(sessionId) ?? workspace);
      updateSubagentSettings(sessionId, { permissionMode: mode });
      setSubagentComposerError("");
    } catch (error) {
      setSubagentComposerError(`无法更新子 Agent 权限：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      subagentPermissionUpdatingRef.current = false;
    }
  }

  async function changeParentPermission(mode: PermissionMode) {
    setPermissionMenuOpen(false);
    const id = sessionIdRef.current;
    try {
      if (id) {
        await api(`/api/sessions/${encodeURIComponent(id)}/permission`, {
          method: "PUT", body: JSON.stringify({ permissionMode: mode }),
        }, sessionWorkspaceRef.current.get(id) ?? workspace);
      }
      setPermissionMode(mode);
    } catch (error) {
      setStatus(`无法更新父 Agent 权限：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function persistSubagentComposerMode(
    next: ComposerMode,
    targetSession = openedSubagentSession,
  ): Promise<boolean> {
    setSubagentComposerMode(next);
    if (!targetSession || (targetSession.mode ?? "default") === next) return true;
    const workspacePath = sessionWorkspaceRef.current.get(targetSession.id) ?? workspace;
    try {
      await api<{ mode: ComposerMode }>(`/api/sessions/${encodeURIComponent(targetSession.id)}/mode`, {
        method: "PUT",
        body: JSON.stringify({ mode: next }),
      }, workspacePath);
      setOpenedSubagentSession((current) => current?.id === targetSession.id
        ? { ...current, mode: next }
        : current);
      return true;
    } catch (error) {
      setSubagentComposerError(`无法切换子 Agent 模式：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  function selectSubagentSlashCommand(command: SlashCommandSuggestion) {
    const next = replaceSlashCommandMatch(
      subagentDraft,
      subagentSlashMatch,
      command.mode || isPluginCommand(command) ? "" : insertSlashCommand(command.name),
    );
    if (command.mode) {
      void persistSubagentComposerMode(
        toggleComposerMode(subagentComposerMode, command.mode),
      );
      setSubagentSelectedCommand(null);
      setSubagentSelectedSkills([]);
      setSubagentDraft(next.text);
      setSubagentDraftCaret(next.caret);
      requestAnimationFrame(() => {
        subagentTextareaRef.current?.focus();
        subagentTextareaRef.current?.setSelectionRange(next.caret, next.caret);
      });
      return;
    }
    if (isPluginCommand(command)) {
      setSubagentSelectedCommand(command);
      setSubagentSelectedSkills([]);
      setSubagentDraft(next.text);
      setSubagentDraftCaret(next.caret);
      requestAnimationFrame(() => {
        subagentTextareaRef.current?.focus();
        subagentTextareaRef.current?.setSelectionRange(next.caret, next.caret);
      });
      return;
    }
    setSubagentSelectedCommand(null);
    setSubagentSelectedSkills([]);
    setSubagentDraft(next.text);
    setSubagentDraftCaret(next.caret);
    requestAnimationFrame(() => {
      subagentTextareaRef.current?.focus();
      subagentTextareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function selectSubagentSlashSkill(skill: SlashSkillSuggestion) {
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
        setSubagentComposerError(`无法安装 Skill：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    const next = replaceSlashCommandMatch(subagentDraft, subagentSlashMatch, "");
    setSubagentSelectedSkills((items) => items.some((item) => item.id === skill.id)
      ? items
      : [...items, { ...skill, installed: true }]);
    setSubagentSelectedCommand(null);
    setSubagentDraft(next.text);
    setSubagentDraftCaret(next.caret);
    setSubagentComposerError("");
    requestAnimationFrame(() => {
      subagentTextareaRef.current?.focus();
      subagentTextareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function sendSubagentMessage() {
    const child = openedSubagentSession;
    const typedModeCommand = !subagentSelectedCommand && subagentSelectedSkills.length === 0
      ? parseModeSlashCommand(subagentDraft)
      : null;
    if (typedModeCommand && child) {
      const nextMode = typedModeCommand.task
        ? typedModeCommand.mode
        : toggleComposerMode(subagentComposerMode, typedModeCommand.mode);
      if (!typedModeCommand.task) {
        void persistSubagentComposerMode(nextMode, child);
        setSubagentDraft("");
        return;
      }
    }
    const modeForSend = typedModeCommand?.task ? typedModeCommand.mode : subagentComposerMode;
    const content = typedModeCommand?.task ?? subagentDraft.trim();
    const sentText = typedModeCommand?.task
      ? content
      : subagentSelectedCommand
      ? encodePluginCommandPrompt(subagentSelectedCommand, subagentDraft.trim())
      : subagentSelectedSkills.length > 0
        ? encodeSkillReferencePrompt(subagentSelectedSkills, subagentDraft.trim())
        : encodeTypedPluginCommand(subagentDraft.trim(), slashCommands);
    if (!child || !sentText || (subagentSelectedSkills.length > 0 && !subagentDraft.trim())) return;
    if (subagentDraft.trim()) {
      setSubagentSentHistory((current) => appendInputHistory(current, subagentDraft));
      setSubagentHistoryState(INITIAL_INPUT_HISTORY_STATE);
    }
    const childWorkspace = sessionWorkspaceRef.current.get(child.id) ?? workspace;
    const run = sessionRuns[child.id] ?? EMPTY_SESSION_RUN;
    const childAlreadyRunning = run.busy
      || subagentRuns.some((activity) => activity.childSessionId === child.id && activity.status === "running");
    if (childAlreadyRunning) {
      if (modeForSend === "plan") {
        setSubagentComposerError("子 Agent 正在运行，无法在本轮切换为只读计划模式。请停止本轮后再发送。");
        return;
      }
      if (modeChangesActiveRun(modeForSend, child.mode ?? "default")) {
        setSubagentComposerError("子 Agent 当前回合保持原有模式；这条消息没有发送。请等待本轮结束后再发送，或停止本轮以切换模式。");
        return;
      }
      try {
        await api(`/api/sessions/${encodeURIComponent(child.id)}/steer`, {
          method: "POST",
          body: JSON.stringify({ message: sentText }),
        }, childWorkspace);
        setSubagentDraft("");
        setSubagentSelectedCommand(null);
        setSubagentSelectedSkills([]);
        setSubagentComposerError("");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setSubagentComposerError(message);
      }
      return;
    }

    if (!await persistSubagentComposerMode(modeForSend, child)) return;

    setOpenedSubagentSession((current) => current?.id !== child.id ? current : {
      ...current,
      messages: [...(current.messages ?? []), {
        role: "user",
        content: sentText,
        createdAt: new Date().toISOString(),
      }],
    });
    setSubagentDraft("");
    setSubagentSelectedCommand(null);
    setSubagentSelectedSkills([]);
    setSubagentComposerError("");
    updateSessionRun(child.id, () => ({ ...EMPTY_SESSION_RUN, busy: true, status: "Agent 正在处理…" }));
    try {
      const result = await api<{ status?: string; summary?: string }>(`/api/sessions/${encodeURIComponent(child.id)}/subagent-continue`, {
        method: "POST",
        body: JSON.stringify({
          message: sentText,
          ...(subagentEffectiveModel ? { model: subagentEffectiveModel } : {}),
          ...(subagentEffectiveReasoning ? { reasoningEffort: subagentEffectiveReasoning } : {}),
          permissionMode: modeForSend === "plan" ? "read-only" : subagentSettings[child.id]?.permissionMode ?? "inherit",
          sessionMode: modeForSend,
        }),
      }, childWorkspace);
      if (result.status === "failed" || result.status === "aborted") {
        setSubagentComposerError(result.summary || (result.status === "aborted" ? "子 Agent 已停止" : "子 Agent 执行失败"));
      }
      await refreshSubagentSession(child.id, childWorkspace);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSubagentComposerError(message);
      setSessionRunStatus(child.id, message);
      await refreshSubagentSession(child.id, childWorkspace).catch(() => undefined);
    } finally {
      textDeltaBatch(child.id).flush();
      updateSessionRun(child.id, (current) => ({ ...current, busy: false, toolProgress: null }));
    }
  }
  async function refreshSubagentSession(id: string, workspacePath = workspace) {
    const result = await api<{ session: Session }>(
      `/api/sessions/${encodeURIComponent(id)}`,
      {},
      workspacePath,
    );
    setOpenedSubagentSession((current) => current?.id === id ? result.session : current);
  }

  function panelResizeBounds(side: PanelResizeSide) {
    const total = columnsRef.current?.clientWidth ?? window.innerWidth;
    const otherWidth = side === "list" ? inspectorWidthRef.current : listWidthRef.current;
    const minimum = side === "list" ? 220 : 260;
    const maximum = Math.max(minimum, total - otherWidth - 360 - 16);
    return { minimum, maximum };
  }

  function startPanelResize(side: PanelResizeSide, event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startWidth = side === "list" ? listWidthRef.current : inspectorWidthRef.current;
    panelResizeRef.current = {
      side,
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      latestWidth: startWidth,
    };
    event.currentTarget.dataset.dragging = "true";
  }

  function movePanelResize(event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.style.setProperty("--cursor-y", `${event.clientY - event.currentTarget.getBoundingClientRect().top}px`);
    const drag = panelResizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { minimum, maximum } = panelResizeBounds(drag.side);
    const width = resizedPanelWidth({
      side: drag.side,
      startWidth: drag.startWidth,
      deltaX: event.clientX - drag.startX,
      minimum,
      maximum,
    });
    drag.latestWidth = width;
    columnsRef.current?.style.setProperty(
      drag.side === "list" ? "--list-w" : "--inspector-w",
      `${width}px`,
    );
  }

  function endPanelResize(event: React.PointerEvent<HTMLDivElement>) {
    const drag = panelResizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    panelResizeRef.current = null;
    delete event.currentTarget.dataset.dragging;
    const key = drag.side === "list" ? "vibeharness.listWidth" : "vibeharness.inspectorWidth";
    localStorage.setItem(key, String(drag.latestWidth));
    if (drag.side === "list") setListWidth(drag.latestWidth);
    else setInspectorWidth(drag.latestWidth);
  }

  function nudgePanelResize(side: PanelResizeSide, direction: number) {
    const current = side === "list" ? listWidthRef.current : inspectorWidthRef.current;
    const { minimum, maximum } = panelResizeBounds(side);
    const width = clampPanelWidth(current + (side === "list" ? direction : -direction) * 24, minimum, maximum);
    columnsRef.current?.style.setProperty(side === "list" ? "--list-w" : "--inspector-w", `${width}px`);
    localStorage.setItem(side === "list" ? "vibeharness.listWidth" : "vibeharness.inspectorWidth", String(width));
    if (side === "list") setListWidth(width);
    else setInspectorWidth(width);
  }

  async function stopSubagent(id: string) {
    if (stoppingSessionIds.has(id)) return;
    setStoppingSessionIds((current) => new Set(current).add(id));
    try {
      const result = await api<{ aborted: boolean }>(
        `/api/sessions/${encodeURIComponent(id)}/abort`,
        { method: "POST", body: "{}" },
      );
      if (!result.aborted) {
        setStoppingSessionIds((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }
      setStatus(result.aborted ? "正在停止子 Agent" : "子 Agent 已结束");
    } catch (error) {
      setStoppingSessionIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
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
    const settings = subagentSettings[id] ?? {};
    const effectiveModel = settings.model ?? model;
    const effectiveReasoning = settings.reasoningEffort
      ?? (settings.model ? "" : selectedReasoningEffort);
    await api(`/api/sessions/${encodeURIComponent(id)}/subagent-continue`, {
      method: "POST",
      body: JSON.stringify({
        message,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(effectiveReasoning ? { reasoningEffort: effectiveReasoning } : {}),
        permissionMode: settings.permissionMode ?? "inherit",
      }),
    });
    setStatus("子 Agent 已继续运行");
  }

  async function createSession(workspacePath = workspace): Promise<Session | undefined> {
    const pending = pendingSessionCreationRef.current;
    if (pending && sameWorkspacePath(pending.workspacePath, workspacePath)) return pending.promise;

    const promise = (async () => {
      try {
        const result = await api<{ session: Session }>(
          "/api/sessions",
          { method: "POST", body: "{}" },
          workspacePath,
        );
        sessionWorkspaceRef.current.set(result.session.id, workspacePath);
        // Invalidate any list request that began before this session existed.
        // Otherwise its older snapshot can overwrite the newly-created row.
        const snapshotRevision = workspaceSessionSnapshotGateRef.current.begin(workspacePath);
        sessionIdRef.current = result.session.id;
        setSession(result.session);
        setComposerMode(composerModeRef.current);
        setDraftQueueId(null);
        sessionModelRef.current = null;
        setModel(localStorage.getItem("vibeharness.model") ?? "");
        localStorage.setItem("vibeharness.session", result.session.id);
        writeWorkspaceSessionId(workspacePath, result.session.id);
        setSessions((items) => [result.session, ...items.filter((item) => item.id !== result.session.id)]);
        setWorkspaceSessions((current) => ({
          ...current,
          [workspacePath]: [
            result.session,
            ...(current[workspacePath] ?? []).filter((item) => item.id !== result.session.id),
          ],
        }));
        // The session may be created before the initial workspace list has
        // loaded. In that case the local array only contains this new row.
        // Re-read the durable summaries so the workspace count and older rows
        // are restored without changing the active transcript.
        void api<{ sessions: Session[] }>("/api/sessions", {}, workspacePath)
          .then(({ sessions: summaries }) => {
            if (!workspaceSessionSnapshotGateRef.current.isCurrent(workspacePath, snapshotRevision)) return;
            for (const summary of summaries) sessionWorkspaceRef.current.set(summary.id, workspacePath);
            setWorkspaceSessions((current) => ({ ...current, [workspacePath]: summaries }));
            if (sameWorkspacePath(workspacePath, workspaceRef.current)) setSessions(summaries);
          })
          .catch((error) => {
            if (workspaceSessionSnapshotGateRef.current.isCurrent(workspacePath, snapshotRevision)) {
              setStatus(`无法恢复工作区对话列表：${error instanceof Error ? error.message : String(error)}`);
            }
          });
        updateSessionRun(result.session.id, () => EMPTY_SESSION_RUN);
        setStatus("新会话已就绪");
        textareaRef.current?.focus();
        return result.session;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus(`无法新建对话：${message}`);
        return undefined;
      }
    })();
    const entry = { workspacePath, promise };
    pendingSessionCreationRef.current = entry;
    try {
      return await promise;
    } finally {
      if (pendingSessionCreationRef.current === entry) pendingSessionCreationRef.current = null;
    }
  }

  async function deleteSession(target: Session) {
    setDeletingSession(true);
    setDeleteError("");
    try {
      const targetWorkspace = sessionWorkspaceRef.current.get(target.id) ?? workspace;
      const result = await api<{ deleted: boolean; activeSessionId?: string }>(
        `/api/sessions/${encodeURIComponent(target.id)}`,
        {
          method: "DELETE",
          body: JSON.stringify({ activeSessionId: session?.id }),
        },
        targetWorkspace,
      );
      setSessionToDelete(null);
      setDeleteError("");
      sessionCacheRef.current.invalidate(targetWorkspace, target.id);
      writeComposerDraft(targetWorkspace, target.id, "");
      if (readWorkspaceSessionId(targetWorkspace) === target.id) {
        writeWorkspaceSessionId(targetWorkspace, null);
      }
      await refreshSessions(result.activeSessionId ?? session?.id, targetWorkspace);
      setStatus("会话已删除");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setDeleteError(message);
      setStatus(message);
    } finally {
      setDeletingSession(false);
    }
  }

  async function branchSession(source: Session) {
    const selectionAtStart = sessionSelectionSequenceRef.current;
    try {
      const sourceWorkspace = sessionWorkspaceRef.current.get(source.id) ?? workspace;
      const result = await api<{ session: Session }>(
        `/api/sessions/${encodeURIComponent(source.id)}/branch`,
        { method: "POST", body: "{}" },
        sourceWorkspace,
      );
      sessionWorkspaceRef.current.set(result.session.id, sourceWorkspace);
      workspaceSessionSnapshotGateRef.current.begin(sourceWorkspace);
      if (sameWorkspacePath(sourceWorkspace, workspaceRef.current)) {
        setSessions((items) => [
          result.session,
          ...items.filter((item) => item.id !== result.session.id),
        ]);
      }
      setWorkspaceSessions((current) => {
        const existing = current[sourceWorkspace];
        if (!existing) return current;
        return {
          ...current,
          [sourceWorkspace]: [result.session, ...existing.filter((item) => item.id !== result.session.id)],
        };
      });
      updateSessionRun(result.session.id, () => EMPTY_SESSION_RUN);
      // Creating a branch is asynchronous. If the user opened another session
      // while it was being created, keep that newer selection instead of
      // stealing focus back to the branch when the request completes.
      if (selectionAtStart === sessionSelectionSequenceRef.current
        && sameWorkspacePath(sourceWorkspace, workspaceRef.current)) {
        await selectSession(result.session.id, sourceWorkspace);
        if (sessionIdRef.current === result.session.id) setStatus("已从当前对话创建分支");
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function renameSession(target: Session) {
    const title = renameDraft.trim();
    if (!title) return;
    try {
      const targetWorkspace = sessionWorkspaceRef.current.get(target.id) ?? workspace;
      await api(`/api/sessions/${encodeURIComponent(target.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      }, targetWorkspace);
      setSessions((items) => items.map((item) =>
        item.id === target.id ? { ...item, title } : item,
      ));
      setWorkspaceSessions((current) => {
        const items = current[targetWorkspace];
        return items ? { ...current, [targetWorkspace]: items.map((item) =>
          item.id === target.id ? { ...item, title } : item,
        ) } : current;
      });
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
          // A failed refresh can revoke the saved grant. Reconcile the visible
          // connection state with the server before offering another action.
          try {
            const { profile } = await api<{ profile?: BuiltInAccountProfile }>("/api/openai/profile");
            const next = profile ?? EMPTY_BUILT_IN_PROFILE;
            setOpenAIProfile(next);
            setOpenAI(next.connected);
          } catch {
            // Preserve the last known state when the profile endpoint is unreachable.
          }
        }
      }
      setModels(availableModels);
      const resolution = resolveLoadedModelSelection({
        availableModels,
        preferredSessionModel: sessionModelRef.current,
        currentModel: modelRef.current,
        savedModel: localStorage.getItem("vibeharness.model"),
      });
      if (resolution.modelId) {
        setModel(resolution.modelId);
        if (resolution.shouldPersist) {
          localStorage.setItem("vibeharness.model", resolution.modelId);
        }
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

  function cancelWallpaperSave() {
    if (wallpaperSaveTimer.current === null) return;
    window.clearTimeout(wallpaperSaveTimer.current);
    wallpaperSaveTimer.current = null;
  }

  function updateWallpaper(patch: Partial<WallpaperSettings>) {
    const current = wallpaperRef.current;
    if (!current) return;
    const next = {
      ...current,
      ...patch,
      carousel: patch.carousel
        ? { ...current.carousel, ...patch.carousel }
        : current.carousel,
    };
    wallpaperRef.current = next;
    setWallpaper(next);
    cancelWallpaperSave();
    wallpaperSaveTimer.current = window.setTimeout(() => {
      wallpaperSaveTimer.current = null;
      void window.vibeHarness?.updateWallpaper(next)
        .then((saved) => {
          wallpaperRef.current = saved;
          setWallpaper(saved);
        })
        .catch((error) => {
          setStatus(error instanceof Error ? error.message : String(error));
        });
    }, 200);
  }

  async function importWallpaper(kind: WallpaperKind) {
    cancelWallpaperSave();
    try {
      const result = await window.vibeHarness?.importWallpapers(kind);
      if (!result || result.canceled) return;
      wallpaperRef.current = result.wallpaper;
      setWallpaper(result.wallpaper);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function removeWallpaper(fileName: string) {
    cancelWallpaperSave();
    try {
      const next = await window.vibeHarness?.removeWallpaper(fileName);
      wallpaperRef.current = next ?? null;
      setWallpaper(next ?? null);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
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
    const next = replaceSlashCommandMatch(
      draft,
      slashMatch,
      command.mode || isPluginCommand(command) ? "" : insertSlashCommand(command.name),
    );
    if (command.mode) {
      // Choosing a slash suggestion is an explicit mode selection. Keep it
      // active even when stale session metadata already says this mode; the
      // bare typed `/plan` or `/goal` command remains a toggle.
      void persistComposerMode(command.mode, undefined, true);
      if (command.mode === "goal") openGoalPanel();
      setSelectedSlashCommand(null);
      setSelectedSlashSkills([]);
      setDraft(next.text);
      setDraftCaret(next.caret);
      setDraftQueueId(null);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(next.caret, next.caret);
      });
      return;
    }
    if (isPluginCommand(command)) {
      setSelectedSlashCommand(command);
      setSelectedSlashSkills([]);
      setDraft(next.text);
      setDraftCaret(next.caret);
      setDraftQueueId(null);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(next.caret, next.caret);
      });
      return;
    }
    setSelectedSlashCommand(null);
    setSelectedSlashSkills([]);
    setDraft(next.text);
    setDraftCaret(next.caret);
    setDraftQueueId(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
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
    const next = replaceSlashCommandMatch(draft, slashMatch, "");
    setSelectedSlashSkills((items) => items.some((item) => item.id === skill.id)
      ? items
      : [...items, { ...skill, installed: true }]);
    setSelectedSlashCommand(null);
    setDraft(next.text);
    setDraftCaret(next.caret);
    setDraftQueueId(null);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function addComposerImages(files: readonly File[]) {
    const remaining = Math.max(0, MAX_COMPOSER_IMAGES - composerImages.length);
    if (remaining === 0) {
      setStatus(`最多添加 ${MAX_COMPOSER_IMAGES} 张图片。`);
      return;
    }
    if (files.length > remaining) {
      setStatus(`一条消息最多添加 ${MAX_COMPOSER_IMAGES} 张图片。`);
    }
    const results = await Promise.all(files.slice(0, remaining).map(async (file) => {
      try {
        return await prepareComposerImage(file);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
        return null;
      }
    }));
    const prepared = results.filter((image): image is ComposerImage => image !== null);
    if (prepared.length) {
      setComposerImages((current) => [
        ...current,
        ...prepared,
      ].slice(0, MAX_COMPOSER_IMAGES));
    }
  }

  async function send(override?: {
    readonly content: string;
    readonly mode: ComposerMode;
    readonly session?: Session;
    readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
    readonly preserveComposerDraft?: boolean;
  }) {
    if (override) {
      composerModeRef.current = override.mode;
      setComposerMode(override.mode);
    }
    const typedGoalCommand = !override && !selectedSlashCommand && selectedSlashSkills.length === 0
      ? parseGoalSlashCommand(draft)
      : null;
    if (typedGoalCommand) {
      setDraft("");
      setDraftQueueId(null);
      setMentionQuery(null);
      if (typedGoalCommand.action === "open") {
        openGoalPanel();
        return;
      }
      if (typedGoalCommand.action === "set" || typedGoalCommand.action === "edit") {
        if (typedGoalCommand.objective) {
          let target = session ?? await createSession(workspace);
          if (!target) return;
          target = await changeGoal(typedGoalCommand.action, typedGoalCommand.objective, target) ?? target;
          if (typedGoalCommand.action === "set") {
            await send({ content: typedGoalCommand.objective, mode: "goal", session: target });
          }
        } else {
          openGoalPanel();
          setGoalEditSignal((value) => value + 1);
        }
        return;
      }
      const target = session;
      if (!target) {
        setStatus("当前会话还没有目标。请先使用 /goal 加上目标描述。");
        openGoalPanel();
        return;
      }
      if (typedGoalCommand.action === "resume") await resumeGoal(target);
      else await changeGoal(typedGoalCommand.action, undefined, target);
      return;
    }
    const typedModeCommand = !override && !selectedSlashCommand && selectedSlashSkills.length === 0
      ? parseModeSlashCommand(draft)
      : null;
    if (typedModeCommand && !typedModeCommand.task) {
      // A bare `/plan` or `/goal` toggles the mode like MeowCode; slash-menu
      // selection and the composer mode menu use the same transition.
      toggleSessionComposerMode(typedModeCommand.mode);
      setDraft("");
      setDraftQueueId(null);
      setMentionQuery(null);
      return;
    }
    const modeForSend = override?.mode
      ?? (typedModeCommand?.task ? typedModeCommand.mode : composerMode);
    if (typedModeCommand?.task) {
      // Reflect an inline `/plan task` or `/goal task` command immediately,
      // including while the first backing session is being created.
      composerModeRef.current = typedModeCommand.mode;
      setComposerMode(typedModeCommand.mode);
    }
    const content = override?.content ?? typedModeCommand?.task ?? (selectedSlashCommand
      ? encodePluginCommandPrompt(selectedSlashCommand, draft.trim())
      : selectedSlashSkills.length > 0
        ? encodeSkillReferencePrompt(selectedSlashSkills, draft.trim())
        : encodeTypedPluginCommand(draft.trim(), slashCommands));
    const text = content;
    const submittedDraft = draft;
    const submittedDraftRevision = composerDraftRevisionRef.current;
    const submittedImages = composerImages;
    const submittedSlashCommand = selectedSlashCommand;
    const submittedSlashSkills = selectedSlashSkills;
    const submittedMentionQuery = mentionQuery;
    const queuedPromptId = draftQueueId;
    const sentImages = override?.images ?? submittedImages;
    if ((!text && sentImages.length === 0)
      || (!override && selectedSlashSkills.length > 0 && !draft.trim())) return;
    if (!override && submittedDraft.trim()) {
      setSentInputHistory((current) => appendInputHistory(current, submittedDraft));
      setInputHistoryState(INITIAL_INPUT_HISTORY_STATE);
    }
    // The centered welcome composer is a usable new-chat entry point. Create
    // its backing session on first send, and reuse it for a simultaneous
    // explicit New Chat action instead of silently dropping the message.
    let targetSession = override?.session ?? session ?? await createSession(workspace);
    if (!targetSession) return;
    if (busy) {
      if (modeForSend === "plan") {
        setStatus("当前回合已经开始，无法中途切换为只读计划模式。请等待或停止本轮后再发送。");
        return;
      }
      if (modeChangesActiveRun(modeForSend, targetSession.mode ?? "default")) {
        setStatus("当前回合保持原有模式；这条消息没有发送。请等待本轮结束后再发送，或停止本轮以切换模式。");
        return;
      }
      if (composerImages.length) {
        setStatus("当前 Agent 正在运行；图片会在下一条消息中发送。");
        return;
      }
      try {
        const result = await api<{ queued: boolean; queueId: string }>(
          `/api/sessions/${encodeURIComponent(targetSession.id)}/steer`,
          {
            method: "POST",
            body: JSON.stringify({
              message: text,
              ...(queuedPromptId ? { queueId: queuedPromptId } : {}),
            }),
          },
          sessionWorkspaceRef.current.get(targetSession.id) ?? workspace,
        );
        setDraft("");
        setSelectedSlashCommand(null);
        setSelectedSlashSkills([]);
        setDraftQueueId(null);
        setMentionQuery(null);
        const queuedSessionId = targetSession.id;
        setSession((current) => current?.id !== queuedSessionId ? current : {
          ...current,
          queuedPrompts: (current.queuedPrompts ?? []).filter((item) => item.id !== result.queueId),
        });
        updateSessionRun(queuedSessionId, (current) => ({
          ...current,
          events: [...current.events.filter((event) => event.type !== "steer_message"
            || event.queueId !== result.queueId), {
            type: "steer_message",
            queueId: result.queueId,
            text,
            status: "queued",
            receivedAt: Date.now(),
          } as AgentEvent],
        }));
        setStatus("已加入当前回合，Agent 将在合适的步骤处理");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    if (modeForSend === "goal") {
      if (targetSession.goal?.status === "paused") {
        setStatus("当前目标已暂停；请先使用 /goal resume，或切换回普通模式发送其他消息。");
        return;
      }
      if (!targetSession.goal || targetSession.goal.status === "complete") {
        const next = await changeGoal("set", text, targetSession);
        if (!next) return;
        targetSession = next;
      } else if (targetSession.goal.status === "blocked") {
        const next = await changeGoal("resume", undefined, targetSession);
        if (next) targetSession = next;
      }
    }
    if (!await persistComposerMode(modeForSend, targetSession, true)) return;
    const sentSessionId = targetSession.id;
    const sentWorkspace = sessionWorkspaceRef.current.get(sentSessionId) ?? workspace;
    const initialMessageCount = targetSession.messages?.length ?? 0;
    const clearSubmittedInput = () => {
      if (override?.preserveComposerDraft) return;
      if (composerDraftRevisionRef.current === submittedDraftRevision) {
        setDraft((current) => current === submittedDraft ? "" : current);
      }
      writeComposerDraft(sentWorkspace, null, "");
      setComposerImages((current) => current === submittedImages ? [] : current);
      setSelectedSlashCommand((current) => current === submittedSlashCommand ? null : current);
      setSelectedSlashSkills((current) => current === submittedSlashSkills ? [] : current);
      setDraftQueueId((current) => current === queuedPromptId ? null : current);
      setMentionQuery((current) => current === submittedMentionQuery ? null : current);
    };
    sessionWorkspaceRef.current.set(sentSessionId, sentWorkspace);
    stickToBottomRef.current = true;
    updateSessionRun(sentSessionId, () => ({
      busy: true,
      events: [],
      toolProgress: null,
      metrics: null,
      status: "Agent 正在思考…",
    }));
    setStatus("Agent 正在思考…");
    textDeltaBatch(sentSessionId).discard();
    const completionTracker = { notified: false, terminal: false };
    const runAttemptId = `${sentSessionId}:${Date.now()}:${Math.random()}`;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(targetSession.id)}/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vibeharness-workspace": sentWorkspace,
        },
        body: JSON.stringify({
          message: text,
          ...(sentImages.length
            ? { images: sentImages.map(({ mimeType, data }) => ({ mimeType, data })) }
            : {}),
          model: model || undefined,
          reasoningEffort: selectedReasoningEffort,
          permissionMode,
          sessionMode: modeForSend,
          ...(queuedPromptId ? { queuedPromptId } : {}),
        }),
      });
      if (!response.ok || !response.body) throw new Error((await response.text()) || `HTTP ${response.status}`);
      setSession((current) => current?.id !== sentSessionId ? current : {
        ...current,
        messages: [
          ...(current.messages ?? []),
          {
            role: "user",
            content: text,
            createdAt: new Date().toISOString(),
            ...(sentImages.length
              ? { images: sentImages.map(({ mimeType, data }) => ({ mimeType, data })) }
              : {}),
          },
        ],
      });
      clearSubmittedInput();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) processFrame(frame, sentSessionId, sentWorkspace, completionTracker);
        if (done) break;
      }
      // A finished answer must not stay in the running state while a separate
      // session-list/detail refresh is waiting on the backend. The streamed
      // transcript is already visible; reconcile durable session state in the
      // background after the turn has ended.
      if (sameWorkspacePath(workspaceRef.current, sentWorkspace)) {
        void refreshSessions(sessionIdRef.current ?? undefined, sentWorkspace);
      } else if (window.vibeHarness) {
        const desktop = window.vibeHarness;
        const revision = workspaceSessionSnapshotGateRef.current.begin(sentWorkspace);
        void listWorkspaceSessionsForPath(sentWorkspace, (workspacePath) =>
          desktop.listWorkspaceSessions(workspacePath)).then((summaries) => {
          if (workspaceSessionSnapshotGateRef.current.isCurrent(sentWorkspace, revision)) {
            setWorkspaceSessions((current) => ({ ...current, [sentWorkspace]: summaries }));
          }
        }).catch(() => undefined);
      }
      const refreshTail = sessionCacheRef.current.get(sentWorkspace, sentSessionId)?.tailApplied === 0
        ? 0
        : DEFAULT_SESSION_MESSAGE_TAIL;
      void fetchSessionDetail(sentSessionId, sentWorkspace, refreshTail)
        .then((fresh) => {
          setSession((current) => current?.id === sentSessionId
            ? { ...current, ...fresh }
            : current);
        })
        .catch(() => undefined);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSessionRunStatus(sentSessionId, message);
      if (!completionTracker.notified) {
        completionTracker.notified = true;
        notifyAgentRunEnded(sentSessionId, sentWorkspace, "failed", `${runAttemptId}:transport-error`);
      }
      try {
        const result = await api<{ session: Session }>(
          `/api/sessions/${encodeURIComponent(sentSessionId)}`,
          {},
          sentWorkspace,
        );
        const lastUserMessage = [...(result.session.messages ?? [])].reverse()
          .find((message) => message.role === "user");
        if ((result.session.messages?.length ?? 0) > initialMessageCount
          && lastUserMessage?.content === text) clearSubmittedInput();
        setSession((current) => current?.id === sentSessionId ? result.session : current);
      } catch {
        // Keep the submitted message visible if the session cannot be reloaded.
      }
    } finally {
      textDeltaBatch(sentSessionId).flush();
      updateSessionRun(sentSessionId, (current) => ({
        ...current,
        busy: false,
        events: current.events.filter((event) => event.type !== "steer_message"),
      }));
      if (sessionIdRef.current === sentSessionId) textareaRef.current?.focus();
    }
  }

  async function editUserMessage(
    messageIndex: number,
    content: string,
    images: readonly { readonly mimeType: string; readonly data: string }[],
  ) {
    const source = session;
    if (!source || busy || contextCompacting || historyEditRef.current) {
      setStatus("请等待当前回合或会话切换完成后，再编辑历史消息。");
      return;
    }
    historyEditRef.current = true;
    setStatus("正在从编辑的消息位置创建分支…");
    try {
      const result = await api<{ session: Pick<Session, "id"> }>(
        `/api/sessions/${encodeURIComponent(source.id)}/branch`,
        { method: "POST", body: JSON.stringify({ messageCount: messageIndex }) },
        sessionWorkspaceRef.current.get(source.id) ?? workspace,
      );
      const branchWorkspace = sessionWorkspaceRef.current.get(source.id) ?? workspace;
      const opened = await api<{ session: Session }>(
        `/api/sessions/${encodeURIComponent(result.session.id)}`,
        {},
        branchWorkspace,
      );
      const branch = opened.session;
      sessionWorkspaceRef.current.set(branch.id, branchWorkspace);
      sessionIdRef.current = branch.id;
      setSession(branch);
      await send({
        content,
        mode: source.mode ?? "default",
        session: branch,
        images,
        preserveComposerDraft: true,
      });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      historyEditRef.current = false;
    }
  }

  async function useQueuedPrompt(prompt: QueuedPrompt) {
    if (!session) return;
    if (busy) {
      try {
        await api(`/api/sessions/${encodeURIComponent(session.id)}/steer`, {
          method: "POST",
          body: JSON.stringify({ message: prompt.text, queueId: prompt.id }),
        }, sessionWorkspaceRef.current.get(session.id) ?? workspace);
        setSession((current) => current?.id !== session.id ? current : {
          ...current,
          queuedPrompts: (current.queuedPrompts ?? []).filter((item) => item.id !== prompt.id),
        });
        updateSessionRun(session.id, (current) => ({
          ...current,
          events: [...current.events.filter((event) => event.type !== "steer_message"
            || event.queueId !== prompt.id), {
            type: "steer_message",
            queueId: prompt.id,
            text: prompt.text,
            status: "queued",
            receivedAt: Date.now(),
          } as AgentEvent],
        }));
        setStatus("已插入当前对话，等待 Agent 在安全步骤接收");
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
    if (!session || !busy || stoppingSessionIds.has(session.id)) return;
    const targetSessionId = session.id;
    setStoppingSessionIds((current) => new Set(current).add(targetSessionId));
    setStatus("正在停止本轮…");
    try {
      const result = await api<{ aborted: boolean }>(`/api/sessions/${encodeURIComponent(targetSessionId)}/abort`, {
        method: "POST",
        body: "{}",
      }, sessionWorkspaceRef.current.get(targetSessionId) ?? workspace);
      if (!result.aborted) {
        setStoppingSessionIds((current) => {
          const next = new Set(current);
          next.delete(targetSessionId);
          return next;
        });
      }
    } catch (error) {
      setStoppingSessionIds((current) => {
        const next = new Set(current);
        next.delete(targetSessionId);
        return next;
      });
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function answerAsk(callId: string, answers: readonly string[]) {
    try {
      const ask = askRequests.find((item) => item.callId === callId);
      const result = await api<{ answered: boolean }>("/api/ask-user/answer", {
        method: "POST",
        body: JSON.stringify({ callId, answers }),
      }, ask?.workspacePath ?? workspace);
      if (!result.answered) throw new Error("这个问题已不再等待回答。");
      setAskRequests((items) => items.filter((item) => item.callId !== callId));
      setStatus("回答已提交，Agent 将继续处理");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  function processFrame(
    frame: string,
    runSessionId: string,
    runWorkspace: string,
    completionTracker: { notified: boolean; terminal: boolean; goalStopReason?: string },
  ) {
    const parsed = parseSseFrame(frame);
    if (!parsed) return;
    const batch = textDeltaBatch(runSessionId);
    const data = {
      ...JSON.parse(parsed.data),
      receivedAt: Date.now(),
    } as AgentEvent;
    if (data.type === "goal_continuation") {
      batch.flush();
      completionTracker.terminal = false;
      const status = typeof data.progress === "string" && data.progress
        ? `目标继续推进：${data.progress}`
        : "目标继续推进…";
      updateSessionRun(runSessionId, (current) => ({ ...current, busy: true, toolProgress: null, status }));
      if (sessionIdRef.current === runSessionId) setStatus(status);
      return;
    }
    if (data.type === "goal_stopped") {
      const reason = String(data.reason ?? "no_progress");
      completionTracker.goalStopReason = reason;
      return;
    }
    if (shouldIgnoreRunEventAfterTerminal(completionTracker.terminal, data.type)) return;
    const completion = runCompletionFromEvent(data);
    if (completion && !completionTracker.notified) {
      completionTracker.notified = true;
      notifyAgentRunEnded(
        runSessionId,
        runWorkspace,
        completion.status,
        `${runSessionId}:${data.runId ?? data.receivedAt}`,
      );
    }
    if (completion) {
      completionTracker.terminal = true;
      setStoppingSessionIds((current) => {
        if (!current.has(runSessionId)) return current;
        const next = new Set(current);
        next.delete(runSessionId);
        return next;
      });
      const error = data.error && typeof data.error === "object"
        ? data.error as { message?: unknown; name?: unknown }
        : undefined;
      const goalStopLabels: Record<string, string> = {
        no_progress: "没有检测到新的目标进度，已停止自动续作",
        queued_prompt: "检测到排队的新消息，已停止自动续作",
        goal_complete: "目标已完成",
        goal_blocked: "目标已阻塞",
        goal_paused: "目标已暂停",
      };
      const terminalStatus = completion.status === "completed"
        ? goalStopLabels[completionTracker.goalStopReason ?? ""] ?? "就绪"
        : completion.status === "budget_exhausted"
          ? translate("main.runError")
          : completion.status === "aborted"
            ? "本轮已停止"
            : String(error?.message ?? "Agent 错误");
      updateSessionRun(runSessionId, (current) => finishSessionRun(current, terminalStatus));
      if (sessionIdRef.current === runSessionId) setStatus(terminalStatus);
    }
    if (data.type === "text_delta" || data.type === "reasoning_delta") {
      batch.push(data);
      return;
    }
    batch.flush();
    if (parsed.event === "approval") {
      const approval = { ...data, workspacePath: runWorkspace } as unknown as Approval;
      bumpApprovalRevision(runWorkspace);
      setApprovals((items) => items.some((item) => item.approvalId === approval.approvalId)
        ? items
        : [...items, approval]);
      if (sessionIdRef.current === runSessionId) {
        setView("chat");
        setSessionRunStatus(runSessionId, `等待批准：${String(data.tool)}`);
      }
      return;
    }
    // Older persisted run events can contain plan_documented. Plan mode now
    // delivers its plan directly in the assistant response, so consume them
    // without opening a separate panel or duplicating the result.
    if (data.type === "plan_documented") return;
    if (parsed.event === "server_error") {
      completionTracker.terminal = true;
      setStoppingSessionIds((current) => {
        if (!current.has(runSessionId)) return current;
        const next = new Set(current);
        next.delete(runSessionId);
        return next;
      });
      if (!completionTracker.notified) {
        completionTracker.notified = true;
        notifyAgentRunEnded(runSessionId, runWorkspace, "failed", `${runSessionId}:${data.receivedAt}`);
      }
      const message = String(data.error ?? "服务端错误");
      updateSessionRun(runSessionId, (current) => finishSessionRun(current, message));
      if (sessionIdRef.current === runSessionId) setStatus(message);
      return;
    }
    if (data.type === "turn_journal_error") {
      const message = typeof data.message === "string" ? data.message : "运行记录保存失败";
      setSessionRunStatus(runSessionId, message);
      return;
    }
    if (data.type === "run_metrics") {
      updateSessionRun(runSessionId, (current) => ({
        ...current,
        metrics: data as unknown as RunMetrics,
      }));
      return;
    }
    if (data.type === "usage_estimate") {
      const inputTokens = typeof data.inputTokens === "number" ? data.inputTokens : 0;
      const outputTokens = typeof data.outputTokens === "number" ? data.outputTokens : 0;
      const breakdown = data.breakdown && typeof data.breakdown === "object"
        ? data.breakdown as { system: number; tools: number; skills: number; messages: number; other: number }
        : { system: 0, tools: 0, skills: 0, messages: 0, other: 0 };
      const contextWindow = typeof data.contextWindow === "number" ? data.contextWindow : undefined;
      updateSessionRun(runSessionId, (current) => ({
        ...current,
        metrics: {
          usage: { inputTokens, outputTokens },
          cache: null,
          durationMs: current.metrics?.durationMs ?? 0,
          timeToFirstTokenMs: current.metrics?.timeToFirstTokenMs ?? null,
          estimated: true,
          contextUsage: {
            usedTokens: inputTokens,
            source: "estimate",
            ...(contextWindow === undefined ? {} : { contextWindow }),
            breakdown,
            skillCount: typeof data.skillCount === "number" ? data.skillCount : 0,
          },
        },
      }));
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
      const message = toolProgressTarget(progress) ?? toolPreparingLabel(progress) ?? "正在准备工具调用…";
      updateSessionRun(runSessionId, (current) => ({ ...current, toolProgress: progress, status: message }));
      if (sessionIdRef.current === runSessionId) setStatus(message);
      return;
    }
    if (data.type === "tool_result" && data.tool === "ask_user") {
      setAskRequests((items) => items.filter((item) => item.callId !== data.callId));
    }
    if (data.type === "steer_delivered") {
      const queueId = typeof data.queueId === "string" ? data.queueId : undefined;
      const text = typeof data.text === "string" ? data.text : "";
      updateSessionRun(runSessionId, (current) => {
        const existing = current.events.some((item) => item.type === "steer_message"
          && (queueId === undefined || item.queueId === queueId));
        const events = current.events.map((item) => item.type === "steer_message"
          && (queueId === undefined || item.queueId === queueId)
          ? { ...item, status: "delivered", receivedAt: data.ts ?? data.receivedAt }
          : item);
        return {
          ...current,
          events: existing ? events : [...events, {
            type: "steer_message",
            ...(queueId ? { queueId } : {}),
            text,
            status: "delivered",
            receivedAt: data.ts ?? data.receivedAt,
          } as AgentEvent],
        };
      });
      if (sessionIdRef.current === runSessionId) {
        setSession((current) => current?.id !== runSessionId ? current : {
          ...current,
          queuedPrompts: (current.queuedPrompts ?? []).filter((item) => item.id !== queueId),
        });
      }
      return;
    }
    if (data.type === "file_changed") {
      if (sessionIdRef.current === runSessionId) void loadCheckpoints(runSessionId);
      if (sessionIdRef.current === runSessionId && view === "git") void refreshGit();
    }
    updateSessionRun(runSessionId, (current) => {
      if (data.type === "permission_blocked" && typeof data.toolCallId === "string"
        && current.events.some((item) => item.type === "permission_blocked"
          && item.toolCallId === data.toolCallId)) return current;
      return { ...current, events: [...current.events, data] };
    });
    if (data.type === "tool_start") {
      const message = `正在运行 ${String(data.tool)}…`;
      updateSessionRun(runSessionId, (current) => ({ ...current, toolProgress: null, status: message }));
      if (sessionIdRef.current === runSessionId) setStatus(message);
    }
  }

  async function decide(item: Approval, approved: boolean, remember = false) {
    if (approvalActions.has(item.approvalId)) return;
    setApprovalActions((items) => new Set(items).add(item.approvalId));
    setApprovalErrors((items) => {
      const next = { ...items };
      delete next[item.approvalId];
      return next;
    });
    try {
      await api(`/api/approvals/${encodeURIComponent(item.approvalId)}`, {
        method: "POST",
        body: JSON.stringify({ approved, ...(remember ? { remember: true } : {}) }),
      }, item.workspacePath ?? workspace);
      bumpApprovalRevision(item.workspacePath ?? workspace);
      setApprovals((items) => items.filter((candidate) => candidate.approvalId !== item.approvalId));
      setStatus(approved
        ? remember ? `已记住并批准 ${item.tool}` : `已批准 ${item.tool}`
        : `已拒绝 ${item.tool}`);
      if (remember) await refreshApprovalRules();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setApprovalErrors((items) => ({ ...items, [item.approvalId]: message }));
      setStatus(`审批未生效：${message}`);
    } finally {
      setApprovalActions((items) => {
        const next = new Set(items);
        next.delete(item.approvalId);
        return next;
      });
    }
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
      const { profile } = await api<{ profile: BuiltInAccountProfile & {
        reasoningEffort?: string;
        reasoningSummary?: "none" | "auto" | "concise" | "detailed";
      } }>("/api/openai/sign-in", { method: "POST", body: "{}" });
      setOpenAIProfile(profile);
      setOpenAI(true);
      setOpenAIReasoningEffort(profile.reasoningEffort ?? "");
      setOpenAIReasoningSummary(profile.reasoningSummary ?? "none");
      const availableModels = await loadModels(true);
      const accountModels = availableModels.filter((item) => item.provider === "openai");
      setStatus(accountModels.length > 0 ? "" : "OpenAI 账户已登录，但未返回可选模型");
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

  function builtInProviderHandlers(
    vendor: "openai" | "google" | "anthropic" | "deepseek",
    setProfile: (next: BuiltInAccountProfile) => void,
    setConnecting: (busy: boolean) => void,
    setVendorError: (message: string) => void,
  ) {
    return {
      async signIn() {
        setConnecting(true);
        setVendorError("");
        try {
          const { profile } = await api<{ profile: BuiltInAccountProfile }>(`/api/${vendor}/sign-in`, { method: "POST" });
          setProfile(profile);
          if (vendor === "openai") {
            setOpenAI(true);
            setOpenAIReasoningEffort(profile.reasoningEffort ?? "");
            setOpenAIReasoningSummary(profile.reasoningSummary ?? "none");
          }
          await loadModels(vendor === "openai" || openAI);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setVendorError(message);
          throw error;
        } finally {
          setConnecting(false);
        }
      },
      async signOut() {
        setVendorError("");
        const result = await api<{ profile?: BuiltInAccountProfile }>(`/api/${vendor}/sign-out`, { method: "POST" });
        const next = result.profile ?? EMPTY_BUILT_IN_PROFILE;
        setProfile(next);
        if (vendor === "openai") setOpenAI(next.connected);
        await loadModels(vendor === "openai" ? next.connected : openAI);
      },
      async saveApiKey(apiKey: string) {
        setVendorError("");
        const { profile } = await api<{ profile: BuiltInAccountProfile }>(`/api/${vendor}/api-key`, {
          method: "POST",
          body: JSON.stringify({ apiKey }),
        });
        setProfile(profile);
        if (vendor === "openai") setOpenAI(profile.connected);
        await loadModels(vendor === "openai" ? profile.connected : openAI);
      },
      async clearApiKey() {
        setVendorError("");
        const { profile } = await api<{ profile: BuiltInAccountProfile }>(`/api/${vendor}/api-key`, { method: "DELETE" });
        setProfile(profile);
        if (vendor === "openai") setOpenAI(profile.connected);
        await loadModels(vendor === "openai" ? profile.connected : openAI);
      },
      async saveReasoning(settings: {
        reasoningEffort: string;
        reasoningSummary?: "none" | "auto" | "concise" | "detailed";
      }) {
        setVendorError("");
        const { profile } = await api<{ profile: BuiltInAccountProfile }>(`/api/${vendor}/reasoning`, {
          method: "POST",
          body: JSON.stringify(settings),
        });
        setProfile(profile);
        if (vendor === "openai") {
          setOpenAIReasoningEffort(profile.reasoningEffort ?? "");
          setOpenAIReasoningSummary(profile.reasoningSummary ?? "none");
        }
      },
    };
  }

  const openAIHandlers = builtInProviderHandlers("openai", (next) => {
    setOpenAIProfile(next);
    setOpenAI(next.connected);
    setOpenAIReasoningEffort(next.reasoningEffort ?? "");
    setOpenAIReasoningSummary(next.reasoningSummary ?? "none");
  }, setOpenAIConnecting, setOpenAIConnectionError);
  const googleHandlers = builtInProviderHandlers("google", setGoogleProfile, setGoogleConnecting, setGoogleError);
  const anthropicHandlers = builtInProviderHandlers("anthropic", setAnthropicProfile, setAnthropicConnecting, setAnthropicError);
  const deepSeekHandlers = builtInProviderHandlers("deepseek", setDeepSeekProfile, () => {}, setDeepSeekError);

  function changeSelectedReasoning(effort: string) {
    setReasoningEfforts((current) => {
      const next = { ...current };
      if (effort) next[model] = effort;
      else delete next[model];
      localStorage.setItem("vibeharness.reasoningEfforts", JSON.stringify(next));
      return next;
    });
    if (model.startsWith("openai/")) {
      setOpenAIReasoningEffort(effort);
      if (reasoningSaveTimerRef.current !== null) window.clearTimeout(reasoningSaveTimerRef.current);
      reasoningSaveTimerRef.current = window.setTimeout(() => {
        void saveOpenAIReasoning({ reasoningEffort: effort, reasoningSummary: openAIReasoningSummary })
          .catch((error) => setStatus(error instanceof Error ? error.message : String(error)));
      }, 280);
      return;
    }
    if (model.startsWith("google/") || model.startsWith("anthropic/") || model.startsWith("deepseek/")) {
      const handler = model.startsWith("google/")
        ? googleHandlers
        : model.startsWith("anthropic/")
          ? anthropicHandlers
          : deepSeekHandlers;
      if (reasoningSaveTimerRef.current !== null) window.clearTimeout(reasoningSaveTimerRef.current);
      reasoningSaveTimerRef.current = window.setTimeout(() => {
        void handler.saveReasoning({ reasoningEffort: effort })
          .catch((error) => setStatus(error instanceof Error ? error.message : String(error)));
      }, 280);
      return;
    }

    const match = /^custom\/([^/]+)\/(.+)$/.exec(model);
    const profile = match ? providers.find((item) => item.id === match[1]) : undefined;
    if (!profile || !match) return;
    const modelId = match[2]!;
    const nextModels = profile.models.map((item) => item.id !== modelId
      ? item
      : { ...item, ...(effort ? { reasoningEffort: effort } : { reasoningEffort: undefined }) });
    setProviders((current) => current.map((item) => item.id === profile.id
      ? { ...item, models: nextModels }
      : item));
    if (reasoningSaveTimerRef.current !== null) window.clearTimeout(reasoningSaveTimerRef.current);
    reasoningSaveTimerRef.current = window.setTimeout(() => {
      void api("/api/providers", {
        method: "POST",
        body: JSON.stringify({
          id: profile.id,
          name: profile.name,
          baseUrl: profile.baseUrl,
          apiFormat: profile.apiFormat,
          ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort } : {}),
          ...(profile.reasoningSummary ? { reasoningSummary: profile.reasoningSummary } : {}),
          models: nextModels,
        }),
      }).then(() => loadProviders())
        .catch((error) => setStatus(error instanceof Error ? error.message : String(error)));
    }, 280);
  }

  async function chooseComposerAttachments(kind: "files" | "folder") {
    const result = await window.vibeHarness?.selectComposerAttachments(kind);
    if (!result || result.cancelled || result.paths.length === 0) return;
    const root = workspace.replace(/[\\/]+$/, "").replaceAll("\\", "/");
    const references: string[] = [];
    const rejected: string[] = [];
    for (const absolute of result.paths) {
      const normalized = absolute.replaceAll("\\", "/");
      const prefix = `${root}/`;
      if (!normalized.toLowerCase().startsWith(prefix.toLowerCase())) {
        rejected.push(absolute);
        continue;
      }
      const relative = normalized.slice(prefix.length);
      references.push(/\s/.test(relative) ? `@"${relative}"` : `@${relative}`);
    }
    if (references.length) {
      setDraft((current) => `${current}${current && !/\s$/.test(current) ? " " : ""}${references.join(" ")} `);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
    if (rejected.length) setStatus(`${rejected.length} 个路径位于当前工作区外，未添加。请使用 @ 路径引用仅限当前工作区的文件。`);
  }

  async function polishDraft() {
    const source = draft.trim();
    if (!source || polishing || busy) return;
    setPolishing(true);
    try {
      const result = await api<{ text: string }>("/api/prompts/polish", {
        method: "POST",
        body: JSON.stringify({ text: source, model: model || undefined }),
      });
      setDraft(result.text);
      setStatus("提示词已优化，可继续编辑后发送。");
      textareaRef.current?.focus();
    } catch (error) {
      setStatus(`提示词优化失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPolishing(false);
    }
  }

  async function refreshGit() {
    const request = ++gitRefreshRequest.current;
    setGitLoading(true);
    setGitError("");
    try {
      const result = await api<GitStatus>("/api/git/status");
      if (request !== gitRefreshRequest.current) return;
      setGitStatus(result);
      const [history, branches] = await Promise.all([
        api<{ commits: GitCommit[] }>("/api/git/log?limit=30"),
        api<{ branches: GitBranch[] }>("/api/git/branches"),
      ]);
      if (request !== gitRefreshRequest.current) return;
      setGitCommits(history.commits);
      setGitBranches(branches.branches);
      const selection = gitSelection.current;
      const selectedPath = result.files.some((file) => file.path === selection.path)
        ? selection.path
        : result.files[0]?.path ?? "";
      setGitFile(selectedPath);
      if (selectedPath) {
        const selected = result.files.find((file) => file.path === selectedPath);
        const hasStaged = !selected?.untracked && Boolean(selected?.index.trim());
        const hasUnstaged = Boolean(selected?.untracked || selected?.worktree.trim());
        const staged = hasStaged && (!hasUnstaged || (selection.path === selectedPath && selection.staged));
        await loadGitDiff(selectedPath, staged);
      }
      else {
        ++gitDiffRequest.current;
        gitSelection.current = { path: "", staged: false };
        setGitFileStaged(false);
        setGitDiff("");
      }
    } catch (error) {
      if (request !== gitRefreshRequest.current) return;
      setGitStatus(null);
      setGitError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === gitRefreshRequest.current) setGitLoading(false);
    }
  }

  async function refreshComposerGit() {
    try {
      const [status, branches] = await Promise.all([
        api<GitStatus>("/api/git/status"),
        api<{ branches: GitBranch[] }>("/api/git/branches"),
      ]);
      setGitStatus(status);
      setGitBranches(branches.branches);
    } catch {
      setGitStatus(null);
      setGitBranches([]);
    }
  }

  useEffect(() => {
    if (workspace) void refreshComposerGit();
  }, [workspace]);

  async function loadGitDiff(filePath: string, staged = false) {
    const sameSelection = gitSelection.current.path === filePath && gitSelection.current.staged === staged;
    const request = ++gitDiffRequest.current;
    gitSelection.current = { path: filePath, staged };
    setGitFile(filePath);
    setGitFileStaged(staged);
    setGitError("");
    if (!sameSelection) {
      setGitDiff("");
      setGitDiffLoading(true);
    }
    try {
      const result = await api<{ diff: string }>(
        `/api/git/diff?path=${encodeURIComponent(filePath)}&staged=${staged}`,
      );
      if (request === gitDiffRequest.current) {
        setGitDiff(result.diff);
        setGitDiffLoading(false);
      }
    } catch (error) {
      if (request !== gitDiffRequest.current) return;
      setGitDiff("");
      setGitDiffLoading(false);
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function loadGitCommit(hash: string) {
    const request = ++gitCommitRequest.current;
    setGitCommitHash(hash);
    setGitCommitDetail(null);
    setGitError("");
    try {
      const detail = await api<{ commit: GitCommit; body: string; patch: string }>(
        `/api/git/commit-detail?hash=${encodeURIComponent(hash)}`,
      );
      if (request === gitCommitRequest.current) setGitCommitDetail(detail);
    } catch (error) {
      if (request === gitCommitRequest.current) setGitError(error instanceof Error ? error.message : String(error));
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
      return true;
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
      return false;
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
    if (addingWorkspace) return;
    setAddingWorkspace(true);
    try {
      const result = await window.vibeHarness.addWorkspace();
      if (result.cancelled || !result.workspace) return;
      if (result.workspaces) setWorkspaces(result.workspaces);
      setStatus(`已添加工作区：${workspaceNames[result.workspace] ?? workspaceName(result.workspace)}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setAddingWorkspace(false);
    }
  }

  async function removeWorkspaceFromList(path: string) {
    if (sameWorkspacePath(path, workspace)) {
      setStatus("请先切换到其他工作区，再从列表移除当前工作区。");
      return;
    }
    if (!window.vibeHarness) {
      setStatus("移除工作区需要桌面宿主提供工作区管理。 ");
      return;
    }
    const name = workspaceNames[path] ?? workspaceName(path);
    if (!window.confirm(`从工作区列表移除“${name}”？会话和磁盘文件都会保留。`)) return;
    try {
      const result = await window.vibeHarness.removeWorkspace(path);
      setWorkspaces(result.workspaces);
      setWorkspaceNames(result.workspaceNames);
      setWorkspaceSessions((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !sameWorkspacePath(key, path)),
      ));
      setWorkspaceMenu(null);
      setStatus(`已从列表移除工作区：${name}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function loadWorkspaceSessions(path: string) {
    if (typeof path !== "string" || !path.trim()) return;
    if (!window.vibeHarness || Object.hasOwn(workspaceSessions, path)
      || loadingWorkspaceSessions.has(path)) return;
    const desktop = window.vibeHarness;
    const revision = workspaceSessionSnapshotGateRef.current.begin(path);
    setLoadingWorkspaceSessions((current) => new Set(current).add(path));
    try {
      const items = await listWorkspaceSessionsForPath(path, (workspacePath) =>
        desktop.listWorkspaceSessions(workspacePath));
      if (workspaceSessionSnapshotGateRef.current.isCurrent(path, revision)) {
        setWorkspaceSessions((current) => ({ ...current, [path]: items }));
      }
    } catch (error) {
      if (workspaceSessionSnapshotGateRef.current.isCurrent(path, revision)) {
        setWorkspaceSessions((current) => ({ ...current, [path]: [] }));
        setStatus(`无法读取工作区对话：${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      setLoadingWorkspaceSessions((current) => {
        const next = new Set(current);
        next.delete(path);
        return next;
      });
    }
  }

  function enterWorkspaceView(nextWorkspace: string) {
    const changed = !sameWorkspacePath(workspaceRef.current, nextWorkspace);
    workspaceRef.current = nextWorkspace;
    setWorkspace(nextWorkspace);
    if (!changed) return;
    const keepPendingComposerMode = pendingComposerModeRef.current;

    // A workspace switch changes the meaning of every session-bound field.
    // Clear the old transcript and active sidebar list in the same render as
    // the new path so a cold server start can never show one workspace's chat
    // under another workspace's heading.
    ++sessionSelectionSequenceRef.current;
    sessionIdRef.current = null;
    setLoadingSessionId(null);
    localStorage.removeItem("vibeharness.session");
    setSession(null);
    setSessions([]);
    setDraftQueueId(null);
    sessionModelRef.current = null;
    setModel(localStorage.getItem("vibeharness.model") ?? "");
    if (!keepPendingComposerMode) {
      composerModeRevisionRef.current += 1;
      composerModeRef.current = "default";
      pendingComposerModeRef.current = false;
      localStorage.removeItem("vibeharness.pendingComposerMode");
      setComposerMode("default");
    }
    setCheckpoints([]);
    setCheckpointLoading(false);
    setCheckpointError("");
    setCheckpointRestoreId(null);
    setContextActionMessage("");
    setContextMenuOpen(false);
    setWorkflowNodeId(null);
    setOpenedSubagentSession(null);
    setStatus("正在打开工作区…");
  }

  async function openWorkspaceSession(path: string, sessionId: string, clickedSummary?: Session) {
    if (sameWorkspacePath(path, workspace) && sessionId === session?.id) return;
    if (sameWorkspacePath(path, workspace)) {
      workspaceSessionSnapshotGateRef.current.begin(path);
      if (clickedSummary) setSessions((items) => mergeWorkspaceSessionSnapshot(items, clickedSummary));
      await selectSession(sessionId, path, undefined, undefined, { summary: clickedSummary });
      return;
    }
    if (!window.vibeHarness) {
      setStatus("打开工作区对话需要桌面宿主提供工作区服务。");
      return;
    }
    ++sessionSelectionSequenceRef.current;
    try {
      const result = await window.vibeHarness.activateWorkspace(path);
      if (result.cancelled) return;
      if (result.workspaces) setWorkspaces(result.workspaces);
      const nextWorkspace = result.workspace ?? path;
      enterWorkspaceView(nextWorkspace);
      if (clickedSummary) {
        setWorkspaceSessions((current) => ({
          ...current,
          [nextWorkspace]: mergeWorkspaceSessionSnapshot(current[nextWorkspace] ?? [], clickedSummary),
        }));
      }
      void loadModels();
      void loadProviders();
      // The clicked row already identifies the target session. Fetch that
      // transcript directly instead of serializing a full list request before
      // the detail request; refresh the lightweight sidebar summaries in the
      // background while the selected chat opens.
      setLoadingWorkspaceSessions((current) => new Set(current).add(nextWorkspace));
      const revision = workspaceSessionSnapshotGateRef.current.begin(nextWorkspace);
      void listWorkspaceSessionsForPath(nextWorkspace, (validPath) =>
        window.vibeHarness!.listWorkspaceSessions(validPath)).then((items) => {
        if (workspaceSessionSnapshotGateRef.current.isCurrent(nextWorkspace, revision)) {
          const snapshot = mergeWorkspaceSessionSnapshot(items, clickedSummary);
          setWorkspaceSessions((current) => ({
            ...current,
            [nextWorkspace]: snapshot,
          }));
          // The active workspace renders `sessions`, while inactive workspaces
          // render their cached `workspaceSessions` entry. The row-click path
          // opens the selected transcript immediately and loads the rest in the
          // background, so update both views when that snapshot arrives or the
          // active workspace remains stuck showing only the clicked row.
          if (sameWorkspacePath(nextWorkspace, workspaceRef.current)) {
            setSessions(snapshot);
          }
        }
      }).catch(() => undefined).finally(() => {
        setLoadingWorkspaceSessions((current) => {
          const next = new Set(current);
          next.delete(nextWorkspace);
          return next;
        });
      });
      await selectSession(sessionId, nextWorkspace, undefined, undefined, { summary: clickedSummary });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function selectWorkflowProfile(profile: WorkflowProfileId) {
    if (!session) return;
    try {
      await api("/api/workflow/selection", {
        method: "POST",
        body: JSON.stringify({ sessionId: session.id, profile }),
      });
      setWorkflowProfile(profile);
      setWorkflowNodeId(null);
      setWorkflowMenuOpen(false);
    } catch (error) {
      setStatus(`无法切换 Agent 类型：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function activateWorkspace(path: string) {
    if (!window.vibeHarness) {
      setStatus("切换工作区需要桌面宿主提供工作区服务。");
      return;
    }
    ++sessionSelectionSequenceRef.current;
    try {
      const result = await window.vibeHarness.activateWorkspace(path);
      if (result.cancelled) return;
      const nextWorkspace = result.workspace ?? path;
      enterWorkspaceView(nextWorkspace);
      if (result.workspaces) setWorkspaces(result.workspaces);
      await refreshSessions(undefined, nextWorkspace);
      void loadModels();
      void loadProviders();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function newChatInWorkspace(path: string) {
    if (sameWorkspacePath(path, workspace)) {
      await createSession(path);
      return;
    }
    if (!window.vibeHarness) {
      setStatus("切换工作区需要桌面宿主提供工作区服务。");
      return;
    }
    ++sessionSelectionSequenceRef.current;
    try {
      const result = await window.vibeHarness.activateWorkspace(path);
      if (result.cancelled) {
        return;
      }
      const nextWorkspace = result.workspace ?? path;
      enterWorkspaceView(nextWorkspace);
      if (result.workspaces) setWorkspaces(result.workspaces);
      void loadModels();
      void loadProviders();
      await createSession(nextWorkspace);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveWorkspaceName(path: string) {
    const name = workspaceRenameDraft.trim();
    if (!name) return;
    try {
      if (!window.vibeHarness) throw new Error("工作区名称需要桌面宿主保存。");
      const names = await window.vibeHarness.setWorkspaceName(path, name);
      setWorkspaceNames(names);
      setWorkspaceToRename(null);
    } catch (error) {
      setStatus(`无法保存工作区名称：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const empty = !session?.messages?.length
    && events.length === 0
    && !busy
    && !toolProgress;
  const persistedToolEvents = useMemo(
    () => buildPersistedTrajectoryRows(session?.messages ?? [], session?.turns ?? [])
      .map((row) => row.event)
      .filter((event) => event.type === "tool_start" || event.type === "tool_result"),
    [session?.messages, session?.turns],
  );
  const chatEvents = useMemo(
    () => removePersistedAssistantDuplicates(
      session?.messages ?? [],
      mergeToolLifecycleEvents(
        combinePersistedAndLiveToolEvents(persistedToolEvents, anchorRunEventsToLatestTurn(
          events,
          session?.messages ?? [],
        ), {
          preferPersistedOutcomes: !busy,
        }),
        { closeUnfinished: !busy },
      ),
    ),
    [busy, events, persistedToolEvents, session?.messages],
  );
  const planProgress = useMemo(() => latestPlanProgress(chatEvents), [chatEvents]);
  const planReplyIndex = useMemo(
    () => latestPlanReplyMessageIndex(session?.messages ?? [], session?.turns ?? []),
    [session?.messages, session?.turns],
  );
  const planReply = planReplyIndex >= 0 ? session?.messages?.[planReplyIndex]?.content : undefined;
  const reviewedPlan = session && planReply
    && reviewedPlanDraft?.sessionId === session.id
    && reviewedPlanDraft.sourcePlan === planReply
    ? reviewedPlanDraft.content
    : planReply;
  const openedSubagentEvents = useMemo(
    () => openedSubagentSession
      ? buildPersistedTrajectoryRows(openedSubagentSession.messages ?? [], openedSubagentSession.turns ?? [])
        .map((row) => row.event)
        .filter((event) => event.type === "tool_start" || event.type === "tool_result")
      : [],
    [openedSubagentSession?.messages, openedSubagentSession?.turns],
  );
  const subagentRunning = openedSubagentSession
    ? (sessionRuns[openedSubagentSession.id] ?? EMPTY_SESSION_RUN).busy
      || subagentRuns.some((run) => run.childSessionId === openedSubagentSession.id && run.status === "running")
    : false;
  const openedSubagentRun = openedSubagentSession
    ? sessionRuns[openedSubagentSession.id] ?? EMPTY_SESSION_RUN
    : EMPTY_SESSION_RUN;
  const subagentChatEvents = useMemo(
    () => removePersistedAssistantDuplicates(
      openedSubagentSession?.messages ?? [],
      mergeToolLifecycleEvents(
        combinePersistedAndLiveToolEvents(openedSubagentEvents, anchorRunEventsToLatestTurn(
          openedSubagentRun.events,
          openedSubagentSession?.messages ?? [],
        ), {
          preferPersistedOutcomes: !openedSubagentRun.busy,
        }),
        { closeUnfinished: !openedSubagentRun.busy },
      ),
    ),
    [openedSubagentEvents, openedSubagentRun.busy, openedSubagentRun.events, openedSubagentSession?.messages],
  );
  const approvalSelection = selectVisibleApproval({
    approvals,
    workspacePath: workspace,
    ...(session?.id === undefined ? {} : { sessionId: session.id }),
    ...(openedSubagentSession?.id === undefined ? {} : { childSessionId: openedSubagentSession.id }),
    sameWorkspacePath,
  });
  const visibleApproval = approvalSelection.approval;
  const activeSubagentCount = subagentRuns.filter(
    (run) => run.parentSessionId === session?.id && run.status === "running",
  ).length;
  const openSearch = () => {
    setSearchQuery("");
    setSearchIndex(0);
    setSearchOpen(true);
  };
  const openWorkspaceFile = (path: string) => {
    setInspector(true);
    setInspectorTab("workspace");
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent("vibe-open-workspace-file", { detail: { path } }));
    }, 0);
  };
  const revealWorkspace = async (path = workspace) => {
    try {
      const error = await window.vibeHarness?.revealWorkspace(path);
      if (error) setStatus(`无法打开工作区目录：${error}`);
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const visualUsage = runMetrics?.usage ?? session?.usage?.latestChat ?? null;
  const liveContextUsage = runMetrics?.contextUsage ?? session?.usage?.contextUsage ?? null;
  const selectedModel = models.find((item) => item.id === model);
  const customModelSelection = /^custom\/([^/]+)\/(.+)$/.exec(model);
  const customModelProfile = customModelSelection
    ? providers.find((item) => item.id === customModelSelection[1])
    : undefined;
  const configuredReasoningEffort = model.startsWith("openai/")
    ? reasoningEfforts[model] ?? openAIReasoningEffort
    : model.startsWith("google/")
      ? reasoningEfforts[model] ?? googleProfile.reasoningEffort ?? ""
      : model.startsWith("anthropic/")
        ? reasoningEfforts[model] ?? anthropicProfile.reasoningEffort ?? ""
        : model.startsWith("deepseek/")
          ? reasoningEfforts[model] ?? deepSeekProfile.reasoningEffort ?? ""
          : customModelProfile && customModelSelection
            ? reasoningEfforts[model] ?? customModelProfile.models.find((item) => item.id === customModelSelection[2])?.reasoningEffort
              ?? customModelProfile.reasoningEffort
              ?? ""
            : reasoningEfforts[model] ?? "";
  const advertisedReasoningEfforts = selectedModel?.reasoningEfforts ?? [];
  const selectedReasoningEffort = advertisedReasoningEfforts.some((level) => level.value === configuredReasoningEffort)
    ? configuredReasoningEffort
    : selectedModel?.recommendedReasoningEffort ?? advertisedReasoningEfforts[0]?.value ?? "";
  const openedSubagentSettings = openedSubagentSession
    ? subagentSettings[openedSubagentSession.id] ?? {}
    : {};
  const subagentEffectiveModel = openedSubagentSettings.model ?? model;
  const subagentEffectiveReasoning = openedSubagentSettings.reasoningEffort
    ?? (openedSubagentSettings.model ? "" : selectedReasoningEffort);
  const parentPermissionForSubagent = subagentInheritedPermission && subagentInheritedPermission.sessionId === openedSubagentSession?.id
    ? subagentInheritedPermission.mode : permissionMode;
  const subagentEffectivePermission = resolveSubagentPermissionMode(openedSubagentSettings.permissionMode, parentPermissionForSubagent);
  const subagentPermissionLabel = translate(subagentEffectivePermission === "read-only"
    ? "main.readOnly"
    : subagentEffectivePermission === "ask"
      ? "main.askEveryTime"
      : subagentEffectivePermission === "auto"
        ? "main.workspaceAuto"
        : "main.fullAccess");
  const subagentPermissionSource = openedSubagentSettings.permissionMode
    ? translate("main.customPermission")
    : translate("main.inheritParentPermission");
  const hasAskRequest = askRequests.some((ask) => ask.sessionId === session?.id);

  const searchRows = useMemo(() => flattenSessionSearchRows(searchResults), [searchResults]);
  const chooseSearchResult = (row: ReturnType<typeof flattenSessionSearchRows>[number]) => {
    setSearchOpen(false);
    setSearchTarget(row.snippet === null
      ? null
      : { sessionId: row.hit.sessionId, messageIndex: row.snippet.messageIndex });
    void selectSession(
      row.hit.sessionId,
      workspace,
      composerModeRevisionRef.current,
      false,
      row.snippet === null ? undefined : { tail: 0 },
    );
  };
  const editUserMessageRef = useRef(editUserMessage);
  editUserMessageRef.current = editUserMessage;
  const renderTimelineEvent = useCallback(
    (event: import("./Chat/toolEvents.js").ToolLifecycleEvent) => <EventCard event={event as AgentEvent} />,
    [],
  );
  const handleEditUserMessage = useCallback(
    (
      messageIndex: number,
      content: string,
      images: readonly { readonly mimeType: string; readonly data: string }[],
    ) => editUserMessageRef.current(messageIndex, content, images),
    [],
  );
  const navItems = [
    ["chat", LuHouse, "nav.chat"], ["architecture", LuWorkflow, "nav.architecture"],
    ["git", LuGitBranch, "nav.git"], ["plugins", LuBlocks, "nav.plugins"],
    ["automation", LuAlarmClock, "nav.automation"], ["settings", LuSettings, "nav.settings"],
  ] as const;

  return <div className="mc-root">
    <AppBackground wallpaper={wallpaper} />
    <header className={`mc-titlebar${window.vibeHarness ? " is-electron" : ""}`}>
      <div className="mc-titlebar__brand"><span className="mc-titlebar__wordmark wordmark">VibeHarness</span></div>
      <div className="mc-titlebar__plugins" />
      {window.vibeHarness && <div className="mc-titlebar__controls">
        <button className="mc-winbtn" title={translate("window.minimize")} aria-label={translate("window.minimize")} onClick={() => window.vibeHarness?.controlWindow("minimize")}><LuMinus size={15} /></button>
        <button className="mc-winbtn" title={translate(maximized ? "window.restore" : "window.maximize")} aria-label={translate(maximized ? "window.restore" : "window.maximize")} onClick={() => window.vibeHarness?.controlWindow("toggle-maximize")}>{maximized ? <LuCopy size={12} /> : <LuSquare size={12} />}</button>
        <button className="mc-winbtn mc-winbtn--close" title={translate("window.close")} aria-label={translate("window.close")} onClick={() => window.vibeHarness?.controlWindow("close")}><LuX size={15} /></button>
      </div>}
    </header>
    <div className="mc-body">
      <nav className="mc-rail" aria-label="主导航">
        {navItems.map(([id, Icon, labelKey]) => {
          const label = translate(labelKey);
          return <button key={id} className="mc-rail__btn" data-active={view === id} title={label} aria-label={label} onClick={() => setView(id)}><Icon size={18} /></button>;
        })}
        <div className="mc-rail__foot"><button className="mc-rail__btn" title={translate("nav.help")} aria-label={translate("nav.help")}><LuCircleHelp size={18} /></button></div>
      </nav>
      <div
        className="mc-columns"
        ref={columnsRef}
        style={{ "--list-w": `${listWidth}px`, "--inspector-w": `${inspectorWidth}px` } as React.CSSProperties}
      >
        <aside className="mc-listcol" style={{ width: "var(--list-w)" }}>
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
          /> : view === "automation" ? <AutomationNavigation /> : view === "git" ? <section className="mc-panel mc-panel--conversations mc-convpanel">
            <div className="mc-convpanel__scroll">
              <div className="mc-convpanel__sectionbar">
                <p className="mc-convpanel__section">{translate("main.workspaceRepos")}</p>
                <button
                  className="mc-convpanel__add-workspace"
                  type="button"
                  title="添加工作区"
                  aria-label="添加工作区"
                  disabled={addingWorkspace}
                  onClick={() => void chooseWorkspace()}
                >
                  <LuFolderPlus size={15} />
                  <span>{translate(addingWorkspace ? "main.selecting" : "main.add")}</span>
                </button>
              </div>
              {(workspaces.length > 0 ? workspaces : workspace ? [workspace] : [])
                .filter((path) => typeof path === "string" && path.trim().length > 0)
                .map((path) => {
                  const active = sameWorkspacePath(path, workspace);
                  const displayName = workspaceNames[path] ?? workspaceName(path);
                  return <div className="mc-convpanel__group" key={workspaceDisclosureKey(path)}>
                    <div
                      className="mc-convpanel__grouprow"
                      data-active={active}
                      onPointerEnter={() => {
                        if (!active) void window.vibeHarness?.prewarmWorkspace(path);
                      }}
                    >
                      <button
                        className="mc-convpanel__groupname"
                        type="button"
                        title={path}
                        aria-label={`切换到工作区仓库 ${displayName}`}
                        aria-current={active ? "true" : undefined}
                        onClick={() => {
                          if (!active) void activateWorkspace(path).then(() => refreshGit());
                        }}
                      >
                        <LuFolder className="mc-convpanel__folder" size={14} />
                        <span className="mc-truncate">{displayName}</span>
                      </button>
                    </div>
                  </div>;
                })}
            </div>
            <div className="session-footer"><img className="avatar" src={emptyLogo} alt="" /><span>VibeHarness</span><button className="icon-btn" title={translate("main.settings")} onClick={() => setView("settings")}><LuSettings size={16} /></button></div>
          </section> : <section className="mc-panel mc-panel--conversations mc-convpanel">
            <div className="mc-convpanel__top">
              <button className="mc-convpanel__new" onClick={() => void createSession()}>
                <LuSquarePen size={14} />
                <span>{translate("chat.newConversation")}</span>
              </button>
            </div>
            <div className="mc-convpanel__scroll">
              <div className="mc-convpanel__sectionbar">
                <p className="mc-convpanel__section">{translate("chat.workspace")}</p>
                <button
                  className="mc-convpanel__add-workspace"
                  type="button"
                  title="添加工作区"
                  aria-label="添加工作区"
                  disabled={addingWorkspace}
                  onClick={() => void chooseWorkspace()}
                >
                  <LuFolderPlus size={15} />
                  <span>{translate(addingWorkspace ? "main.selecting" : "main.add")}</span>
                </button>
              </div>
              {(workspaces.length > 0 ? workspaces : workspace ? [workspace] : [])
                .filter((path) => typeof path === "string" && path.trim().length > 0)
                .map((path) => (
                <WorkspaceDisclosure
                  key={workspaceDisclosureKey(path)}
                  path={path}
                  onExpand={() => {
                    if (!sameWorkspacePath(path, workspace)) void loadWorkspaceSessions(path);
                  }}
                >
                  {({ collapsed, toggle }) => {
                    const active = sameWorkspacePath(path, workspace);
                    // A cross-workspace conversation click opens its transcript
                    // directly and loads the sidebar summaries in the background.
                    // Until that list arrives, the active workspace's cleared
                    // `sessions` array is not evidence that the workspace is empty.
                    // The active list is authoritative even while empty/loading.
                    // Falling back to a cached inactive-workspace snapshot here
                    // can render stale rows which vanish as soon as selection
                    // reconciliation finishes.
                    const groupedSessions = workspaceSessionList(active, sessions, workspaceSessions[path]);
                    return <div className="mc-convpanel__group">
                    <div
                      className="mc-convpanel__grouprow"
                      data-active={active}
                      data-menu={workspaceMenu === path}
                      onPointerEnter={() => {
                        if (!active) void window.vibeHarness?.prewarmWorkspace(path);
                      }}
                    >
                      <button
                        className="mc-convpanel__groupname"
                        type="button"
                        title={path}
                        aria-label={`${collapsed ? "展开" : "折叠"}工作区 ${workspaceNames[path] ?? workspaceName(path)}`}
                        aria-expanded={!collapsed}
                        onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        toggle();
                      }}
                      >
                        <span
                          className="mc-convpanel__groupchevron"
                          data-expanded={!collapsed}
                          aria-hidden="true"
                        >
                          <LuChevronDown className="mc-convpanel__chevron" size={13} />
                        </span>
                        <LuFolder className="mc-convpanel__folder" size={14} />
                        <span className="mc-truncate">
                          {workspaceNames[path] ?? workspaceName(path)}
                        </span>
                        {collapsed && ((loadingWorkspaceSessions.has(path) || (active && !Object.hasOwn(workspaceSessions, path) && groupedSessions.length === 0))
                          ? <span className="mc-convpanel__groupcount" aria-label={translate("main.loadingChats")}><LuLoaderCircle size={11} className="mc-plugin-view__spin" /></span>
                          : groupedSessions.length > 0
                            ? <span className="mc-convpanel__groupcount">{groupedSessions.length}</span>
                            : null)}
                      </button>
                      <span className="mc-convpanel__groupactions">
                        <button
                          className="mc-convpanel__groupbtn"
                          type="button"
                          title={`在 ${workspaceNames[path] ?? workspaceName(path)} 新建对话`}
                          aria-label={`在 ${workspaceNames[path] ?? workspaceName(path)} 新建对话`}
                          onClick={() => void newChatInWorkspace(path)}
                        >
                          <LuSquarePen size={13} />
                        </button>
                        <button
                          className="mc-convpanel__groupbtn"
                          type="button"
                          title="工作区操作"
                          aria-label={`工作区操作：${workspaceNames[path] ?? workspaceName(path)}`}
                          aria-expanded={workspaceMenu === path}
                          onClick={() => setWorkspaceMenu((current) =>
                            current === path ? null : path,
                          )}
                        >
                          <LuEllipsis size={15} />
                        </button>
                      </span>
                      {workspaceMenu === path && (
                        <div
                          className="mc-convpanel__menu"
                          role="menu"
                          aria-label="工作区操作"
                          onKeyDown={(event) => {
                            if (event.key === "Escape") setWorkspaceMenu(null);
                          }}
                        >
                          <button
                            className="mc-convpanel__menuitem"
                            role="menuitem"
                            type="button"
                            onClick={() => {
                              setWorkspaceToRename(path);
                              setWorkspaceRenameDraft(
                                workspaceNames[path] ?? workspaceName(path),
                              );
                              setWorkspaceMenu(null);
                            }}
                          >
                            <LuPencil size={14} />
                            编辑显示名称
                          </button>
                          <div className="mc-convpanel__menusep" />
                          <button
                            className="mc-convpanel__menuitem"
                            role="menuitem"
                            type="button"
                            onClick={() => {
                              setWorkspaceMenu(null);
                              void revealWorkspace(path);
                            }}
                          >
                            <LuFolderOpen size={14} />
                            在资源管理器中打开
                          </button>
                          {!active && <>
                            <div className="mc-convpanel__menusep" />
                            <button
                              className="mc-convpanel__menuitem mc-convpanel__menuitem--danger"
                              role="menuitem"
                              type="button"
                              onClick={() => void removeWorkspaceFromList(path)}
                            >
                              <LuTrash2 size={14} />
                              从工作区列表移除
                            </button>
                          </>}
                        </div>
                      )}
                    </div>
                    <div className="mc-convpanel__collapse" data-open={!collapsed} aria-hidden={collapsed} inert={collapsed || undefined}>
                      <div className="mc-convpanel__collapse-inner">
                        {groupedSessions.length > 0 && <ul className="mc-convpanel__items">
                          {groupedSessions.map((item) => <li className="mc-convpanel__itemrow" key={item.id}>
                            <button
                              className="mc-convpanel__item"
                              type="button"
                              data-active={active && item.id === session?.id}
                              onPointerEnter={() => {
                                if (!active) void window.vibeHarness?.prewarmWorkspace(path);
                                if (hoverPrefetchTimerRef.current !== null) {
                                  window.clearTimeout(hoverPrefetchTimerRef.current);
                                }
                                hoverPrefetchTimerRef.current = window.setTimeout(() => {
                                  hoverPrefetchTimerRef.current = null;
                                  prefetchSession(path, item.id);
                                }, 65);
                              }}
                              onPointerLeave={() => {
                                if (hoverPrefetchTimerRef.current !== null) {
                                  window.clearTimeout(hoverPrefetchTimerRef.current);
                                  hoverPrefetchTimerRef.current = null;
                                }
                              }}
                              onFocus={() => {
                                if (!active) void window.vibeHarness?.prewarmWorkspace(path);
                                prefetchSession(path, item.id);
                              }}
                              onClick={() => {
                                if (hoverPrefetchTimerRef.current !== null) {
                                  window.clearTimeout(hoverPrefetchTimerRef.current);
                                  hoverPrefetchTimerRef.current = null;
                                }
                                void openWorkspaceSession(path, item.id, item);
                              }}
                            >
                              {sessionRuns[item.id]?.busy && <span
                                className="mc-convpanel__statusdot"
                                data-state="running"
                                role="status"
                                aria-label="此会话正在运行"
                                title="此会话正在运行"
                              />}
                              <span className="mc-convpanel__itemtitle">{sessionTitle(item)}</span>
                              <span className="mc-convpanel__itemtime">
                                {formatDate(new Date(item.updatedAt))}
                              </span>
                            </button>
                            <button
                              className="mc-convpanel__rowbtn mc-convpanel__rowbtn--rename"
                              type="button"
                              title={translate("chat.renameSession")}
                              aria-label={`重命名会话：${sessionTitle(item)}`}
                              onClick={() => {
                                sessionWorkspaceRef.current.set(item.id, path);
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
                              onClick={() => {
                                sessionWorkspaceRef.current.set(item.id, path);
                                void branchSession(item);
                              }}
                            >
                              <LuGitBranch size={13} />
                            </button>
                            <button
                              className="mc-convpanel__rowbtn"
                              type="button"
                              title={translate("chat.deleteSession")}
                              aria-label={`删除会话：${sessionTitle(item)}`}
                              onClick={() => {
                                sessionWorkspaceRef.current.set(item.id, path);
                                setDeleteError("");
                                setSessionToDelete(item);
                              }}
                            >
                              <LuTrash2 size={13} />
                            </button>
                          </li>)}
                        </ul>}
                        {!active && loadingWorkspaceSessions.has(path)
                          ? <div className="mc-convpanel__nochats">{translate("main.loadingChats")}</div> : null}
                        {!active && !loadingWorkspaceSessions.has(path) && Object.hasOwn(workspaceSessions, path)
                          && workspaceSessions[path]?.length === 0
                          ? <div className="mc-convpanel__nochats">{translate("main.noChats")}</div> : null}
                        {active && groupedSessions.length === 0 && (loadingWorkspaceSessions.has(path) || !Object.hasOwn(workspaceSessions, path))
                          ? <div className="mc-convpanel__nochats"><LuLoaderCircle size={12} className="mc-plugin-view__spin" /> {translate("main.loadingChats")}</div> : null}
                        {active && groupedSessions.length === 0 && !loadingWorkspaceSessions.has(path) && Object.hasOwn(workspaceSessions, path)
                          ? <div className="mc-convpanel__nochats">{translate("main.noChats")}</div> : null}
                      </div>
                    </div>
                    </div>;
                  }}
                </WorkspaceDisclosure>
              ))}
            </div>
            <div className="session-footer"><img className="avatar" src={emptyLogo} alt="" /><span>VibeHarness</span><button className="icon-btn" title={translate("main.settings")} onClick={() => setView("settings")}><LuSettings size={16} /></button></div>
          </section>}
          <div
            className="mc-listresize"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整会话栏宽度"
            aria-valuemin={panelResizeBounds("list").minimum}
            aria-valuemax={panelResizeBounds("list").maximum}
            aria-valuenow={listWidth}
            tabIndex={0}
            onPointerDown={(event) => startPanelResize("list", event)}
            onPointerMove={movePanelResize}
            onPointerLeave={(event) => event.currentTarget.style.setProperty("--cursor-y", "50%")}
            onPointerUp={endPanelResize}
            onPointerCancel={endPanelResize}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                nudgePanelResize("list", event.key === "ArrowRight" ? 1 : -1);
              }
            }}
          />
        </aside>
        <main className={`mc-panel mc-panel--content${empty ? " mc-panel--content-empty" : ""}`}>
          {view === "chat" ? <>
            <header className="mc-header"><div className="mc-header__bar">
              <div className="mc-header__title"><div className="mc-header__titles"><span className="mc-header__name">{sessionTitle(session)}</span><span className="mc-header__cwd">{workspace || status}</span></div></div>
              <div className="mc-viewtabs" role="tablist" aria-label="主视图">
                <button
                  type="button"
                  className="mc-viewtabs__tab"
                  role="tab"
                  aria-selected={contentTab === "chat"}
                  onClick={() => setContentTab("chat")}
                >{translate("main.chatTab")}</button>
                <button
                  type="button"
                  className="mc-viewtabs__tab"
                  role="tab"
                  aria-selected={contentTab === "trajectory"}
                  onClick={() => setContentTab("trajectory")}
                >{translate("main.trajectoryTab")}</button>
              </div>
              <div className="mc-header__right">
                <div className="mc-header__actions">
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
            {contentTab === "trajectory" ? <TrajectoryView
              events={events as unknown as import("./Chat/toolEvents.js").ToolLifecycleEvent[]}
              messages={session?.messages ?? []}
              turns={session?.turns ?? []}
              compactions={session?.compactions ?? []}
              checkpoints={checkpoints}
              running={busy}
            /> : <div className="mc-chatflow" data-empty={empty}>
              <div className="mc-streamwrap">
                {!empty && <ConversationNavigator
                  messages={session?.messages ?? []}
                  scrollRef={streamRef}
                />}
                <div
                  className="mc-stream"
                  ref={streamRef}
                  onScroll={(event) => {
                    const stream = event.currentTarget;
                    stickToBottomRef.current =
                      stream.scrollHeight - stream.scrollTop - stream.clientHeight < 64;
                  }}
                >
                  <div className="mc-stream__bg">
                    {wallpaper?.enabled && wallpaper.items.find((item) =>
                      item.fileName === wallpaper.active && item.kind === "video") && (
                      <video
                        className="mc-stream__bgvideo"
                        src={wallpaperUrl(wallpaper.active)}
                        autoPlay
                        loop
                        muted
                        playsInline
                      />
                    )}
                  </div>
                  <div className="mc-stream__inner">
                    {session && loadingSessionId === session.id && !(session.messages?.length) ? <div className="mc-empty">
                      <div className="mc-empty__emblem" aria-hidden="true">
                        <span className="mc-empty__orbit" />
                        <img className="mc-empty__logo" src={emptyLogo} alt="" draggable={false} />
                      </div>
                      <div className="mc-empty__copy">
                        <p className="mc-empty__text">{sessionTitle(session)}</p>
                        <span className="empty-description">正在加载对话记录…</span>
                      </div>
                    </div> : empty ? <div className="mc-empty">
                      <div className="mc-empty__emblem" aria-hidden="true">
                        <span className="mc-empty__orbit" />
                        <img className="mc-empty__logo" src={emptyLogo} alt="" draggable={false} />
                      </div>
                      <div className="mc-empty__copy">
                        <p className="mc-empty__text">{translate("chat.emptyTitle")}</p>
                        <span className="empty-description">{translate("chat.emptyDescription")}</span>
                      </div>
                    </div> : <div className="mc-stream__list">
                      {session?.hasMoreBefore && <div className="mc-stream__loadmore">
                        <button
                          type="button"
                          className="mc-stream__loadmorebtn"
                          disabled={loadingFullHistory}
                          onClick={() => void loadFullSessionHistory()}
                        >
                          {loadingFullHistory
                            ? "正在加载完整历史记录…"
                            : `仅展示最近 ${session.messages?.length ?? 0} 条消息（共 ${session.totalMessageCount ?? session.messages?.length ?? 0} 条）· 点击加载全部`}
                        </button>
                      </div>}
                      <ChatTimeline
                        messages={session?.messages ?? []}
                        events={chatEvents}
                        running={busy}
                        renderEvent={renderTimelineEvent}
                        onEditUserMessage={!busy && !contextCompacting
                          ? handleEditUserMessage
                          : undefined}
                      />
                      {busy && toolProgress && (
                        <ToolPreparationCard progress={toolProgress} />
                      )}
                      {busy && !toolProgress && <div className="thinking"><span /> {translate("chat.processing")}</div>}
                    </div>}
                  </div>
                </div>
              </div>
              <div className="mc-composerwrap"><div className="mc-composerstack"><ComposerFrame
                ask={hasAskRequest}
                onDragOver={(event) => {
                  if ([...event.dataTransfer.items].some((item) => item.type.startsWith("image/"))) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                  }
                }}
                onDrop={(event) => {
                  const files = [...event.dataTransfer.files]
                    .filter((file) => file.type.startsWith("image/"));
                  if (!files.length) return;
                  event.preventDefault();
                  void addComposerImages(files);
                }}
              >
                <input
                  ref={imageInputRef}
                  className="mc-image-input"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  onChange={(event) => {
                    if (event.target.files?.length) {
                      void addComposerImages([...event.target.files]);
                    }
                    event.target.value = "";
                  }}
                />
                {composerImages.length > 0 ? <div className="mc-image-attachments">
                  {composerImages.map((image) => <div
                    className="mc-image-attachment"
                    key={image.id}
                    title={image.name}
                  >
                    <img src={image.dataUrl} alt={image.name} />
                    <button
                      type="button"
                      aria-label={`移除图片：${image.name}`}
                      onClick={() => setComposerImages((current) =>
                        current.filter((item) => item.id !== image.id))}
                    ><LuX size={13} /></button>
                  </div>)}
                </div> : null}
                {askRequests
                  .filter((ask) => ask.sessionId === session?.id)
                  .map((ask) => <AskUserCard
                    key={ask.callId}
                    request={ask}
                    onAnswer={answerAsk}
                  />)}
                {session?.queuedPrompts?.length ? <div className="mc-queuedlist mc-queuedlist--recovered">
                  <div className="mc-queuedlist__head">{translate("main.queuedHead")}</div>
                  {session.queuedPrompts.map((prompt) => <div className="mc-queued" key={prompt.id}>
                    <span className="mc-queued__text" title={prompt.text}>{prompt.text}</span>
                    <div className="mc-queued__actions">
                      <button
                        className="mc-queued__action mc-queued__action--steer"
                        type="button"
                        onClick={() => void useQueuedPrompt(prompt)}
                      >{busy ? <><LuCornerDownLeft size={13} />{translate("main.steerInsert")}</> : translate("main.putInComposer")}</button>
                      <button
                        className="mc-queued__action mc-queued__action--danger"
                        type="button"
                        aria-label="删除待发送消息"
                        onClick={() => void discardQueuedPrompt(prompt)}
                      >{translate("main.delete")}</button>
                    </div>
                  </div>)}
                </div> : null}
                {mentionQuery && <div className="mc-mention" role="listbox" aria-label="工作区文件">
                  <div className="mc-mention__head">
                    <LuAtSign size={14} />选择工作区文件
                    <span className="mc-mention__hint">{translate("main.mentionHint")}</span>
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
                  </ul> : <p className="mc-mention__empty">{translate("main.noWorkspaceMatches")}</p>}
                </div>}
                  {slashQuery !== null && <SlashCommandMenu
                  commands={slashSuggestions}
                  skills={slashSkillSuggestions}
                  icons={slashIcons}
                  activeIndex={slashCommandActiveIndex}
                  onActiveIndexChange={setSlashCommandActiveIndex}
                  onSelectCommand={insertSlashSuggestion}
                  onSelectSkill={(skill) => void selectSlashSkill(skill)}
                  ariaLabel="斜杠命令与技能"
                    idPrefix="main"
                />}
                {selectedSlashCommand && <div className="mc-composer__skillrow">
                  <span className="mc-skillchip">
                    {slashIcons[selectedSlashCommand.source]
                      ? <img className="mc-skillchip__icon" src={slashIcons[selectedSlashCommand.source]} alt="" />
                      : <LuBlocks className="mc-skillchip__icon" size={14} />}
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
                    {slashIcons[`skill:${skill.id}`]
                      ? <img className="mc-skillchip__icon" src={slashIcons[`skill:${skill.id}`]} alt="" />
                      : <LuSparkles className="mc-skillchip__icon" size={14} />}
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
                {workspace ? (
                  <div
                    className="mc-composer__context"
                    data-open={projectOpen || branchOpen}
                  >
                    <button
                      className="mc-composer__projpill"
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={projectOpen}
                      title={workspace}
                      onClick={() => {
                        setBranchOpen(false);
                        setProjectOpen((open) => !open);
                      }}
                    >
                      <span className="mc-composer__projicon" aria-hidden="true">
                        <LuFolder size={15} />
                      </span>
                      <span className="mc-composer__projname mc-truncate">
                        {workspaceName(workspace)}
                      </span>
                    </button>
                    {gitStatus?.branch && (
                      <div className="mc-composer__branchwrap">
                        <button
                          className="mc-composer__branch"
                          type="button"
                          aria-haspopup="listbox"
                          aria-expanded={branchOpen}
                          title={`当前分支：${gitStatus.branch}`}
                          onClick={() => {
                            setProjectOpen(false);
                            setBranchOpen((open) => !open);
                            void refreshComposerGit();
                          }}
                        >
                          <LuGitBranch size={15} aria-hidden="true" />
                          <span className="mc-composer__branchname">
                            {gitStatus.branch}
                          </span>
                          <LuChevronDown size={12} aria-hidden="true" />
                        </button>
                        {branchOpen && (
                          <div className="mc-projmenu" role="listbox" aria-label="Git 分支">
                            <div className="mc-projmenu__list">
                              {gitBranches.map((branch) => (
                                <button
                                  className="mc-projmenu__item"
                                  key={branch.name}
                                  type="button"
                                  role="option"
                                  aria-selected={branch.current}
                                  onClick={() => {
                                    setBranchOpen(false);
                                    if (!branch.current) {
                                      void changeGitBranch("switch", branch.name);
                                    }
                                  }}
                                >
                                  <LuGitBranch size={14} />
                                  <span className="mc-truncate">{branch.name}</span>
                                  {branch.current && <LuCheck className="mc-projmenu__check" size={14} />}
                                </button>
                              ))}
                            </div>
                            <div className="mc-projmenu__sep" />
                            <button
                              className="mc-projmenu__item"
                              type="button"
                              onClick={() => {
                                setBranchOpen(false);
                                setBranchDialogOpen(true);
                              }}
                            >
                              <LuGitBranch size={14} />
                              管理分支…
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {projectOpen && (
                      <div className="mc-projmenu" role="menu" aria-label="切换工作区">
                        <div className="mc-projmenu__list">
                          {(workspaces.length ? workspaces : [workspace]).map((path) => (
                            <button
                              className="mc-projmenu__item"
                              key={path}
                              type="button"
                              role="menuitemradio"
                              aria-checked={sameWorkspacePath(path, workspace)}
                              onPointerEnter={() => {
                                if (!sameWorkspacePath(path, workspace)) {
                                  void window.vibeHarness?.prewarmWorkspace(path);
                                }
                              }}
                              onClick={() => {
                                setProjectOpen(false);
                                if (!sameWorkspacePath(path, workspace)) void activateWorkspace(path);
                              }}
                            >
                              <LuFolder size={14} />
                              <span className="mc-truncate">{workspaceName(path)}</span>
                              {sameWorkspacePath(path, workspace) && <LuCheck className="mc-projmenu__check" size={14} />}
                            </button>
                          ))}
                        </div>
                        <div className="mc-projmenu__sep" />
                        <button
                          className="mc-projmenu__item"
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setProjectOpen(false);
                            void chooseWorkspace();
                          }}
                        >
                          <LuFolderPlus size={14} />
                          添加工作区…
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="mc-composer__context">
                    <button
                      className="mc-composer__pickws"
                      type="button"
                      onClick={() => void chooseWorkspace()}
                    >
                      <LuFolder size={14} />
                      选择工作区
                    </button>
                  </div>
                )}
                <textarea
                  className="mc-composer__input"
                  ref={textareaRef}
                  value={draft}
                  aria-expanded={Boolean(mentionQuery) || slashChoiceCount > 0}
                  aria-activedescendant={mentionQuery
                    ? `mention-entry-${mentionActiveIndex}`
                    : slashCommandActiveIndex < slashSuggestions.length
                      ? `slash-command-main-${slashCommandActiveIndex}`
                      : slashCommandActiveIndex < slashChoiceCount
                        ? `slash-skill-main-${slashCommandActiveIndex - slashSuggestions.length}`
                      : undefined}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setDraftCaret(event.target.selectionStart);
                    setDraftQueueId(null);
                    setInputHistoryState(INITIAL_INPUT_HISTORY_STATE);
                    setSlashCommandActiveIndex(0);
                    setMentionQuery(findMentionQuery(
                      event.target.value,
                      event.target.selectionStart,
                    ));
                  }}
                  onClick={(event) => setDraftCaret(event.currentTarget.selectionStart)}
                  onKeyUp={(event) => setDraftCaret(event.currentTarget.selectionStart)}
                  onSelect={(event) => setDraftCaret(event.currentTarget.selectionStart)}
                  onPaste={(event) => {
                    const files = [...event.clipboardData.items]
                      .filter((item) => item.type.startsWith("image/"))
                      .map((item) => item.getAsFile())
                      .filter((file): file is File => file !== null);
                    if (!files.length) return;
                    event.preventDefault();
                    void addComposerImages(files);
                  }}
                  onBlur={() => setMentionQuery(null)}
                  onKeyDown={(event) => {
                    if (!mentionQuery && slashChoiceCount > 0
                      && event.key === "ArrowDown") {
                      event.preventDefault();
                      setSlashCommandActiveIndex((index) =>
                        moveSlashCommandIndex(index, "next", slashChoiceCount),
                      );
                      return;
                    }
                    if (!mentionQuery && slashChoiceCount > 0
                      && event.key === "ArrowUp") {
                      event.preventDefault();
                      setSlashCommandActiveIndex((index) =>
                        moveSlashCommandIndex(index, "previous", slashChoiceCount),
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
                    if ((event.key === "ArrowUp" || event.key === "ArrowDown")
                      && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                      const step = stepInputHistory({
                        direction: event.key === "ArrowUp" ? "up" : "down",
                        history: inputHistory,
                        state: inputHistoryState,
                        draft,
                        selectionStart: event.currentTarget.selectionStart,
                        selectionEnd: event.currentTarget.selectionEnd,
                      });
                      if (step.handled) {
                        event.preventDefault();
                        setDraft(step.nextText);
                        setDraftCaret(step.nextCaret);
                        setDraftQueueId(null);
                        setInputHistoryState(step.nextState);
                        requestAnimationFrame(() =>
                          textareaRef.current?.setSelectionRange(step.nextCaret, step.nextCaret));
                        return;
                      }
                    }
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  placeholder={translate("chat.composerPlaceholder")}
                  rows={3}
                  readOnly={polishing}
                />
                {polishing && <div className="mc-composer__polishlayer" role="status" aria-live="polite">
                  <LuLoaderCircle size={15} className="mc-composer__polishspin" />
                  <span className="mc-composer__polishlabel">{translate("main.polishing")}</span>
                </div>}
                <div className="mc-composer__bar">
                  <div className="mc-composer__left">
                    <div className="mc-pluswrap">
                      <button className="mc-composer__icon" type="button" title="添加附件 / 切换模式"
                        aria-label="添加附件或切换模式" aria-haspopup="menu" aria-expanded={plusMenuOpen}
                        onClick={() => { setPlusFlyout(null); setPlusMenuOpen((current) => !current); }}>
                        <LuPlus size={18} />
                      </button>
                      {plusMenuOpen && <div className="mc-plusmenu" role="menu" aria-label="添加附件与模式">
                        <button className="mc-plusmenu__item" type="button" role="menuitem"
                          disabled={busy || composerImages.length >= MAX_COMPOSER_IMAGES}
                          onClick={() => { setPlusMenuOpen(false); imageInputRef.current?.click(); }}>
                          <LuImagePlus size={15} /><span>{translate("main.addImage")}</span>
                        </button>
                        <button className="mc-plusmenu__item" type="button" role="menuitem" disabled={busy}
                          onClick={() => { setPlusMenuOpen(false); void chooseComposerAttachments("files"); }}>
                          <LuPaperclip size={15} /><span>{translate("main.uploadAttachment")}</span>
                        </button>
                        <button className="mc-plusmenu__item" type="button" role="menuitem" disabled={busy}
                          onClick={() => { setPlusMenuOpen(false); void chooseComposerAttachments("folder"); }}>
                          <LuFolder size={15} /><span>{translate("chat.addFolder")}</span>
                        </button>
                        <div className="mc-plusmenu__divider" />
                        {(["plan", "goal"] as const).map((mode) => <button key={mode}
                          className="mc-plusmenu__item" type="button" role="menuitemradio"
                          aria-checked={composerMode === mode} data-active={composerMode === mode}
                          onClick={() => { toggleSessionComposerMode(mode); setPlusMenuOpen(false); }}>
                          {mode === "plan" ? <LuListChecks size={15} /> : <LuTarget size={15} />}
                          <span>{mode === "plan" ? translate("chat.planMode") : translate("chat.goalMode")}</span>
                          {composerMode === mode && <LuCheck size={14} />}
                        </button>)}
                        <div className="mc-plusmenu__divider" />
                        <div className="mc-plusmenu__row" onMouseEnter={() => setPlusFlyout("plugins")}>
                          <button className="mc-plusmenu__item" type="button" aria-haspopup="menu"
                            aria-expanded={plusFlyout === "plugins"} data-active={plusFlyout === "plugins"}
                            onClick={() => setPlusFlyout(plusFlyout === "plugins" ? null : "plugins")}>
                            <LuPuzzle size={15} /><span>{translate("main.plugins")}</span><LuChevronRight size={14} />
                          </button>
                          {plusFlyout === "plugins" && <div className="mc-plusmenu__flyout" role="menu" aria-label="选择插件命令">
                            <div className="mc-plusmenu__group">{translate("main.pluginCommands", { count: slashCommands.filter(isPluginCommand).length })}</div>
                            {slashCommands.filter(isPluginCommand).slice(0, 12).map((command) => <button
                              className="mc-plusmenu__item" type="button" role="menuitem" key={`${command.source}:${command.name}`}
                              onClick={() => { insertSlashSuggestion(command); setPlusMenuOpen(false); setPlusFlyout(null); }}>
                              <LuPuzzle size={14} /><span>{command.pluginName ?? command.source.slice(7)} · /{command.name}</span>
                            </button>)}
                            {slashCommands.filter(isPluginCommand).length === 0 && <button className="mc-plusmenu__item" type="button"
                              onClick={() => { setPluginCategory("plugins"); setView("plugins"); setPlusMenuOpen(false); }}>{translate("main.browsePlugins")}</button>}
                          </div>}
                        </div>
                        <div className="mc-plusmenu__row" onMouseEnter={() => setPlusFlyout("skills")}>
                          <button className="mc-plusmenu__item" type="button" aria-haspopup="menu"
                            aria-expanded={plusFlyout === "skills"} data-active={plusFlyout === "skills"}
                            onClick={() => setPlusFlyout(plusFlyout === "skills" ? null : "skills")}>
                            <LuSparkles size={15} /><span>{translate("main.skills")}</span><LuChevronRight size={14} />
                          </button>
                          {plusFlyout === "skills" && <div className="mc-plusmenu__flyout" role="menu" aria-label="选择技能">
                            <div className="mc-plusmenu__group">{translate("main.availableSkills", { count: slashSkills.length })}</div>
                            {slashSkills.slice(0, 12).map((skill) => <button className="mc-plusmenu__item" type="button"
                              role="menuitem" key={skill.id} onClick={() => {
                                setPlusMenuOpen(false); setPlusFlyout(null); void selectSlashSkill(skill);
                              }}><LuSparkles size={14} /><span>{skill.name}{skill.installed ? "" : ` · ${translate("main.installAndUse")}`}</span>
                            </button>)}
                            {slashSkills.length === 0 && <button className="mc-plusmenu__item" type="button"
                              onClick={() => { setPluginCategory("skills"); setView("plugins"); setPlusMenuOpen(false); }}>{translate("main.browseSkills")}</button>}
                          </div>}
                        </div>
                      </div>}
                    </div>
                    <div className="mc-composer__accesswrap">
                      <button
                        className="mc-composer__access"
                        type="button"
                        data-mode={permissionMode}
                        aria-haspopup="menu"
                        aria-expanded={permissionMenuOpen}
                        onClick={() => {
                          setWorkflowMenuOpen(false);
                          setPermissionMenuOpen((open) => !open);
                        }}
                      >
                        <LuShieldAlert size={14} />
                        <span className="mc-composer__pilllabel">{{
                          "read-only": "只读",
                          ask: "每次询问",
                          auto: "工作区内自动",
                          full: "完全访问",
                        }[permissionMode]}</span>
                      </button>
                      {permissionMenuOpen && <div className="mc-permmenu" role="menu" aria-label="权限模式">
                        {([
                          ["read-only", "只读", "默认只读；写入或命令需要你逐项批准后才会执行。"],
                          ["ask", "每次询问", "执行写入或终端操作前请求批准。"],
                          ["auto", "工作区内自动", "自动执行工作区文件修改和低风险命令。"],
                          ["full", "完全访问", "自动批准工具操作，包括终端命令。"],
                        ] as const).map(([value, label, description]) => (
                          <button
                            key={value}
                            className="mc-permmenu__item"
                            type="button"
                            role="menuitemradio"
                            aria-checked={permissionMode === value}
                            data-active={permissionMode === value}
                            data-mode={value}
                              onClick={() => void changeParentPermission(value)}
                          >
                            <span className="mc-permmenu__label">{label}</span>
                            <span className="mc-permmenu__desc">{description}</span>
                            {permissionMode === value && <LuCheck className="mc-permmenu__check" size={14} />}
                          </button>
                        ))}
                      </div>}
                    </div>
                    <div className="mc-composer__agentwrap">
                      <button
                        className="mc-composer__access mc-composer__agent"
                        type="button"
                        aria-haspopup="menu"
                        aria-expanded={workflowMenuOpen}
                        onClick={() => {
                          setPermissionMenuOpen(false);
                          setWorkflowMenuOpen((open) => !open);
                        }}
                      >
                        <LuSparkles size={15} />
                        <span className="mc-composer__pilllabel">
                          {workflowOptions.find((item) => item.id === workflowProfile)?.name
                            ?? "标准 Agent"}
                        </span>
                      </button>
                      {workflowMenuOpen && <div className="mc-permmenu mc-agentmenu" role="menu" aria-label="Agent 类型">
                        {workflowOptions.map((option) => (
                          <button
                            key={option.id}
                            className="mc-permmenu__item"
                            type="button"
                            role="menuitemradio"
                            aria-checked={workflowProfile === option.id}
                            data-active={workflowProfile === option.id}
                            onClick={() => void selectWorkflowProfile(option.id)}
                          >
                            <span className="mc-permmenu__label">{option.name}</span>
                            <span className="mc-permmenu__desc">{translate("main.workflowPermission")}</span>
                            {workflowProfile === option.id && <LuCheck className="mc-permmenu__check" size={14} />}
                          </button>
                        ))}
                        <div className="mc-convpanel__menusep" />
                        <button
                          className="mc-permmenu__item mc-agentmenu__manage"
                          type="button"
                          onClick={() => {
                            setWorkflowMenuOpen(false);
                            setView("architecture");
                          }}
                        >{translate("main.manageArchitecture")}</button>
                      </div>}
                    </div>
                    {visibleComposerMode(composerMode, draft) !== "default" && <ComposerModeChip
                      mode={visibleComposerMode(composerMode, draft)}
                      onExit={() => {
                        const typedMode = parseModeSlashCommand(draft);
                        if (typedMode) setDraft(typedMode.task);
                        void persistComposerMode("default");
                      }}
                    />}
                  </div>
                  <div className="mc-composer__right">
                    <div className="mc-composer__ctxwrap">
                      <button
                        className="mc-contextmeter"
                        type="button"
                        aria-label={translate("chat.contextUsage")}
                        aria-expanded={contextMenuOpen}
                        title={translate("chat.contextUsageTitle")}
                        onClick={() => setContextMenuOpen((open) => !open)}
                      >
                        <ContextMeterRing usage={liveContextUsage} />
                      </button>
                      {contextMenuOpen && <ContextPopover
                        usage={liveContextUsage}
                        onClose={() => setContextMenuOpen(false)}
                        compacting={contextCompacting}
                        actionMessage={contextActionMessage}
                        onCompact={() => void compactSessionContext()}
                      />}
                    </div>
                    <ModelSelector
                      models={models}
                      selectedId={model}
                      reasoningEffort={selectedReasoningEffort}
                      onSelect={selectModel}
                      onReasoningEffortChange={changeSelectedReasoning}
                      onManage={() => {
                        setSettingsSection("models");
                        setView("settings");
                      }}
                    />
<button
                      className="mc-composer__icon mc-composer__polish"
                      type="button"
                      title="优化提示词"
                      aria-label="优化提示词"
                      aria-busy={polishing}
                      disabled={!draft.trim() || polishing || busy}
                      onClick={() => void polishDraft()}
                    >{polishing
                      ? <LuLoaderCircle size={15} className="mc-composer__polishspin" />
                      : <LuSparkles size={15} />}</button>
                    {busy && <button
                      className="mc-sendbtn"
                      aria-label={stoppingSessionIds.has(session?.id ?? "") ? "正在停止本轮" : translate("chat.stop")}
                      title={stoppingSessionIds.has(session?.id ?? "") ? "正在停止本轮" : translate("chat.stop")}
                      aria-busy={stoppingSessionIds.has(session?.id ?? "")}
                      disabled={stoppingSessionIds.has(session?.id ?? "")}
                      onClick={() => void stopRun()}
                    >
                      {stoppingSessionIds.has(session?.id ?? "")
                        ? <LuLoaderCircle size={15} className="mc-composer__polishspin" />
                        : <LuSquare size={13} />}
                    </button>}
                    <button
                      className="mc-sendbtn"
                      disabled={!draft.trim() && composerImages.length === 0}
                      onClick={() => void send()}
                      title={translate(busy ? "chat.queue" : "chat.send")}
                      aria-label={translate(busy ? "chat.queue" : "chat.send")}
                    >
                      <LuArrowUp size={17} />
                    </button>
                  </div>
                </div>
              </ComposerFrame><div className="composer-hint">{translate("chat.composerHint")}</div></div></div>
            </div>}
          </> : view === "git" ? <section className="git-view">
            <header className="git-view__header">
              <div>
                <span className="inspector-eyebrow">WORKSPACE SOURCE CONTROL</span>
                <h1>Git</h1>
                <p>{gitStatus?.root ?? workspace}{gitStatus?.upstream ? ` · ${gitStatus.upstream}` : ""}</p>
              </div>
              <div className="git-header-actions">
                <button className="btn-quiet" disabled={gitLoading || !gitStatus?.upstream}
                  onClick={() => setGitConfirmation({ action: "pull" })}>{translate("main.gitPull")}</button>
                <button className="btn-quiet" disabled={gitLoading || gitStatus?.branch === "HEAD"}
                  onClick={() => setGitConfirmation({ action: "push", force: false, step: 1 })}>{translate("main.gitPush")}</button>
                {gitStatus?.upstream && <button className="btn-quiet git-force-push" disabled={gitLoading}
                  onClick={() => setGitConfirmation({ action: "push", force: true, step: 1 })}>{translate("main.gitForcePush")}</button>}
                <button className="btn-quiet" onClick={() => void refreshGit()} disabled={gitLoading}>
                  {gitLoading ? "刷新中…" : "刷新状态"}
                </button>
              </div>
            </header>
            {gitError && <div className="git-error">{gitError}</div>}
            {gitStatus && <>
              <div className="git-summary">
                <div><span>{translate("main.currentBranch")}</span><strong><LuGitBranch size={14} />{gitStatus.branch}{gitStatus.upstream ? ` → ${gitStatus.upstream}` : ""}</strong></div>
                <div><span>{translate("main.changes")}</span><strong>{gitStatus.files.length}</strong></div>
                <div><span>{translate("main.aheadBehind")}</span><strong>{gitStatus.ahead} / {gitStatus.behind}</strong></div>
              </div>
              <div className="git-toolbar">
                <div className="git-tabs" role="tablist" aria-label="Git 视图">
                  <button data-active={gitTab === "changes"} onClick={() => setGitTab("changes")}>{translate("main.changes")}</button>
                  <button data-active={gitTab === "history"} onClick={() => setGitTab("history")}>{translate("main.history")}</button>
                </div>
                <label className="git-branch-select"><LuGitBranch size={13} />
                  <select aria-label="切换分支" value={gitStatus.branch}
                    onChange={(event) => void changeGitBranch("switch", event.target.value)}>
                    {gitBranches.map((branch) => <option key={branch.name} value={branch.name}>{branch.name}</option>)}
                  </select>
                </label>
                <button className="btn-quiet" onClick={() => setBranchDialogOpen(true)}>{translate("main.newBranch")}</button>
              </div>
              {gitTab === "history" ? gitCommitHash ? <section className="git-diff">
                <button className="btn-quiet" onClick={() => {
                  ++gitCommitRequest.current;
                  setGitCommitHash("");
                  setGitCommitDetail(null);
                }}>← {translate("main.history")}</button>
                {gitCommitDetail ? <>
                  <h2>{gitCommitDetail.commit.subject}</h2>
                  <p className="muted-note">{gitCommitDetail.commit.shortHash} · {gitCommitDetail.commit.author}</p>
                  {gitCommitDetail.body && <pre>{gitCommitDetail.body}</pre>}
                  {gitCommitDetail.patch && <GitDiffView patch={gitCommitDetail.patch} />}
                </> : <p className="muted-note">…</p>}
              </section> : <div className="git-history">
                {gitCommits.length === 0 ? <p className="muted-note">{translate("main.noCommits")}</p> : gitCommits.map((commit) => <article className="git-history__item" key={commit.hash}>
                  <code>{commit.shortHash}</code>
                  <button className="git-history__open" onClick={() => void loadGitCommit(commit.hash)}>
                    <strong>{commit.subject}</strong><small>{commit.author} · {formatDate(new Date(commit.timestamp * 1000), { dateStyle: "short", timeStyle: "short" })}</small>
                  </button>
                </article>)}
              </div> : <>
                <section className="git-commitbox">
                  <input aria-label="提交说明" value={commitMessage} maxLength={8_000}
                    onChange={(event) => setCommitMessage(event.target.value)} placeholder="提交说明" />
                  <button className="btn-quiet" disabled={commitMessageGenerating || gitStatus.files.length === 0}
                    onClick={() => void generateGitCommitMessage()}>
                    {commitMessageGenerating ? "生成中…" : "AI 生成"}
                  </button>
                  <button className="btn-primary" disabled={!commitMessage.trim() || !gitStatus.files.some((file) => !file.untracked && file.index.trim())}
                    onClick={() => void createGitCommit()}>{translate("main.commitStaged")}</button>
                </section>
                <div className="git-browser">
                  <section className="git-files">
                    <div className="git-files__heading"><h2>{translate("main.changedFiles")}</h2>
                      <button className="btn-quiet" disabled={!gitStatus.files.length} onClick={() => void stageAllGit()}>{translate("main.stageAll")}</button>
                    </div>
                    {gitStatus.files.length === 0 && <p className="muted-note">{translate("main.cleanWorkspace")}</p>}
                    {([true, false] as const).map((staged) => {
                      const files = gitStatus.files.filter((file) => staged ? !file.untracked && Boolean(file.index.trim()) : Boolean(file.worktree.trim() || file.untracked));
                      if (!files.length) return null;
                      return <div className="vh-git-group" key={String(staged)}>
                        <h3>{translate(staged ? "toolCard.staged" : "toolCard.unstaged")} · {files.length}</h3>
                        {files.map((file) => <div className="git-file-row" key={file.path}>
                        <button className="git-file" data-active={gitFile === file.path && gitFileStaged === staged}
                          onClick={() => void loadGitDiff(file.path, staged)}>
                          <span>{file.path}</span>
                          <small>{file.untracked ? translate("main.untracked") : `${file.index}${file.worktree}`.trim()}</small>
                        </button>
                        {!staged ? <button className="git-file-action" title="暂存文件"
                          onClick={() => void updateGitStage(file.path, true)}>{translate("main.stage")}</button> : null}
                        {staged ? <button className="git-file-action" title="取消暂存"
                          onClick={() => void updateGitStage(file.path, false)}>{translate("main.revert")}</button> : null}
                        {!staged ? <button className="git-file-action git-file-action--danger" title="丢弃工作区更改"
                          onClick={() => setGitConfirmation({ action: "discard", paths: [file.path] })}>{translate("main.discard")}</button> : null}
                      </div>)}
                      </div>;
                    })}
                  </section>
                  <section className="git-diff">
                    <h2>{gitFile || translate("main.diffPreview")}</h2>
                    {gitDiff ? <GitDiffView patch={gitDiff} /> : <p className="muted-note">{gitFile
                      ? gitDiffLoading
                        ? "正在加载差异…"
                        : "此文件暂无可显示的文本差异（可能是二进制文件）。"
                      : "选择一个更改文件以查看差异。"}</p>}
                  </section>
                </div>
              </>}
            </>}
            {gitConfirmation && <div className="git-confirm-backdrop" role="presentation">
              <section className="git-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="git-confirm-title">
                <span className="inspector-eyebrow">{translate("main.confirmGit")}</span>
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
                  <button className="btn-quiet" onClick={() => setGitConfirmation(null)}>{translate("main.cancel")}</button>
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
            onOpenBrowser={(url) => {
              setView("chat");
              openBrowserTab(url);
            }}
            workspace={workspace}
            model={model}
            models={models}
            modelError={openAIModelError}
            openAIController={{
              profile: {
                ...openAIProfile,
                connected: openAI,
                supportsOAuth: true,
                reasoningEffort: openAIReasoningEffort,
                reasoningSummary: openAIReasoningSummary,
              },
              connecting: openAIConnecting,
              error: openAIConnectionError,
              onSignIn: () => login(),
              onSignOut: openAIHandlers.signOut,
              onSaveApiKey: openAIHandlers.saveApiKey,
              onClearApiKey: openAIHandlers.clearApiKey,
              onSaveReasoning: openAIHandlers.saveReasoning,
            }}
            googleController={{
              profile: googleProfile,
              connecting: googleConnecting,
              error: googleError,
              onSignIn: googleHandlers.signIn,
              onSignOut: googleHandlers.signOut,
              onSaveApiKey: googleHandlers.saveApiKey,
              onClearApiKey: googleHandlers.clearApiKey,
              onSaveReasoning: googleHandlers.saveReasoning,
            }}
            anthropicController={{
              profile: anthropicProfile,
              connecting: anthropicConnecting,
              error: anthropicError,
              onSignIn: anthropicHandlers.signIn,
              onSignOut: anthropicHandlers.signOut,
              onSaveApiKey: anthropicHandlers.saveApiKey,
              onClearApiKey: anthropicHandlers.clearApiKey,
              onSaveReasoning: anthropicHandlers.saveReasoning,
            }}
            deepSeekController={{
              profile: deepSeekProfile,
              connecting: false,
              error: deepSeekError,
              onSaveApiKey: deepSeekHandlers.saveApiKey,
              onClearApiKey: deepSeekHandlers.clearApiKey,
              onSaveReasoning: deepSeekHandlers.saveReasoning,
            }}
            theme={theme}
            onTheme={selectTheme}
            wallpaper={wallpaper}
            onWallpaperChange={updateWallpaper}
            onImportWallpaper={importWallpaper}
            onRemoveWallpaper={removeWallpaper}
            onModel={selectModel}
            onRefreshModels={() => void refreshOpenAIModels()}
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
          /> : <section className="feature-view"><div className="feature-icon"><LuWorkflow /></div><h1>{navItems.find(([id]) => id === view)?.[2]}</h1><p>{translate("main.runtimeSettings")}</p></section>}
        </main>
        {inspector && view === "chat" && contentTab === "chat" && <>
          <div
            className="mc-inspresize"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整右侧栏宽度"
            aria-valuemin={panelResizeBounds("inspector").minimum}
            aria-valuemax={panelResizeBounds("inspector").maximum}
            aria-valuenow={inspectorWidth}
            tabIndex={0}
            onPointerDown={(event) => startPanelResize("inspector", event)}
            onPointerMove={movePanelResize}
            onPointerLeave={(event) => event.currentTarget.style.setProperty("--cursor-y", "50%")}
            onPointerUp={endPanelResize}
            onPointerCancel={endPanelResize}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                nudgePanelResize("inspector", event.key === "ArrowRight" ? 1 : -1);
              }
            }}
          />
          <aside className="mc-panel mc-panel--inspector" style={{ width: "var(--inspector-w)" }}>
          <div className="inspector-head">
            <div className="inspector-tabs" role="tablist" aria-label={translate("main.resizeInspector")}>
              {openInspectorTabs.map((tab) => {
                const active = inspectorTab === tab;
                const label = tab === "session" ? "起始页"
                  : tab === "workspace" ? translate("main.workspace")
                    : tab === "browser" ? translate("tool.browser")
                      : tab === "subagents" ? translate("main.subagents")
                        : tab === "plan" ? translate("main.plan")
                          : tab === "goal" ? translate("main.goal")
                            : tab === "sidechat" ? translate("main.sideChat")
                              : translate("main.terminal");
                const TabIcon = tab === "session" ? LuHouse
                  : tab === "workspace" ? LuFolderOpen
                    : tab === "browser" ? LuGlobe
                      : tab === "subagents" ? LuUsers
                        : tab === "plan" ? LuListChecks
                          : tab === "goal" ? LuTarget
                            : tab === "sidechat" ? LuMessageSquare
                              : LuTerminal;
                const canClose = openInspectorTabs.length > 1 || tab !== "session";
                return <div
                  key={tab}
                  className="inspector-tab"
                  role="tab"
                  tabIndex={0}
                  aria-selected={active}
                  data-active={active}
                  onClick={() => setInspectorTab(tab)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setInspectorTab(tab);
                    }
                  }}
                >
                  <TabIcon className="inspector-tab__icon" size={13} aria-hidden="true" />
                  <span className="inspector-tab__title">{label}</span>
                  {tab === "subagents" && activeSubagentCount > 0 && (
                    <span className="inspector-tabs__count">
                      {activeSubagentCount}
                    </span>
                  )}
                  {canClose && <button
                    type="button"
                    className="inspector-tab__close"
                    aria-label={`关闭 ${label}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      closeInspectorTab(tab);
                    }}
                  >
                    <LuX size={12} />
                  </button>}
                </div>;
              })}
              <button
                type="button"
                className="inspector-tab__add"
                title="新建标签页"
                aria-label="新建标签页"
                onClick={() => setInspectorTab("session")}
              >
                <LuPlus size={14} />
              </button>
            </div>
            <button className="icon-btn" title={translate("main.closeInspector")} onClick={() => setInspector(false)}>
              <LuX size={16} />
            </button>
          </div>
          {inspectorTab === "terminal" ? <TerminalPanel workspace={workspace} />
            : inspectorTab === "browser" ? <BrowserPanel
              pendingNavigation={browserPendingNav}
              suspended={!inspector || view !== "chat" || searchOpen || quickOpenOpen}
              onOpenSettings={() => {
                setSettingsSection("browser");
                setView("settings");
              }}
            />
            : inspectorTab === "sidechat" ? <SideChatPanel workspace={workspace} />
            : inspectorTab === "plan" ? <PlanReviewPanel
            plan={reviewedPlan}
            renderPlanContent={(content) => <Markdown content={content} />}
            progress={planProgress}
            busy={busy || contextCompacting}
            onPlanChange={planReply && session ? (content) => setReviewedPlanDraft({
              sessionId: session.id,
              sourcePlan: planReply,
              content,
            }) : undefined}
            onImplement={planReply ? (content) => void implementLatestPlan(content) : undefined}
          /> : inspectorTab === "goal" ? <GoalPanel
            goal={session?.goal}
            busy={busy || contextCompacting}
            editSignal={goalEditSignal}
            onAction={(action, objective) => {
              if (action === "resume") void resumeGoal();
              else void changeGoal(action, objective);
            }}
          /> : inspectorTab === "workspace" ? <WorkspacePanel workspacePath={workspace} /> : inspectorTab === "subagents" ? (
            openedSubagentSession ? <section className="subagent-session-view">
              <header className="subagent-session-view__head">
                <button type="button" className="subagent-session-view__back" onClick={() => setOpenedSubagentSession(null)}>
                  <LuChevronRight size={14} /> {translate("main.subagents")}
                </button>
                <span className="subagent-session-view__title" title={sessionTitle(openedSubagentSession)}>
                  {sessionTitle(openedSubagentSession)}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  title={translate("main.closeSubchat")}
                  aria-label={translate("main.closeSubchat")}
                  onClick={() => setOpenedSubagentSession(null)}
                ><LuX size={15} /></button>
              </header>
              <div className="subagent-session-view__body">
                {askRequests.filter((ask) => ask.sessionId === openedSubagentSession.id).map((ask) => <AskUserCard
                  key={ask.callId}
                  request={ask}
                  onAnswer={answerAsk}
                />)}
                <ChatTimeline
                  messages={openedSubagentSession.messages ?? []}
                  events={subagentChatEvents}
                  running={subagentRunning}
                  renderEvent={(event) => <EventCard event={event as AgentEvent} />}
                />
                {openedSubagentLoading && <div className="subagent-session-view__loading">{translate("main.loadingSubchat")}</div>}
              </div>
              {subagentComposerError && <div className="approval-error subagent-composer__error" role="alert">{subagentComposerError}</div>}
              <div className="mc-composerwrap subagent-composerwrap">
                <ComposerFrame className="subagent-composer">
                  <div className="mc-composer__context" aria-label={translate("main.subagentWorkspace")}>
                    <span className="mc-composer__projpill">
                      <span className="mc-composer__projicon" aria-hidden="true"><LuFolder size={15} /></span>
                      <span className="mc-composer__projname mc-truncate">{workspaceNames[sessionWorkspaceRef.current.get(openedSubagentSession.id) ?? workspace] ?? workspaceName(sessionWorkspaceRef.current.get(openedSubagentSession.id) ?? workspace)}</span>
                    </span>
                  </div>
                  {subagentComposerMode !== "default" && <button className="mc-mode-chip" type="button"
                    title={translate("main.exitSubagentMode")}
                    onClick={() => void persistSubagentComposerMode("default")}>
                    {subagentComposerMode === "plan" ? <LuListChecks size={13} /> : <LuTarget size={13} />}
                    {subagentComposerMode === "plan" ? translate("main.planReadOnly") : translate("main.goal")}<LuX size={12} />
                  </button>}
                  {subagentSelectedCommand && <div className="mc-composer__skillrow">
                    <span className="mc-skillchip">
                      {slashIcons[subagentSelectedCommand.source]
                        ? <img className="mc-skillchip__icon" src={slashIcons[subagentSelectedCommand.source]} alt="" />
                        : <LuPuzzle className="mc-skillchip__icon" size={13} />}
                      {subagentSelectedCommand.pluginName ?? subagentSelectedCommand.name}
                      <button type="button" aria-label={translate("main.removeCommand")} onClick={() => setSubagentSelectedCommand(null)}><LuX size={12} /></button>
                    </span>
                  </div>}
                  {subagentSelectedSkills.length > 0 && <div className="mc-composer__skillrow">
                    {subagentSelectedSkills.map((skill) => <span className="mc-skillchip" key={skill.id}>
                      {slashIcons[`skill:${skill.id}`]
                        ? <img className="mc-skillchip__icon" src={slashIcons[`skill:${skill.id}`]} alt="" />
                        : <LuSparkles className="mc-skillchip__icon" size={14} />}
                      <span className="mc-skillchip__name">{skill.name}</span>
                      <button type="button" aria-label={translate("main.removeSkill", { name: skill.name })} onClick={() => setSubagentSelectedSkills((items) => items.filter((item) => item.id !== skill.id))}><LuX size={12} /></button>
                    </span>)}
                  </div>}
                  {subagentSlashQuery !== null && <SlashCommandMenu
                    commands={subagentSlashSuggestions}
                    skills={subagentSlashSkillSuggestions}
                    icons={slashIcons}
                    activeIndex={subagentSlashActiveIndex}
                    onActiveIndexChange={setSubagentSlashActiveIndex}
                    onSelectCommand={selectSubagentSlashCommand}
                    onSelectSkill={(skill) => void selectSubagentSlashSkill(skill)}
                    ariaLabel={translate("main.subagentCommands")}
                    idPrefix="subagent"
                  />}
                  <textarea
                    ref={subagentTextareaRef}
                    className="mc-composer__input"
                    value={subagentDraft}
                    aria-expanded={subagentSlashQuery !== null && subagentSlashChoiceCount > 0}
                    aria-activedescendant={subagentSlashActiveIndex < subagentSlashSuggestions.length
                      ? `slash-command-subagent-${subagentSlashActiveIndex}`
                      : subagentSlashActiveIndex < subagentSlashChoiceCount
                        ? `slash-skill-subagent-${subagentSlashActiveIndex - subagentSlashSuggestions.length}`
                        : undefined}
                    placeholder={translate("main.continueSubagent")}
                    rows={2}
                    onChange={(event) => {
                      setSubagentDraft(event.target.value);
                      setSubagentDraftCaret(event.target.selectionStart);
                      setSubagentHistoryState(INITIAL_INPUT_HISTORY_STATE);
                      setSubagentSlashActiveIndex(0);
                      setSubagentComposerError("");
                    }}
                    onClick={(event) => setSubagentDraftCaret(event.currentTarget.selectionStart)}
                    onKeyUp={(event) => setSubagentDraftCaret(event.currentTarget.selectionStart)}
                    onSelect={(event) => setSubagentDraftCaret(event.currentTarget.selectionStart)}
                    onKeyDown={(event) => {
                      if (subagentSlashChoiceCount > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                        event.preventDefault();
                        setSubagentSlashActiveIndex((index) => event.key === "ArrowDown"
                          ? moveSlashCommandIndex(index, "next", subagentSlashChoiceCount)
                          : moveSlashCommandIndex(index, "previous", subagentSlashChoiceCount));
                        return;
                      }
                      if (subagentSlashChoiceCount > 0 && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) {
                        event.preventDefault();
                        if (subagentSlashActiveIndex < subagentSlashSuggestions.length) {
                          const command = subagentSlashSuggestions[subagentSlashActiveIndex];
                          if (command) selectSubagentSlashCommand(command);
                        } else {
                          const skill = subagentSlashSkillSuggestions[subagentSlashActiveIndex - subagentSlashSuggestions.length];
                          if (skill) void selectSubagentSlashSkill(skill);
                        }
                        return;
                      }
                      if ((event.key === "ArrowUp" || event.key === "ArrowDown")
                        && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                        const step = stepInputHistory({
                          direction: event.key === "ArrowUp" ? "up" : "down",
                          history: subagentInputHistory,
                          state: subagentHistoryState,
                          draft: subagentDraft,
                          selectionStart: event.currentTarget.selectionStart,
                          selectionEnd: event.currentTarget.selectionEnd,
                        });
                        if (step.handled) {
                          event.preventDefault();
                          setSubagentDraft(step.nextText);
                          setSubagentDraftCaret(step.nextCaret);
                          setSubagentHistoryState(step.nextState);
                          requestAnimationFrame(() =>
                            subagentTextareaRef.current?.setSelectionRange(step.nextCaret, step.nextCaret));
                          return;
                        }
                      }
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void sendSubagentMessage();
                      }
                    }}
                  />
                  <div className="mc-composer__bar">
                    <div className="mc-composer__left">
                      <div className="mc-composer__accesswrap" ref={subagentPermissionMenuRef}>
                        <button className="mc-composer__access" type="button" data-mode={subagentEffectivePermission}
                          aria-haspopup="menu" aria-expanded={subagentPermissionMenuOpen}
                          aria-label={`${translate("main.currentPermission", { permission: subagentPermissionLabel })} · ${subagentPermissionSource}`}
                          title={`${translate("main.currentPermission", { permission: subagentPermissionLabel })} · ${subagentPermissionSource}`}
                          onClick={() => setSubagentPermissionMenuOpen((open) => !open)}>
                          <LuShieldAlert size={14} />
                          <span className="mc-composer__pilllabel">{subagentPermissionLabel}</span>
                          <LuChevronDown size={12} />
                        </button>
                        {subagentPermissionMenuOpen && createPortal(<div ref={subagentPermissionPopupRef}
                          className="mc-permmenu" role="menu" aria-label="子 Agent 权限模式"
                          style={{ position: "fixed", left: subagentPermissionPopupPosition.left,
                            bottom: subagentPermissionPopupPosition.bottom, zIndex: 1100,
                            maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100vh - 24px)", overflowY: "auto" }}>
                          <button className="mc-permmenu__item" type="button" role="menuitemradio"
                            aria-checked={!openedSubagentSettings.permissionMode}
                            onClick={() => void changeSubagentPermission(openedSubagentSession.id, undefined)}>
                            <span className="mc-permmenu__label">{translate("main.defaultPermission")}</span>
                            {!openedSubagentSettings.permissionMode && <LuCheck className="mc-permmenu__check" size={14} />}
                          </button>
                          {([ ["read-only", "只读"], ["ask", "每次询问"], ["auto", "工作区内自动"], ["full", "完全访问"] ] as const).map(([value, label]) =>
                            <button key={value} className="mc-permmenu__item" type="button" role="menuitemradio"
                              aria-checked={openedSubagentSettings.permissionMode === value}
                              onClick={() => void changeSubagentPermission(openedSubagentSession.id, value)}>
                              <span className="mc-permmenu__label">{label}</span>
                              {openedSubagentSettings.permissionMode === value && <LuCheck className="mc-permmenu__check" size={14} />}
                            </button>)}
                        </div>, document.body)}
                      </div>
                          <span className="subagent-composer__inherit">{subagentPermissionSource}</span>
                    </div>
                    <div className="mc-composer__right">
                      {!openedSubagentSettings.model && !openedSubagentSettings.reasoningEffort && <span className="subagent-composer__inherit">{translate("main.inheritModelReasoning")}</span>}
                      {openedSubagentSettings.model && <button type="button" className="subagent-composer__reset"
                        title={translate("main.inheritParentModel")} onClick={() => updateSubagentSettings(openedSubagentSession.id, { model: undefined, reasoningEffort: undefined })}>{translate("main.inheritModel")}</button>}
                      {openedSubagentSettings.reasoningEffort && <button type="button" className="subagent-composer__reset"
                        title={translate("main.inheritParentReasoning")} onClick={() => updateSubagentSettings(openedSubagentSession.id, { reasoningEffort: undefined })}>{translate("main.inheritReasoning")}</button>}
                      <ModelSelector
                        models={models}
                        selectedId={subagentEffectiveModel}
                        reasoningEffort={subagentEffectiveReasoning}
                        onSelect={(nextModel) => updateSubagentSettings(openedSubagentSession.id, { model: nextModel, reasoningEffort: undefined })}
                        onReasoningEffortChange={(effort) => updateSubagentSettings(openedSubagentSession.id, { reasoningEffort: effort })}
                        onManage={() => { setSettingsSection("models"); setView("settings"); }}
                      />
                      {subagentRunning && <button type="button" className="mc-sendbtn" title={stoppingSessionIds.has(openedSubagentSession.id) ? "正在停止子 Agent" : "停止子 Agent"} aria-label={stoppingSessionIds.has(openedSubagentSession.id) ? "正在停止子 Agent" : "停止子 Agent"} aria-busy={stoppingSessionIds.has(openedSubagentSession.id)} disabled={stoppingSessionIds.has(openedSubagentSession.id)} onClick={() => void stopSubagent(openedSubagentSession.id)}>{stoppingSessionIds.has(openedSubagentSession.id) ? <LuLoaderCircle size={15} className="mc-composer__polishspin" /> : <LuSquare size={13} />}</button>}
                      <button type="button" className="mc-sendbtn" title={subagentRunning ? "Steer 子 Agent" : "发送给子 Agent"} aria-label={subagentRunning ? "Steer 子 Agent" : "发送给子 Agent"} disabled={!subagentDraft.trim() && !subagentSelectedCommand && subagentSelectedSkills.length === 0} onClick={() => void sendSubagentMessage()}><LuArrowUp size={17} /></button>
                    </div>
                  </div>
                </ComposerFrame>
              </div>
            </section> : <>
              {openedSubagentLoading && <div className="subagent-session-view__loading">{translate("main.loadingSubchat")}</div>}
            <SubagentsPanel
              runs={subagentRuns.filter((run) => run.parentSessionId === session?.id)}
              onOpen={(id) => void openSubagentSession(id)}
              onStop={(id) => void stopSubagent(id)}
              onSteer={steerSubagent}
              onContinue={continueSubagent}
            />
            </>
          ) : <InspectorHome
            workspace={workspace}
            sessionId={session?.id ?? null}
            provider={selectedModel?.provider ?? model.split("/")[0] ?? ""}
            model={selectedModel?.displayName ?? model}
            contextWindow={selectedModel?.contextWindow ?? null}
            toolCalls={events.filter((event) => event.type === "tool_start").length}
            speed={session?.usage?.bySource.chat.recentSpeed.at(-1) ?? null}
            responseMs={runMetrics?.durationMs ?? null}
            firstTokenMs={runMetrics?.timeToFirstTokenMs ?? null}
            hitRate={session?.usage?.bySource.chat.cacheReported
              && session.usage.bySource.chat.cacheInputTokens > 0
              ? session.usage.bySource.chat.cacheReadTokens
                / session.usage.bySource.chat.cacheInputTokens
              : null}
            inputTokens={runMetrics?.usage.inputTokens ?? session?.usage?.bySource.chat.inputTokens ?? null}
            outputTokens={runMetrics?.usage.outputTokens ?? session?.usage?.bySource.chat.outputTokens ?? null}
            cacheReadTokens={!runMetrics?.estimated && session?.usage?.bySource.chat.cacheReported
              ? session.usage.bySource.chat.cacheReadTokens
              : null}
            cacheWriteTokens={!runMetrics?.estimated && session?.usage?.bySource.chat.cacheReported
              ? session.usage.bySource.chat.cacheWriteTokens
              : null}
            estimated={runMetrics?.estimated ?? false}
            speedSamples={session?.usage?.bySource.chat.recentSpeed ?? []}
            onOpenWorkspace={() => setInspectorTab("workspace")}
            onOpenQuickOpen={() => setQuickOpenOpen(true)}
            onRevealWorkspace={() => void revealWorkspace()}
            onOpenSearch={openSearch}
            onOpenReview={() => setView("git")}
            onOpenSubagents={() => setInspectorTab("subagents")}
            onOpenSideChat={() => { setInspectorTab("sidechat"); setInspector(true); }}
            onOpenTerminal={() => { setInspectorTab("terminal"); setInspector(true); }}
            onOpenBrowser={(url) => openBrowserTab(url)}
          />}
          </aside>
        </>}
      </div>
    </div>
    {branchDialogOpen && <BranchDialog branches={gitBranches} onClose={() => setBranchDialogOpen(false)}
      onChange={changeGitBranch} />}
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
            {translate("main.searchChats")}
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
              placeholder={translate("main.searchPlaceholder")}
            />
            <span className="mc-sesssearch__count">
              {searchLoading ? "…" : searchQuery.trim() ? searchResults.length : "Ctrl+K"}
            </span>
          </div>
          {searchError ? (
            <p className="mc-sesssearch__empty">{translate("main.sessionSearchFailed")}</p>
          ) : searchLoading ? (
            <p className="mc-sesssearch__empty">{translate("main.searchingChats")}</p>
          ) : !searchQuery.trim() ? (
            <p className="mc-sesssearch__empty">
              {translate("main.searchEmptyHint")}
            </p>
          ) : searchResults.length === 0 ? (
            <p className="mc-sesssearch__empty">{translate("main.noMessages")}</p>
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
                      {formatDate(new Date(row.hit.updatedAt))}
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
            <span>{translate("main.searchResultHint")}</span>
          </div>
        </section>
      </div>
    )}
    <QuickOpenDialog
      open={quickOpenOpen}
      onClose={() => setQuickOpenOpen(false)}
      onPick={openWorkspaceFile}
    />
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
          <p>{translate("main.deleteWarning")}</p>
          {deleteError && <p className="git-error" style={{ marginTop: 10 }}>{deleteError}</p>}
          <div className="mc-session-delete-dialog__actions">
            <button className="btn-quiet" disabled={deletingSession} onClick={() => { setDeleteError(""); setSessionToDelete(null); }}>
              取消
            </button>
            <button
              className="btn-danger"
              disabled={deletingSession || (busy && sessionToDelete.id === session?.id)}
              onClick={() => void deleteSession(sessionToDelete)}
            >
              {deletingSession ? "删除中…" : "删除对话"}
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
    {workspaceToRename && (
      <div
        className="mc-sesssearch-backdrop"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setWorkspaceToRename(null);
        }}
      >
        <section
          className="mc-dialog mc-session-delete-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mc-workspace-rename-title"
        >
          <span className="mc-dialog__title" id="mc-workspace-rename-title">
            编辑工作区名称
          </span>
          <p className="mc-workspace-rename-path">{workspaceToRename}</p>
          <input
            className="mc-session-rename-input"
            autoFocus
            maxLength={100}
            value={workspaceRenameDraft}
            onChange={(event) => setWorkspaceRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveWorkspaceName(workspaceToRename);
              if (event.key === "Escape") setWorkspaceToRename(null);
            }}
            aria-label="工作区显示名称"
          />
          <div className="mc-session-delete-dialog__actions">
            <button className="btn-quiet" onClick={() => setWorkspaceToRename(null)}>
              取消
            </button>
            <button
              className="btn-primary"
              disabled={!workspaceRenameDraft.trim()}
              onClick={() => saveWorkspaceName(workspaceToRename)}
            >
              保存
            </button>
          </div>
        </section>
      </div>
    )}
    {visibleApproval && <ApprovalDialog
      approval={visibleApproval}
      workspaceLabel={workspaceNames[visibleApproval.workspacePath ?? workspace]
        ?? workspaceName(visibleApproval.workspacePath ?? workspace)}
      queueCount={approvalSelection.queueCount}
      error={approvalErrors[visibleApproval.approvalId]}
      disabled={approvalActions.has(visibleApproval.approvalId)}
      onDecide={(approved, remember) => void decide(visibleApproval, approved, remember)}
    />}
  </div>;
}

function Metric({ label, value }: { label: string; value: number | string }) {
  const formatted = typeof value === "number" ? formatNumber(value) : value;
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
    return <p className="muted-note">{translate("main.usageHint")}</p>;
  }

  const usedTokens = contextUsage?.usedTokens
    ?? (latest
      ? latest.inputTokens
        + (latest.cacheReadTokens ?? 0)
        + (latest.cacheWriteTokens ?? 0)
      : 0);
  const contextWindow = contextUsage?.contextWindow ?? latest?.contextWindow;
  const ratio = contextWindow
    ? Math.min(1, usedTokens / contextWindow)
    : undefined;

  return (
    <>
      <div className="inspector-row">
        <span>{translate(contextUsage ? "main.estimatedContext" : "main.latestInput")}</span>
        <strong>
          {formatNumber(usedTokens)}
          {contextWindow
            ? ` / ${formatNumber(contextWindow)} Token`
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
            ? "当前模型请求实时估算，分类包含系统提示、工具、Skill 和消息；请求结束后由 Provider 用量校准"
            : "最近请求 Provider 用量"}
        {latest && ` · ${latest.model} · ${formatDate(new Date(latest.timestamp), { dateStyle: "short", timeStyle: "short" })}`}
      </p>
      {latest
        && (latest.cacheReadTokens !== undefined || latest.cacheWriteTokens !== undefined) && (
        <p className="muted-note">
          未缓存输入 {formatNumber(latest.inputTokens)}
          {" · 缓存命中 "}{latest.cacheReadTokens === undefined ? "0" : formatNumber(latest.cacheReadTokens)}
          {" · 缓存写入 "}{latest.cacheWriteTokens === undefined ? "0" : formatNumber(latest.cacheWriteTokens)} Token
        </p>
      )}
    </>
  );
}

function ContextPopover({
  usage,
  onClose,
  onCompact,
  compacting,
  actionMessage,
}: {
  usage: NonNullable<Session["usage"]>["contextUsage"] | null;
  onClose: () => void;
  onCompact: () => void;
  compacting: boolean;
  actionMessage: string;
}) {
  const categories = [
    { key: "system", label: "系统提示词" },
    { key: "tools", label: "系统工具" },
    { key: "skills", label: `Skill（${usage?.skillCount ?? 0}个）` },
    { key: "messages", label: "消息" },
    { key: "other", label: "其他" },
  ] as const;
  const breakdown = usage?.breakdown;
  const values = breakdown ? categories.map((category) => ({
    ...category,
    tokens: breakdown[category.key],
  })).filter((category) => category.key !== "skills" || (usage?.skillCount ?? 0) > 0)
    .filter((category) => category.key !== "other" || category.tokens > 0) : [];
  const used = usage?.usedTokens ?? 0;
  const hasBreakdown = breakdown !== undefined;
  const window = usage?.contextWindow;
  const ratio = window ? Math.min(1, Math.max(0, used / window)) : 0;
  const barBase = Math.max(window ?? 0, used);

  const formatPercent = (tokens: number) => {
    if (!window) return formatContextTokens(tokens);
    const percentage = tokens / window * 100;
    if (percentage > 0 && percentage < 1) return "<1%";
    const rounded = Math.round(percentage * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
  };

  return <div className="mc-ctxpop mc-contextpop" role="dialog" aria-label="上下文用量">
    <div className="mc-ctxpop__head">
      <span className="mc-ctxpop__title">{translate("main.contextUsage")}</span>
      <button className="mc-ctxpop__close" type="button" onClick={onClose} aria-label="关闭">
        <LuX size={13} />
      </button>
    </div>
    <div className="mc-ctxpop__summary">
      <span className="mc-ctxpop__pct">
        {window ? `${Number((ratio * 100).toFixed(1))}%` : "—"}
      </span>
      <span className="mc-ctxpop__nums">
        已使用 {window
          ? `${formatContextTokens(used)} / ${formatContextTokens(window)}`
          : `${formatNumber(used)} tokens`}
      </span>
    </div>
    {hasBreakdown && <>
      <div className="mc-ctxpop__bar" role="presentation">
        {values.map((category) => barBase > 0 && category.tokens > 0
          ? <span
            key={category.key}
            className="mc-ctxpop__seg"
            data-key={category.key}
            style={{ width: `${category.tokens / barBase * 100}%` }}
          />
          : null)}
      </div>
      <ul className="mc-ctxpop__legend">
        {values.map((category) => <li className="mc-ctxpop__row" key={category.key}>
          <i className="mc-ctxpop__dot" data-key={category.key} aria-hidden="true" />
          <span className="mc-ctxpop__label">{category.label}</span>
          <span className="mc-ctxpop__val">{formatPercent(category.tokens)}</span>
        </li>)}
      </ul>
    </>}
    <p className="mc-ctxpop__hint">
      {!hasBreakdown && usage?.source === "usage"
        ? "根据模型最近一次请求用量统计。"
        : usage?.source === "usage"
          ? "压缩会把早期对话折叠成摘要，界面上的历史和会话文件都完整保留。"
          : usage?.source === "estimate"
            ? "当前模型请求实时估算；流式输出期间持续更新，收到 Provider 实报后自动校准。缓存用量仍以 Provider 报告为准。"
            : "根据当前会话消息估算；运行模型请求后会显示提示词、工具与消息分类。"}
    </p>
    {actionMessage && <p className="mc-contextpop__action" role="status" aria-live="polite">{actionMessage}</p>}
    {hasBreakdown && <button className="mc-ctxpop__compact" type="button" onClick={onCompact} disabled={compacting}>
      {compacting ? <LuLoaderCircle className="mc-contextmeter__spin" size={14} /> : <LuMinus size={14} />}
      {compacting ? "正在压缩…" : "立即压缩上下文"}
    </button>}
  </div>;
}

function ContextMeterRing({
  usage,
}: {
  usage: NonNullable<Session["usage"]>["contextUsage"] | null;
}) {
  const circumference = 2 * Math.PI * 7;
  const ratio = usage?.contextWindow
    ? Math.min(1, Math.max(0, usage.usedTokens / usage.contextWindow))
    : 0;
  const level = ratio > 0.9 ? "danger" : ratio > 0.7 ? "warn" : "idle";
  const remaining = usage?.contextWindow ? Math.max(0, usage.contextWindow - usage.usedTokens) : null;
  const title = remaining === null
    ? "上下文剩余量：等待模型窗口信息"
    : `上下文剩余 ${formatContextTokens(remaining)} / ${formatContextTokens(usage!.contextWindow!)}（已用 ${(ratio * 100).toFixed(1)}%）`;
  return <svg className="mc-contextmeter__ring" data-level={level} viewBox="0 0 18 18" role="img" aria-label={title}>
    <circle className="mc-contextmeter__track" cx="9" cy="9" r="7" />
    <circle
      className="mc-contextmeter__usage"
      cx="9"
      cy="9"
      r="7"
      strokeDasharray={circumference}
      strokeDashoffset={circumference * (1 - ratio)}
      transform="rotate(-90 9 9)"
    />
  </svg>;
}

function formatContextTokens(tokens: number): string {
  if (tokens < 1_000) return `${Math.round(tokens)}`;
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k`;
  return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1)}m`;
}

function EventCard({ event, compact = false }: { event: AgentEvent; compact?: boolean }) {
  const type = String(event.type ?? "event");
  if (type === "permission_blocked") {
    return <div className="event-note event-note--permission">
      只读模式已拒绝 {String(event.tool ?? "此操作")}。只读模式不会弹出审批；如需执行，请切换到“每次询问”后重试。
    </div>;
  }
  if (type === "assistant_reasoning_stream") {
    return <ReasoningEventCard text={String(event.text ?? "")} streaming={event.streaming === true} />;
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
  if (type === "file_changed" || type === "plan_updated") return null;
  if (type === "error") {
    const error = event.error as { message?: string; name?: string } | undefined;
    if (error?.name === "AbortError") return <div className="event-note">{translate("main.turnStopped")}</div>;
    return <div className="error-event">{String(error?.message ?? translate("main.runError"))}</div>;
  }
  if (type === "model_fallback") {
    return <div className="event-note">{translate("main.modelUnavailable", { model: String(event.toModel ?? "") })}</div>;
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
    if (phase === "recovered") return <div className="event-note">{translate("main.modelRecovered")}</div>;
    if (phase === "stopped") return <div className="event-note">{translate("main.modelRetryStopped")}</div>;
  }
  return <div className="event-note">{type === "done" ? translate("main.turnComplete") : type === "budget_exhausted" ? translate("main.runError") : type}</div>;
}

const rendererContainer = document.getElementById("root")!;
const hotData = import.meta.hot?.data as { rendererRoot?: Root } | undefined;
const rendererRoot = hotData?.rendererRoot ?? createRoot(rendererContainer);
if (import.meta.hot) import.meta.hot.dispose((data) => { data.rendererRoot = rendererRoot; });
rendererRoot.render(<React.StrictMode><AppErrorBoundary><App /></AppErrorBoundary></React.StrictMode>);
