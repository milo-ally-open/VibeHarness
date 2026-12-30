import "./Renderer/persistentStorage.js";
import { BackgroundJobsPanel } from "./Chat/backgroundJobsPanel.js";
import { ConfirmationHost } from "./Dialogs/confirmationHost.js";
import { requestConfirmation } from "./Dialogs/confirmation.js";
import React, { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ErrorInfo } from "react";
import {
  changedCheckpointFiles,
  type CheckpointEntry,
  type CheckpointFileEntry,
} from "./Chat/checkpointDiff.js";
import { BranchSwitchErrorNotice, type GitBranchFailure } from "./Git/branchSwitchError.js";
import {
  reconcileContextUsage,
  replaceRunContextUsage,
  resolveActiveContextUsage,
  resolveDisplayContextWindow,
} from "./Chat/contextUsage.js";
import { createModelWriteQueue } from "./Models/modelWriteQueue.js";
import { createSessionMutationQueue } from "./Sessions/sessionMutationQueue.js";
import { resolveGitFolderSelection } from "./Git/repositorySelection.js";
import { GitConfirmDialog } from "./Git/confirmDialog.js";
import type { GitManageAction, GitStashItem } from "./Git/managementPanel.js";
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
  LuPaperclip,
  LuListChecks,
  LuTarget,
  LuMessageSquare,
  LuPuzzle,
  LuLoaderCircle,
  LuMinus,
  LuPanelRight,
  LuPencil,
  LuPlay,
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
import { formatDate, formatNumber, translate, translateWorkflowProfileName, useLocale } from "./I18n/i18n.js";
import type { SettingsSection, ThemePreference } from "./Settings/module.js";
import type { BuiltInAccountProfile } from "./Settings/Connections/module.js";
import type { PluginCategory } from "./Plugins/module.js";
import type { WorkflowProfileId } from "./Workflow/module.js";
import { WORKFLOW_PROFILES_CHANGED_EVENT } from "./Workflow/events.js";
import { ComposerFrame, resizeComposerTextarea } from "./Chat/composerFrame.js";
import { flattenSessionSearchRows } from "./Chat/sessionSearchRows.js";
import { combinePersistedAndLiveToolEvents, mergeToolLifecycleEvents, removePersistedAssistantDuplicates } from "./Chat/toolEvents.js";
import { appendCoalescedStreamEvents, createStreamDeltaBatch, type StreamDeltaBatch } from "./Chat/streamDeltaBatch.js";
import { toolPreparingLabel, toolProgressTarget, type ToolProgressSummary } from "./Chat/toolProgress.js";
import type { AgentEvent } from "./Chat/eventCard.js";
import { ComposerModeChip } from "./Chat/composerModeChip.js";
import { attachmentReferences, binaryAttachmentUrl, createPendingComposerFiles, isInlineComposerImage, MAX_FILE_ATTACHMENT_BYTES, type ComposerAttachment, type PendingComposerFile } from "./Chat/composerAttachments.js";
import { useComposerFiles } from "./Chat/useComposerFiles.js";
import { deleteComposerMention, escapeQuotedMentionPath, findMentionStart, mentionHighlight, needsQuotedMention, splitComposerMentions, type WorkspaceMention } from "./Chat/workspaceMention.js";
import { ComposerMentionMirror } from "./Chat/composerMentionMirror.js";
import { WorkspaceFileIcon } from "./Workspace/workspaceFileIcon.js";
import { ApprovalDialog, type ApprovalPrompt } from "./Chat/approvalDialog.js";
import { FullAccessConfirmDialog, type FullAccessTarget } from "./Chat/fullAccessConfirmDialog.js";
import { pendingChildApprovalSessionId, selectVisibleApproval } from "./Chat/approvalSelection.js";
import { ConversationNavigator } from "./Chat/conversationNavigator.js";
import { anchorRunEventsToLatestTurn, shouldShowWorkingIndicator } from "./Chat/messageTurns.js";
import { WorkingIndicator } from "./Chat/workingIndicator.js";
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
  mergeRunMetrics,
  shouldIgnoreRunEventAfterTerminal,
  updateSessionRunState,
  type SessionRunState,
} from "./Chat/sessionRunState.js";
import {
  MAX_COMPOSER_IMAGES,
  prepareComposerImage,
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
  encodeComposerReferences,
  bindSlashSkill,
  type InstalledSlashSkill,
  encodeTypedPluginCommand,
  filterSlashSkills,
  findSlashCommandMatch,
  isPluginCommand,
  insertSlashCommand,
  mergeSlashSkills,
  modeChangesActiveRun,
  moveSlashCommandIndex,
  parseModeSlashCommand,
  parseGoalSlashCommand,
  replaceSlashCommandMatch,
  toggleComposerMode,
  visibleComposerMode,
  resolveComposerModeAfterSessionLoad,
  resolveLearnModeDraftTransition,
  resolveLearnModeSubmissionText,
  resolveModeChipExitDraft,
  type ComposerMode,
  type SlashCommandSuggestion,
  type SlashSkillCatalogEntry,
  type SlashSkillSuggestion,
} from "./Chat/slashCommands.js";
import { SlashCommandMenu } from "./Chat/slashCommandMenu.js";
import { ComposerAddMenu, type ComposerPlugin } from "./Chat/composerAddMenu.js";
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
import { appendQueuedSteerMessage, reconcileQueuedSteerMessage } from "./Chat/steerTimeline.js";
import {
  createWorkspaceSessionSnapshotGate,
  WorkspacePanel,
  listWorkspaceSessionsForPath,
  workspaceSessionList,
  mergeWorkspaceSessionSnapshot,
} from "./Workspace/module.js";
import type { SubagentActivity } from "./Subagents/subagentsPanel.js";
import type { GoalAction, SessionGoal } from "./Inspector/goalPanel.js";
import { latestPlanProgress } from "./Inspector/planProgress.js";
import { readSessionInspectors, sessionInspectorState, writeSessionInspectors } from "./Inspector/sessionInspectorState.js";
import { buildPlanHandoffPrompt, latestPlanReplyMessageIndex } from "./Inspector/planReplyTarget.js";
import { currentPlanStream } from "./Inspector/planStream.js";
import { readReviewedPlan, writeReviewedPlan } from "./Inspector/reviewedPlanStorage.js";
import { ModelSelector } from "./Models/module.js";
import { AppBackground, type WallpaperKind, type WallpaperSettings } from "./Background/module.js";
import {
  DEFAULT_NOTIFICATION_SOUND_SETTINGS,
  normalizeNotificationSoundSettingsClient,
  playNotificationSound,
  shouldPlayRunCompletionSound,
  type NotificationSoundSettings,
} from "./Notifications/module.js";
import type { AskUserCardRequest } from "./Renderer/askUserCard.js";
import type {
  ApprovalRule,
  CommandRisk,
  SubagentProgressEvent,
} from "@vibeharness/agent";
import "./styles.css";
import "./Renderer/renderer.css";

const SettingsContent = lazy(async () => ({
  default: (await import("./Settings/module.js")).SettingsContent,
}));
const SettingsNavigation = lazy(async () => ({
  default: (await import("./Settings/module.js")).SettingsNavigation,
}));
const PluginNavigation = lazy(async () => ({
  default: (await import("./Plugins/module.js")).PluginNavigation,
}));
const PluginView = lazy(async () => ({
  default: (await import("./Plugins/module.js")).PluginView,
}));
const AutomationNavigation = lazy(async () => ({
  default: (await import("./Automations/module.js")).AutomationNavigation,
}));
const AutomationView = lazy(async () => ({
  default: (await import("./Automations/module.js")).AutomationView,
}));
const ArchitectureNavigation = lazy(async () => ({
  default: (await import("./Workflow/module.js")).ArchitectureNavigation,
}));
const ArchitectureView = lazy(async () => ({
  default: (await import("./Workflow/module.js")).ArchitectureView,
}));
const QuickOpenDialog = lazy(async () => ({
  default: (await import("./QuickOpen/quickOpenDialog.js")).QuickOpenDialog,
}));
const ChildAgentChatView = lazy(async () => ({
  default: (await import("./Subagents/childAgentChat.js")).ChildAgentChatView,
}));
const SubagentsPanel = lazy(async () => ({
  default: (await import("./Subagents/subagentsPanel.js")).SubagentsPanel,
}));
const GoalPanel = lazy(async () => ({
  default: (await import("./Inspector/goalPanel.js")).GoalPanel,
}));
const InspectorHome = lazy(async () => ({
  default: (await import("./Inspector/inspectorHome.js")).InspectorHome,
}));
const PlanReviewPanel = lazy(async () => ({
  default: (await import("./Inspector/planProgressPanel.js")).PlanReviewPanel,
}));
const TerminalPanel = lazy(async () => ({
  default: (await import("./Inspector/sideTools.js")).TerminalPanel,
}));
const BrowserPanel = lazy(async () => ({
  default: (await import("./Inspector/browserPanel.js")).BrowserPanel,
}));
const GitDiffView = lazy(async () => ({
  default: (await import("./Git/diffView.js")).GitDiffView,
}));
const BranchDialog = lazy(async () => ({
  default: (await import("./Git/branchDialog.js")).BranchDialog,
}));
const GitChangesPanel = lazy(async () => ({
  default: (await import("./Git/changesPanel.js")).GitChangesPanel,
}));
const GitHistoryPanel = lazy(async () => ({
  default: (await import("./Git/historyPanel.js")).GitHistoryPanel,
}));
const GitManagementPanel = lazy(async () => ({
  default: (await import("./Git/managementPanel.js")).GitManagementPanel,
}));
const AskUserCard = lazy(async () => ({
  default: (await import("./Renderer/askUserCard.js")).AskUserCard,
}));
const ChatTimeline = lazy(async () => ({
  default: (await import("./Chat/messageTimeline.js")).ChatTimeline,
}));
const EventCard = lazy(async () => ({
  default: (await import("./Chat/eventCard.js")).EventCard,
}));
const Markdown = lazy(async () => ({
  default: (await import("./Chat/markdown.js")).Markdown,
}));

function AppRouteLoading({ compact = false }: { readonly compact?: boolean }) {
  return <div className={`mc-route-loading${compact ? " mc-route-loading--compact" : ""}`} role="status" aria-live="polite">
    <LuLoaderCircle className="mc-route-loading__spinner" size={16} />
    <span>{translate("main.loadingView")}</span>
  </div>;
}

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
  mode?: ComposerMode;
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
      model?: string;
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
function applySessionUsageSnapshot(
  current: Session,
  incoming: NonNullable<Session["usage"]>,
  sourceModel?: string,
): Session {
  const { contextUsage: _contextUsage, ...totals } = incoming;
  const resolvedSourceModel = sourceModel
    ?? incoming.contextUsage?.model
    ?? incoming.latestChat?.model
    ?? current.model;
  const contextUsage = reconcileContextUsage(
    current.usage?.contextUsage,
    incoming.contextUsage,
    resolvedSourceModel,
    current.model ?? resolvedSourceModel,
  );
  return { ...current, usage: { ...totals, ...(contextUsage ? { contextUsage } : {}) } };
}

type PermissionMode = "read-only" | "ask" | "auto" | "full";
type SubagentSettings = {
  model?: string;
  reasoningEffort?: string;
  permissionMode?: PermissionMode;
};
type WorkflowOption = { id: WorkflowProfileId; name: string };
type QueuedPrompt = { id: string; text: string; queuedAt: string };
type PendingComposerMessage = {
  id: string;
  sessionId: string;
  text: string;
  mode: ComposerMode;
  images: readonly { readonly mimeType: string; readonly data: string }[];
  queuedPromptId?: string;
};
type MentionQuery = {
  readonly start: number;
  readonly caret: number;
  readonly query: string;
  readonly quoted: boolean;
};

function findMentionQuery(value: string, caret: number): MentionQuery | null {
  const start = findMentionStart(value, caret);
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

type SessionCheckpoint = CheckpointEntry;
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
  if (diagnostic.state === "warm") return translate("mainRuntime.cacheWarm");
  if (diagnostic.state === "cold" && diagnostic.prefixChanged) {
    return translate("mainRuntime.cacheChanged", { segments: diagnostic.changedSegments.join("、") });
  }
  if (diagnostic.state === "cold") return translate("mainRuntime.cacheCold");
  if (diagnostic.reason === "cache_write_without_readback") {
    return translate("mainRuntime.cacheWriteOnly");
  }
  if (diagnostic.reason === "not_reported") return translate("mainRuntime.cacheNotReported");
  if (diagnostic.state === "no_hit") return translate("mainRuntime.cacheNoHit");
  return translate("mainRuntime.cacheUnknown");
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

type SessionRunView = SessionRunState<AgentEvent, ToolProgressSummary, RunMetrics>;
const EMPTY_SESSION_RUN: SessionRunView = {
  busy: false,
  events: [],
  toolProgress: null,
  metrics: null,
  status: "",
};
type WorkspaceFolderItem = {
  readonly id: string;
  readonly alias: string;
  readonly path: string;
};
type WorkspaceDefinitionItem = {
  readonly id: string;
  readonly name: string;
  readonly legacyRoot?: string;
  readonly folders: readonly WorkspaceFolderItem[];
};
type GitRepoSummary = {
  readonly folderId: string;
  readonly alias: string;
  readonly path: string;
  readonly isRepo: boolean;
  readonly branch: string;
  readonly ahead: number;
  readonly behind: number;
  readonly changedCount: number;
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
  constructor(message: string, readonly status: number, readonly code?: string) {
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
  if (!response.ok) throw new ApiResponseError(
    value.code === "git_repository_busy" ? translate("git.repositoryBusy") : value.error ?? `HTTP ${response.status}`,
    response.status,
    typeof value.code === "string" ? value.code : undefined,
  );
  return value as T;
};

function workspaceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function sessionTitle(session: Session | null | undefined): string {
  const title = session?.title?.trim();
  if (title && title !== "新对话") return title;
  return session?.preview
    || session?.messages?.find((message) => message.role === "user")?.content.slice(0, 60)
    || translate("chat.untitledConversation");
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
  const modelWriteQueueRef = useRef(createModelWriteQueue<NonNullable<Session["usage"]>>());
  const sessionMutationsRef = useRef(createSessionMutationQueue());
  const hoverPrefetchTimerRef = useRef<number | null>(null);
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);
  const [loadingFullHistory, setLoadingFullHistory] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [workflowProfile, setWorkflowProfile] = useState<WorkflowProfileId>("standard");
  const [architectureProfile, setArchitectureProfile] = useState<WorkflowProfileId>("standard");
  const [workflowNodeId, setWorkflowNodeId] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<SessionCheckpoint[]>([]);
  const [checkpointLoading, setCheckpointLoading] = useState(false);
  const [checkpointError, setCheckpointError] = useState("");
  const [checkpointRestoreId, setCheckpointRestoreId] = useState<string | null>(null);
  const [checkpointActionError, setCheckpointActionError] = useState<{ id: string; message: string } | null>(null);
  const [requestedWorkspaceDiff, setRequestedWorkspaceDiff] = useState<{
    checkpointId: string;
    path: string;
    nonce: number;
  } | null>(null);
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
  const [workspaceDefinitions, setWorkspaceDefinitions] = useState<Record<string, WorkspaceDefinitionItem>>({});
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>({});
  const [workspaceMenu, setWorkspaceMenu] = useState<string | null>(null);
  const [workspaceToRename, setWorkspaceToRename] = useState<string | null>(null);
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() => {
    const saved = localStorage.getItem("vibeharness.permissionMode");
    return saved === "read-only" || saved === "auto" || saved === "full" ? saved : "ask";
  });

  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [fullAccessConfirmation, setFullAccessConfirmation] = useState<FullAccessTarget | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>(() => {
    const pending = localStorage.getItem("vibeharness.pendingComposerMode");
    return pending === "plan" || pending === "goal" || pending === "learn" ? pending : "default";
  });
  const composerModeRef = useRef<ComposerMode>(composerMode);
  const composerModeRevisionRef = useRef(0);
  // A mode chosen before the first session exists belongs to the composer.
  // Keep it through the initial session-list refresh; otherwise that refresh
  // can replace the user's just-selected mode with the old session's default.
  const pendingComposerModeRef = useRef(composerMode !== "default");
  const [workflowMenuOpen, setWorkflowMenuOpen] = useState(false);
  const [workflowOptions, setWorkflowOptions] = useState<WorkflowOption[]>(() => [
    { id: "standard", name: translate("architecture.standard") },
    { id: "minimal", name: translate("architecture.minimal") },
    { id: "complex", name: translate("architecture.complex") },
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
  const { images: composerImages, attachments: composerAttachments, pending: pendingComposerFiles,
    setImages: setComposerImages, setAttachments: setComposerAttachments, updatePending, finishFile
  } = useComposerFiles(`${normalizeWorkspacePathKey(workspace)}::${session?.id ?? ""}`);
  const [insertedMentions, setInsertedMentions] = useState<string[]>([]);
  const composerTextParts = useMemo(() => splitComposerMentions(draft, insertedMentions), [draft, insertedMentions]);
  const hasInlineMentions = composerTextParts.some((part) => part.reference);
  const attachmentControllers = useRef(new Map<string, AbortController>());
  const uploadingAttachments = pendingComposerFiles.some((file) => file.status === "loading");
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
  const [mentionEntries, setMentionEntries] = useState<WorkspaceMention[]>([]);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [slashCommands, setSlashCommands] = useState<SlashCommandSuggestion[]>([]);
  const [slashSkills, setSlashSkills] = useState<SlashSkillSuggestion[]>([]);
  const [slashIcons, setSlashIcons] = useState<Record<string, string>>({});
  const [slashCommandActiveIndex, setSlashCommandActiveIndex] = useState(0);
  const [selectedSlashCommand, setSelectedSlashCommand] =
    useState<SlashCommandSuggestion | null>(null);
  const [selectedSlashSkills, setSelectedSlashSkills] = useState<SlashSkillSuggestion[]>([]);
  const [selectedComposerPlugins, setSelectedComposerPlugins] = useState<ComposerPlugin[]>([]);
  const [sessionRuns, setSessionRuns] = useState<Record<string, SessionRunView>>({});
  const sessionRunsRef = useRef(sessionRuns);
  sessionRunsRef.current = sessionRuns;
  const [stoppingSessionIds, setStoppingSessionIds] = useState<Set<string>>(() => new Set());
  const currentRun = session ? sessionRuns[session.id] ?? EMPTY_SESSION_RUN : EMPTY_SESSION_RUN;
  const busy = currentRun.busy;
  useEffect(() => {
    if (busy) {
      setProjectOpen(false);
      setBranchOpen(false);
    }
  }, [busy]);
  const [pendingComposerMessages, setPendingComposerMessages] = useState<PendingComposerMessage[]>([]);
  const dispatchingPendingRef = useRef<string | null>(null);
  const openRunRequestsRef = useRef(new Map<string, string>());
  const [runRequestRevision, setRunRequestRevision] = useState(0);
  useEffect(() => {
    if (busy || !session || dispatchingPendingRef.current || openRunRequestsRef.current.has(session.id)) return;
    const next = pendingComposerMessages.find((item) => item.sessionId === session.id);
    if (!next) return;
    dispatchingPendingRef.current = next.id;
    setPendingComposerMessages((items) => items.filter((item) => item.id !== next.id));
    void send({ content: next.text, mode: next.mode, images: next.images, session, preserveComposerDraft: true,
      ...(next.queuedPromptId ? { queuedPromptId: next.queuedPromptId } : {}) })
      .finally(() => {
        dispatchingPendingRef.current = null;
        setPendingComposerMessages((items) => [...items]);
      });
  }, [busy, session, pendingComposerMessages, runRequestRevision]);
  const events = currentRun.events;
  const runMetrics = currentRun.metrics;
  const [status, setStatus] = useState(() => translate("mainRuntime.connecting"));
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
  type InspectorTabId = "session" | "workspace" | "browser" | "subagents" | "plan" | "goal" | "sidechat" | "terminal";
  const inspectorScope = session?.id ?? "";
  const [sessionInspectors, setSessionInspectors] = useState(() => readSessionInspectors(localStorage));
  const scopedInspector = sessionInspectorState(sessionInspectors, inspectorScope);
  const inspector = scopedInspector.visible;
  const openInspectorTabs = scopedInspector.openInspectorTabs;
  const inspectorTab = scopedInspector.inspectorTab;
  const [terminalOwners, setTerminalOwners] = useState<Record<string, string>>({});
  const [workspacePanelOwners, setWorkspacePanelOwners] = useState<Record<string, string>>({});
  useEffect(() => {
    setWorkspacePanelOwners((current) => {
      const opened = openInspectorTabs.includes("workspace");
      if (opened && current[inspectorScope] === workspace) return current;
      if (!opened && !(inspectorScope in current)) return current;
      const next = { ...current };
      if (opened) next[inspectorScope] = workspace;
      else delete next[inspectorScope];
      return next;
    });
  }, [inspectorScope, openInspectorTabs, workspace]);
  useEffect(() => {
    setTerminalOwners((current) => {
      const opened = openInspectorTabs.includes("terminal");
      if (opened && current[inspectorScope] === workspace) return current;
      if (!opened && !(inspectorScope in current)) return current;
      const next = { ...current };
      if (opened) next[inspectorScope] = workspace;
      else delete next[inspectorScope];
      return next;
    });
  }, [inspectorScope, openInspectorTabs, workspace]);
  function setInspector(value: React.SetStateAction<boolean>) {
    setSessionInspectors((current) => {
      const previous = sessionInspectorState(current, inspectorScope);
      return { ...current, [inspectorScope]: { ...previous,
        visible: typeof value === "function" ? value(previous.visible) : value } };
    });
  }
  useLayoutEffect(() => {
    void window.vibeHarness?.browser?.setScope?.(inspectorScope);
  }, [inspectorScope]);
  useEffect(() => { writeSessionInspectors(localStorage, sessionInspectors); }, [sessionInspectors]);
  const [browserPendingNav, setBrowserPendingNav] = useState<{ readonly id: number; readonly url: string; readonly scope: string } | null>(null);
  function setInspectorTab(tab: InspectorTabId) {
    setSessionInspectors((current) => {
      const previous = sessionInspectorState(current, inspectorScope);
      return { ...current, [inspectorScope]: { ...previous, inspectorTab: tab,
        openInspectorTabs: previous.openInspectorTabs.includes(tab)
          ? previous.openInspectorTabs : [...previous.openInspectorTabs, tab] } };
    });
  }
  function openBrowserTab(url?: string) {
    setInspector(true);
    setInspectorTab("browser");
    if (url?.trim()) {
      setBrowserPendingNav({ id: Date.now(), url: url.trim(), scope: inspectorScope });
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
  }, [inspectorScope]);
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
  }, [inspectorScope]);
  function closeInspectorTab(tab: InspectorTabId) {
    setSessionInspectors((current) => {
      const previous = sessionInspectorState(current, inspectorScope);
      const remaining = previous.openInspectorTabs.filter((item) => item !== tab);
      if (!remaining.length) remaining.push("session");
      const fallback = remaining[Math.min(previous.openInspectorTabs.indexOf(tab), remaining.length - 1)] ?? remaining[0]!;
      return { ...current, [inspectorScope]: { ...previous, openInspectorTabs: remaining,
        inspectorTab: previous.inspectorTab === tab ? fallback : previous.inspectorTab } };
    });
  }
  const [goalEditSignal, setGoalEditSignal] = useState(0);
  const [planEditSignal, setPlanEditSignal] = useState(0);
  const [openedSubagentSession, setOpenedSubagentSession] = useState<Session | null>(null);
  const [openedSubagentLoading, setOpenedSubagentLoading] = useState(false);
  const openSubagentRequestSeqRef = useRef(0);
  const [sideChatSession, setSideChatSession] = useState<Session | null>(null);
  const [sideChatLoading, setSideChatLoading] = useState(false);
  const [sideChatError, setSideChatError] = useState("");
  const [sideChatPendingSettings, setSideChatPendingSettings] = useState<SubagentSettings>({});
  const sideChatRequestSeqRef = useRef(0);
  const sideChatIdsByParentRef = useRef<Record<string, string>>((() => {
    try {
      const saved = JSON.parse(localStorage.getItem("vibeharness.sidechatChildren.v1") ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved)
        ? saved as Record<string, string>
        : {};
    } catch { return {}; }
  })());
  const sideChatSessionIdsRef = useRef(new Set(Object.values(sideChatIdsByParentRef.current)));
  const subagentTextFlushTimersRef = useRef(new Map<string, number>());
  const pendingSubagentDeltasRef = useRef(new Map<string, string>());
  const parentSubagentRuns = useMemo(
    () => subagentRuns.filter((run) =>
      run.parentSessionId === session?.id
      && run.roleId !== "sidechat"
      && !sideChatSessionIdsRef.current.has(run.childSessionId)),
    [subagentRuns, session?.id],
  );
  const openSubagentRef = useRef<(id: string) => void>(() => {});
  const stopSubagentRef = useRef<(id: string) => void>(() => {});
  const steerSubagentRef = useRef<(id: string, message: string) => Promise<void>>(async () => {});
  const continueSubagentRef = useRef<(id: string, message: string) => Promise<void>>(async () => {});
  const handleOpenSubagent = useCallback((id: string) => {
    openSubagentRef.current(id);
  }, []);
  const handleStopSubagent = useCallback((id: string) => {
    stopSubagentRef.current(id);
  }, []);
  const handleSteerSubagent = useCallback((id: string, message: string) => steerSubagentRef.current(id, message), []);
  const handleContinueSubagent = useCallback((id: string, message: string) => continueSubagentRef.current(id, message), []);
  const [subagentSettings, setSubagentSettings] = useState<Record<string, SubagentSettings>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("vibeharness.subagentSettings") ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved)
        ? saved as Record<string, SubagentSettings>
        : {};
    } catch { return {}; }
  });
  const subagentPermissionUpdatingRef = useRef(false);
  const [childInheritedPermissions, setChildInheritedPermissions] = useState<Record<string, PermissionMode>>({});
  const [subagentComposerError, setSubagentComposerError] = useState("");
  const [contentTab, setContentTab] = useState<"chat" | "trajectory">(() => initialUiState.contentTab);
  const [view, setView] = useState<string>(() => initialUiState.view);
  const [pluginCategory, setPluginCategory] = useState<PluginCategory>(() => initialUiState.pluginCategory);
  const [pluginDetailId, setPluginDetailId] = useState("");
  const [installedPlugins, setInstalledPlugins] = useState<readonly { id: string; name: string; enabled: boolean }[]>([]);
  useEffect(() => {
    setInstalledPlugins([]);
    if (!workspace) return;
    let active = true;
    let requestId = 0;
    const refresh = (scan = false) => {
      const current = ++requestId;
      void api<{ extensions: { id: string; name: string; enabled: boolean }[] }>(
        scan ? "/api/extensions/refresh" : "/api/extensions",
        scan ? { method: "POST" } : {},
        workspace,
      ).then(({ extensions }) => {
        if (active && current === requestId) setInstalledPlugins(extensions ?? []);
      }).catch(() => undefined);
    };
    const onChange = () => refresh();
    refresh(true);
    window.addEventListener("vibe-harness:extension-discovery-changed", onChange);
    window.addEventListener("vibe-harness:extensions-changed", onChange);
    return () => {
      active = false;
      window.removeEventListener("vibe-harness:extension-discovery-changed", onChange);
      window.removeEventListener("vibe-harness:extensions-changed", onChange);
    };
  }, [workspace]);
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
  const [notificationSound, setNotificationSound] = useState<NotificationSoundSettings>(() => {
    const startup = window.vibeHarness?.getStartupNotificationSound?.();
    if (startup) return normalizeNotificationSoundSettingsClient(startup);
    try {
      const saved = localStorage.getItem("vibeharness.notificationSound");
      if (saved) return normalizeNotificationSoundSettingsClient(JSON.parse(saved) as Partial<NotificationSoundSettings>);
    } catch {
      // Ignore invalid locally stored sound settings.
    }
    return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  });
  const notificationSoundRef = useRef<NotificationSoundSettings>(notificationSound);
  const notificationSoundSaveTimer = useRef<number | null>(null);
  notificationSoundRef.current = notificationSound;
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
  const activeRunAttemptRef = useRef(new Map<string, string>());
  const pendingSessionRefreshRef = useRef(new Set<string>());
  const [maximized, setMaximized] = useState(false);
  const [gitRepos, setGitRepos] = useState<GitRepoSummary[]>([]);
  const [gitWorkspace, setGitWorkspace] = useState("");
  const gitWorkspaceRef = useRef("");
  const [expandedGitWorkspaces, setExpandedGitWorkspaces] = useState<Set<string>>(new Set());
  const [gitRepoCache, setGitRepoCache] = useState<Record<string, GitRepoSummary[]>>({});
  const gitMenuRef = useRef<HTMLDivElement>(null);
  const [gitBranchMenuOpen, setGitBranchMenuOpen] = useState(false);
  const [gitBranchQuery, setGitBranchQuery] = useState("");
  const gitBranchChanging = useRef(false);
  const gitMutationRef = useRef(false);
  const [gitMutationPending, setGitMutationPending] = useState(false);
  const [selectedGitFolderId, setSelectedGitFolderId] = useState("");
  const [composerFolders, setComposerFolders] = useState<Record<string, string>>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem("vibeharness.composer-folders") ?? "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string> : {};
    }
    catch { return {}; }
  });
  const composerFolderKey = session ? `session:${session.id}` : `workspace:${workspace}`;
  const composerFolderOptions = workspaceDefinitions[workspace]?.folders ?? [];
  const composerFolder = composerFolderOptions.find((folder) => folder.id === composerFolders[composerFolderKey])
    ?? composerFolderOptions[0];
  const [composerGitStatus, setComposerGitStatus] = useState<GitStatus | null>(null);
  const [composerGitError, setComposerGitError] = useState<GitBranchFailure | null>(null);
  const [composerGitBranches, setComposerGitBranches] = useState<GitBranch[]>([]);
  const composerGitRequest = useRef(0);
  const composerFolderIdRef = useRef(composerFolder?.id);
  composerFolderIdRef.current = composerFolder?.id;
  const selectedGitFolderIdRef = useRef(selectedGitFolderId);
  selectedGitFolderIdRef.current = selectedGitFolderId;
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitDiff, setGitDiff] = useState("");
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitFile, setGitFile] = useState("");
  const [gitFileStaged, setGitFileStaged] = useState(false);
  const gitDiffRequest = useRef(0);
  const gitSelection = useRef({ path: "", staged: false });
  const gitRefreshRequest = useRef(0);
  const gitRefreshInFlight = useRef(false);
  const [gitError, setGitError] = useState("");
  const [gitBranchFailure, setGitBranchFailure] = useState<GitBranchFailure | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitCommits, setGitCommits] = useState<GitCommit[]>([]);
  const gitCommitsRef = useRef<GitCommit[]>([]);
  gitCommitsRef.current = gitCommits;
  const [gitHistoryMore, setGitHistoryMore] = useState(false);
  const [gitHistoryLoading, setGitHistoryLoading] = useState(false);
  const gitHistoryRequest = useRef(0);
  const [gitCommitDetail, setGitCommitDetail] = useState<{ commit: GitCommit; body: string; patch: string } | null>(null);
  const [gitCommitHash, setGitCommitHash] = useState("");
  const gitCommitRequest = useRef(0);
  const [gitBranches, setGitBranches] = useState<GitBranch[]>([]);
  const [gitAuxTab, setGitAuxTab] = useState<"branches" | "stashes" | null>(null);
  const [gitStashes, setGitStashes] = useState<GitStashItem[]>([]);
  const [gitStashLoading, setGitStashLoading] = useState(false);
  const [gitAmend, setGitAmend] = useState<{ head: string; message: string; error: string } | null>(null);
  const gitStashRequest = useRef(0);
  const [branchDialogOpen, setBranchDialogOpen] = useState(false);
  const [branchDialogError, setBranchDialogError] = useState<GitBranchFailure | null>(null);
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
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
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
  const refreshSessionsRef = useRef<(
    selectId?: string,
    workspacePath?: string,
    options?: { readonly refreshActiveDetail?: boolean },
  ) => Promise<void>>(refreshSessions);
  const refreshSlashCommandsRef = useRef<() => void>(() => {});
  const refreshSlashSkillsRef = useRef<(options?: { readonly refreshCatalog?: boolean }) => void>(() => {});
  const installedSlashSkillsRef = useRef<InstalledSlashSkill[]>([]);
  const officialCatalogSkillsRef = useRef<{
    readonly loaded: boolean;
    readonly entries: readonly SlashSkillCatalogEntry[];
    readonly icons: Record<string, string>;
  }>({ loaded: false, entries: [], icons: {} });
  const communityCatalogSkillsRef = useRef<{
    readonly loaded: boolean;
    readonly entries: readonly SlashSkillCatalogEntry[];
    readonly icons: Record<string, string>;
  }>({ loaded: false, entries: [], icons: {} });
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

  function resolvedThemePreference(): "light" | "dark" {
    if (theme === "light" || theme === "dark") return theme;
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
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
    const body = status === "completed"
      ? translate("notification.completed")
      : status === "aborted"
        ? translate("notification.aborted")
        : translate("notification.failed");
    const bridge = window.vibeHarness;
    if (bridge?.notifyAgentRunEnded) {
      void bridge.notifyAgentRunEnded({
        sessionId,
        workspacePath,
        status,
        theme: resolvedThemePreference(),
        title: "VibeHarness",
        body,
      }).then((shown) => {
        if (shouldPlayRunCompletionSound({ hasDesktopBridge: true, desktopNotificationShown: shown })) {
          void playNotificationSound(notificationSoundRef.current, status);
        }
      }).catch(() => undefined);
      return;
    }
    if (shouldPlayRunCompletionSound({
      hasDesktopBridge: false,
      ...(typeof document === "undefined"
        ? {}
        : {
            visibilityState: document.visibilityState,
            hasFocus: document.hasFocus(),
          }),
    })) {
      void playNotificationSound(notificationSoundRef.current, status);
    }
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
        updateSessionRun(sessionId, (current) => {
          const valid = pending.filter((item) =>
            typeof item.runAttemptId !== "string"
            || typeof current.runAttemptId !== "string"
            || item.runAttemptId === current.runAttemptId);
          return valid.length === 0
            ? current
            : { ...current, events: appendCoalescedStreamEvents(current.events, valid) };
        });
      });
      textDeltaBatchesRef.current.set(sessionId, batch);
    }
    return batch;
  }
  const pendingWorkspaceChatRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionMirrorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    resizeComposerTextarea(textareaRef.current);
  }, [draft]);
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === "undefined") return;
    let width = 0;
    const observer = new ResizeObserver(() => {
      const nextWidth = textarea.getBoundingClientRect().width;
      if (Math.abs(nextWidth - width) < 1) return;
      width = nextWidth;
      resizeComposerTextarea(textarea);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, []);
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
  const inputHistory = collectUserInputHistory(session?.messages ?? [], sentInputHistory);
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
  useEffect(() => {
    setSideChatSession(null);
    setSideChatError("");
  }, [session?.id, workspace]);
  useEffect(() => {
    if (!session?.id || openedSubagentLoading) return;
    const childSessionId = pendingChildApprovalSessionId(approvals, session.id, autoOpenedApprovalRef.current);
    if (!childSessionId) return;
    const pendingChild = approvals.find((approval) => approval.sourceSessionId === childSessionId
      && approval.sessionId === session.id);
    if (!pendingChild) return;
    autoOpenedApprovalRef.current.add(pendingChild.approvalId);
    if (sideChatSession?.id === childSessionId || sideChatSessionIdsRef.current.has(childSessionId)) {
      setInspectorTab("sidechat");
      setInspector(true);
      return;
    }
    if (openedSubagentSession?.id === childSessionId) return;
    setInspectorTab("subagents");
    setInspector(true);
    void openSubagentSession(childSessionId);
  }, [approvals, openedSubagentLoading, openedSubagentSession?.id, sideChatSession?.id, session?.id]);
  const openedSubagentRunning = Boolean(openedSubagentSession
    && ((sessionRuns[openedSubagentSession.id] ?? EMPTY_SESSION_RUN).busy
      || subagentRuns.some((run) => run.childSessionId === openedSubagentSession.id && run.status === "running")));
  const sideChatRunning = Boolean(sideChatSession
    && ((sessionRuns[sideChatSession.id] ?? EMPTY_SESSION_RUN).busy
      || subagentRuns.some((run) => run.childSessionId === sideChatSession.id && run.status === "running")));
  useEffect(() => {
    const runningChildIds = [
      ...(openedSubagentRunning && openedSubagentSession ? [openedSubagentSession.id] : []),
      ...(sideChatRunning && sideChatSession && sideChatSession.id !== openedSubagentSession?.id
        ? [sideChatSession.id]
        : []),
    ];
    if (runningChildIds.length === 0) return;
    let active = true;
    let timer: number | null = null;
    const scheduleNext = () => {
      if (!active) return;
      timer = window.setTimeout(() => void refreshRunningChildren(), 2_500);
    };
    const refreshRunningChildren = async () => {
      if (!active) return;
      if (document.visibilityState !== "visible") {
        scheduleNext();
        return;
      }
      await Promise.all(runningChildIds.map(async (childSessionId) => {
        const childWorkspace = sessionWorkspaceRef.current.get(childSessionId) ?? workspace;
        try {
          const result = await api<{ session: Session }>(
            `/api/sessions/${encodeURIComponent(childSessionId)}?tail=${DEFAULT_SESSION_MESSAGE_TAIL}`,
            {},
            childWorkspace,
          );
          if (!active) return;
          sessionCacheRef.current.set(childWorkspace, childSessionId, result.session, DEFAULT_SESSION_MESSAGE_TAIL);
          setOpenedSubagentSession((current) =>
            current?.id === childSessionId ? result.session : current);
          setSideChatSession((current) =>
            current?.id === childSessionId ? result.session : current);
        } catch {
          // Keep the last readable transcript if a background refresh fails.
        }
      }));
      scheduleNext();
    };
    scheduleNext();
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [openedSubagentSession?.id, openedSubagentRunning, sideChatSession?.id, sideChatRunning, workspace]);
  useEffect(() => window.vibeHarness?.onNotificationSession((target) =>
    notificationSessionHandlerRef.current(target)), []);
  useEffect(() => {
    setSelectedSlashCommand(null);
    setSelectedSlashSkills([]);
    setSelectedComposerPlugins([]);
    setInputHistoryState(INITIAL_INPUT_HISTORY_STATE);
  }, [session?.id]);

  useEffect(() => {
    const requestedSession = new URL(window.location.href).searchParams.get("vibeharnessSession");
    if (requestedSession) {
      const url = new URL(window.location.href);
      url.searchParams.delete("vibeharnessSession");
      window.history.replaceState(null, "", url);
    }
    void api<{ id?: string; name?: string; folders?: WorkspaceFolderItem[] }>("/api/workspace/folders")
      .then((info) => {
        const activeId = info.id?.trim();
        if (activeId && Array.isArray(info.folders) && info.folders.length > 0) {
          const def: WorkspaceDefinitionItem = {
            id: activeId,
            name: info.name?.trim() || info.folders[0]!.alias,
            folders: info.folders,
          };
          setWorkspaceDefinitions((current) => ({ ...current, [activeId]: def }));
          setWorkspaceNames((current) => ({ ...current, [activeId]: def.name }));
          workspaceRef.current = activeId;
          setWorkspace(activeId);
          if (!window.vibeHarness) setWorkspaces([activeId]);
          void refreshSessions(requestedSession ?? undefined, activeId);
          return;
        }
        return api<{ path: string }>("/api/workspace").then(({ path }) => {
          workspaceRef.current = path;
          setWorkspace(path);
          if (!window.vibeHarness) setWorkspaces([path]);
          void refreshSessions(requestedSession ?? undefined, path);
        });
      })
      .catch(() => api<{ path: string }>("/api/workspace")
        .then(({ path }) => {
          workspaceRef.current = path;
          setWorkspace(path);
          if (!window.vibeHarness) setWorkspaces([path]);
          void refreshSessions(requestedSession ?? undefined, path);
        })
        .catch(() => {
          void refreshSessions(requestedSession ?? undefined);
        }));
    let commandsRetryTimer: number | null = null;
    let commandsMounted = true;
    const refreshSlashCommands = (attempt = 0) => {
      if (commandsRetryTimer !== null) {
        window.clearTimeout(commandsRetryTimer);
        commandsRetryTimer = null;
      }
      const activeWorkspace = workspaceRef.current || undefined;
      void api<{ commands: SlashCommandSuggestion[] }>("/api/commands", {}, activeWorkspace)
        .then(({ commands }) => {
          if (commandsMounted) setSlashCommands(commands);
        })
        .catch(() => {
          if (!commandsMounted || attempt >= 3) return;
          const delays = [600, 1500, 3000];
          commandsRetryTimer = window.setTimeout(() => refreshSlashCommands(attempt + 1), delays[attempt] ?? 3000);
        });
    };
    refreshSlashCommandsRef.current = () => refreshSlashCommands(0);
    const handleExtensionsChanged = () => {
      refreshSlashCommands();
      refreshSlashSkillsRef.current({ refreshCatalog: true });
    };
    const handleSkillsChanged = () => {
      refreshSlashSkillsRef.current();
    };
    refreshSlashCommands();
    const refreshWorkflowProfiles = () => {
      void api<{ profiles: WorkflowOption[] }>("/api/workflow/profiles")
        .then(({ profiles }) => setWorkflowOptions(profiles))
        .catch(() => undefined);
    };
    const handleWorkflowProfilesChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ profiles?: WorkflowOption[] }>).detail;
      if (Array.isArray(detail?.profiles)) {
        const nextProfiles = detail.profiles.map(({ id, name }) => ({ id, name }));
        setWorkflowOptions(nextProfiles);
        setWorkflowProfile((current) => nextProfiles.some((item) => item.id === current) ? current : "standard");
        return;
      }
      refreshWorkflowProfiles();
    };
    refreshWorkflowProfiles();
    window.addEventListener("vibe-harness:extensions-changed", handleExtensionsChanged);
    window.addEventListener("vibe-harness:skills-changed", handleSkillsChanged);
    window.addEventListener(WORKFLOW_PROFILES_CHANGED_EVENT, handleWorkflowProfilesChanged);
    void loadModels();
    void loadProviders();
    void window.vibeHarness?.listWorkspaces().then(setWorkspaces).catch(() => undefined);
    void window.vibeHarness?.listWorkspaceDefinitions?.()
      .then((defs) => {
        if (!Array.isArray(defs)) return;
        setWorkspaceDefinitions(Object.fromEntries(defs.map((item) => [item.id, item])));
        setWorkspaceNames((current) => ({
          ...Object.fromEntries(defs.map((item) => [item.id, item.name])),
          ...current,
        }));
      })
      .catch(() => undefined);
    void window.vibeHarness?.getWorkspaceNames()
      .then(setWorkspaceNames)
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
      commandsMounted = false;
      if (commandsRetryTimer !== null) window.clearTimeout(commandsRetryTimer);
      window.removeEventListener("vibe-harness:extensions-changed", handleExtensionsChanged);
      window.removeEventListener("vibe-harness:skills-changed", handleSkillsChanged);
      window.removeEventListener(WORKFLOW_PROFILES_CHANGED_EVENT, handleWorkflowProfilesChanged);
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
    const childIds = [
      ...(openedSubagentSession?.id ? [openedSubagentSession.id] : []),
      ...(sideChatSession?.id && sideChatSession.id !== openedSubagentSession?.id
        ? [sideChatSession.id]
        : []),
    ];
    if (childIds.length === 0) return;
    let cancelled = false;
    void Promise.all(childIds.map(async (id) => {
      try {
        const result = await api<{ inheritedPermissionMode: PermissionMode }>(
          `/api/sessions/${encodeURIComponent(id)}/child-permission`,
          {},
          sessionWorkspaceRef.current.get(id) ?? workspace,
        );
        if (!cancelled) {
          setChildInheritedPermissions((current) =>
            current[id] === result.inheritedPermissionMode
              ? current
              : { ...current, [id]: result.inheritedPermissionMode });
        }
      } catch {
        // Preserve existing permission state if lookup fails transiently.
      }
    }));
    return () => { cancelled = true; };
  }, [openedSubagentSession?.id, sideChatSession?.id, permissionMode, workspace]);

  useEffect(() => {
    if (!inspector || inspectorTab !== "sidechat" || view !== "chat") return;
    if (!session?.id) {
      setSideChatSession(null);
      setSideChatLoading(false);
      return;
    }
    if (sideChatSession) return;
    void ensureSideChatSession(session.id, workspace);
  }, [inspector, inspectorTab, view, session?.id, sideChatSession, workspace]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".mc-pluswrap")) {
        setPlusMenuOpen(false);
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
    let skillsSequence = 0;
    let officialSequence = 0;
    let communitySequence = 0;
    let skillsRetryTimer: number | null = null;
    let officialRetryTimer: number | null = null;
    const activeWorkspace = workspace || undefined;

    const commitSlashSkills = () => {
      if (cancelled) return;
      setSlashIcons({
        ...officialCatalogSkillsRef.current.icons,
        ...communityCatalogSkillsRef.current.icons,
      });
      setSlashSkills(mergeSlashSkills({
        installedSkills: installedSlashSkillsRef.current,
        officialEntries: officialCatalogSkillsRef.current.entries,
        communityEntries: communityCatalogSkillsRef.current.entries,
      }));
    };

    const refreshInstalledSkills = (attempt = 0) => {
      if (skillsRetryTimer !== null) {
        window.clearTimeout(skillsRetryTimer);
        skillsRetryTimer = null;
      }
      const sequence = ++skillsSequence;
      void api<{ skills: InstalledSlashSkill[] }>(
        "/api/skills",
        {},
        activeWorkspace,
      ).then(({ skills }) => {
        if (cancelled || sequence !== skillsSequence) return;
        installedSlashSkillsRef.current = skills;
        commitSlashSkills();
      }).catch(() => {
        if (cancelled || sequence !== skillsSequence || attempt >= 3) return;
        const delays = [600, 1500, 3000];
        skillsRetryTimer = window.setTimeout(() => refreshInstalledSkills(attempt + 1), delays[attempt] ?? 3000);
      });
    };

    const refreshOfficialCatalog = (attempt = 0) => {
      if (officialRetryTimer !== null) {
        window.clearTimeout(officialRetryTimer);
        officialRetryTimer = null;
      }
      const sequence = ++officialSequence;
      void api<{
        entries: SlashSkillCatalogEntry[];
        icons?: Record<string, string>;
      }>("/api/marketplace", {}, activeWorkspace).then(({ entries, icons }) => {
        if (cancelled || sequence !== officialSequence) return;
        officialCatalogSkillsRef.current = {
          loaded: true,
          entries: entries.map((entry) => ({ ...entry })),
          icons: icons ?? {},
        };
        commitSlashSkills();
      }).catch(() => {
        if (cancelled || sequence !== officialSequence || attempt >= 2) return;
        const delays = [800, 2000];
        officialRetryTimer = window.setTimeout(() => refreshOfficialCatalog(attempt + 1), delays[attempt] ?? 2000);
      });
    };

    const refreshCommunityCatalog = () => {
      const sequence = ++communitySequence;
      void api<{
        entries: SlashSkillCatalogEntry[];
        icons?: Record<string, string>;
      }>("/api/marketplace?channel=community", {}, activeWorkspace).then(({ entries, icons }) => {
        if (cancelled || sequence !== communitySequence) return;
        communityCatalogSkillsRef.current = {
          loaded: true,
          entries: entries.map((entry) => ({ ...entry, channel: "community" as const })),
          icons: icons ?? {},
        };
        commitSlashSkills();
      }).catch(() => undefined);
    };

    const loadSlashSkills = (options?: { readonly refreshCatalog?: boolean }) => {
      refreshInstalledSkills(0);
      if (options?.refreshCatalog === true || !officialCatalogSkillsRef.current.loaded) {
        refreshOfficialCatalog(0);
      }
      if (options?.refreshCatalog === true || !communityCatalogSkillsRef.current.loaded) {
        refreshCommunityCatalog();
      }
    };

    refreshSlashSkillsRef.current = loadSlashSkills;
    loadSlashSkills({ refreshCatalog: !officialCatalogSkillsRef.current.loaded });
    refreshSlashCommandsRef.current();
    return () => {
      cancelled = true;
      if (skillsRetryTimer !== null) window.clearTimeout(skillsRetryTimer);
      if (officialRetryTimer !== null) window.clearTimeout(officialRetryTimer);
    };
  }, [workspace]);

  const lastSlashRefreshAtRef = useRef(0);
  const slashMenuVisible = slashQuery !== null || plusMenuOpen;
  useEffect(() => {
    if (!slashMenuVisible) return;
    const now = Date.now();
    const missingData = slashSkills.length === 0 || slashCommands.length === 0;
    if (!missingData && now - lastSlashRefreshAtRef.current < 1_000) return;
    lastSlashRefreshAtRef.current = now;
    refreshSlashSkillsRef.current({ refreshCatalog: !officialCatalogSkillsRef.current.loaded });
    refreshSlashCommandsRef.current();
  }, [slashMenuVisible]);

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
    const controller = new AbortController();
    setMentionActiveIndex(0);
    let timer: number;
    const refresh = () => {
      void api<{ entries: WorkspaceMention[]; indexing?: boolean }>(
        `/api/workspace/search?query=${encodeURIComponent(mentionQuery.query)}`, { signal: controller.signal }, workspace,
      ).then(({ entries, indexing }) => {
        if (!current) return;
        setMentionEntries(entries.slice(0, 24));
        setMentionActiveIndex((index) => Math.min(index, Math.max(0, entries.length - 1)));
        if (indexing) timer = window.setTimeout(refresh, 600);
      }).catch(() => { if (current) setMentionEntries([]); });
    };
    timer = window.setTimeout(refresh, 100);
    return () => { current = false; window.clearTimeout(timer); controller.abort(); };
  }, [mentionQuery?.query, workspace]);

  useEffect(() => {
    let current = true;
    const sources = eventWorkspaceKey.split("\n").filter(Boolean).map((path) => ({
      path,
      source: new EventSource(`/api/events?workspace=${encodeURIComponent(path)}`),
    }));
    for (const { path, source } of sources) {
    source.onopen = () => {
      if (sameWorkspacePath(path, workspaceRef.current)) {
        refreshSlashSkillsRef.current({ refreshCatalog: !officialCatalogSkillsRef.current.loaded });
        refreshSlashCommandsRef.current();
      }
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
            setStatus(translate("mainRuntime.approvalRestored"));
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
        setStatus(translate("mainRuntime.waitingApproval", { tool: approval.tool }));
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
      const message = translate("mainRuntime.readOnlyBlocked", { tool: blocked.tool });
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
        setStatus(translate("mainRuntime.waitingAnswer"));
      }
    });
    source.addEventListener("ask_user_resolved", (event) => {
      const resolved = JSON.parse((event as MessageEvent<string>).data) as { callId: string };
      setAskRequests((items) => items.filter((item) => item.callId !== resolved.callId));
    });
    source.addEventListener("subagent", (event) => {
      const progress = JSON.parse((event as MessageEvent<string>).data) as SubagentProgressEvent;
      const flushChildTextDelta = (childId: string) => {
        const timer = subagentTextFlushTimersRef.current.get(childId);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          subagentTextFlushTimersRef.current.delete(childId);
        }
        const delta = pendingSubagentDeltasRef.current.get(childId);
        if (!delta) return;
        pendingSubagentDeltasRef.current.delete(childId);
        updateSessionRun(childId, (current) => ({
          ...current,
          busy: true,
          events: appendCoalescedStreamEvents(current.events, [{
            type: "text_delta",
            text: delta,
            streaming: true,
            receivedAt: Date.now(),
          } as AgentEvent]).slice(-5_000),
        }));
        setSubagentRuns((current) => current.map((run) => run.childSessionId === childId
          ? { ...run, output: `${run.output}${delta}`.slice(-12_000) }
          : run));
      };

      if (progress.phase === "started") {
        pendingSubagentDeltasRef.current.delete(progress.childSessionId);
        updateSessionRun(progress.childSessionId, () => ({
          ...EMPTY_SESSION_RUN,
          busy: true,
          status: translate("mainRuntime.subagentWorking"),
        }));
      } else if (progress.phase === "event") {
        const childEvent = { ...progress.event, receivedAt: Date.now() } as AgentEvent;
        if (childEvent.type === "text_delta" && typeof childEvent.text === "string") {
          const prev = pendingSubagentDeltasRef.current.get(progress.childSessionId) ?? "";
          pendingSubagentDeltasRef.current.set(progress.childSessionId, `${prev}${childEvent.text}`);
          if (!subagentTextFlushTimersRef.current.has(progress.childSessionId)) {
            const timer = window.setTimeout(() => {
              flushChildTextDelta(progress.childSessionId);
            }, 60);
            subagentTextFlushTimersRef.current.set(progress.childSessionId, timer);
          }
          return;
        }
        flushChildTextDelta(progress.childSessionId);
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
            status: toolProgressTarget(childProgress) ?? toolPreparingLabel(childProgress) ?? translate("mainRuntime.preparingTool"),
          } : {}),
        }));
      } else {
        flushChildTextDelta(progress.childSessionId);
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
          status: progress.phase === "completed" ? translate("mainRuntime.ready") : progress.error.message,
        }));
      }
      setSubagentRuns((current) => {
        const existing = current.find((run) => run.childSessionId === progress.childSessionId);
        const base: SubagentActivity = existing ?? {
          parentSessionId: progress.parentSessionId,
          childSessionId: progress.childSessionId,
          runId: progress.runId,
          role: translate("mainRuntime.subagentDefaultRole"),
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
            ...(progress.roleId === undefined ? {} : { roleId: progress.roleId }),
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
          const nextPreparing = childEvent.type === "tool_call_progress"
            ? toolProgressTarget(childEvent) ?? toolPreparingLabel(childEvent) ?? undefined
            : childEvent.type === "tool_start"
              ? undefined
              : base.preparing;
          const addedTool = childEvent.type === "tool_start" ? 1 : 0;
          if (existing && addedTool === 0 && nextPreparing === base.preparing) {
            return current;
          }
          next = {
            ...base,
            preparing: nextPreparing,
            toolCalls: base.toolCalls + addedTool,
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
        folderIds?: string[];
        prefixedPaths?: string[];
        paths: string[];
        git: boolean;
        degraded: boolean;
      };
      if (sameWorkspacePath(path, workspaceRef.current)) {
        window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: change }));
      }
    });
    source.addEventListener("workspace-folders-changed", (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data) as {
        id?: string;
        name?: string;
        folders?: WorkspaceFolderItem[];
      };
      const targetId = payload.id?.trim() || path;
      if (Array.isArray(payload.folders) && payload.folders.length > 0) {
        setWorkspaceDefinitions((current) => ({
          ...current,
          [targetId]: {
            id: targetId,
            name: payload.name?.trim() || current[targetId]?.name || payload.folders![0]!.alias,
            folders: payload.folders!,
          },
        }));
        if (payload.name?.trim()) {
          setWorkspaceNames((current) => ({ ...current, [targetId]: payload.name!.trim() }));
        }
      }
    });
    source.addEventListener("extension-discovery-changed", () => {
      if (sameWorkspacePath(path, workspaceRef.current)) {
        window.dispatchEvent(new Event("vibe-harness:extension-discovery-changed"));
      }
    });
    source.addEventListener("mcp-changed", () => {
      if (sameWorkspacePath(path, workspaceRef.current)) {
        window.dispatchEvent(new Event("vibe-harness:mcp-changed"));
      }
    });
    source.addEventListener("skills-changed", () => {
      if (sameWorkspacePath(path, workspaceRef.current)) {
        refreshSlashSkillsRef.current();
        window.dispatchEvent(new CustomEvent("vibe-harness:skills-changed"));
      }
    });
    source.addEventListener("commands-changed", () => {
      if (sameWorkspacePath(path, workspaceRef.current)) {
        refreshSlashCommandsRef.current();
      }
    });
    source.addEventListener("workspace-folders-changed", () => {
      if (sameWorkspacePath(path, workspaceRef.current)) {
        lastSlashRefreshAtRef.current = Date.now();
        refreshSlashSkillsRef.current();
        refreshSlashCommandsRef.current();
        window.dispatchEvent(new CustomEvent("vibe-harness:skills-changed"));
        window.dispatchEvent(new CustomEvent("vibe-workspace-changed", { detail: { paths: [] } }));
      }
    });
    }
    return () => {
      current = false;
      for (const timer of subagentTextFlushTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      subagentTextFlushTimersRef.current.clear();
      pendingSubagentDeltasRef.current.clear();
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
    if (view !== "git") return;
    const initial = gitWorkspaceRef.current || workspace;
    if (!initial) return;
    gitWorkspaceRef.current = initial;
    setGitWorkspace(initial);
    setExpandedGitWorkspaces((previous) => new Set(previous).add(initial));
    void refreshGit();
  }, [view, workspace]);

  useEffect(() => {
    if (view !== "git") return;
    let cancelled = false;
    for (const path of expandedGitWorkspaces) {
      if (!workspaceDefinitions[path]) continue;
      void api<{ repos: GitRepoSummary[] }>("/api/git/repos", {}, path).then(({ repos }) => {
        if (!cancelled) setGitRepoCache((previous) => ({ ...previous, [path]: repos }));
      }).catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [view, expandedGitWorkspaces, workspaceDefinitions]);

  useEffect(() => {
    if (view !== "git") return;
    let timer: number | null = null;
    const refresh = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void refreshGit(undefined, true);
      }, 350);
    };
    window.addEventListener("vibe-workspace-changed", refresh);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener("vibe-workspace-changed", refresh);
    };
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

  useLayoutEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    if (scrolledSessionIdRef.current !== (session?.id ?? null)) {
      scrolledSessionIdRef.current = session?.id ?? null;
      stickToBottomRef.current = true;
      setShowJumpToLatest(false);
    }
    if (!stickToBottomRef.current) return;
    stream.scrollTop = stream.scrollHeight;
  }, [session?.id, session?.messages?.length, events, busy]);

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

  async function refreshSessions(
    selectId?: string,
    workspacePath = workspace,
    options?: { readonly refreshActiveDetail?: boolean },
  ) {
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
      if (selected) {
        if (options?.refreshActiveDetail === false && selected.id === currentId) {
          return;
        }
        await selectSession(
          selected.id,
          effectiveWorkspace,
          modeRevisionAtLoadStart,
          !currentBelongsHere && pendingComposerModeRef.current,
        );
      } else {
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

  async function loadCheckpoints(sessionId: string, workspacePath = workspace) {
    const requestId = ++checkpointRequestRef.current;
    setCheckpointLoading(true);
    setCheckpointError("");
    try {
      const result = await api<{ checkpoints: SessionCheckpoint[] }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`, {}, workspacePath,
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

  function openCheckpointDiff(checkpoint: SessionCheckpoint, file: CheckpointFileEntry) {
    setRequestedWorkspaceDiff({
      checkpointId: checkpoint.id,
      path: file.path,
      nonce: Date.now(),
    });
    setInspector(true);
    setInspectorTab("workspace");
  }

  async function restoreCheckpoint(checkpoint: SessionCheckpoint) {
    if (!session) return;
    if (checkpointRestoreId !== checkpoint.id) {
      setCheckpointActionError(null);
      setCheckpointRestoreId(checkpoint.id);
      return;
    }
    const targetWorkspace = sessionWorkspaceRef.current.get(session.id) ?? workspace;
    setCheckpointActionError(null);
    try {
      await api(
        `/api/sessions/${encodeURIComponent(session.id)}/checkpoints/${encodeURIComponent(checkpoint.id)}/restore`,
        { method: "POST", body: "{}" },
        targetWorkspace,
      );
      setCheckpointRestoreId(null);
      await loadCheckpoints(session.id, targetWorkspace);
      void refreshGit();
      setStatus(translate("mainRuntime.fileRestored"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setCheckpointError(message);
      setCheckpointActionError({ id: checkpoint.id, message });
      setStatus(message);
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
    const run = sessionRunsRef.current[loadedSession.id] ?? EMPTY_SESSION_RUN;
    if (!run.busy) {
      pendingSessionRefreshRef.current.delete(loadedSession.id);
      if (run.previousTurnEvents?.length) {
        updateSessionRun(loadedSession.id, (current) => current.busy
          ? current
          : { ...current, previousTurnEvents: undefined });
      }
    }
    setStatus(run.status || translate("mainRuntime.ready"));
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
    const runAttemptAtStart = activeRunAttemptRef.current.get(id);
    const alreadyDisplayingSession = session?.id === id || sessionIdRef.current === id;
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
            || activeRunAttemptRef.current.get(id) !== runAttemptAtStart
            || sessionRunsRef.current[id]?.busy
            || !sameWorkspacePath(workspacePath, workspaceRef.current)) return;
          if (sessionDetailChanged(cached!.session, fresh)) {
            applyLoadedSession(fresh, workspacePath, composerModeRevisionRef.current, false);
          }
        })
        .catch(() => undefined);
      return;
    }

    if (!alreadyDisplayingSession
      && !options?.forceRefresh
      && !sessionRunsRef.current[id]?.busy
      && activeRunAttemptRef.current.get(id) === runAttemptAtStart) {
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
      setStatus((sessionRunsRef.current[id] ?? EMPTY_SESSION_RUN).status || translate("mainRuntime.ready"));
    }

    let loadedSession: Session;
    try {
      loadedSession = await fetchSessionDetail(id, workspacePath, requestedTail);
    } catch (error) {
      if (selectionSequence === sessionSelectionSequenceRef.current
        && activeRunAttemptRef.current.get(id) === runAttemptAtStart
        && !sessionRunsRef.current[id]?.busy) {
        setLoadingSessionId(null);
        sessionIdRef.current = session?.id ?? null;
        setStatus(translate("mainRuntime.openSessionError", { error: error instanceof Error ? error.message : String(error) }));
      }
      return;
    }
    // A slower response from an earlier click or a fetch overtaken by send() must
    // never replace the session with stale pre-run messages.
    if (selectionSequence !== sessionSelectionSequenceRef.current
      || activeRunAttemptRef.current.get(id) !== runAttemptAtStart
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
    const isCurrentTarget = !target || sessionIdRef.current === target.id;
    const intentRevision = isCurrentTarget ? ++composerModeRevisionRef.current : composerModeRevisionRef.current;
    if (isCurrentTarget) {
      composerModeRef.current = next;
      setComposerMode(next);
    }
    if (!target) {
      pendingComposerModeRef.current = next !== "default";
      if (next === "default") localStorage.removeItem("vibeharness.pendingComposerMode");
      else localStorage.setItem("vibeharness.pendingComposerMode", next);
      return true;
    }
    if (isCurrentTarget) {
      pendingComposerModeRef.current = false;
      localStorage.removeItem("vibeharness.pendingComposerMode");
    }
    if (!sessionMutationsRef.current.hasPending(target.id) && (target.mode ?? "default") === next) return true;
    try {
      await sessionMutationsRef.current.run(target.id, () => api<{ mode: ComposerMode }>(`/api/sessions/${encodeURIComponent(target.id)}/mode`, {
        method: "PUT",
        body: JSON.stringify({ mode: next }),
      }, sessionWorkspaceRef.current.get(target.id) ?? workspace));
      setSession((current) => current?.id === target.id
        ? { ...current, mode: next }
        : current);
      if (sessionIdRef.current === target.id && composerModeRevisionRef.current === intentRevision) setComposerMode(next);
      return true;
    } catch (error) {
      if (sessionIdRef.current !== target.id || composerModeRevisionRef.current !== intentRevision) return false;
      setStatus(translate("mainRuntime.switchModeError", { error: error instanceof Error ? error.message : String(error) }));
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

  function toggleSessionComposerMode(
    requested: Exclude<ComposerMode, "default">,
    baseDraft = draft,
  ): { readonly nextMode: ComposerMode; readonly appliedDraft: boolean } {
    const previousMode = composerModeRef.current;
    const nextMode = toggleComposerMode(previousMode, requested);
    if (nextMode === "plan") {
      setInspector(true);
      setInspectorTab("plan");
    }
    // The plus-menu is a toggle; keep its visible chip even if the session
    // metadata write is temporarily unavailable. The next send carries this
    // structured mode and retries persistence against its session.
    void persistComposerMode(nextMode, undefined, true);
    const transition = resolveLearnModeDraftTransition({
      previousMode,
      nextMode,
      draft: baseDraft,
      defaultPrompt: translate("chat.learnDefaultPrompt"),
    });
    if (transition) {
      setDraft(transition.text);
      setDraftCaret(transition.caret);
      setDraftQueueId(null);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(transition.caret, transition.caret);
      });
      return { nextMode, appliedDraft: true };
    }
    return { nextMode, appliedDraft: false };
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
      const result = await sessionMutationsRef.current.run(targetSession.id, () => api<{ goal?: SessionGoal }>(
        `/api/sessions/${encodeURIComponent(targetSession.id)}/goal`,
        {
          method: "PUT",
          body: JSON.stringify({ action, ...(objective === undefined ? {} : { objective }) }),
        },
        sessionWorkspaceRef.current.get(targetSession.id) ?? workspace,
      ));
      const next: Session = {
        ...targetSession,
        goal: result.goal,
        ...(action === "set" || action === "edit" ? { mode: "goal" as const } : {}),
        ...(action === "clear" ? { mode: "default" as const } : {}),
      };
      setSession((current) => current?.id === targetSession.id ? {
        ...current, goal: next.goal,
        ...(action === "set" || action === "edit" ? { mode: "goal" as const } : {}),
        ...(action === "clear" ? { mode: "default" as const } : {}),
      } : current);
      setSessions((items) => items.map((item) => item.id === targetSession.id
        ? { ...item, ...(action === "set" || action === "edit" ? { mode: "goal" as const } : {}),
          ...(action === "clear" ? { mode: "default" as const } : {}) }
        : item));
      if ((action === "set" || action === "edit") && sessionIdRef.current === targetSession.id) {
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
      setStatus(action === "clear" ? translate("mainRuntime.goalCleared")
        : action === "pause" ? translate("mainRuntime.goalPaused")
          : action === "resume" ? translate("mainRuntime.goalResumed")
            : translate("mainRuntime.goalSaved"));
      return next;
    } catch (error) {
      setStatus(translate("mainRuntime.goalUpdateFailed", { error: error instanceof Error ? error.message : String(error) }));
      return undefined;
    }
  }

  async function resumeGoal(target: Session | undefined = session ?? undefined) {
    if (!target?.goal) {
      setStatus(translate("mainRuntime.noGoalToResume"));
      return;
    }
    const updated = await changeGoal("resume", undefined, target);
    if (!updated?.goal) return;
    void send({
      content: "Resume the durable goal and continue working toward its original objective. Verify the remaining acceptance criteria and update the goal with concrete evidence.",
      mode: "goal",
      session: updated,
    });
    return true;
  }

  async function implementLatestPlan(approvedPlan?: string) {
    const messages = session?.messages ?? [];
    const planIndex = latestPlanReplyMessageIndex(messages, session?.turns ?? []);
    const sourcePlan = planIndex < 0 ? undefined : messages[planIndex]?.content.trim();
    const plan = approvedPlan?.trim() || reviewedPlan?.trim() || sourcePlan;
    if (!session || !plan) {
      setStatus(translate("mainRuntime.noPlanToHandoff"));
      return;
    }
    const request = [...messages.slice(0, planIndex)].reverse()
      .find((message) => message.role === "user")?.content.trim();
    const content = buildPlanHandoffPrompt(request, plan);
    setStatus(translate("mainRuntime.handoffPlan"));
    await send({ content, mode: "default", session, preserveComposerDraft: true, planHandoff: true });
  }

  async function compactSessionContext() {
    if (!session || contextCompacting) return;
    const sessionId = session.id;
    const targetWorkspace = sessionWorkspaceRef.current.get(sessionId) ?? workspaceRef.current;
    const requestModel = model || session.model;
    const manualCompactionId = `manual-compact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const compactionStartedAt = Date.now();
    setContextCompacting(true);
    setContextActionMessage(translate("mainRuntime.compacting"));
    setStatus(translate("mainRuntime.compacting"));
    updateSessionRun(sessionId, (current) => ({
      ...current,
      events: [
        ...current.events,
        {
          type: "compaction",
          id: manualCompactionId,
          status: "running",
          manual: true,
          startedAt: compactionStartedAt,
          receivedAt: compactionStartedAt,
          ...(requestModel ? { model: requestModel } : {}),
        } as AgentEvent,
      ],
    }));
    try {
      const compactRequest = (local = false) => api<{
        success: boolean;
        compactedMessages: number;
        durable?: boolean;
        usedLocalFallback?: boolean;
        usage?: Session["usage"];
        compactions?: Session["compactions"];
      }>(`/api/sessions/${encodeURIComponent(sessionId)}/compact${local ? "?local=1" : ""}`, {
        method: "POST",
        body: JSON.stringify(requestModel ? { model: requestModel } : {}),
      }, targetWorkspace);
      const result = await requestManualCompaction(compactRequest, {
        // Prefer the configured provider summary. The server falls back to a
        // durable local extract if the provider resets its connection; if the
        // loopback gateway itself resets, retry the local-only endpoint.
        // Keep retries bounded but long enough for a workspace server restart.
        retries: 24,
        delay: async (milliseconds) => {
          setContextActionMessage(translate("mainRuntime.retryCompaction"));
          await new Promise((resolve) => window.setTimeout(resolve, Math.min(milliseconds, 1_000)));
        },
      });
      if (!result.success) throw new Error(translate("mainRuntime.compactionUnconfirmed"));
      const applyCompactResult = (target: Session): Session => {
        const nextWithUsage = result.usage
          ? applySessionUsageSnapshot(
            target,
            result.usage,
            result.usage.contextUsage?.model ?? requestModel ?? target.model,
          )
          : target;
        return result.compactions
          ? { ...nextWithUsage, compactions: result.compactions }
          : nextWithUsage;
      };
      setSession((current) => current?.id === sessionId ? applyCompactResult(current) : current);
      const cached = sessionCacheRef.current.get(targetWorkspace, sessionId);
      if (cached) {
        sessionCacheRef.current.set(
          targetWorkspace,
          sessionId,
          applyCompactResult(cached.session),
          cached.tailApplied,
        );
      }
      updateSessionRun(sessionId, (current) => {
        const nextEvents = result.compactions
          ? current.events.filter((item) => item.id !== manualCompactionId)
          : current.events.map((item) => item.id === manualCompactionId
            ? { ...item, status: "completed", finishedAt: Date.now() } as AgentEvent
            : item);
        const nextMetrics = current.metrics
          ? {
            ...current.metrics,
            contextUsage: replaceRunContextUsage(
              current.metrics.contextUsage,
              result.usage?.contextUsage,
              result.usage?.contextUsage?.model ?? requestModel,
              current.metrics.contextUsage?.model ?? requestModel,
            ),
          }
          : current.metrics;
        return { ...current, events: nextEvents, metrics: nextMetrics };
      });
      const successMessage = result.usedLocalFallback
        ? translate("mainRuntime.compactedLocal", { count: result.compactedMessages })
        : result.durable === false
        ? translate("mainRuntime.compactedProvider", { count: result.compactedMessages })
        : translate("mainRuntime.compacted", { count: result.compactedMessages });
      setContextActionMessage(successMessage);
      setStatus(translate("mainRuntime.compactionDone"));
      if (
        (!result.usage || !result.compactions)
        && localStorage.getItem("vibeharness.session") === sessionId
      ) {
        try {
          await selectSession(
            sessionId,
            targetWorkspace,
            composerModeRevisionRef.current,
            false,
            { forceRefresh: true },
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setContextActionMessage(translate("mainRuntime.compactionRefreshFailed", { error: message }));
          setStatus(translate("mainRuntime.compactionSessionRefreshFailed", { error: message }));
        }
      }
    } catch (error) {
      const message = formatManualCompactionError(error);
      updateSessionRun(sessionId, (current) => ({
        ...current,
        events: current.events.map((item) => item.id === manualCompactionId
          ? { ...item, status: "failed", finishedAt: Date.now(), error: message } as AgentEvent
          : item),
      }));
      setContextActionMessage(translate("mainRuntime.compactionFailed", { error: message }));
      setStatus(translate("mainRuntime.compactionFailed", { error: message }));
    } finally {
      setContextCompacting(false);
    }
  }

  async function openSubagentSession(id: string) {
    const requestSeq = ++openSubagentRequestSeqRef.current;
    const parentWorkspace = workspaceRef.current;
    const parentSessionId = sessionIdRef.current;
    const cached = sessionCacheRef.current.get(parentWorkspace, id)?.session;
    const activity = subagentRunsRef.current.find((run) => run.childSessionId === id);
    const optimisticSession: Session = cached ?? {
      id,
      createdAt: activity?.startedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      title: activity?.role ?? id,
      messages: [],
    };
    sessionWorkspaceRef.current.set(id, parentWorkspace);
    setOpenedSubagentSession(optimisticSession);
    setSubagentComposerError("");
    setInspectorTab("subagents");
    setInspector(true);
    try {
      setOpenedSubagentLoading(!cached);
      const result = await api<{ session: Session }>(
        `/api/sessions/${encodeURIComponent(id)}?tail=${DEFAULT_SESSION_MESSAGE_TAIL}`,
        {},
        parentWorkspace,
      );
      if (openSubagentRequestSeqRef.current !== requestSeq
        || !sameWorkspacePath(parentWorkspace, workspaceRef.current)
        || sessionIdRef.current !== parentSessionId) return;
      sessionCacheRef.current.set(parentWorkspace, id, result.session, DEFAULT_SESSION_MESSAGE_TAIL);
      setOpenedSubagentSession(result.session);
    } catch (error) {
      if (openSubagentRequestSeqRef.current === requestSeq) {
        setStatus(translate("mainRuntime.subagentOpenError", { error: error instanceof Error ? error.message : String(error) }));
      }
    } finally {
      if (openSubagentRequestSeqRef.current === requestSeq) {
        setOpenedSubagentLoading(false);
      }
    }
  }

  function updateSubagentSettings(sessionId: string, patch: SubagentSettings) {
    setSubagentSettings((current) => ({
      ...current,
      [sessionId]: { ...current[sessionId], ...patch },
    }));
  }

  async function applySubagentPermission(sessionId: string, mode: SubagentSettings["permissionMode"]) {
    if (sessionId === "pending-sidechat") {
      setSideChatPendingSettings((current) => ({ ...current, permissionMode: mode }));
      return;
    }
    if (subagentPermissionUpdatingRef.current) return;
    subagentPermissionUpdatingRef.current = true;
    try {
      await api(`/api/sessions/${encodeURIComponent(sessionId)}/child-permission`, {
        method: "PUT",
        body: JSON.stringify({ permissionMode: mode ?? "inherit" }),
      }, sessionWorkspaceRef.current.get(sessionId) ?? workspace);
      updateSubagentSettings(sessionId, { permissionMode: mode });
      if (sessionId === sideChatSession?.id) setSideChatError("");
      else setSubagentComposerError("");
    } catch (error) {
      const message = translate("mainRuntime.subagentUpdatePermissionError", { error: error instanceof Error ? error.message : String(error) });
      if (sessionId === sideChatSession?.id) setSideChatError(message);
      else setSubagentComposerError(message);
    } finally {
      subagentPermissionUpdatingRef.current = false;
    }
  }

  function changeSubagentPermission(sessionId: string, mode: SubagentSettings["permissionMode"]) {
    const currentMode = sessionId === "pending-sidechat"
      ? sideChatPendingSettings.permissionMode
      : subagentSettings[sessionId]?.permissionMode;
    if (mode === "full" && currentMode !== "full") {
      setFullAccessConfirmation({ kind: "subagent", sessionId });
      return;
    }
    void applySubagentPermission(sessionId, mode);
  }

  async function applyParentPermission(mode: PermissionMode) {
    const id = sessionIdRef.current;
    try {
      if (id) {
        await api(`/api/sessions/${encodeURIComponent(id)}/permission`, {
          method: "PUT", body: JSON.stringify({ permissionMode: mode }),
        }, sessionWorkspaceRef.current.get(id) ?? workspace);
      }
      setPermissionMode(mode);
    } catch (error) {
      setStatus(translate("mainRuntime.parentUpdatePermissionError", { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  function changeParentPermission(mode: PermissionMode) {
    setPermissionMenuOpen(false);
    if (mode === "full" && permissionMode !== "full") {
      setFullAccessConfirmation({ kind: "parent" });
      return;
    }
    void applyParentPermission(mode);
  }

  function sideChatStorageKey(workspacePath: string, parentSessionId: string): string {
    return `${normalizeWorkspacePathKey(workspacePath)}::${parentSessionId}`;
  }

  function rememberSideChatMapping(workspacePath: string, parentSessionId: string, childSessionId: string) {
    const key = sideChatStorageKey(workspacePath, parentSessionId);
    const next = { ...sideChatIdsByParentRef.current, [key]: childSessionId };
    sideChatIdsByParentRef.current = next;
    sideChatSessionIdsRef.current.add(childSessionId);
    try {
      localStorage.setItem("vibeharness.sidechatChildren.v1", JSON.stringify(next));
    } catch {
      // Ignore storage quota issues when caching side-chat IDs.
    }
  }

  async function ensureSideChatSession(
    parentSessionId: string,
    targetWorkspace = workspaceRef.current,
    options?: { readonly forceFork?: boolean },
  ): Promise<Session | undefined> {
    const seq = ++sideChatRequestSeqRef.current;
    const key = sideChatStorageKey(targetWorkspace, parentSessionId);
    const existingId = options?.forceFork ? undefined : sideChatIdsByParentRef.current[key];
    setSideChatLoading(true);
    setSideChatError("");
    try {
      if (existingId) {
        try {
          const [loaded, childPerm] = await Promise.all([
            api<{ session: Session }>(
              `/api/sessions/${encodeURIComponent(existingId)}?tail=${DEFAULT_SESSION_MESSAGE_TAIL}`,
              {},
              targetWorkspace,
            ),
            api<{ inheritedPermissionMode: PermissionMode }>(
              `/api/sessions/${encodeURIComponent(existingId)}/child-permission`,
              {},
              targetWorkspace,
            ),
          ]);
          if (sideChatRequestSeqRef.current !== seq
            || !sameWorkspacePath(targetWorkspace, workspaceRef.current)) return undefined;
          sideChatSessionIdsRef.current.add(existingId);
          sessionWorkspaceRef.current.set(existingId, targetWorkspace);
          sessionCacheRef.current.set(targetWorkspace, existingId, loaded.session, DEFAULT_SESSION_MESSAGE_TAIL);
          setSideChatSession(loaded.session);
          setChildInheritedPermissions((current) => ({
            ...current,
            [existingId]: childPerm.inheritedPermissionMode,
          }));
          return loaded.session;
        } catch {
          // Stale or non-child session ID; fall through and fork a fresh side-chat child.
        }
      }
      const forked = await api<{ session: Session; inheritedPermissionMode: PermissionMode }>(
        `/api/sessions/${encodeURIComponent(parentSessionId)}/subagent-fork`,
        {
          method: "POST",
          body: JSON.stringify({ roleName: translate("tool.sideChat") }),
        },
        targetWorkspace,
      );
      if (sideChatRequestSeqRef.current !== seq
        || !sameWorkspacePath(targetWorkspace, workspaceRef.current)) return undefined;
      rememberSideChatMapping(targetWorkspace, parentSessionId, forked.session.id);
      sessionWorkspaceRef.current.set(forked.session.id, targetWorkspace);
      sessionCacheRef.current.set(targetWorkspace, forked.session.id, forked.session, DEFAULT_SESSION_MESSAGE_TAIL);
      setChildInheritedPermissions((current) => ({
        ...current,
        [forked.session.id]: forked.inheritedPermissionMode,
      }));
      if (sideChatPendingSettings.model || sideChatPendingSettings.reasoningEffort || sideChatPendingSettings.permissionMode) {
        const pending = sideChatPendingSettings;
        setSideChatPendingSettings({});
        updateSubagentSettings(forked.session.id, pending);
        if (pending.permissionMode) {
          await api(`/api/sessions/${encodeURIComponent(forked.session.id)}/child-permission`, {
            method: "PUT",
            body: JSON.stringify({ permissionMode: pending.permissionMode }),
          }, targetWorkspace).catch(() => undefined);
        }
      }
      setSideChatSession(forked.session);
      return forked.session;
    } catch (error) {
      if (sideChatRequestSeqRef.current === seq) {
        setSideChatError(error instanceof Error ? error.message : String(error));
      }
      return undefined;
    } finally {
      if (sideChatRequestSeqRef.current === seq) setSideChatLoading(false);
    }
  }

  async function startNewSideChat() {
    if (!session?.id) return;
    if (sideChatSession && sideChatRunning) {
      await stopSubagent(sideChatSession.id);
    }
    await ensureSideChatSession(session.id, workspace, { forceFork: true });
  }

  async function persistChildComposerMode(
    targetSession: Session | null,
    next: ComposerMode,
    setSessionState: typeof setOpenedSubagentSession,
    setErrorState: (message: string) => void,
  ): Promise<boolean> {
    if (!targetSession || (!sessionMutationsRef.current.hasPending(targetSession.id)
      && (targetSession.mode ?? "default") === next)) return true;
    const workspacePath = sessionWorkspaceRef.current.get(targetSession.id) ?? workspace;
    try {
      await sessionMutationsRef.current.run(targetSession.id, () => api<{ mode: ComposerMode }>(`/api/sessions/${encodeURIComponent(targetSession.id)}/mode`, {
        method: "PUT",
        body: JSON.stringify({ mode: next }),
      }, workspacePath));
      setSessionState((current) => current?.id === targetSession.id
        ? { ...current, mode: next }
        : current);
      return true;
    } catch (error) {
      setErrorState(translate("mainRuntime.subagentModeError", { error: error instanceof Error ? error.message : String(error) }));
      return false;
    }
  }

  async function sendChildSessionMessage(input: {
    readonly child: Session;
    readonly message: string;
    readonly mode: ComposerMode;
    readonly onAccepted: () => void;
    readonly setSessionState: typeof setOpenedSubagentSession;
    readonly setErrorState: (message: string) => void;
  }) {
    const { child, message: sentText, mode: modeForSend, onAccepted, setSessionState, setErrorState } = input;
    const childWorkspace = sessionWorkspaceRef.current.get(child.id) ?? workspace;
    const run = sessionRuns[child.id] ?? EMPTY_SESSION_RUN;
    const childAlreadyRunning = run.busy
      || subagentRuns.some((activity) => activity.childSessionId === child.id && activity.status === "running");
    if (childAlreadyRunning) {
      try {
        await api(`/api/sessions/${encodeURIComponent(child.id)}/steer`, {
          method: "POST",
          body: JSON.stringify({ message: sentText }),
        }, childWorkspace);
        onAccepted();
      } catch (error) {
        setErrorState(error instanceof Error ? error.message : String(error));
      }
      return;
    }

    if (!await persistChildComposerMode(child, modeForSend, setSessionState, setErrorState)) return;

    const childSettings = subagentSettings[child.id] ?? {};
    const effectiveModel = childSettings.model ?? model;
    const effectiveReasoning = childSettings.reasoningEffort
      ?? (childSettings.model ? "" : selectedReasoningEffort);

    setSessionState((current) => current?.id !== child.id ? current : {
      ...current,
      messages: [...(current.messages ?? []), {
        role: "user",
        content: sentText,
        createdAt: new Date().toISOString(),
      }],
    });
    onAccepted();
    updateSessionRun(child.id, () => ({ ...EMPTY_SESSION_RUN, busy: true, status: translate("tool.agentReplying") }));
    try {
      const result = await api<{ status?: string; summary?: string }>(`/api/sessions/${encodeURIComponent(child.id)}/subagent-continue`, {
        method: "POST",
        body: JSON.stringify({
          message: sentText,
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(effectiveReasoning ? { reasoningEffort: effectiveReasoning } : {}),
          permissionMode: modeForSend === "plan" ? "read-only" : childSettings.permissionMode ?? "inherit",
          sessionMode: modeForSend,
        }),
      }, childWorkspace);
      if (result.status === "failed" || result.status === "aborted") {
        setErrorState(result.summary || translate(result.status === "aborted" ? "mainRuntime.subagentStopped" : "mainRuntime.subagentFailed"));
      }
      await refreshSubagentSession(child.id, childWorkspace);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setErrorState(message);
      setSessionRunStatus(child.id, message);
      await refreshSubagentSession(child.id, childWorkspace).catch(() => undefined);
    } finally {
      textDeltaBatch(child.id).flush();
      updateSessionRun(child.id, (current) => ({ ...current, busy: false, toolProgress: null }));
    }
  }

  async function sendSideChatMessage(payload: {
    readonly message: string;
    readonly mode: ComposerMode;
    readonly onAccepted: () => void;
  }) {
    let targetChild = sideChatSession;
    if (!targetChild) {
      const activeParent = session ?? await createSession(workspace);
      if (!activeParent) {
        setSideChatError(translate("mainRuntime.sessionCreateError", { error: "" }));
        return;
      }
      targetChild = await ensureSideChatSession(activeParent.id, workspace) ?? null;
      if (!targetChild) return;
    }
    await sendChildSessionMessage({
      child: targetChild,
      message: payload.message,
      mode: payload.mode,
      onAccepted: payload.onAccepted,
      setSessionState: setSideChatSession,
      setErrorState: setSideChatError,
    });
  }

  async function refreshSubagentSession(id: string, workspacePath = workspace) {
    const result = await api<{ session: Session }>(
      `/api/sessions/${encodeURIComponent(id)}?tail=${DEFAULT_SESSION_MESSAGE_TAIL}`,
      {},
      workspacePath,
    );
    sessionCacheRef.current.set(workspacePath, id, result.session, DEFAULT_SESSION_MESSAGE_TAIL);
    setOpenedSubagentSession((current) => current?.id === id ? result.session : current);
    setSideChatSession((current) => current?.id === id ? result.session : current);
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
    document.body.dataset.resizingPanel = side;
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
    delete document.body.dataset.resizingPanel;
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

  openSubagentRef.current = (id: string) => { void openSubagentSession(id); };
  stopSubagentRef.current = (id: string) => { void stopSubagent(id); };
  steerSubagentRef.current = steerSubagent;
  continueSubagentRef.current = continueSubagent;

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
      setStatus(translate(result.aborted ? "mainRuntime.stoppingSubagent" : "mainRuntime.subagentEnded"));
    } catch (error) {
      setStoppingSessionIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      setStatus(translate("mainRuntime.stopSubagentError", { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  async function steerSubagent(id: string, message: string) {
    await api(`/api/sessions/${encodeURIComponent(id)}/steer`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
    setStatus(translate("mainRuntime.subagentSteered"));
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
    setStatus(translate("mainRuntime.subagentContinued"));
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
              setStatus(translate("mainRuntime.restoreSessionsError", { error: error instanceof Error ? error.message : String(error) }));
            }
          });
        updateSessionRun(result.session.id, () => EMPTY_SESSION_RUN);
        setStatus(translate("mainRuntime.newChatReady"));
        textareaRef.current?.focus();
        return result.session;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus(translate("mainRuntime.createChatError", { error: message }));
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
      setSessionInspectors((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      setWorkspacePanelOwners((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      setTerminalOwners((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      void window.vibeHarness?.browser?.releaseScope?.(target.id);
      sessionCacheRef.current.invalidate(targetWorkspace, target.id);
      writeComposerDraft(targetWorkspace, target.id, "");
      if (readWorkspaceSessionId(targetWorkspace) === target.id) {
        writeWorkspaceSessionId(targetWorkspace, null);
      }
      await refreshSessions(result.activeSessionId ?? session?.id, targetWorkspace);
      setStatus(translate("mainRuntime.chatDeleted"));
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
        if (sessionIdRef.current === result.session.id) setStatus(translate("mainRuntime.chatBranched"));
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
      setStatus(translate("mainRuntime.chatRenamed"));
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
        if (!result.cancelled) setStatus(translate("mainRuntime.exportedTo", { path: result.filePath ?? exported.filename }));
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
      setStatus(translate("mainRuntime.exportedMarkdown"));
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
      const sessionId = session.id;
      const workspacePath = workspaceRef.current;
      updateSessionRun(sessionId, (current) => {
        if (!current.metrics?.contextUsage) return current;
        const { contextUsage: _contextUsage, ...metrics } = current.metrics;
        return { ...current, metrics };
      });
      void modelWriteQueueRef.current.enqueue(
        sessionId, session.model ?? modelRef.current,
        () => sessionMutationsRef.current.run(sessionId, () => api<{ model: string; usage: NonNullable<Session["usage"]> }>(
          `/api/sessions/${encodeURIComponent(sessionId)}/model`,
          { method: "PUT", body: JSON.stringify({ model: modelId }) },
        )),
        ({ committed, failure }) => {
          const update = (current: Session): Session => ({
            ...current, model: committed.model, ...(committed.usage ? { usage: committed.usage } : {}),
          });
          setSession((current) => current?.id === sessionId ? update(current) : current);
          const cached = sessionCacheRef.current.get(workspacePath, sessionId);
          if (cached) sessionCacheRef.current.set(workspacePath, sessionId, update(cached.session), cached.tailApplied);
          if (failure) {
            if (sessionIdRef.current === sessionId && sessionModelRef.current === modelId) {
              setModel(committed.model);
              sessionModelRef.current = committed.model;
              if (committed.model) localStorage.setItem("vibeharness.model", committed.model);
              else localStorage.removeItem("vibeharness.model");
            }
            setStatus(failure.error instanceof Error ? failure.error.message : String(failure.error));
          }
        },
      ).catch((error) => setStatus(error instanceof Error ? error.message : String(error)));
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

  function cancelNotificationSoundSave() {
    if (notificationSoundSaveTimer.current === null) return;
    window.clearTimeout(notificationSoundSaveTimer.current);
    notificationSoundSaveTimer.current = null;
  }

  function updateNotificationSound(patch: Partial<NotificationSoundSettings>) {
    const next = normalizeNotificationSoundSettingsClient({
      ...notificationSoundRef.current,
      ...patch,
    });
    notificationSoundRef.current = next;
    setNotificationSound(next);
    try {
      localStorage.setItem("vibeharness.notificationSound", JSON.stringify(next));
    } catch {
      // Ignore storage quota issues.
    }
    cancelNotificationSoundSave();
    notificationSoundSaveTimer.current = window.setTimeout(() => {
      notificationSoundSaveTimer.current = null;
      void window.vibeHarness?.updateNotificationSound?.(next)
        .then((saved) => {
          const normalized = normalizeNotificationSoundSettingsClient(saved);
          notificationSoundRef.current = normalized;
          setNotificationSound(normalized);
        })
        .catch((error) => {
          setStatus(error instanceof Error ? error.message : String(error));
        });
    }, 150);
  }

  async function importNotificationSound() {
    cancelNotificationSoundSave();
    try {
      const result = await window.vibeHarness?.importNotificationSound?.();
      if (!result || result.canceled) return;
      const normalized = normalizeNotificationSoundSettingsClient(result.settings);
      notificationSoundRef.current = normalized;
      setNotificationSound(normalized);
      void playNotificationSound(normalized, "preview");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function resetNotificationSound() {
    cancelNotificationSoundSave();
    try {
      const next = window.vibeHarness?.resetNotificationSound
        ? await window.vibeHarness.resetNotificationSound()
        : {
          ...notificationSoundRef.current,
          mode: "default" as const,
          customFileName: null,
          customDisplayName: null,
        };
      const normalized = normalizeNotificationSoundSettingsClient(next);
      notificationSoundRef.current = normalized;
      setNotificationSound(normalized);
      try {
        localStorage.setItem("vibeharness.notificationSound", JSON.stringify(normalized));
      } catch {
        // Ignore storage quota issues.
      }
      void playNotificationSound(normalized, "preview");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  function previewNotificationSound() {
    void playNotificationSound({ ...notificationSoundRef.current, enabled: true }, "preview");
  }

  function insertMention(entry: WorkspaceMention) {
    if (!mentionQuery) return;
    const isDirectory = entry.type === "directory";
    const pathText = `${entry.displayPath}${isDirectory ? "/" : ""}`;
    const quoted = mentionQuery.quoted || needsQuotedMention(pathText);
    const inserted = quoted
      ? `@"${escapeQuotedMentionPath(pathText)}${isDirectory ? "" : '" '}`
      : `@${pathText}${isDirectory ? "" : " "}`;
    const nextDraft = draft.slice(0, mentionQuery.start)
      + inserted
      + draft.slice(mentionQuery.caret);
    const caret = mentionQuery.start + inserted.length;

    setDraft(nextDraft);
    setDraftCaret(caret);
    if (isDirectory) {
      setMentionQuery({
        start: mentionQuery.start,
        caret,
        query: pathText,
        quoted,
      });
    } else {
      const reference = inserted.trimEnd();
      setInsertedMentions((items) => items.includes(reference) ? items : [...items, reference]);
      setMentionQuery(null);
    }
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(caret, caret));
  }

  function insertSlashSuggestion(command: SlashCommandSuggestion) {
    setSelectedComposerPlugins([]);
    const next = replaceSlashCommandMatch(
      draft,
      slashMatch,
      command.mode || isPluginCommand(command) ? "" : insertSlashCommand(command.name),
    );
    if (command.mode) {
      const previousMode = composerModeRef.current;
      // Choosing a slash suggestion is an explicit mode selection. Keep it
      // active even when stale session metadata already says this mode; the
      // bare typed `/plan` or `/goal` command remains a toggle.
      void persistComposerMode(command.mode, undefined, true);
      if (command.mode === "goal") openGoalPanel();
      const transition = resolveLearnModeDraftTransition({
        previousMode,
        nextMode: command.mode,
        draft: next.text,
        defaultPrompt: translate("chat.learnDefaultPrompt"),
      });
      const finalText = transition ? transition.text : next.text;
      const finalCaret = transition ? transition.caret : next.caret;
      setSelectedSlashCommand(null);
      setSelectedSlashSkills([]);
      setDraft(finalText);
      setDraftCaret(finalCaret);
      setDraftQueueId(null);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(finalCaret, finalCaret);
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
    const selectedWorkspace = workspaceRef.current;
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
        setStatus(translate("mainRuntime.installSkillError", { error: error instanceof Error ? error.message : String(error) }));
        return;
      }
    }
    let bound: SlashSkillSuggestion | undefined;
    try {
      const { skills } = await api<{ skills: InstalledSlashSkill[] }>("/api/skills", {}, selectedWorkspace);
      if (!sameWorkspacePath(selectedWorkspace, workspaceRef.current)) return;
      bound = bindSlashSkill(skill, skills);
      if (!bound) throw new Error(translate("mainRuntime.skillUnavailable"));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
      return;
    }
    const next = replaceSlashCommandMatch(draft, slashMatch, "");
    setSelectedSlashSkills((items) => items.some((item) => item.id === skill.id)
      ? items
      : [...items, bound!]);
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

  function selectComposerPlugin(plugin: ComposerPlugin) {
    setSelectedSlashCommand(null);
    setSelectedComposerPlugins((items) => items.some((item) => item.id === plugin.id) ? items : [...items, plugin]);
    setDraftQueueId(null);
    setMentionQuery(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  async function send(override?: {
    readonly content: string;
    readonly mode: ComposerMode;
    readonly session?: Session;
    readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
    readonly preserveComposerDraft?: boolean;
    readonly queuedPromptId?: string;
    readonly planHandoff?: boolean;
  }) {
    if (!override && pendingComposerFiles.length > 0) return;
    if (override) {
      composerModeRef.current = override.mode;
      setComposerMode(override.mode);
    }
    const typedGoalCommand = !override && !selectedSlashCommand && selectedSlashSkills.length === 0 && selectedComposerPlugins.length === 0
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
        setStatus(translate("mainRuntime.noGoalSetYet"));
        openGoalPanel();
        return;
      }
      if (typedGoalCommand.action === "resume") await resumeGoal(target);
      else await changeGoal(typedGoalCommand.action, undefined, target);
      return;
    }
    const typedModeCommand = !override && !selectedSlashCommand && selectedSlashSkills.length === 0 && selectedComposerPlugins.length === 0
      ? parseModeSlashCommand(draft)
      : null;
    if (typedModeCommand && !typedModeCommand.task) {
      // A bare `/plan` or `/goal` toggles the mode like MeowCode; slash-menu
      // selection and the composer mode menu use the same transition.
      const { appliedDraft } = toggleSessionComposerMode(typedModeCommand.mode, "");
      if (!appliedDraft) {
        setDraft("");
        setDraftCaret(0);
      }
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
    const submittedImages = composerImages;
    const sentImages = override?.images ?? submittedImages;
    let boundSlashSkills = selectedSlashSkills;
    if (!override && selectedSlashSkills.length > 0) {
      const selectedWorkspace = workspaceRef.current;
      try {
        const { skills } = await api<{ skills: InstalledSlashSkill[] }>("/api/skills", {}, selectedWorkspace);
        if (!sameWorkspacePath(selectedWorkspace, workspaceRef.current)) return;
        const rebound = selectedSlashSkills.map((skill) => bindSlashSkill(skill, skills));
        if (rebound.some((skill) => !skill)) throw new Error(translate("mainRuntime.skillUnavailable"));
        boundSlashSkills = rebound as SlashSkillSuggestion[];
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
        return;
      }
    }
    const rawContent = override?.content ?? typedModeCommand?.task ?? (selectedSlashCommand
      ? encodePluginCommandPrompt(selectedSlashCommand, draft.trim())
      : selectedSlashSkills.length > 0 || selectedComposerPlugins.length > 0
        ? encodeComposerReferences(boundSlashSkills, selectedComposerPlugins, draft.trim())
        : encodeTypedPluginCommand(draft.trim(), slashCommands));
    const content = override?.content !== undefined
      ? rawContent
      : resolveLearnModeSubmissionText({
        mode: modeForSend,
        content: rawContent,
        defaultPrompt: translate("chat.learnDefaultPrompt"),
        hasImages: sentImages.length > 0,
        hasStructuredSelection: Boolean(selectedSlashCommand || selectedSlashSkills.length > 0 || selectedComposerPlugins.length > 0),
      });
    const submittedAttachments = override ? [] : composerAttachments;
    const references = attachmentReferences(submittedAttachments);
    const text = [content, references].filter(Boolean).join("\n\n");
    const submittedDraft = draft;
    const submittedDraftRevision = composerDraftRevisionRef.current;
    const submittedSlashCommand = selectedSlashCommand;
    const submittedSlashSkills = selectedSlashSkills;
    const submittedComposerPlugins = selectedComposerPlugins;
    const submittedMentionQuery = mentionQuery;
    const queuedPromptId = override?.queuedPromptId ?? draftQueueId;
    if ((!text && sentImages.length === 0)
      || (!override && (selectedSlashSkills.length > 0 || selectedComposerPlugins.length > 0) && !draft.trim())) return;
    if (!override && submittedDraft.trim()) {
      setSentInputHistory((current) => appendInputHistory(current, submittedDraft));
      setInputHistoryState(INITIAL_INPUT_HISTORY_STATE);
    }
    // The centered welcome composer is a usable new-chat entry point. Create
    // its backing session on first send, and reuse it for a simultaneous
    // explicit New Chat action instead of silently dropping the message.
    let targetSession = override?.session ?? session ?? await createSession(workspace);
    if (!targetSession) return;
    const activeSession = targetSession;
    if (busy) {
      // Images cannot be injected into the current model turn by /steer; keep those as a normal follow-up turn.
      if (sentImages.length > 0 || submittedAttachments.length > 0) {
        setPendingComposerMessages((items) => [...items, {
          id: crypto.randomUUID(),
          sessionId: activeSession.id,
          text,
          mode: modeForSend,
          images: sentImages.map(({ mimeType, data }) => ({ mimeType, data })),
          ...(queuedPromptId ? { queuedPromptId } : {}),
        }]);
        setDraft("");
        setComposerImages([]);
        setComposerAttachments([]);
        setSelectedSlashCommand(null);
        setSelectedSlashSkills([]);
        setSelectedComposerPlugins([]);
        setDraftQueueId(null);
        setMentionQuery(null);
        return;
      }
      const queueId = queuedPromptId ?? crypto.randomUUID();
      updateSessionRun(activeSession.id, (current) => ({
        ...current,
        events: appendQueuedSteerMessage(current.events, {
          queueId,
          text,
          receivedAt: Date.now(),
        }) as AgentEvent[],
      }));
      // Move the accepted follow-up out of the composer immediately; its timeline row stays queued.
      if (composerDraftRevisionRef.current === submittedDraftRevision) {
        setDraft((current) => current === submittedDraft ? "" : current);
      }
      setComposerImages([]);
      setComposerAttachments([]);
      setSelectedSlashCommand(null);
      setSelectedSlashSkills([]);
      setSelectedComposerPlugins([]);
      setDraftQueueId(null);
      setMentionQuery(null);
      writeComposerDraft(sessionWorkspaceRef.current.get(activeSession.id) ?? workspace, null, "");
      try {
        const queued = await api<{ queued: boolean; queueId: string }>(
          `/api/sessions/${encodeURIComponent(activeSession.id)}/steer`,
          { method: "POST", body: JSON.stringify({ message: text, ...(queuedPromptId ? { queueId: queuedPromptId } : {}) }) },
          sessionWorkspaceRef.current.get(activeSession.id) ?? workspace,
        );
        if (!queuedPromptId) {
          updateSessionRun(activeSession.id, (current) => ({
            ...current,
            events: reconcileQueuedSteerMessage(current.events, queueId, queued.queueId) as AgentEvent[],
          }));
        }
      } catch (error) {
        updateSessionRun(activeSession.id, (current) => ({
          ...current,
          events: current.events.filter((event) =>
            event.type !== "steer_message" || event.queueId !== queueId),
        }));
        if (error instanceof ApiResponseError && error.status === 409) {
          setPendingComposerMessages((items) => [...items, {
            id: queueId,
            sessionId: activeSession.id,
            text,
            mode: modeForSend,
            images: [],
            ...(queuedPromptId ? { queuedPromptId } : {}),
          }]);
          return;
        }
        if (composerDraftRevisionRef.current === submittedDraftRevision) {
          setDraft(submittedDraft);
          setComposerImages(submittedImages);
          setComposerAttachments(submittedAttachments);
          setSelectedSlashCommand(submittedSlashCommand);
          setSelectedSlashSkills(submittedSlashSkills);
          setSelectedComposerPlugins(submittedComposerPlugins);
          setDraftQueueId(queuedPromptId ?? null);
          setMentionQuery(submittedMentionQuery);
          writeComposerDraft(sessionWorkspaceRef.current.get(activeSession.id) ?? workspace, null, submittedDraft);
        }
        setStatus(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    // A model change writes session metadata. Finish that write before changing
    // the mode or starting a run, both of which also mutate the session.
    const savedSelection = await modelWriteQueueRef.current.waitForIdle(targetSession.id);
    await sessionMutationsRef.current.waitForIdle(targetSession.id);
    if (modeForSend === "goal") {
      if (targetSession.goal?.status === "paused") {
        setStatus(translate("mainRuntime.goalPausedSendBlocked"));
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
    const finalSelection = await modelWriteQueueRef.current.waitForIdle(targetSession.id);
    await sessionMutationsRef.current.waitForIdle(targetSession.id);
    const modelForSend = finalSelection?.model
      || (sessionIdRef.current === targetSession.id ? sessionModelRef.current : savedSelection?.model ?? targetSession.model)
      || model;
    const sentSessionId = targetSession.id;
    const sentWorkspace = sessionWorkspaceRef.current.get(sentSessionId) ?? workspace;
    const sentFolders = workspaceDefinitions[sentWorkspace]?.folders ?? [];
    const sentFolderId = composerFolders[`session:${sentSessionId}`]
      ?? (session?.id === sentSessionId ? composerFolder?.id
        : !session ? composerFolders[`workspace:${sentWorkspace}`] : undefined);
    const sentFolder = sentFolders.find((folder) => folder.id === sentFolderId) ?? sentFolders[0];
    if (sentFolder && composerFolders[`session:${sentSessionId}`] !== sentFolder.id) {
      const next = { ...composerFolders, [`session:${sentSessionId}`]: sentFolder.id };
      setComposerFolders(next);
      try { localStorage.setItem("vibeharness.composer-folders", JSON.stringify(next)); } catch { /* Storage is optional. */ }
    }
    const initialMessageCount = targetSession.messages?.length ?? 0;
    const clearSubmittedInput = () => {
      if (override?.preserveComposerDraft) return;
      if (composerDraftRevisionRef.current === submittedDraftRevision) {
        setDraft((current) => current === submittedDraft ? "" : current);
      }
      writeComposerDraft(sentWorkspace, null, "");
      setComposerImages((current) => current === submittedImages ? [] : current);
      setComposerAttachments((current) => current === submittedAttachments ? [] : current);
      setSelectedSlashCommand((current) => current === submittedSlashCommand ? null : current);
      setSelectedSlashSkills((current) => current === submittedSlashSkills ? [] : current);
      setSelectedComposerPlugins((current) => current === submittedComposerPlugins ? [] : current);
      setDraftQueueId((current) => current === queuedPromptId ? null : current);
      setMentionQuery((current) => current === submittedMentionQuery ? null : current);
    };
    sessionWorkspaceRef.current.set(sentSessionId, sentWorkspace);
    stickToBottomRef.current = true;
    const runAttemptId = `${sentSessionId}:${Date.now()}:${Math.random()}`;
    activeRunAttemptRef.current.set(sentSessionId, runAttemptId);
    let baseMessages = override?.session?.messages
      ?? (session?.id === sentSessionId ? (session.messages ?? []) : []);
    if (loadingSessionId === sentSessionId
      && !override?.session?.messages
      && baseMessages.length === 0) {
      const loadedBase = await fetchSessionDetail(
        sentSessionId,
        sentWorkspace,
        DEFAULT_SESSION_MESSAGE_TAIL,
      ).catch(() => undefined);
      if (loadedBase) {
        baseMessages = loadedBase.messages ?? [];
        setLoadingSessionId((current) => current === sentSessionId ? null : current);
        setSession((current) => current?.id === sentSessionId && !(current.messages?.length)
          ? { ...current, ...loadedBase }
          : current);
      }
    }
    const targetTurnIndex = baseMessages.reduce((count, message) =>
      count + Number(message.role === "user"), 0) + (override?.planHandoff ? 0 : 1);
    sessionCacheRef.current.invalidate(sentWorkspace, sentSessionId);
    textDeltaBatch(sentSessionId).discard();
    updateSessionRun(sentSessionId, (current) => {
      const hasPendingPrevious = pendingSessionRefreshRef.current.has(sentSessionId)
        && current.events.length > 0;
      const archivedPrevious = hasPendingPrevious
        ? [
            ...(current.previousTurnEvents ?? []),
            ...anchorRunEventsToLatestTurn(current.events, baseMessages, current.turnIndex),
          ]
        : undefined;
      return {
        busy: true,
        events: [],
        toolProgress: null,
        metrics: null,
        status: translate("mainRuntime.agentThinking"),
        turnIndex: targetTurnIndex,
        runAttemptId,
        mode: modeForSend,
        ...(archivedPrevious?.length ? { previousTurnEvents: archivedPrevious } : {}),
      };
    });
    if (modeForSend === "plan" && sessionIdRef.current === sentSessionId) {
      setInspectorTab("plan");
      setInspector(true);
    }
    setStatus(translate("mainRuntime.agentThinking"));
    const completionTracker = { notified: false, terminal: false, startedAt: Date.now() };
    openRunRequestsRef.current.set(sentSessionId, runAttemptId);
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
          model: modelForSend || undefined,
          reasoningEffort: modelForSend === model ? selectedReasoningEffort : undefined,
          permissionMode,
          sessionMode: modeForSend,
          ...(sentFolder ? { folderId: sentFolder.id } : {}),
          ...(override?.planHandoff ? { planHandoff: true } : {}),
          ...(queuedPromptId ? { queuedPromptId } : {}),
        }),
      });
      if (!response.ok || !response.body) throw new Error((await response.text()) || `HTTP ${response.status}`);
      if (activeRunAttemptRef.current.get(sentSessionId) !== runAttemptId) return;
      setSession((current) => current?.id !== sentSessionId ? current : {
        ...current,
        messages: override?.planHandoff ? current.messages : [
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
        for (const frame of frames) {
          processFrame(
            frame,
            sentSessionId,
            sentWorkspace,
            completionTracker,
            runAttemptId,
            targetTurnIndex,
          );
        }
        if (done) break;
      }
      // A finished answer must not stay in the running state while a separate
      // session-list/detail refresh is waiting on the backend. The streamed
      // transcript is already visible; reconcile durable session state in the
      // background after the turn has ended.
      sessionCacheRef.current.invalidate(sentWorkspace, sentSessionId);
      if (sameWorkspacePath(workspaceRef.current, sentWorkspace)) {
        void refreshSessions(sessionIdRef.current ?? undefined, sentWorkspace, {
          refreshActiveDetail: false,
        });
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
      pendingSessionRefreshRef.current.add(sentSessionId);
      void fetchSessionDetail(sentSessionId, sentWorkspace, refreshTail)
        .then((fresh) => {
          if (activeRunAttemptRef.current.get(sentSessionId) !== runAttemptId) return;
          pendingSessionRefreshRef.current.delete(sentSessionId);
          setSession((current) => current?.id === sentSessionId
            ? { ...current, ...fresh }
            : current);
          const reconciledLatestTurn = Math.max(
            1,
            (fresh.messages ?? []).reduce((count, message) =>
              count + Number(message.role === "user"), 0),
          );
          const retiredEventTypes = new Set([
            "assistant_stream",
            "assistant_reasoning_stream",
            "tool_start",
            "tool_result",
            "done",
            "turn_interrupted",
            "steer_message",
          ]);
          updateSessionRun(sentSessionId, (current) => {
            if (current.runAttemptId !== runAttemptId) return current;
            const remainingEvents = current.events
              .filter((event) => !retiredEventTypes.has(event.type ?? "")
                && !(modeForSend === "plan" && (event.type === "text_delta" || event.type === "reasoning_delta")))
              .map((event) => event.turnIndex === targetTurnIndex
                ? { ...event, turnIndex: reconciledLatestTurn }
                : event);
            return {
              ...current,
              events: remainingEvents,
              turnIndex: undefined,
              previousTurnEvents: undefined,
            };
          });
        })
        .catch(() => {
          if (activeRunAttemptRef.current.get(sentSessionId) === runAttemptId) {
            pendingSessionRefreshRef.current.delete(sentSessionId);
          }
        });
    } catch (error) {
      if (activeRunAttemptRef.current.get(sentSessionId) !== runAttemptId) return;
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
        if (activeRunAttemptRef.current.get(sentSessionId) !== runAttemptId) return;
        const lastUserMessage = [...(result.session.messages ?? [])].reverse()
          .find((message) => message.role === "user");
        if ((result.session.messages?.length ?? 0) > initialMessageCount
          && lastUserMessage?.content === text) clearSubmittedInput();
        setSession((current) => current?.id === sentSessionId ? result.session : current);
      } catch {
        // Keep the submitted message visible if the session cannot be reloaded.
      }
    } finally {
      if (openRunRequestsRef.current.get(sentSessionId) === runAttemptId) {
        openRunRequestsRef.current.delete(sentSessionId);
        setRunRequestRevision((revision) => revision + 1);
      }
      if (activeRunAttemptRef.current.get(sentSessionId) === runAttemptId) {
        textDeltaBatch(sentSessionId).flush();
        updateSessionRun(sentSessionId, (current) => ({
          ...current,
          busy: false,
          events: current.events.filter((event) => event.type !== "steer_message"),
        }));
        if (sessionIdRef.current === sentSessionId) {
          void loadCheckpoints(sentSessionId, sentWorkspace);
          textareaRef.current?.focus();
        }
      }
    }
  }

  async function editUserMessage(
    messageIndex: number,
    content: string,
    images: readonly { readonly mimeType: string; readonly data: string }[],
  ) {
    const source = session;
    if (!source || busy || contextCompacting || historyEditRef.current) {
      setStatus(translate("mainRuntime.waitBeforeEdit"));
      return;
    }
    historyEditRef.current = true;
    setStatus(translate("mainRuntime.branchingFromEdit"));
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
    setStatus(translate("mainRuntime.stoppingTurn"));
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
      if (!result.answered) throw new Error(translate("mainRuntime.askExpired"));
      setAskRequests((items) => items.filter((item) => item.callId !== callId));
      setStatus(translate("mainRuntime.answerSubmitted"));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  function processFrame(
    frame: string,
    runSessionId: string,
    runWorkspace: string,
    completionTracker: { notified: boolean; terminal: boolean; startedAt: number; goalStopReason?: string },
    runAttemptId?: string,
    runTurnIndex?: number,
  ) {
    if (runAttemptId && activeRunAttemptRef.current.get(runSessionId) !== runAttemptId) return;
    const parsed = parseSseFrame(frame);
    if (!parsed) return;
    const batch = textDeltaBatch(runSessionId);
    const data = {
      ...JSON.parse(parsed.data),
      receivedAt: Date.now(),
      ...(runTurnIndex === undefined ? {} : { turnIndex: runTurnIndex }),
      ...(runAttemptId === undefined ? {} : { runAttemptId }),
    } as AgentEvent;
    if (data.type === "goal_recovering") {
      const status = translate("mainRuntime.goalRecovering", { attempt: Number(data.attempt ?? 1) });
      updateSessionRun(runSessionId, (current) => ({ ...current, busy: true, toolProgress: null, status }));
      if (sessionIdRef.current === runSessionId) setStatus(status);
      return;
    }
    if (data.type === "goal_continuation") {
      batch.flush();
      completionTracker.terminal = false;
      const status = typeof data.progress === "string" && data.progress
        ? translate("mainRuntime.goalProgress", { progress: data.progress })
        : translate("mainRuntime.goalProgressing");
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
    if (data.type === "text_delta" || data.type === "reasoning_delta") {
      batch.push(data);
      return;
    }
    batch.flush();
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
        no_progress: translate("mainRuntime.goalStopNoProgress"),
        queued_prompt: translate("mainRuntime.goalStopQueued"),
        goal_complete: translate("mainRuntime.goalStopComplete"),
        goal_blocked: translate("mainRuntime.goalStopBlocked"),
        goal_paused: translate("mainRuntime.goalStopPaused"),
      };
      const terminalStatus = completion.status === "completed"
        ? goalStopLabels[completionTracker.goalStopReason ?? ""] ?? translate("mainRuntime.ready")
        : completion.status === "budget_exhausted"
          ? translate("main.runError")
          : completion.status === "aborted"
            ? translate("main.turnStopped")
            : String(error?.message ?? translate("mainRuntime.agentError"));
      updateSessionRun(runSessionId, (current) => finishSessionRun(current, terminalStatus));
      if (sessionIdRef.current === runSessionId) {
        setStatus(terminalStatus);
        void loadCheckpoints(runSessionId);
      }
    }
    if (parsed.event === "approval") {
      const approval = { ...data, workspacePath: runWorkspace } as unknown as Approval;
      bumpApprovalRevision(runWorkspace);
      setApprovals((items) => items.some((item) => item.approvalId === approval.approvalId)
        ? items
        : [...items, approval]);
      if (sessionIdRef.current === runSessionId) {
        setView("chat");
        setSessionRunStatus(runSessionId, translate("mainRuntime.waitingApproval", { tool: String(data.tool) }));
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
      const message = String(data.error ?? translate("mainRuntime.serverError"));
      updateSessionRun(runSessionId, (current) => finishSessionRun(current, message));
      if (sessionIdRef.current === runSessionId) setStatus(message);
      return;
    }
    if (data.type === "turn_journal_error") {
      const message = typeof data.message === "string" ? data.message : translate("mainRuntime.journalError");
      setSessionRunStatus(runSessionId, message);
      return;
    }
    if (data.type === "usage") return;
    if (data.type === "session_usage") {
      const nextUsage = data.usage as Session["usage"] | undefined;
      if (!nextUsage) return;
      const sourceModel = typeof data.model === "string"
        ? data.model
        : nextUsage.contextUsage?.model ?? nextUsage.latestChat?.model;
      setSession((current) => current?.id === runSessionId
        ? applySessionUsageSnapshot(current, nextUsage, sourceModel)
        : current);
      const cached = sessionCacheRef.current.get(runWorkspace, runSessionId);
      if (cached) {
        sessionCacheRef.current.set(
          runWorkspace,
          runSessionId,
          applySessionUsageSnapshot(cached.session, nextUsage, sourceModel),
          cached.tailApplied,
        );
      }
      updateSessionRun(runSessionId, (current) => current.metrics
        ? {
          ...current,
          metrics: {
            ...current.metrics,
            contextUsage: replaceRunContextUsage(
              current.metrics.contextUsage,
              nextUsage.contextUsage,
              sourceModel,
              current.metrics.contextUsage?.model ?? sourceModel,
            ),
          },
        }
        : current);
      return;
    }
    if (data.type === "run_metrics") {
      updateSessionRun(runSessionId, (current) => ({
        ...current,
        metrics: mergeRunMetrics(current.metrics, {
          ...(data as unknown as RunMetrics),
          estimated: false,
        }),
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
      const contextUsage = {
        usedTokens: inputTokens,
        source: "estimate" as const,
        ...(typeof data.model === "string" ? { model: data.model } : {}),
        ...(contextWindow === undefined ? {} : { contextWindow }),
        breakdown,
        skillCount: typeof data.skillCount === "number" ? data.skillCount : 0,
      };
      updateSessionRun(runSessionId, (current) => {
        const durationMs = typeof data.durationMs === "number"
          ? data.durationMs
          : (current.metrics?.durationMs ?? 0);
        const timeToFirstTokenMs = typeof data.timeToFirstTokenMs === "number"
          ? data.timeToFirstTokenMs
          : (current.metrics?.timeToFirstTokenMs ?? null);
        if (current.metrics && current.metrics.estimated === false) {
          return {
            ...current,
            metrics: {
              ...current.metrics,
              durationMs,
              timeToFirstTokenMs,
              contextUsage,
            },
          };
        }
        return {
          ...current,
          metrics: {
            usage: { inputTokens, outputTokens },
            cache: null,
            durationMs,
            timeToFirstTokenMs,
            estimated: true,
            contextUsage,
          },
        };
      });
      return;
    }
    if (data.type === "tool_call_progress") return;
    if (data.type === "tool_result" && data.tool === "ask_user") {
      setAskRequests((items) => items.filter((item) => item.callId !== data.callId));
    }
    if (data.type === "tool_result" && data.tool === "distill_skill") {
      refreshSlashSkillsRef.current();
      window.dispatchEvent(new CustomEvent("vibe-harness:skills-changed"));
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
    if (data.type === "compaction_started" || data.type === "compaction_completed") {
      const compactionId = typeof data.compactionId === "string"
        ? data.compactionId
        : typeof data.id === "string"
          ? data.id
          : undefined;
      if (compactionId) {
        const nowIso = new Date(typeof data.receivedAt === "number" ? data.receivedAt : Date.now()).toISOString();
        const upsertCompaction = (target: Session): Session => {
          const list = target.compactions ?? [];
          const idx = list.findIndex((item) => item.id === compactionId);
          const existing = idx >= 0 ? list[idx] : undefined;
          const nextRecord: NonNullable<Session["compactions"]>[number] = {
            id: compactionId,
            startedAt: existing?.startedAt ?? nowIso,
            providerId: typeof data.providerId === "string" ? data.providerId : existing?.providerId ?? "",
            ...(typeof data.model === "string" ? { model: data.model } : existing?.model ? { model: existing.model } : {}),
            ...(data.type === "compaction_completed"
              ? {
                status: (data.status === "failed" || data.status === "interrupted" ? data.status : "completed") as "completed" | "failed" | "interrupted",
                endedAt: nowIso,
                ...(data.mode === "provider" || data.mode === "summary" ? { mode: data.mode } : {}),
                ...(typeof data.error === "string" ? { error: data.error } : {}),
              }
              : existing?.status ? { status: existing.status } : {}),
          };
          const nextList = idx >= 0
            ? list.map((item, i) => i === idx ? nextRecord : item)
            : [...list, nextRecord];
          return { ...target, compactions: nextList };
        };
        setSession((current) => current?.id === runSessionId ? upsertCompaction(current) : current);
        const cached = sessionCacheRef.current.get(runWorkspace, runSessionId);
        if (cached) {
          sessionCacheRef.current.set(runWorkspace, runSessionId, upsertCompaction(cached.session), cached.tailApplied);
        }
      }
    }
    if (data.type === "file_changed") {
      if (sessionIdRef.current === runSessionId) void loadCheckpoints(runSessionId);
      if (sessionIdRef.current === runSessionId && view === "git") void refreshGit();
    }
    updateSessionRun(runSessionId, (current) => {
      if (data.type === "permission_blocked" && typeof data.toolCallId === "string"
        && current.events.some((item) => item.type === "permission_blocked"
          && item.toolCallId === data.toolCallId)) return current;
      const elapsedMs = Date.now() - completionTracker.startedAt;
      const metrics = (data.type === "tool_start" || data.type === "tool_result") && current.metrics
        ? { ...current.metrics, durationMs: Math.max(current.metrics.durationMs, elapsedMs) }
        : current.metrics;
      return { ...current, metrics, events: [...current.events, data] };
    });
    if (data.type === "tool_start") {
      const message = translate("mainRuntime.runningTool", { tool: String(data.tool) });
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
        ? remember ? translate("mainRuntime.approvedRemembered", { tool: item.tool }) : translate("mainRuntime.approvedTool", { tool: item.tool })
        : translate("mainRuntime.deniedTool", { tool: item.tool }));
      if (remember) await refreshApprovalRules();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setApprovalErrors((items) => ({ ...items, [item.approvalId]: message }));
      setStatus(translate("main.approvalError", { error: message }));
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
    if (!await requestConfirmation({ message: translate("mainRuntime.confirmClearApprovals"), danger: true })) return;
    await api("/api/approval-rules?all=1", { method: "DELETE" });
    await refreshApprovalRules();
  }

  async function login() {
    setOpenAIConnecting(true);
    setOpenAIConnectionError("");
    setStatus(translate("mainRuntime.openingOpenAILogin"));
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
      setStatus(accountModels.length > 0 ? "" : translate("mainRuntime.openAINoModels"));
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

  function changeSelectedReasoning(effort: string, targetModelId = model) {
    setReasoningEfforts((current) => {
      const next = { ...current };
      if (effort) next[targetModelId] = effort;
      else delete next[targetModelId];
      localStorage.setItem("vibeharness.reasoningEfforts", JSON.stringify(next));
      return next;
    });
    if (targetModelId.startsWith("openai/")) {
      setOpenAIReasoningEffort(effort);
      if (reasoningSaveTimerRef.current !== null) window.clearTimeout(reasoningSaveTimerRef.current);
      reasoningSaveTimerRef.current = window.setTimeout(() => {
        void saveOpenAIReasoning({ reasoningEffort: effort, reasoningSummary: openAIReasoningSummary })
          .catch((error) => setStatus(error instanceof Error ? error.message : String(error)));
      }, 280);
      return;
    }
    if (targetModelId.startsWith("google/") || targetModelId.startsWith("anthropic/") || targetModelId.startsWith("deepseek/")) {
      const handler = targetModelId.startsWith("google/")
        ? googleHandlers
        : targetModelId.startsWith("anthropic/")
          ? anthropicHandlers
          : deepSeekHandlers;
      if (reasoningSaveTimerRef.current !== null) window.clearTimeout(reasoningSaveTimerRef.current);
      reasoningSaveTimerRef.current = window.setTimeout(() => {
        void handler.saveReasoning({ reasoningEffort: effort })
          .catch((error) => setStatus(error instanceof Error ? error.message : String(error)));
      }, 280);
      return;
    }

    const match = /^custom\/([^/]+)\/(.+)$/.exec(targetModelId);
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

  async function processComposerFile(entry: PendingComposerFile, controller: AbortController, imageAllowed: boolean) {
    const { file, id } = entry;
    try {
      controller.signal.throwIfAborted();
      if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
        throw new Error(translate("composerAttachments.tooLarge", {
          name: file.name, limit: 512,
        }));
      }
      if (isInlineComposerImage(file)) {
        if (!imageAllowed) throw new Error(translate("mainRuntime.maxImagesPerMessage", { count: MAX_COMPOSER_IMAGES }));
        const image = await prepareComposerImage(file);
        controller.signal.throwIfAborted();
        finishFile(id, { image });
      } else {
        if (!workspace) throw new Error(translate("composerAttachments.workspaceRequired"));
        const attachment = await api<ComposerAttachment>(binaryAttachmentUrl(file.name, composerFolder?.id), {
          method: "POST", signal: controller.signal,
          headers: { "content-type": "application/octet-stream" },
          body: file,
        }, workspace);
        controller.signal.throwIfAborted();
        finishFile(id, { attachment });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        updatePending((items) => items.map((item) => item.id === id ? { ...item, status: "error", error: message } : item));
      }
    } finally {
      if (attachmentControllers.current.get(id) === controller) attachmentControllers.current.delete(id);
    }
  }

  function addComposerFiles(files: readonly File[]) {
    const entries = createPendingComposerFiles(files);
    updatePending((items) => [...items, ...entries]);
    let remainingImages = Math.max(0, MAX_COMPOSER_IMAGES - composerImages.length
      - pendingComposerFiles.filter((item) => item.status === "loading" && isInlineComposerImage(item.file)).length);
    const jobs = entries.map((entry) => {
      const controller = new AbortController();
      attachmentControllers.current.set(entry.id, controller);
      const imageAllowed = !isInlineComposerImage(entry.file) || remainingImages-- > 0;
      return { entry, controller, imageAllowed };
    });
    // Process sequentially to avoid decoding or uploading many large files at once.
    void (async () => {
      for (const job of jobs) await processComposerFile(job.entry, job.controller, job.imageAllowed);
    })();
  }

  function removePendingFile(id: string) {
    attachmentControllers.current.get(id)?.abort();
    attachmentControllers.current.delete(id);
    updatePending((items) => items.filter((item) => item.id !== id));
  }

  function retryPendingFile(entry: PendingComposerFile) {
    const controller = new AbortController();
    attachmentControllers.current.set(entry.id, controller);
    updatePending((items) => items.map((item) => item.id === entry.id ? { ...item, status: "loading", error: undefined } : item));
    void processComposerFile(entry, controller, composerImages.length < MAX_COMPOSER_IMAGES);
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
      setStatus(translate("mainRuntime.promptPolished"));
      textareaRef.current?.focus();
    } catch (error) {
      setStatus(translate("mainRuntime.promptPolishFailed", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setPolishing(false);
    }
  }

  function resolveActiveGitFolderId(repos: readonly GitRepoSummary[], preferredFolderId?: string): string {
    return resolveGitFolderSelection(repos, preferredFolderId ?? selectedGitFolderIdRef.current);
  }

  async function gitApi<T>(path: string, init: RequestInit = {}, root = gitWorkspaceRef.current || workspace): Promise<T> {
    const readOnly = !init.method || init.method === "GET";
    if (!readOnly) {
      if (gitMutationRef.current) throw new Error(translate("git.operationInProgress"));
      gitMutationRef.current = true;
      setGitMutationPending(true);
    }
    try {
      return await api<T>(path, {
        ...init,
        signal: init.signal ?? (readOnly ? AbortSignal.timeout(35_000) : undefined),
      }, root);
    } finally {
      if (!readOnly) {
        gitMutationRef.current = false;
        setGitMutationPending(false);
      }
    }
  }

  function selectGitFolder(root: string, folderId: string) {
    if (gitWorkspaceRef.current === root && selectedGitFolderIdRef.current === folderId) return;
    gitWorkspaceRef.current = root;
    selectedGitFolderIdRef.current = folderId;
    setGitWorkspace(root);
    setSelectedGitFolderId(folderId);
    setGitStatus(null);
    setGitDiff("");
    setGitFile("");
    setGitCommits([]);
    gitCommitsRef.current = [];
    ++gitHistoryRequest.current;
    setGitHistoryLoading(false);
    setGitHistoryMore(false);
    setGitBranches([]);
    ++gitStashRequest.current;
    setGitStashes([]);
    setGitStashLoading(false);
    setGitAmend(null);
    setGitCommitHash("");
    setGitCommitDetail(null);
    setGitBranchMenuOpen(false);
    setCommitMessage("");
    gitSelection.current = { path: "", staged: false };
    ++gitDiffRequest.current;
    ++gitCommitRequest.current;
    void refreshGit(folderId);
  }

  async function refreshGit(preferredFolderId?: string, background = false) {
    if (background && gitRefreshInFlight.current) return;
    const request = ++gitRefreshRequest.current;
    const root = gitWorkspaceRef.current || workspace;
    gitRefreshInFlight.current = true;
    if (!background) setGitLoading(true);
    setGitError("");
    try {
      const { repos } = await gitApi<{ repos: GitRepoSummary[] }>("/api/git/repos", {}, root);
      if (request !== gitRefreshRequest.current) return;
      setGitRepos(repos);
      setGitRepoCache((previous) => ({ ...previous, [root]: repos }));
      const folderId = resolveActiveGitFolderId(repos, preferredFolderId);
      selectedGitFolderIdRef.current = folderId;
      setSelectedGitFolderId(folderId);
      const folderQuery = folderId ? `?folder=${encodeURIComponent(folderId)}` : "";
      const folderAmp = folderId ? `&folder=${encodeURIComponent(folderId)}` : "";
      if (!repos.some((repo) => repo.folderId === folderId && repo.isRepo)) {
        setGitStatus(null);
        setGitCommits([]);
        setGitBranches([]);
        setGitFile("");
        setGitDiff("");
        return;
      }
      const [result, history, branches] = await Promise.all([
        gitApi<GitStatus>(`/api/git/status${folderQuery}`, {}, root),
        gitApi<{ commits: GitCommit[] }>(`/api/git/log?limit=31${folderAmp}`, {}, root),
        gitApi<{ branches: GitBranch[] }>(`/api/git/branches${folderQuery}`, {}, root),
      ]);
      if (request !== gitRefreshRequest.current) return;
      setGitStatus(result);
      const previousHistory = gitCommitsRef.current;
      if (!previousHistory.length || previousHistory[0]?.hash !== history.commits[0]?.hash) {
        ++gitHistoryRequest.current;
        setGitHistoryLoading(false);
        setGitCommits(history.commits.slice(0, 30));
        setGitHistoryMore(history.commits.length > 30);
      }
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
        void loadGitDiff(selectedPath, staged, folderId);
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
      if (request === gitRefreshRequest.current) {
        gitRefreshInFlight.current = false;
        setGitLoading(false);
      }
    }
  }

  async function refreshComposerGit() {
    if (composerFolderIdRef.current !== composerFolder?.id) return;
    const request = ++composerGitRequest.current;
    const folderId = composerFolder?.id;
    setComposerGitStatus((previous) => previous && composerFolder && sameWorkspacePath(previous.root, composerFolder.path)
      ? previous : null);
    if (!folderId) setComposerGitBranches([]);
    if (!folderId) return;
    try {
      const { repos } = await api<{ repos: GitRepoSummary[] }>("/api/git/repos", {}, workspace);
      if (request !== composerGitRequest.current || !repos.some((repo) => repo.folderId === folderId && repo.isRepo)) return;
      const folderQuery = `?folder=${encodeURIComponent(folderId)}`;
      const [status, branches] = await Promise.all([
        api<GitStatus>(`/api/git/status${folderQuery}`, {}, workspace),
        api<{ branches: GitBranch[] }>(`/api/git/branches${folderQuery}`, {}, workspace),
      ]);
      if (request !== composerGitRequest.current) return;
      setComposerGitStatus(status);
      setComposerGitBranches(branches.branches);
    } catch {
      if (request === composerGitRequest.current) {
        setComposerGitStatus(null);
        setComposerGitBranches([]);
      }
    }
  }

  useEffect(() => {
    void refreshComposerGit();
    return () => { ++composerGitRequest.current; };
  }, [workspace, composerFolder?.id, workspaceDefinitions]);

  function selectComposerFolder(folderId: string) {
    if (!composerFolderOptions.some((folder) => folder.id === folderId)) return;
    const next = { ...composerFolders, [composerFolderKey]: folderId };
    setComposerFolders(next);
    try { localStorage.setItem("vibeharness.composer-folders", JSON.stringify(next)); } catch { /* Storage is optional. */ }
    setProjectOpen(false);
    setBranchOpen(false);
  }

  async function loadGitDiff(filePath: string, staged = false, explicitFolderId?: string) {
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
    const folderId = explicitFolderId ?? selectedGitFolderIdRef.current;
    const folderAmp = folderId ? `&folder=${encodeURIComponent(folderId)}` : "";
    try {
      const result = await gitApi<{ diff: string }>(
        `/api/git/diff?path=${encodeURIComponent(filePath)}&staged=${staged}${folderAmp}`,
      );
      if (request === gitDiffRequest.current) {
        setGitDiff(result.diff);
        setGitDiffLoading(false);
      }
    } catch (error) {
      if (request === gitDiffRequest.current) {
        setGitDiff("");
        setGitDiffLoading(false);
        setGitError(error instanceof Error ? error.message : String(error));
      }
    }
  }

  async function loadGitCommit(hash: string) {
    const request = ++gitCommitRequest.current;
    setGitCommitHash(hash);
    setGitCommitDetail(null);
    setGitError("");
    const folderId = selectedGitFolderIdRef.current;
    const folderAmp = folderId ? `&folder=${encodeURIComponent(folderId)}` : "";
    try {
      const detail = await gitApi<{ commit: GitCommit; body: string; patch: string }>(
        `/api/git/commit-detail?hash=${encodeURIComponent(hash)}${folderAmp}`,
      );
      if (request === gitCommitRequest.current) setGitCommitDetail(detail);
    } catch (error) {
      if (request === gitCommitRequest.current) setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function loadMoreGitHistory() {
    if (gitHistoryLoading || !gitHistoryMore) return;
    const request = ++gitHistoryRequest.current;
    const folderId = selectedGitFolderIdRef.current;
    const skip = gitCommits.length;
    setGitHistoryLoading(true);
    try {
      const result = await gitApi<{ commits: GitCommit[] }>(
        `/api/git/log?limit=31&skip=${skip}&folder=${encodeURIComponent(folderId)}`,
      );
      if (request !== gitHistoryRequest.current) return;
      setGitCommits((previous) => [...previous, ...result.commits.slice(0, 30)]);
      setGitHistoryMore(result.commits.length > 30);
    } catch (error) {
      if (request === gitHistoryRequest.current) setGitError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === gitHistoryRequest.current) setGitHistoryLoading(false);
    }
  }

  async function loadGitStashes() {
    const folderId = selectedGitFolderIdRef.current;
    const root = gitWorkspaceRef.current || workspace;
    if (!folderId) return;
    const request = ++gitStashRequest.current;
    setGitStashLoading(true);
    try {
      const result = await gitApi<{ stashes: GitStashItem[] }>(`/api/git/stashes?folder=${encodeURIComponent(folderId)}`, {}, root);
      if (request === gitStashRequest.current) setGitStashes(result.stashes);
    } catch (error) {
      if (request === gitStashRequest.current) setGitError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === gitStashRequest.current) setGitStashLoading(false);
    }
  }

  useEffect(() => {
    if (view === "git" && gitAuxTab === "stashes" && selectedGitFolderId && gitStatus) void loadGitStashes();
    return () => { ++gitStashRequest.current; };
  }, [view, gitAuxTab, gitWorkspace, selectedGitFolderId, Boolean(gitStatus)]);

  async function manageGit(action: GitManageAction): Promise<string | null> {
    const folderId = selectedGitFolderIdRef.current;
    const root = gitWorkspaceRef.current || workspace;
    if (!folderId) return translate("git.folderNotRepository");
    let failure: string | null = null;
    try {
      await gitApi("/api/git/manage", { method: "POST", body: JSON.stringify({ ...action, folder: folderId }) }, root);
    } catch (error) {
      failure = error instanceof ApiResponseError && error.status === 404 && error.message === "Route not found."
        ? translate("git.serverUpdateRequired")
        : error instanceof Error ? error.message : String(error);
    } finally {
      if (root === gitWorkspaceRef.current && folderId === selectedGitFolderIdRef.current) {
        await refreshGit();
        if (gitAuxTab === "stashes") await loadGitStashes();
        if (failure) setGitError(failure);
      }
    }
    return failure;
  }

  async function openGitAmend() {
    const head = gitCommitsRef.current[0]?.hash;
    const folder = selectedGitFolderIdRef.current;
    const root = gitWorkspaceRef.current || workspace;
    if (!head || !folder) return;
    try {
      const detail = await gitApi<{ commit: GitCommit; body: string }>(
        `/api/git/commit-detail?hash=${encodeURIComponent(head)}&folder=${encodeURIComponent(folder)}`, {}, root,
      );
      if (root !== gitWorkspaceRef.current || folder !== selectedGitFolderIdRef.current) return;
      setGitAmend({ head, message: [detail.commit.subject, detail.body].filter(Boolean).join("\n\n"), error: "" });
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function updateGitStage(filePath: string, staged: boolean) {
    const folderId = selectedGitFolderIdRef.current;
    try {
      await gitApi(`/api/git/${staged ? "stage" : "unstage"}`, {
        method: "POST",
        body: JSON.stringify({ paths: [filePath], ...(folderId ? { folder: folderId } : {}) }),
      });
      await refreshGit();
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function stageAllGit() {
    const folderId = selectedGitFolderIdRef.current;
    try {
      await gitApi("/api/git/stage-all", {
        method: "POST",
        body: JSON.stringify(folderId ? { folder: folderId } : {}),
      });
      await refreshGit();
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    }
  }

  async function unstageAllGit() {
    const folderId = selectedGitFolderIdRef.current;
    const root = gitWorkspaceRef.current || workspace;
    const paths = gitStatus?.files.filter((file) => !file.untracked && file.index.trim()).map((file) => file.path) ?? [];
    let failure = "";
    try {
      for (let index = 0; index < paths.length; index += 200) {
        await gitApi("/api/git/unstage", {
          method: "POST",
          body: JSON.stringify({ paths: paths.slice(index, index + 200), folder: folderId }),
        }, root);
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      if (root === gitWorkspaceRef.current && folderId === selectedGitFolderIdRef.current) {
        await refreshGit();
        if (failure) setGitError(failure);
      }
    }
  }

  async function createGitCommit() {
    if (!commitMessage.trim()) return;
    const folderId = selectedGitFolderIdRef.current;
    try {
      await gitApi("/api/git/commit", {
        method: "POST",
        body: JSON.stringify({ message: commitMessage, ...(folderId ? { folder: folderId } : {}) }),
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
    const folderId = selectedGitFolderIdRef.current;
    try {
      const result = await gitApi<{ message: string }>("/api/git/commit-message", {
        method: "POST",
        body: JSON.stringify({
          ...(session?.id ? { sessionId: session.id } : {}),
          ...(model ? { model } : {}),
          ...(folderId ? { folder: folderId } : {}),
        }),
      });
      setCommitMessage(result.message);
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error));
    } finally {
      setCommitMessageGenerating(false);
    }
  }

  function openBranchDialog() {
    setBranchDialogError(null);
    setBranchDialogOpen(true);
  }

  async function changeGitBranch(action: "create" | "switch", name: string, explicitFolderId?: string) {
    if (gitBranchChanging.current) return false;
    gitBranchChanging.current = true;
    const folderId = explicitFolderId ?? selectedGitFolderIdRef.current;
    try {
      setComposerGitError(null);
      setGitBranchFailure(null);
      setBranchDialogError(null);
      const branchRequest: RequestInit = {
        method: "POST",
        body: JSON.stringify({ action, name, ...(folderId ? { folder: folderId } : {}) }),
      };
      if (explicitFolderId) await api("/api/git/branch", branchRequest, workspace);
      else await gitApi("/api/git/branch", branchRequest);
      if (explicitFolderId) await refreshComposerGit();
      else {
        ++gitCommitRequest.current;
        setGitCommitHash("");
        setGitCommitDetail(null);
        await refreshGit();
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failure: GitBranchFailure = {
        message,
        ...(error instanceof ApiResponseError && error.code ? { code: error.code } : {}),
      };
      setBranchDialogError(failure);
      if (action === "switch") {
        setGitError("");
        setGitBranchFailure(failure);
      }
      else setGitError(message);
      if (explicitFolderId) setComposerGitError(failure);
      return false;
    } finally {
      gitBranchChanging.current = false;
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
    const folderId = selectedGitFolderIdRef.current;
    try {
      if (confirmation.action === "discard") {
        await gitApi("/api/git/discard", {
          method: "POST",
          body: JSON.stringify({ paths: confirmation.paths, ...(folderId ? { folder: folderId } : {}) }),
        });
      } else if (confirmation.action === "pull") {
        const result = await gitApi<{ summary: string }>("/api/git/pull", {
          method: "POST",
          body: JSON.stringify(folderId ? { folder: folderId } : {}),
        });
        setGitError("");
        setStatus(result.summary);
      } else {
        const result = await gitApi<{ summary: string }>("/api/git/push", {
          method: "POST",
          body: JSON.stringify({ force: confirmation.force, ...(folderId ? { folder: folderId } : {}) }),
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
      setStatus(translate("mainRuntime.workspacePickerDesktop"));
      return;
    }
    if (addingWorkspace) return;
    setAddingWorkspace(true);
    try {
      const result = await window.vibeHarness.addWorkspace();
      if (result.cancelled || !result.workspace) return;
      if (result.workspaces) setWorkspaces(result.workspaces);
      const defs = await window.vibeHarness.listWorkspaceDefinitions?.().catch(() => undefined);
      if (Array.isArray(defs)) {
        setWorkspaceDefinitions(Object.fromEntries(defs.map((item) => [item.id, item])));
        setWorkspaceNames((current) => ({
          ...Object.fromEntries(defs.map((item) => [item.id, item.name])),
          ...current,
        }));
      }
      setStatus(translate("mainRuntime.workspaceAdded", {
        name: workspaceNames[result.workspace] ?? workspaceDefinitions[result.workspace]?.name ?? workspaceName(result.workspace),
      }));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setAddingWorkspace(false);
    }
  }

  async function addFolderToWorkspaceUi(workspaceId: string) {
    try {
      const addFn = window.vibeHarness?.addWorkspaceFolder;
      if (!addFn) return;
      const result = await addFn(workspaceId);
      if (result.cancelled) return;
      setWorkspaceDefinitions(Object.fromEntries(result.workspaces.map((item) => [item.id, item])));
      setWorkspaceMenu(null);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function removeFolderFromWorkspaceUi(workspaceId: string, folderId: string) {
    try {
      const removeFn = window.vibeHarness?.removeWorkspaceFolder;
      if (!removeFn) return;
      const result = await removeFn(workspaceId, folderId);
      setWorkspaceDefinitions(Object.fromEntries(result.workspaces.map((item) => [item.id, item])));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function removeWorkspaceFromList(path: string) {
    if (sameWorkspacePath(path, workspace)) {
      setStatus(translate("mainRuntime.switchWorkspaceBeforeRemove"));
      return;
    }
    if (!window.vibeHarness) {
      setStatus(translate("mainRuntime.workspaceRemoveDesktop"));
      return;
    }
    const name = workspaceNames[path] ?? workspaceName(path);
    if (!await requestConfirmation({ message: translate("mainRuntime.confirmRemoveWorkspace", { name }), danger: true })) return;
    try {
      const result = await window.vibeHarness.removeWorkspace(path);
      setWorkspaces(result.workspaces);
      setWorkspaceNames(result.workspaceNames);
      setWorkspaceSessions((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !sameWorkspacePath(key, path)),
      ));
      setWorkspaceMenu(null);
      setStatus(translate("mainRuntime.workspaceRemoved", { name }));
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
        setStatus(translate("mainRuntime.loadWorkspaceSessionsError", { error: error instanceof Error ? error.message : String(error) }));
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
    setSideChatSession(null);
    setSideChatError("");
    setStatus(translate("mainRuntime.openingWorkspace"));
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
      setStatus(translate("mainRuntime.openWorkspaceDesktop"));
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
    setWorkflowMenuOpen(false);
    try {
      const target = session ?? await createSession(workspace);
      if (!target) return;
      await api("/api/workflow/selection", {
        method: "POST",
        body: JSON.stringify({ sessionId: target.id, profile }),
      });
      setWorkflowProfile(profile);
      setWorkflowNodeId(null);
    } catch (error) {
      setStatus(translate("mainRuntime.switchWorkflowError", { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  async function activateWorkspace(path: string) {
    if (!window.vibeHarness) {
      setStatus(translate("mainRuntime.switchWorkspaceDesktop"));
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
      void api<{ profiles: WorkflowOption[] }>("/api/workflow/profiles")
        .then(({ profiles }) => setWorkflowOptions(profiles))
        .catch(() => undefined);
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
      setStatus(translate("mainRuntime.switchWorkspaceDesktop"));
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
      if (!window.vibeHarness) throw new Error(translate("mainRuntime.saveWorkspaceNameDesktop"));
      const names = await window.vibeHarness.setWorkspaceName(path, name);
      setWorkspaceNames(names);
      setWorkspaceDefinitions((current) => {
        const entry = current[path];
        if (!entry) return current;
        return { ...current, [path]: { ...entry, name } };
      });
      setWorkspaceToRename(null);
    } catch (error) {
      setStatus(translate("mainRuntime.saveWorkspaceNameError", { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  const empty = !session?.messages?.length
    && events.length === 0
    && !(currentRun.previousTurnEvents?.length)
    && !busy;
  const persistedToolEvents = useMemo(
    () => {
      const messages = session?.messages ?? [];
      const firstVisibleTimestamp = session?.hasMoreBefore
        ? messages
            .map((message) => (message.createdAt ? Date.parse(message.createdAt) : Number.NaN))
            .find((ts) => Number.isFinite(ts))
        : undefined;
      return buildPersistedTrajectoryRows(messages, session?.turns ?? [], {
        compactions: session?.compactions ?? [],
      })
        .map((row) => row.event)
        .filter((event) => {
          if (event.type === "tool_start" || event.type === "tool_result") return true;
          if (event.type === "compaction") {
            if (firstVisibleTimestamp !== undefined && typeof event.receivedAt === "number") {
              return event.receivedAt >= firstVisibleTimestamp;
            }
            return true;
          }
          if (event.type === "turn_interrupted" && event.turnStatus === "aborted") {
            if (firstVisibleTimestamp !== undefined && typeof event.receivedAt === "number") {
              return event.receivedAt >= firstVisibleTimestamp;
            }
            return true;
          }
          return false;
        });
    },
    [session?.compactions, session?.hasMoreBefore, session?.messages, session?.turns],
  );
  const chatEvents = useMemo(
    () => {
      const liveEvents = [
        ...(currentRun.previousTurnEvents ?? []),
        ...anchorRunEventsToLatestTurn(
          events,
          session?.messages ?? [],
          currentRun.turnIndex,
        ),
      ];
      const liveAbortedTurns = new Set(
        liveEvents
          .filter((event) => event.type === "error"
            && (event.error as { name?: unknown } | undefined)?.name === "AbortError"
            && typeof event.turnIndex === "number")
          .map((event) => event.turnIndex as number),
      );
      const visiblePersisted = persistedToolEvents.filter((event) =>
        event.type !== "turn_interrupted"
        || typeof event.turnIndex !== "number"
        || !liveAbortedTurns.has(event.turnIndex));
      const mergedLiveEvents = mergeToolLifecycleEvents(liveEvents);
      return removePersistedAssistantDuplicates(
        session?.messages ?? [],
        mergeToolLifecycleEvents(
          combinePersistedAndLiveToolEvents(visiblePersisted, mergedLiveEvents, {
            preferPersistedOutcomes: !busy,
          }),
          { closeUnfinished: !busy },
        ),
      );
    },
    [busy, currentRun.previousTurnEvents, currentRun.turnIndex, events, persistedToolEvents, session?.messages],
  );
  const showWorkingIndicator = shouldShowWorkingIndicator(busy, session?.messages ?? [], chatEvents);
  const planProgress = useMemo(() => latestPlanProgress(chatEvents), [chatEvents]);
  const planReplyIndex = useMemo(
    () => latestPlanReplyMessageIndex(session?.messages ?? [], session?.turns ?? []),
    [session?.messages, session?.turns],
  );
  const planReply = planReplyIndex >= 0 ? session?.messages?.[planReplyIndex]?.content : undefined;
  const planStreaming = busy && currentRun.mode === "plan";
  const showingLivePlan = currentRun.mode === "plan" && currentRun.turnIndex !== undefined;
  const livePlan = useMemo(
    () => showingLivePlan ? currentPlanStream(currentRun.events) : "",
    [showingLivePlan, currentRun.events],
  );
  const savedReviewedPlan = useMemo(() => {
    if (!session?.id || !planReply) return null;
    try { return readReviewedPlan(localStorage, session.id, planReply); } catch { return null; }
  }, [session?.id, planReply]);
  const reviewedPlan = session && planReply
    && reviewedPlanDraft?.sessionId === session.id
    && reviewedPlanDraft.sourcePlan === planReply
    ? reviewedPlanDraft.content
    : savedReviewedPlan?.content ?? planReply;
  const activeChildId = inspectorTab === "sidechat"
    ? sideChatSession?.id
    : openedSubagentSession?.id;
  const approvalSelection = selectVisibleApproval({
    approvals,
    workspacePath: workspace,
    ...(session?.id === undefined ? {} : { sessionId: session.id }),
    ...(activeChildId === undefined ? {} : { childSessionId: activeChildId }),
    sameWorkspacePath,
  });
  const visibleApproval = approvalSelection.approval;
  const activeSubagentCount = parentSubagentRuns.filter(
    (run) => run.status === "running",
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
  const openLearningSkillFile = async (targetWorkspace: string, path: string) => {
    if (!sameWorkspacePath(targetWorkspace, workspaceRef.current)) {
      await activateWorkspace(targetWorkspace);
      if (!sameWorkspacePath(targetWorkspace, workspaceRef.current)) return;
    }
    setView("chat");
    setContentTab("chat");
    openWorkspaceFile(path);
  };
  const revealWorkspace = async (path = workspace) => {
    try {
      const error = await window.vibeHarness?.revealWorkspace(path);
      if (error) setStatus(translate("mainRuntime.revealWorkspaceError", { error }));
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const visualUsage = runMetrics?.usage ?? session?.usage?.latestChat ?? null;
  const liveContextUsage = resolveActiveContextUsage({
    model,
    live: runMetrics?.contextUsage,
    saved: session?.usage?.contextUsage,
    savedModel: session?.model ?? session?.usage?.latestChat?.model,
  });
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
  const sideChatRun = sideChatSession
    ? sessionRuns[sideChatSession.id] ?? EMPTY_SESSION_RUN
    : EMPTY_SESSION_RUN;
  const openedSubagentRun = openedSubagentSession
    ? sessionRuns[openedSubagentSession.id] ?? EMPTY_SESSION_RUN
    : EMPTY_SESSION_RUN;
  const refreshSlashLists = useCallback(() => {
    const now = Date.now();
    if (now - lastSlashRefreshAtRef.current < 15_000) return;
    lastSlashRefreshAtRef.current = now;
    refreshSlashSkillsRef.current();
    refreshSlashCommandsRef.current();
  }, []);
  const installChildSlashSkill = useCallback(async (
    skill: SlashSkillSuggestion,
    onError: (message: string) => void,
  ): Promise<boolean> => {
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
      return true;
    } catch (error) {
      onError(translate("mainRuntime.installSkillError", { error: error instanceof Error ? error.message : String(error) }));
      return false;
    }
  }, []);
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
      <nav className="mc-rail" aria-label={translate("main.navAria")}>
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
          {view === "architecture" ? <Suspense fallback={<AppRouteLoading compact />}><ArchitectureNavigation
            profile={architectureProfile}
            onSelectProfile={(nextProfile) => {
              setArchitectureProfile(nextProfile);
              setWorkflowNodeId(null);
            }}
            onProfilesChange={(profiles) => {
              const nextProfiles = profiles.map(({ id, name }) => ({ id, name }));
              setWorkflowOptions(nextProfiles);
              setWorkflowProfile((current) => nextProfiles.some((item) => item.id === current) ? current : "standard");
            }}
            selectedNodeId={workflowNodeId}
            onSelectNode={setWorkflowNodeId}
          /></Suspense> : view === "settings" ? <Suspense fallback={<AppRouteLoading compact />}><SettingsNavigation
            section={settingsSection}
            onSection={setSettingsSection}
          /></Suspense> : view === "plugins" ? <Suspense fallback={<AppRouteLoading compact />}><PluginNavigation
            category={pluginCategory}
            onSelect={(category) => { setPluginDetailId(""); setPluginCategory(category); }}
          /></Suspense> : view === "automation" ? <Suspense fallback={<AppRouteLoading compact />}><AutomationNavigation /></Suspense> : view === "git" ? <section className="mc-panel mc-panel--conversations mc-convpanel">
            <div className="mc-convpanel__scroll">
              <div className="mc-convpanel__sectionbar">
                <p className="mc-convpanel__section">{translate("main.workspaceRepos")}</p>
                <button
                  className="mc-convpanel__add-workspace"
                  type="button"
                  title={translate("main.addWorkspace")}
                  aria-label={translate("main.addWorkspace")}
                  disabled={addingWorkspace}
                  onClick={() => void chooseWorkspace()}
                >
                  <LuFolderPlus size={15} />
                  <span>{translate(addingWorkspace ? "main.selecting" : "main.add")}</span>
                </button>
              </div>
            <div className="git-workspaces" aria-label={translate("git.workspaceRepositories")}>
              {(workspaces.length ? workspaces : workspace ? [workspace] : []).map((root) => {
                const expanded = expandedGitWorkspaces.has(root);
                const folders = workspaceDefinitions[root]?.folders ?? [];
                return <div className="git-workspaces__group" key={root}>
                  <button type="button" className="git-workspaces__toggle" aria-expanded={expanded}
                    onClick={() => setExpandedGitWorkspaces((previous) => {
                      const next = new Set(previous);
                      if (next.has(root)) next.delete(root); else next.add(root);
                      return next;
                    })}>
                    {expanded ? <LuChevronDown size={14} /> : <LuChevronRight size={14} />}
                    {expanded ? <LuFolderOpen size={16} /> : <LuFolder size={16} />}
                    <span>{workspaceNames[root] ?? workspaceDefinitions[root]?.name ?? workspaceName(root)}</span>
                  </button>
                  {expanded && <div className="git-workspaces__folders">
                    {folders.map((folder) => <button type="button" key={folder.id}
                      className="git-workspaces__folder" title={folder.path}
                      aria-current={gitWorkspace === root && selectedGitFolderId === folder.id ? "true" : undefined}
                      onClick={() => selectGitFolder(root, folder.id)}>
                      {gitRepoCache[root]?.find((repo) => repo.folderId === folder.id)?.isRepo
                        ? <LuGitBranch size={14} /> : <LuFolder size={14} />}
                      <span>{folder.alias}</span>
                    </button>)}
                  </div>}
                </div>;
              })}
            </div>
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
                  title={translate("main.addWorkspace")}
                  aria-label={translate("main.addWorkspace")}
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
                    >
                      <button
                        className="mc-convpanel__groupname"
                        type="button"
                        title={path}
                        aria-label={translate(collapsed ? "main.expandWorkspace" : "main.collapseWorkspace", {
                          name: workspaceNames[path] ?? workspaceName(path),
                        })}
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
                          title={translate("main.newChatInWorkspace", { name: workspaceNames[path] ?? workspaceName(path) })}
                          aria-label={translate("main.newChatInWorkspace", { name: workspaceNames[path] ?? workspaceName(path) })}
                          onClick={() => void newChatInWorkspace(path)}
                        >
                          <LuSquarePen size={13} />
                        </button>
                        <button
                          className="mc-convpanel__groupbtn"
                          type="button"
                          title={translate("main.workspaceActions")}
                          aria-label={translate("main.workspaceActionsFor", { name: workspaceNames[path] ?? workspaceName(path) })}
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
                          aria-label={translate("main.workspaceActions")}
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
                                workspaceNames[path] ?? workspaceDefinitions[path]?.name ?? workspaceName(path),
                              );
                              setWorkspaceMenu(null);
                            }}
                          >
                            <LuPencil size={14} />
                            {translate("main.editDisplayName")}
                          </button>
                          <button
                            className="mc-convpanel__menuitem"
                            role="menuitem"
                            type="button"
                            onClick={() => void addFolderToWorkspaceUi(path)}
                          >
                            <LuFolderPlus size={14} />
                            {translate("main.addFolderToWorkspace")}
                          </button>
                          <div className="mc-convpanel__menusep" />
                          {(workspaceDefinitions[path]?.folders.length ?? 0) > 0 && (
                            <div className="mc-convpanel__menufolders">
                              <div className="mc-convpanel__menuseclabel">{translate("main.manageFolders")}</div>
                              {(workspaceDefinitions[path]?.folders ?? []).map((folder) => {
                                const canRemoveFolder = (workspaceDefinitions[path]?.folders.length ?? 0) > 1;
                                return (
                                  <div className="mc-convpanel__menufolderrow" key={folder.id}>
                                    <button
                                      className="mc-convpanel__menufoldermain"
                                      type="button"
                                      title={folder.path}
                                      onClick={() => {
                                        setWorkspaceMenu(null);
                                        void window.vibeHarness?.revealWorkspace(path, folder.path);
                                      }}
                                    >
                                      <LuFolderOpen size={13} />
                                      <span className="mc-truncate">{folder.alias}</span>
                                    </button>
                                    {canRemoveFolder && (
                                      <button
                                        className="mc-convpanel__menufolderdel"
                                        type="button"
                                        title={translate("main.removeFolderFromWorkspace")}
                                        aria-label={translate("main.removeFolderFromWorkspace")}
                                        onClick={() => void removeFolderFromWorkspaceUi(path, folder.id)}
                                      >
                                        <LuTrash2 size={12} />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              <div className="mc-convpanel__menusep" />
                            </div>
                          )}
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
                            {translate("main.revealInExplorer")}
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
                              {translate("main.removeWorkspaceFromList")}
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
                                aria-label={translate("chat.sessionRunning")}
                                title={translate("chat.sessionRunning")}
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
                              aria-label={translate("main.renameSessionLabel", { title: sessionTitle(item) })}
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
                              title={translate("main.branchSession")}
                              aria-label={translate("main.branchSession")}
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
                              aria-label={translate("main.deleteSessionLabel", { title: sessionTitle(item) })}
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
            aria-label={translate("chat.resizeSessions")}
            aria-valuemin={panelResizeBounds("list").minimum}
            aria-valuemax={panelResizeBounds("list").maximum}
            aria-valuenow={listWidth}
            tabIndex={0}
            onPointerDown={(event) => startPanelResize("list", event)}
            onPointerMove={movePanelResize}
            onPointerLeave={(event) => event.currentTarget.style.setProperty("--cursor-y", "50%")}
            onPointerUp={endPanelResize}
            onPointerCancel={endPanelResize}
            onLostPointerCapture={endPanelResize}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                nudgePanelResize("list", event.key === "ArrowRight" ? 1 : -1);
              }
            }}
          />
        </aside>
        <main className={`mc-panel mc-panel--content${empty && view === "chat" ? " mc-panel--content-empty" : ""}`}>
          {view === "chat" ? <>
            <header className="mc-header"><div className="mc-header__bar">
              <div className="mc-header__title"><div className="mc-header__titles"><span className="mc-header__name">{sessionTitle(session)}</span><span className="mc-header__cwd">{workspace || status}</span></div></div>
              <div className="mc-viewtabs" role="tablist" aria-label={translate("main.mainViewAria")}>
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
                    title={translate("main.exportMarkdown")}
                    aria-label={translate("main.exportMarkdown")}
                    onClick={() => void exportSession()}
                  >
                    <LuDownload size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title={translate("main.searchChats")}
                    aria-label={translate("main.searchChats")}
                    onClick={openSearch}
                  >
                    <LuSearch size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title={translate("main.toggleInspector")}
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
                    setShowJumpToLatest(stream.scrollHeight - stream.scrollTop - stream.clientHeight > 120);
                  }}
                >
                  <div className="mc-stream__inner">
                    {session && loadingSessionId === session.id && !(session.messages?.length) ? <div className="mc-empty">
                      <div className="mc-empty__emblem" aria-hidden="true">
                        <img className="mc-empty__logo" src={emptyLogo} alt="" draggable={false} />
                      </div>
                      <div className="mc-empty__copy">
                        <p className="mc-empty__text">{sessionTitle(session)}</p>
                        <span className="empty-description">{translate("main.loadingTranscript")}</span>
                      </div>
                    </div> : empty ? <div className="mc-empty">
                      <div className="mc-empty__emblem" aria-hidden="true">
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
                          {translate(loadingFullHistory ? "main.loadingFullHistory" : "main.loadFullHistoryHint")}
                        </button>
                      </div>}
                      <Suspense fallback={<AppRouteLoading compact />}>
                        <ChatTimeline
                          messages={session?.messages ?? []}
                          events={chatEvents}
                          running={busy}
                          renderEvent={renderTimelineEvent}
                          hiddenPlanMessageIndex={planReplyIndex >= 0 ? planReplyIndex : undefined}
                          hiddenPlanTurnIndex={currentRun.mode === "plan" ? currentRun.turnIndex : undefined}
                          turns={session?.turns ?? []}
                          checkpoints={checkpoints}
                          confirmingCheckpointId={checkpointRestoreId}
                          checkpointError={checkpointActionError}
                          onUndoCheckpoint={(checkpoint) => void restoreCheckpoint(checkpoint)}
                          onViewCheckpointChanges={(checkpoint) => {
                            const firstFile = changedCheckpointFiles(checkpoint)[0];
                            if (firstFile) openCheckpointDiff(checkpoint, firstFile);
                          }}
                          onSelectCheckpointFile={openCheckpointDiff}
                          onEditUserMessage={!busy && !contextCompacting
                            ? handleEditUserMessage
                            : undefined}
                        />
                      </Suspense>
                      {showWorkingIndicator && <WorkingIndicator />}
                    </div>}
                  </div>
                </div>
                {showJumpToLatest && !empty && <button
                  type="button"
                  className="mc-jump-latest"
                  title={translate("chat.jumpToLatest")}
                  aria-label={translate("chat.jumpToLatest")}
                  onClick={() => {
                    const stream = streamRef.current;
                    if (!stream) return;
                    stream.scrollTo({ top: stream.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
                  }}
                ><LuChevronDown size={17} /><span>{translate("chat.jumpToLatest")}</span></button>}
              </div>
              <div className="mc-composerwrap"><div className="mc-composerstack">
                <BackgroundJobsPanel sessionId={session?.id} active={busy} />
                <ComposerFrame
                ask={hasAskRequest}
                onDragOver={(event) => {
                  if ([...event.dataTransfer.items].some((item) => item.kind === "file")) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                  }
                }}
                onDrop={(event) => {
                  const files = [...event.dataTransfer.files];
                  if (!files.length) return;
                  event.preventDefault();
                  if (!busy && !uploadingAttachments) void addComposerFiles(files);
                }}
              >
                <input
                  ref={imageInputRef}
                  className="mc-image-input"
                  type="file"
                  multiple
                  onChange={(event) => {
                    if (event.target.files?.length) {
                      void addComposerFiles([...event.target.files]);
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
                      aria-label={translate("main.removeImage", { name: image.name })}
                      onClick={() => setComposerImages((current) =>
                        current.filter((item) => item.id !== image.id))}
                    ><LuX size={13} /></button>
                  </div>)}
                </div> : null}
                {composerAttachments.length > 0 && <div className="mc-file-attachments">
                  {composerAttachments.map((attachment, index) => <div className="mc-file-attachment" key={`${attachment.path}:${index}`} title={attachment.path}>
                    <WorkspaceFileIcon path={attachment.name} /><span>{attachment.name}</span>
                    <button type="button" aria-label={translate("main.removeAttachment", { name: attachment.name })}
                      onClick={() => setComposerAttachments((items) => items.filter((_, i) => i !== index))}><LuX size={13} /></button>
                  </div>)}
                </div>}
                {pendingComposerFiles.length > 0 && <div className="mc-file-attachments" aria-live="polite">
                  {pendingComposerFiles.map((entry) => <div className="mc-file-attachment mc-file-attachment--pending" key={entry.id}>
                    {entry.status === "loading" ? <LuLoaderCircle size={15} className="mc-composer__polishspin" /> : <WorkspaceFileIcon path={entry.file.name} />}
                    <span title={entry.file.name}>{entry.file.name}</span>
                    {entry.status === "error" && <>
                      <span className="mc-file-attachment__error" role="alert">{entry.error}</span>
                      <button type="button" title={translate("composerAttachments.retry")} aria-label={translate("composerAttachments.retry")}
                        onClick={() => retryPendingFile(entry)}><LuRefreshCw size={13} /></button>
                    </>}
                    <button type="button" aria-label={translate("main.removeAttachment", { name: entry.file.name })}
                      onClick={() => removePendingFile(entry.id)}><LuX size={13} /></button>
                  </div>)}
                </div>}
                <Suspense fallback={<AppRouteLoading compact />}>
                  {askRequests
                    .filter((ask) => ask.sessionId === session?.id)
                    .map((ask) => <AskUserCard
                      key={ask.callId}
                      request={ask}
                      onAnswer={answerAsk}
                    />)}
                </Suspense>
                {pendingComposerMessages.filter((item) => item.sessionId === session?.id).map((item) => <div className="mc-queued" key={item.id}>
                  <span className="mc-queued__text" title={item.text}>{item.text || translate("main.pendingImages")}</span>
                  <button type="button" className="mc-queued__action mc-queued__action--danger"
                    onClick={() => setPendingComposerMessages((items) => items.filter((entry) => entry.id !== item.id))}
                  >{translate("main.delete")}</button>
                </div>)}
                {session?.queuedPrompts?.length ? <div className="mc-queuedlist mc-queuedlist--recovered">
                  <div className="mc-queuedlist__head">{translate("main.queuedHead")}</div>
                  {session.queuedPrompts.map((prompt) => <div className="mc-queued" key={prompt.id}>
                    <span className="mc-queued__text" title={prompt.text}>{prompt.text}</span>
                    <div className="mc-queued__actions">
                      <button
                        className="mc-queued__action mc-queued__action--steer"
                        type="button"
                        onClick={() => void useQueuedPrompt(prompt)}
                      >{translate("main.putInComposer")}</button>
                      <button
                        className="mc-queued__action mc-queued__action--danger"
                        type="button"
                        aria-label={translate("main.deleteQueuedPrompt")}
                        onClick={() => void discardQueuedPrompt(prompt)}
                      >{translate("main.delete")}</button>
                    </div>
                  </div>)}
                </div> : null}
                {mentionQuery && <div className="mc-mention" role="listbox" aria-label={translate("main.workspaceFilesAria")}>
                  <div className="mc-mention__head">
                    <LuAtSign size={14} />{translate("chat.pickWorkspaceFile")}
                    <span className="mc-mention__hint">{translate("main.mentionHint")}</span>
                  </div>
                  {mentionEntries.length > 0 ? <ul className="mc-mention__list">
                    {mentionEntries.map((entry, index) => {
                      return <li key={`${entry.folderId}:${entry.path}`}>
                        <button
                          id={`mention-entry-${index}`}
                          className="mc-mention__item"
                          type="button"
                          role="option"
                          aria-selected={mentionActiveIndex === index}
                          data-active={mentionActiveIndex === index}
                          title={entry.displayPath}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertMention(entry)}
                        >
                          {entry.type === "directory" ? <LuFolder className="mc-mention__icon" size={14} />
                            : <WorkspaceFileIcon path={entry.path} />}
                          <span className="mc-mention__name">{mentionHighlight(entry.displayPath, mentionQuery.query)
                            .map((part, partIndex) => part.matched
                              ? <mark className="mc-mention__match" key={partIndex}>{part.text}</mark>
                              : <span key={partIndex}>{part.text}</span>)}</span>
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
                  ariaLabel={translate("main.slashCommandsAria")}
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
                      aria-label={translate("main.removeCommand")}
                      onClick={() => setSelectedSlashCommand(null)}
                    ><LuX size={12} /></button>
                  </span>
                </div>}
                {selectedSlashSkills.length > 0 && <div className="mc-composer__skillrow">
                  {selectedSlashSkills.map((skill) => <span
                    className="mc-skillchip"
                    key={skill.id}
                    title={skill.path}
                  >
                    {slashIcons[`skill:${skill.id}`]
                      ? <img className="mc-skillchip__icon" src={slashIcons[`skill:${skill.id}`]} alt="" />
                      : <LuSparkles className="mc-skillchip__icon" size={14} />}
                    <span className="mc-skillchip__name">{skill.name}</span>
                    <button
                      className="mc-skillchip__x"
                      type="button"
                      aria-label={translate("main.removeSkill", { name: skill.name })}
                      onClick={() => setSelectedSlashSkills((items) =>
                        items.filter((item) => item.id !== skill.id))}
                    ><LuX size={12} /></button>
                  </span>)}
                </div>}
                {selectedComposerPlugins.length > 0 && <div className="mc-composer__skillrow">
                  {selectedComposerPlugins.map((plugin) => <span className="mc-skillchip" key={plugin.id}>
                    <LuPuzzle className="mc-skillchip__icon" size={14} />
                    <span className="mc-skillchip__name">{plugin.name || plugin.id}</span>
                    <button className="mc-skillchip__x" type="button" aria-label={translate("main.removeCommand")}
                      onClick={() => setSelectedComposerPlugins((items) => items.filter((item) => item.id !== plugin.id))}>
                      <LuX size={12} />
                    </button>
                  </span>)}
                </div>}
                <div className="mc-composer__header">
                {workspace && composerFolder ? (
                  <div
                    className="mc-composer__context"
                    data-open={projectOpen || branchOpen}
                  >
                    <button
                      className="mc-composer__projpill"
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={projectOpen}
                      aria-disabled={busy}
                      aria-description={busy ? translate("main.runContextLocked") : undefined}
                      data-disabled-hint={busy ? translate("main.runContextLocked") : undefined}
                      title={busy ? undefined : composerFolder.path}
                      onClick={() => {
                        if (busy) return;
                        setBranchOpen(false);
                        setProjectOpen((open) => !open);
                      }}
                    >
                      <span className="mc-composer__projicon" aria-hidden="true">
                        <LuFolder size={15} />
                      </span>
                      <span className="mc-composer__projname mc-truncate">
                        {composerFolder.alias}
                      </span>
                    </button>
                    {composerGitStatus?.branch && sameWorkspacePath(composerGitStatus.root, composerFolder.path) && (
                      <div className="mc-composer__branchwrap">
                        <button
                          className="mc-composer__branch"
                          type="button"
                          aria-haspopup="listbox"
                          aria-expanded={branchOpen}
                          aria-disabled={busy}
                          aria-description={busy ? translate("main.runContextLocked") : undefined}
                          data-disabled-hint={busy ? translate("main.runContextLocked") : undefined}
                          title={busy ? undefined : translate("main.currentBranchTitle", { branch: composerGitStatus.branch })}
                          onClick={() => {
                            if (busy) return;
                            setProjectOpen(false);
                            setBranchOpen((open) => !open);
                            void refreshComposerGit();
                          }}
                        >
                          <LuGitBranch size={15} aria-hidden="true" />
                          <span className="mc-composer__branchname">
                            {composerGitStatus.branch}
                          </span>
                          <LuChevronDown size={12} aria-hidden="true" />
                        </button>
                        {branchOpen && (
                          <div className="mc-projmenu" role="listbox" aria-label={translate("git.branchesAria")}>
                            <div className="mc-projmenu__list">
                              {composerGitBranches.map((branch) => (
                                <button
                                  className="mc-projmenu__item"
                                  key={branch.name}
                                  type="button"
                                  role="option"
                                  aria-selected={branch.current}
                                  onClick={() => {
                                    setBranchOpen(false);
                                    if (!branch.current) {
                                      void changeGitBranch("switch", branch.name, composerFolder.id);
                                    }
                                  }}
                                >
                                  <LuGitBranch size={14} />
                                  <span className="mc-truncate">{branch.name}</span>
                                  {branch.current && <LuCheck className="mc-projmenu__check" size={14} />}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    {composerGitError && <BranchSwitchErrorNotice
                      className="mc-composer__branch-error"
                      error={composerGitError.message}
                      code={composerGitError.code}
                      onOpenGit={() => {
                        setComposerGitError(null);
                        setGitError("");
                        setGitWorkspace(workspace);
                        if (composerFolder) setSelectedGitFolderId(composerFolder.id);
                        setGitTab("changes");
                        setGitAuxTab(null);
                        setView("git");
                      }}
                    />}
                    {projectOpen && (
                      <div className="mc-projmenu" role="menu" aria-label={translate("main.selectWorkspaceFolder")}>
                        <div className="mc-projmenu__list">
                          {composerFolderOptions.map((folder) => (
                            <button
                              className="mc-projmenu__item"
                              key={folder.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={folder.id === composerFolder.id}
                              title={folder.path}
                              onClick={() => selectComposerFolder(folder.id)}
                            >
                              <LuFolder size={14} />
                              <span className="mc-truncate">{folder.alias}</span>
                              {folder.id === composerFolder.id && <LuCheck className="mc-projmenu__check" size={14} />}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : workspace ? (
                  <div className="mc-composer__context">
                    <span className="mc-composer__projpill"><LuFolder size={15} />{workspaceNames[workspace] ?? workspaceName(workspace)}</span>
                  </div>
                ) : (
                  <div className="mc-composer__context">
                    <button
                      className="mc-composer__pickws"
                      type="button"
                      onClick={() => void chooseWorkspace()}
                    >
                      <LuFolder size={14} />
                      {translate("main.chooseWorkspace")}
                    </button>
                  </div>
                )}
                {visibleComposerMode(composerMode, draft) !== "default" && <ComposerModeChip
                  mode={visibleComposerMode(composerMode, draft)}
                  onExit={() => {
                    const exitDraft = resolveModeChipExitDraft({
                      mode: composerMode,
                      draft,
                      defaultLearnPrompt: translate("chat.learnDefaultPrompt"),
                    });
                    if (exitDraft) {
                      setDraft(exitDraft.text);
                      setDraftCaret(exitDraft.caret);
                    }
                    void persistComposerMode("default");
                  }}
                />}
                </div>
                <div className="mc-composer__inputwrap">
                {hasInlineMentions && <ComposerMentionMirror parts={composerTextParts} mirrorRef={mentionMirrorRef} />}
                <textarea
                  className={hasInlineMentions ? "mc-composer__input mc-composer__input--mirrored" : "mc-composer__input"}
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
                  onScroll={(event) => {
                    if (mentionMirrorRef.current) mentionMirrorRef.current.scrollTop = event.currentTarget.scrollTop;
                  }}
                  onPaste={(event) => {
                    const files = [...event.clipboardData.items]
                      .filter((item) => item.type.startsWith("image/"))
                      .map((item) => item.getAsFile())
                      .filter((file): file is File => file !== null);
                    if (!files.length) return;
                    event.preventDefault();
                    if (!busy && !uploadingAttachments) addComposerFiles(files);
                  }}
                  onBlur={() => setMentionQuery(null)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if ((event.key === "Backspace" || event.key === "Delete")
                      && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
                      && event.currentTarget.selectionStart === event.currentTarget.selectionEnd) {
                      const deletion = deleteComposerMention(draft, insertedMentions, event.currentTarget.selectionStart, event.key);
                      if (deletion) {
                        event.preventDefault();
                        setDraft(deletion.text);
                        setDraftCaret(deletion.caret);
                        requestAnimationFrame(() => textareaRef.current?.setSelectionRange(deletion.caret, deletion.caret));
                        return;
                      }
                    }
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
                  placeholder={visibleComposerMode(composerMode, draft) === "learn"
                    ? translate("chat.learnComposerPlaceholder")
                    : translate("chat.composerPlaceholder")}
                  rows={3}
                  readOnly={polishing}
                />
                </div>
                {polishing && <div className="mc-composer__polishlayer" role="status" aria-live="polite">
                  <LuLoaderCircle size={15} className="mc-composer__polishspin" />
                  <span className="mc-composer__polishlabel">{translate("main.polishing")}</span>
                </div>}
                <div className="mc-composer__bar">
                  <div className="mc-composer__left">
                    <div className="mc-pluswrap">
                      <button className="mc-composer__icon" type="button" title={translate("main.plusMenuTitle")}
                        aria-label={translate("main.plusMenuAria")} aria-haspopup="menu" aria-expanded={plusMenuOpen}
                        onClick={() => setPlusMenuOpen((current) => !current)}>
                        <LuPlus size={18} />
                      </button>
                      {plusMenuOpen && <ComposerAddMenu
                        mode={composerMode} plugins={installedPlugins} commands={slashCommands}
                        skills={slashSkills} icons={slashIcons} fileDisabled={busy || uploadingAttachments}
                        onAddFile={() => { setPlusMenuOpen(false); imageInputRef.current?.click(); }}
                        onMode={(mode) => {
                          if (mode === "plan") {
                            if (composerModeRef.current !== "plan") toggleSessionComposerMode(mode);
                            setInspector(true); setInspectorTab("plan");
                          } else if (mode === "goal") {
                            if (composerModeRef.current !== "goal") toggleSessionComposerMode(mode);
                            openGoalPanel();
                          } else toggleSessionComposerMode(mode);
                          setPlusMenuOpen(false);
                        }}
                        onPlugin={(plugin) => {
                          const commands = slashCommands.filter((command) => command.source === "plugin:" + plugin.id);
                          if (commands.length === 1) insertSlashSuggestion(commands[0]!);
                          else selectComposerPlugin(plugin);
                          setPlusMenuOpen(false);
                        }}
                        onCommand={(command) => { insertSlashSuggestion(command); setPlusMenuOpen(false); }}
                        onSkill={(skill) => { setPlusMenuOpen(false); void selectSlashSkill(skill); }}
                        onBrowse={() => { setPluginDetailId(""); setPluginCategory("plugins"); setView("plugins"); setPlusMenuOpen(false); }}
                        onClose={() => { setPlusMenuOpen(false); textareaRef.current?.focus(); }}
                      />}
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
                          "read-only": translate("main.readOnly"),
                          ask: translate("main.askEveryTime"),
                          auto: translate("main.workspaceAuto"),
                          full: translate("main.fullAccess"),
                        }[permissionMode]}</span>
                      </button>
                      {permissionMenuOpen && <div className="mc-permmenu" role="menu" aria-label={translate("main.permissionModeAria")}>
                        {([
                          ["read-only", translate("main.readOnly"), translate("main.permReadOnlyDesc")],
                          ["ask", translate("main.askEveryTime"), translate("main.permAskDesc")],
                          ["auto", translate("main.workspaceAuto"), translate("main.permAutoDesc")],
                          ["full", translate("main.fullAccess"), translate("main.permFullDesc")],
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
                          setWorkflowMenuOpen((open) => {
                            if (!open) {
                              void api<{ profiles: WorkflowOption[] }>("/api/workflow/profiles")
                                .then(({ profiles }) => setWorkflowOptions(profiles))
                                .catch(() => undefined);
                            }
                            return !open;
                          });
                        }}
                      >
                        <LuSparkles size={15} />
                        <span className="mc-composer__pilllabel">
                          {translateWorkflowProfileName(
                            workflowProfile,
                            workflowOptions.find((item) => item.id === workflowProfile)?.name ?? translate("architecture.standard"),
                          )}
                        </span>
                      </button>
                      {workflowMenuOpen && <div className="mc-permmenu mc-agentmenu" role="menu" aria-label={translate("main.agentTypeAria")}>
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
                            <span className="mc-permmenu__label">{translateWorkflowProfileName(option.id, option.name)}</span>
                            <span className="mc-permmenu__desc">{translate("main.workflowPermission")}</span>
                            {workflowProfile === option.id && <LuCheck className="mc-permmenu__check" size={14} />}
                          </button>
                        ))}
                        <div className="mc-convpanel__menusep" />
                        <button
                          className="mc-permmenu__item mc-agentmenu__manage"
                          type="button"
                          onClick={() => {
                            setArchitectureProfile(workflowProfile);
                            setWorkflowMenuOpen(false);
                            setView("architecture");
                          }}
                        >{translate("main.manageArchitecture")}</button>
                      </div>}
                    </div>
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
                        <ContextMeterRing
                          usage={liveContextUsage}
                          modelContextWindow={selectedModel?.contextWindow}
                        />
                      </button>
                      {contextMenuOpen && <ContextPopover
                        usage={liveContextUsage}
                        modelContextWindow={selectedModel?.contextWindow}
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
                      reasoningEffortsByModel={reasoningEfforts}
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
                      title={translate("main.polishPrompt")}
                      aria-label={translate("main.polishPrompt")}
                      aria-busy={polishing}
                      disabled={!draft.trim() || polishing || busy}
                      onClick={() => void polishDraft()}
                    >{polishing
                      ? <LuLoaderCircle size={15} className="mc-composer__polishspin" />
                      : <LuSparkles size={15} />}</button>
                    {busy && <button
                      className="mc-sendbtn"
                      aria-label={stoppingSessionIds.has(session?.id ?? "") ? translate("main.stoppingTurn") : translate("chat.stop")}
                      title={stoppingSessionIds.has(session?.id ?? "") ? translate("main.stoppingTurn") : translate("chat.stop")}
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
                      disabled={pendingComposerFiles.length > 0 || (visibleComposerMode(composerMode, draft) !== "learn" && !draft.trim() && composerImages.length === 0 && composerAttachments.length === 0)}
                      onClick={() => void send()}
                      title={translate(busy ? "main.sendAfterTurn" : "chat.send")}
                      aria-label={translate(busy ? "main.sendAfterTurn" : "chat.send")}
                    >
                      <LuArrowUp size={17} />
                    </button>
                  </div>
                </div>
              </ComposerFrame><div className="composer-hint">{translate("chat.composerHint")}</div></div></div>
            </div>}
          </> : view === "git" ? <div className="git-layout">
            <section className="git-view">
            <header className="git-view__header">
              <div>
                <span className="inspector-eyebrow">{translate("git.eyebrow")}</span>
                <h1>Git</h1>
                <p>{gitStatus?.root ?? workspaceDefinitions[gitWorkspace]?.folders.find((folder) => folder.id === selectedGitFolderId)?.path ?? (workspaceNames[gitWorkspace] ?? gitWorkspace)}{gitStatus?.upstream ? ` · ${gitStatus.upstream}` : ""}</p>
              </div>
              <div className="git-header-actions">
                <button className="btn-quiet" disabled={gitLoading || gitMutationPending || !gitStatus}
                  onClick={() => void manageGit({ action: "fetch" })}>{translate("git.fetch")}</button>
                <button className="btn-quiet" disabled={gitLoading || gitMutationPending || !gitStatus?.upstream}
                  onClick={() => setGitConfirmation({ action: "pull" })}>{translate("main.gitPull")}</button>
                <button className="btn-quiet" disabled={gitLoading || gitMutationPending || !gitStatus || gitStatus.branch === "HEAD"}
                  onClick={() => setGitConfirmation({ action: "push", force: false, step: 1 })}>{translate("main.gitPush")}</button>
                {gitStatus?.upstream && <button className="btn-quiet git-force-push" disabled={gitLoading || gitMutationPending}
                  onClick={() => setGitConfirmation({ action: "push", force: true, step: 1 })}>{translate("main.gitForcePush")}</button>}
                <button className="btn-quiet" onClick={() => void refreshGit()} disabled={gitLoading}>
                  {translate(gitLoading ? "git.refreshing" : "git.refreshStatus")}
                </button>
              </div>
            </header>
            {gitBranchFailure ? <BranchSwitchErrorNotice
              className="git-error"
              error={gitBranchFailure.message}
              code={gitBranchFailure.code}
            /> : gitError && <div className="git-error">{gitError}</div>}
            {gitMutationPending && <p className="muted-note" role="status">{translate("git.operationInProgress")}</p>}
            {!gitStatus && !gitLoading && !gitError && gitRepos.some((repo) => repo.folderId === selectedGitFolderId && !repo.isRepo) && (
              <div className="git-empty"><LuFolder size={24} /><p>{translate("git.folderNotRepository")}</p></div>
            )}
            {gitStatus && <>
              <div className="git-summary">
                <div><span>{translate("main.currentBranch")}</span><strong><LuGitBranch size={14} />{gitStatus.branch}{gitStatus.upstream ? ` → ${gitStatus.upstream}` : ""}</strong></div>
                <div><span>{translate("main.changes")}</span><strong>{gitStatus.files.length}</strong></div>
                <div><span>{translate("main.aheadBehind")}</span><strong>{gitStatus.ahead} / {gitStatus.behind}</strong></div>
              </div>
              <div className="git-toolbar">
                <div className="git-tabs" role="tablist" aria-label={translate("git.tabsAria")}>
                  <button role="tab" aria-selected={!gitAuxTab && gitTab === "changes"} data-active={!gitAuxTab && gitTab === "changes"}
                    onClick={() => { setGitAuxTab(null); setGitTab("changes"); }}>{translate("main.changes")}</button>
                  <button role="tab" aria-selected={!gitAuxTab && gitTab === "history"} data-active={!gitAuxTab && gitTab === "history"}
                    onClick={() => { setGitAuxTab(null); setGitTab("history"); }}>{translate("main.history")}</button>
                  <button role="tab" aria-selected={gitAuxTab === "branches"} data-active={gitAuxTab === "branches"}
                    onClick={() => setGitAuxTab("branches")}>{translate("git.localBranches")}</button>
                  <button role="tab" aria-selected={gitAuxTab === "stashes"} data-active={gitAuxTab === "stashes"}
                    onClick={() => setGitAuxTab("stashes")}>{translate("git.stashes")}</button>
                </div>
                <div className="git-branch-picker" ref={gitMenuRef}
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setGitBranchMenuOpen(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setGitBranchMenuOpen(false);
                      gitMenuRef.current?.querySelector("button")?.focus();
                    }
                  }}>
                  <button type="button" className="git-branch-select" disabled={gitMutationPending} aria-label={translate("git.switchBranchAria")}
                    aria-haspopup="menu" aria-expanded={gitBranchMenuOpen}
                    onClick={() => {
                      setGitBranchQuery("");
                      setGitBranchMenuOpen((open) => !open);
                    }}>
                    <LuGitBranch size={14} />{gitStatus.branch}<LuChevronDown size={13} />
                  </button>
                  {gitBranchMenuOpen && <div className="git-branch-menu" role="menu">
                    <label className="git-search">
                      <LuSearch size={14} />
                      <input autoFocus value={gitBranchQuery} onChange={(event) => setGitBranchQuery(event.target.value)}
                        placeholder={translate("git.searchBranches")} aria-label={translate("git.searchBranches")} />
                    </label>
                    {gitBranches.filter((branch) => branch.name.toLowerCase().includes(gitBranchQuery.trim().toLowerCase())).map((branch) => <button type="button" key={branch.name} role="menuitemradio"
                      aria-checked={branch.current} onClick={() => {
                        setGitBranchMenuOpen(false);
                        if (!branch.current) void changeGitBranch("switch", branch.name);
                      }}>
                      <LuGitBranch size={14} /><span>{branch.name}{branch.upstream && <small>{branch.upstream}</small>}</span>{branch.current && <LuCheck size={14} />}
                    </button>)}
                    {!gitBranches.some((branch) => branch.name.toLowerCase().includes(gitBranchQuery.trim().toLowerCase())) &&
                      <p className="muted-note">{translate("git.noMatches")}</p>}
                  </div>}
                </div>
                <button className="btn-quiet" disabled={gitMutationPending} onClick={openBranchDialog}>{translate("main.newBranch")}</button>
              </div>
              <details className="git-guide">
                <summary>{translate("git.guideTitle")}</summary>
                <p>{translate("git.guideChanges")}</p>
                <p>{translate("git.guideBranches")}</p>
                <p>{translate("git.guideRemote")}</p>
              </details>
              <Suspense fallback={<AppRouteLoading compact />}>
                {gitAuxTab ? <GitManagementPanel key={`${gitWorkspace}:${selectedGitFolderId}:${gitAuxTab}`}
                  section={gitAuxTab} branches={gitBranches} stashes={gitStashes} stashLoading={gitStashLoading}
                  busy={gitMutationPending} hasChanges={gitStatus.files.length > 0}
                  hasTrackedChanges={gitStatus.files.some((file) => !file.untracked)}
                  onSwitch={(name) => void changeGitBranch("switch", name)}
                  onAction={manageGit} onCreateBranch={openBranchDialog} />
                  : gitTab === "history" ? gitCommitHash ? <section className="git-diff">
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
                </section> : <GitHistoryPanel commits={gitCommits} hasMore={gitHistoryMore} loading={gitHistoryLoading}
                  onOpen={(hash) => void loadGitCommit(hash)} onMore={() => void loadMoreGitHistory()} /> : <>
                  <section className="git-commitbox">
                    <div className="git-commitbox__heading"><strong>{translate("git.commitTitle")}</strong>
                      <span>{translate("git.stagedCount", { count: gitStatus.files.filter((file) => !file.untracked && file.index.trim()).length })}</span></div>
                    <textarea aria-label={translate("git.commitPlaceholder")} value={commitMessage} maxLength={8_000} rows={2}
                      onChange={(event) => setCommitMessage(event.target.value)} placeholder={translate("git.commitPlaceholder")} />
                    <button className="btn-quiet" disabled={gitMutationPending || commitMessageGenerating || gitStatus.files.length === 0}
                      onClick={() => void generateGitCommitMessage()}>
                      {translate(commitMessageGenerating ? "git.generating" : "git.aiGenerate")}
                    </button>
                    <button className="btn-quiet" disabled={gitMutationPending || !gitCommits.length}
                      onClick={() => void openGitAmend()}>{translate("git.amend")}</button>
                    <button className="btn-primary" disabled={gitMutationPending || !commitMessage.trim() || !gitStatus.files.some((file) => !file.untracked && file.index.trim())}
                      onClick={() => void createGitCommit()}>{translate("main.commitStaged")}</button>
                  </section>
                  <div className="git-browser">
                    <GitChangesPanel key={`${gitWorkspace}:${selectedGitFolderId}`} files={gitStatus.files} busy={gitMutationPending}
                      selected={gitFile} staged={gitFileStaged} onSelect={(path, staged) => void loadGitDiff(path, staged)}
                      onStage={(path, stage) => void updateGitStage(path, stage)} onStageAll={() => void stageAllGit()}
                      onUnstageAll={() => void unstageAllGit()} onDiscard={(paths) => setGitConfirmation({ action: "discard", paths })} />
                    <section className="git-diff">
                      <h2>{gitFile || translate("main.diffPreview")}</h2>
                      {gitDiff ? <GitDiffView patch={gitDiff} scrollToFirstChange /> : <p className="muted-note">{gitFile
                        ? gitDiffLoading
                          ? translate("git.loadingDiff")
                          : translate("git.noTextDiff")
                        : translate("git.selectFileDiff")}</p>}
                    </section>
                  </div>
                </>}
              </Suspense>
            </>}
            {gitAmend && <GitConfirmDialog onClose={() => { if (!gitMutationPending) setGitAmend(null); }}>
              <form onSubmit={(event) => {
                event.preventDefault();
                if (!gitAmend.message.trim() || gitMutationPending) return;
                void manageGit({ action: "amend", head: gitAmend.head, message: gitAmend.message }).then((error) => {
                  if (error) setGitAmend((current) => current ? { ...current, error } : null);
                  else setGitAmend(null);
                });
              }}>
                <h2 id="git-confirm-title">{translate("git.amend")}</h2>
                <p>{translate("git.amendHelp")}</p>
                <label className="git-confirm-dialog__field">
                  <span>{translate("git.commitPlaceholder")}</span>
                  <textarea autoFocus maxLength={8000} rows={5}
                  value={gitAmend.message} onChange={(event) => setGitAmend({ ...gitAmend, message: event.target.value })} />
                </label>
                {gitAmend.error && <p role="alert" className="git-error">{gitAmend.error}</p>}
                <div className="git-confirm-dialog__actions">
                  <button type="button" className="btn-quiet" disabled={gitMutationPending} onClick={() => setGitAmend(null)}>{translate("main.cancel")}</button>
                  <button type="submit" className="btn-danger" disabled={gitMutationPending || !gitAmend.message.trim()}>{translate("git.amend")}</button>
                </div>
              </form>
            </GitConfirmDialog>}
            {gitConfirmation && <GitConfirmDialog onClose={() => setGitConfirmation(null)}>
                <span className="inspector-eyebrow">{translate("main.confirmGit")}</span>
                <h2 id="git-confirm-title">{gitConfirmation.action === "discard"
                  ? translate("git.confirmDiscard")
                  : gitConfirmation.action === "pull"
                    ? translate("git.confirmPull")
                    : gitConfirmation.force
                      ? translate(gitConfirmation.step === 1 ? "git.confirmForcePush1" : "git.confirmForcePush2")
                      : translate("git.confirmPush")}</h2>
                <p>{gitConfirmation.action === "discard"
                  ? gitConfirmation.paths.join(", ")
                  : gitConfirmation.action === "pull"
                    ? translate("git.pullDesc")
                    : gitConfirmation.force
                      ? translate("git.forcePushDesc")
                      : translate("git.pushDesc")}</p>
                <div className="git-confirm-dialog__actions">
                  <button autoFocus className="btn-quiet" onClick={() => setGitConfirmation(null)}>{translate("main.cancel")}</button>
                  <button className={gitConfirmation.action === "discard" || (gitConfirmation.action === "push" && gitConfirmation.force) ? "btn-danger" : "btn-primary"}
                    onClick={() => void confirmGitAction()}>
                    {translate(gitConfirmation.action === "push" && gitConfirmation.force && gitConfirmation.step === 1
                      ? "git.continueConfirm"
                      : "git.confirmAction")}
                  </button>
                </div>
            </GitConfirmDialog>}
            </section>
          </div> : view === "settings" ? <Suspense fallback={<AppRouteLoading />}><SettingsContent
            section={settingsSection}
            onSection={setSettingsSection}
            onOpenBrowser={(url) => {
              setView("chat");
              openBrowserTab(url);
            }}
            workspace={workspace}
            workspaces={workspaces}
            workspaceNames={workspaceNames}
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
            notificationSound={notificationSound}
            onNotificationSoundChange={updateNotificationSound}
            onImportNotificationSound={() => void importNotificationSound()}
            onResetNotificationSound={() => void resetNotificationSound()}
            onPreviewNotificationSound={previewNotificationSound}
            onModel={selectModel}
            onRefreshModels={() => void refreshOpenAIModels()}
            onWorkspace={() => void chooseWorkspace()}
            approvalRules={approvalRules}
            approvalRulesLoading={approvalRulesLoading}
            approvalRulesError={approvalRulesError}
            onRemoveApprovalRule={removeApprovalRule}
            onClearApprovalRules={clearApprovalRules}
            onOpenLearningSkillFile={openLearningSkillFile}
            onStartFreshSession={() => {
              setView("chat");
              void createSession();
            }}
          /></Suspense> : view === "plugins" ? <Suspense fallback={<AppRouteLoading />}><PluginView category={pluginCategory} workspacePath={workspace}
            initialPluginId={pluginDetailId || undefined} onPluginDetailClosed={() => setPluginDetailId("")} /></Suspense> : view === "automation" ? <Suspense fallback={<AppRouteLoading />}><AutomationView
            models={models}
            workspaces={workspaces.map((id) => ({ id, name: workspaceDefinitions[id]?.name ?? workspaceNames[id] ?? workspaceName(id) }))}
            currentWorkspaceId={workspace}
            currentModel={model}
            currentReasoningEffort={selectedReasoningEffort}
            onConfirmFullAccess={(title, onConfirm) => setFullAccessConfirmation({ kind: "automation", title, onConfirm })}
            onOpenSession={(sessionId, workspaceId) => {
              setView("chat");
              if (workspaceId && !sameWorkspacePath(workspaceId, workspaceRef.current)) {
                void openWorkspaceSession(workspaceId, sessionId);
              } else {
                void selectSession(sessionId, workspaceRef.current, composerModeRevisionRef.current, false, { forceRefresh: true });
              }
            }}
          /></Suspense> : view === "architecture" ? <Suspense fallback={<AppRouteLoading />}><ArchitectureView
            profile={architectureProfile}
            selectedNodeId={workflowNodeId}
            onSelectNode={setWorkflowNodeId}
          /></Suspense> : <section className="feature-view"><div className="feature-icon"><LuWorkflow /></div><h1>{translate(navItems.find(([id]) => id === view)?.[2] ?? "")}</h1><p>{translate("main.runtimeSettings")}</p></section>}
        </main>
        <>
          {inspector && view === "chat" && contentTab === "chat" && (
          <div
            className="mc-inspresize"
            role="separator"
            aria-orientation="vertical"
            aria-label={translate("main.resizeInspector")}
            aria-valuemin={panelResizeBounds("inspector").minimum}
            aria-valuemax={panelResizeBounds("inspector").maximum}
            aria-valuenow={inspectorWidth}
            tabIndex={0}
            onPointerDown={(event) => startPanelResize("inspector", event)}
            onPointerMove={movePanelResize}
            onPointerLeave={(event) => event.currentTarget.style.setProperty("--cursor-y", "50%")}
            onPointerUp={endPanelResize}
            onPointerCancel={endPanelResize}
            onLostPointerCapture={endPanelResize}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                nudgePanelResize("inspector", event.key === "ArrowRight" ? 1 : -1);
              }
            }}
          />)}
          <aside className="mc-panel mc-panel--inspector" style={{ width: "var(--inspector-w)",
            display: inspector && view === "chat" && contentTab === "chat" ? undefined : "none" }}>
          <div className="inspector-head">
            <div className="inspector-tabs" role="tablist" aria-label={translate("main.resizeInspector")}>
              {openInspectorTabs.map((tab) => {
                const active = inspectorTab === tab;
                const label = tab === "session" ? translate("inspector.homeTab")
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
                    aria-label={translate("main.closeTab", { label })}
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
                title={translate("main.newTab")}
                aria-label={translate("main.newTab")}
                onClick={() => setInspectorTab("session")}
              >
                <LuPlus size={14} />
              </button>
            </div>
            <button className="icon-btn" title={translate("main.closeInspector")} onClick={() => setInspector(false)}>
              <LuX size={16} />
            </button>
          </div>
          {Object.entries({
            ...terminalOwners,
            ...(openInspectorTabs.includes("terminal") ? { [inspectorScope]: workspace } : {}),
          }).map(([owner, terminalWorkspace]) => (
            <div key={owner} style={{ display: owner === inspectorScope && inspectorTab === "terminal" ? "contents" : "none" }}>
              <Suspense fallback={<AppRouteLoading compact />}>
                <TerminalPanel workspace={terminalWorkspace} folders={workspaceDefinitions[terminalWorkspace]?.folders} />
              </Suspense>
            </div>
          ))}
          {openInspectorTabs.includes("browser") && (
            <div style={{ display: inspectorTab === "browser" ? "contents" : "none" }}>
              <Suspense fallback={<AppRouteLoading compact />}>
                <BrowserPanel
                  key={inspectorScope}
                  pendingNavigation={browserPendingNav?.scope === inspectorScope ? browserPendingNav : null}
                  suspended={!inspector || inspectorTab !== "browser" || view !== "chat" || searchOpen || quickOpenOpen
                    || branchDialogOpen || Boolean(visibleApproval || sessionToDelete || sessionToRename
                      || workspaceToRename || fullAccessConfirmation)}
                  onOpenSettings={() => {
                    setSettingsSection("browser");
                    setView("settings");
                  }}
                />
              </Suspense>
            </div>
          )}
          {openInspectorTabs.includes("sidechat") && (
            <div style={{ display: inspectorTab === "sidechat" ? "contents" : "none" }}>
              <Suspense fallback={<AppRouteLoading compact />}>
                <ChildAgentChatView
                  variant="sidechat"
                  childSession={sideChatSession}
                  sessionTitleText={translate("tool.sideChat")}
                  workspaceLabel={workspaceNames[workspace] ?? workspaceDefinitions[workspace]?.name ?? workspaceName(workspace)}
                  loading={sideChatLoading}
                  running={sideChatRunning}
                  stopping={Boolean(sideChatSession && stoppingSessionIds.has(sideChatSession.id))}
                  runState={sideChatRun}
                  askRequests={askRequests}
                  onAnswerAsk={answerAsk}
                  models={models}
                  parentModel={model}
                  parentReasoningEffort={selectedReasoningEffort}
                  parentPermissionMode={(sideChatSession && childInheritedPermissions[sideChatSession.id]) ?? permissionMode}
                  childSettings={sideChatSession ? (subagentSettings[sideChatSession.id] ?? {}) : sideChatPendingSettings}
                  onChangePermission={(mode) => changeSubagentPermission(sideChatSession?.id ?? "pending-sidechat", mode)}
                  onUpdateSettings={(patch) => {
                    if (sideChatSession) {
                      updateSubagentSettings(sideChatSession.id, patch);
                    } else {
                      setSideChatPendingSettings((current) => ({ ...current, ...patch }));
                    }
                  }}
                  onPersistMode={(next) => persistChildComposerMode(
                    sideChatSession,
                    next,
                    setSideChatSession,
                    setSideChatError,
                  )}
                  onSend={sendSideChatMessage}
                  onStop={() => { if (sideChatSession) void stopSubagent(sideChatSession.id); }}
                  onNewSideChat={() => void startNewSideChat()}
                  onOpenModelsSettings={() => { setSettingsSection("models"); setView("settings"); }}
                  slashCommands={slashCommands}
                  slashSkills={slashSkills}
                  slashIcons={slashIcons}
                  onInstallSkill={(skill) => installChildSlashSkill(skill, setSideChatError)}
                  error={sideChatError}
                  onComposerError={setSideChatError}
                  onClearError={() => setSideChatError("")}
                  onSlashMenuVisible={refreshSlashLists}
                />
              </Suspense>
            </div>
          )}
          {Object.entries({
            ...workspacePanelOwners,
            ...(openInspectorTabs.includes("workspace") ? { [inspectorScope]: workspace } : {}),
          }).map(([owner, panelWorkspace]) => (
            <div key={owner} style={{ display: owner === inspectorScope && inspectorTab === "workspace" ? "contents" : "none" }}>
              <WorkspacePanel
                workspacePath={panelWorkspace}
                {...(owner ? { sessionId: owner } : {})}
                folders={workspaceDefinitions[panelWorkspace]?.folders}
                visible={owner === inspectorScope && inspector && inspectorTab === "workspace" && view === "chat"}
                checkpoints={owner === inspectorScope ? checkpoints : undefined}
                requestedDiff={owner === inspectorScope ? requestedWorkspaceDiff : null}
              />
            </div>
          ))}
          {inspectorTab === "plan" ? <Suspense fallback={<AppRouteLoading compact />}><PlanReviewPanel
            plan={showingLivePlan ? livePlan : reviewedPlan}
            streaming={planStreaming}
            editSignal={planEditSignal}
            renderPlanContent={(content) => <Markdown content={content} />}
            progress={planProgress}
            busy={busy || contextCompacting}
            onPlanChange={planReply && session ? (content) => {
              const reviewed = { sessionId: session.id, sourcePlan: planReply, content };
              try {
                if (!writeReviewedPlan(localStorage, reviewed)) return false;
              } catch { return false; }
              setReviewedPlanDraft(reviewed);
              return true;
            } : undefined}
            onImplement={planReply ? (content) => void implementLatestPlan(content) : undefined}
          /></Suspense> : inspectorTab === "goal" ? <Suspense fallback={<AppRouteLoading compact />}><GoalPanel
            goal={session?.goal}
            busy={busy || contextCompacting}
            editSignal={goalEditSignal}
            onAction={async (action, objective) => {
              if (action === "resume") return Boolean(await resumeGoal());
              const updated = await changeGoal(action, objective);
              if (action === "set" && updated?.goal?.status === "active") {
                void send({ content: updated.goal.objective, mode: "goal", session: updated, preserveComposerDraft: true });
              }
              return Boolean(updated);
            }}
          /></Suspense> : inspectorTab === "subagents" ? (
            openedSubagentSession ? <Suspense fallback={<AppRouteLoading compact />}><ChildAgentChatView
              variant="subagent"
              childSession={openedSubagentSession}
              sessionTitleText={sessionTitle(openedSubagentSession)}
              workspaceLabel={workspaceNames[sessionWorkspaceRef.current.get(openedSubagentSession.id) ?? workspace]
                ?? workspaceName(sessionWorkspaceRef.current.get(openedSubagentSession.id) ?? workspace)}
              loading={openedSubagentLoading}
              running={openedSubagentRunning}
              stopping={stoppingSessionIds.has(openedSubagentSession.id)}
              runState={openedSubagentRun}
              askRequests={askRequests}
              onAnswerAsk={answerAsk}
              models={models}
              parentModel={model}
              parentReasoningEffort={selectedReasoningEffort}
              parentPermissionMode={childInheritedPermissions[openedSubagentSession.id] ?? permissionMode}
              childSettings={subagentSettings[openedSubagentSession.id] ?? {}}
              onChangePermission={(mode) => changeSubagentPermission(openedSubagentSession.id, mode)}
              onUpdateSettings={(patch) => updateSubagentSettings(openedSubagentSession.id, patch)}
              onPersistMode={(next) => persistChildComposerMode(
                openedSubagentSession,
                next,
                setOpenedSubagentSession,
                setSubagentComposerError,
              )}
              onSend={async ({ message, mode, onAccepted }) => {
                await sendChildSessionMessage({
                  child: openedSubagentSession,
                  message,
                  mode,
                  onAccepted,
                  setSessionState: setOpenedSubagentSession,
                  setErrorState: setSubagentComposerError,
                });
              }}
              onStop={() => void stopSubagent(openedSubagentSession.id)}
              onBack={() => setOpenedSubagentSession(null)}
              onClose={() => setOpenedSubagentSession(null)}
              onOpenModelsSettings={() => { setSettingsSection("models"); setView("settings"); }}
              slashCommands={slashCommands}
              slashSkills={slashSkills}
              slashIcons={slashIcons}
              onInstallSkill={(skill) => installChildSlashSkill(skill, setSubagentComposerError)}
              error={subagentComposerError}
              onComposerError={setSubagentComposerError}
              onClearError={() => setSubagentComposerError("")}
              onSlashMenuVisible={refreshSlashLists}
            /></Suspense> : <>
              {openedSubagentLoading && <div className="subagent-session-view__loading">{translate("main.loadingSubchat")}</div>}
            <Suspense fallback={<AppRouteLoading compact />}><SubagentsPanel
              runs={parentSubagentRuns}
              onOpen={handleOpenSubagent}
              onStop={handleStopSubagent}
              onSteer={handleSteerSubagent}
              onContinue={handleContinueSubagent}
            /></Suspense>
            </>
          ) : inspectorTab === "session" && inspector ? <Suspense fallback={<AppRouteLoading compact />}><InspectorHome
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
            onOpenGoal={openGoalPanel}
            onOpenPlan={() => { setInspector(true); setInspectorTab("plan"); }}
            onOpenSideChat={() => { setInspectorTab("sidechat"); setInspector(true); }}
            onOpenTerminal={() => { setInspectorTab("terminal"); setInspector(true); }}
            onOpenBrowser={(url) => openBrowserTab(url)}
          /></Suspense> : null}
          </aside>
        </>
      </div>
    </div>
    {branchDialogOpen && <Suspense fallback={<AppRouteLoading compact />}><BranchDialog branches={gitBranches} error={branchDialogError}
      onClose={() => setBranchDialogOpen(false)} onChange={changeGitBranch} /></Suspense>}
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
              {searchLoading ? "…" : searchQuery.trim() ? searchResults.length : ""}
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
                      {translate(row.snippet.role === "user" ? "main.roleYou" : "main.roleAi")}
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
    {quickOpenOpen && <Suspense fallback={<AppRouteLoading />}>
      <QuickOpenDialog
        open
        workspace={workspace}
        onClose={() => setQuickOpenOpen(false)}
        onPick={openWorkspaceFile}
      />
    </Suspense>}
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
            {translate("main.deleteChatTitle")}
          </span>
          <p>{translate("main.deleteWarning")}</p>
          {deleteError && <p className="git-error" style={{ marginTop: 10 }}>{deleteError}</p>}
          <div className="mc-session-delete-dialog__actions">
            <button className="btn-quiet" disabled={deletingSession} onClick={() => { setDeleteError(""); setSessionToDelete(null); }}>
              {translate("confirm.cancel")}
            </button>
            <button
              className="btn-danger"
              disabled={deletingSession || (busy && sessionToDelete.id === session?.id)}
              onClick={() => void deleteSession(sessionToDelete)}
            >
              {translate(deletingSession ? "main.deleting" : "main.deleteChat")}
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
            {translate("main.renameChatTitle")}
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
            aria-label={translate("main.chatTitleAria")}
          />
          <div className="mc-session-delete-dialog__actions">
            <button className="btn-quiet" onClick={() => setSessionToRename(null)}>
              {translate("confirm.cancel")}
            </button>
            <button
              className="btn-primary"
              disabled={!renameDraft.trim() || renameDraft.trim() === sessionTitle(sessionToRename)}
              onClick={() => void renameSession(sessionToRename)}
            >
              {translate("main.save")}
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
            {translate("main.renameWorkspaceTitle")}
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
            aria-label={translate("main.workspaceDisplayNameAria")}
          />
          <div className="mc-session-delete-dialog__actions">
            <button className="btn-quiet" onClick={() => setWorkspaceToRename(null)}>
              {translate("confirm.cancel")}
            </button>
            <button
              className="btn-primary"
              disabled={!workspaceRenameDraft.trim()}
              onClick={() => saveWorkspaceName(workspaceToRename)}
            >
              {translate("main.save")}
            </button>
          </div>
        </section>
      </div>
    )}
    {fullAccessConfirmation && <FullAccessConfirmDialog
      target={fullAccessConfirmation}
      onCancel={() => setFullAccessConfirmation(null)}
      onConfirm={() => {
        const confirmed = fullAccessConfirmation;
        setFullAccessConfirmation(null);
        if (confirmed.kind === "parent") {
          void applyParentPermission("full");
        } else if (confirmed.kind === "subagent") {
          void applySubagentPermission(confirmed.sessionId, "full");
        } else {
          confirmed.onConfirm();
        }
      }}
    />}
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
          aria-label={translate("context.recentMeterAria")}
          aria-valuemin={0}
          aria-valuemax={contextWindow}
          aria-valuenow={Math.min(usedTokens, contextWindow)}
        >
          <span style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      <p className="muted-note">
        {translate(
          contextUsage?.source === "usage"
            ? "context.sourceUsage"
            : contextUsage?.source === "estimate"
              ? "context.sourceEstimate"
              : "context.sourceLatest",
        )}
        {latest && ` · ${latest.model} · ${formatDate(new Date(latest.timestamp), { dateStyle: "short", timeStyle: "short" })}`}
      </p>
      {latest
        && (latest.cacheReadTokens !== undefined || latest.cacheWriteTokens !== undefined) && (
        <p className="muted-note">
          {translate("context.breakdownLine", {
            input: formatNumber(latest.inputTokens),
            read: latest.cacheReadTokens === undefined ? "0" : formatNumber(latest.cacheReadTokens),
            write: latest.cacheWriteTokens === undefined ? "0" : formatNumber(latest.cacheWriteTokens),
          })}
        </p>
      )}
    </>
  );
}

function ContextPopover({
  usage,
  modelContextWindow,
  onClose,
  onCompact,
  compacting,
  actionMessage,
}: {
  usage: NonNullable<Session["usage"]>["contextUsage"] | null;
  modelContextWindow?: number;
  onClose: () => void;
  onCompact: () => void;
  compacting: boolean;
  actionMessage: string;
}) {
  const categories = [
    { key: "system", label: translate("context.catSystem") },
    { key: "tools", label: translate("context.catTools") },
    { key: "skills", label: translate("context.catSkills", { count: usage?.skillCount ?? 0 }) },
    { key: "messages", label: translate("context.catMessages") },
    { key: "other", label: translate("context.catOther") },
  ] as const;
  const breakdown = usage?.breakdown;
  const values = breakdown ? categories.map((category) => ({
    ...category,
    tokens: breakdown[category.key],
  })).filter((category) => category.key !== "skills" || (usage?.skillCount ?? 0) > 0)
    .filter((category) => category.key !== "other" || category.tokens > 0) : [];
  const used = usage?.usedTokens ?? 0;
  const hasBreakdown = breakdown !== undefined;
  const displayWindow = resolveDisplayContextWindow(usage?.contextWindow, modelContextWindow);
  const window = displayWindow.tokens;
  const ratio = window ? Math.min(1, Math.max(0, used / window)) : 0;
  const barBase = Math.max(window ?? 0, used);

  const formatPercent = (tokens: number) => {
    if (!window) return formatContextTokens(tokens);
    const percentage = tokens / window * 100;
    if (percentage > 0 && percentage < 1) return "<1%";
    const rounded = Math.round(percentage * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
  };

  return <div className="mc-ctxpop mc-contextpop" role="dialog" aria-label={translate("main.contextUsage")}>
    <div className="mc-ctxpop__head">
      <span className="mc-ctxpop__title">{translate("main.contextUsage")}</span>
      <button className="mc-ctxpop__close" type="button" onClick={onClose} aria-label={translate("window.close")}>
        <LuX size={13} />
      </button>
    </div>
    <div className="mc-ctxpop__summary">
      <span className="mc-ctxpop__pct">
        {window ? `${Number((ratio * 100).toFixed(1))}%` : "—"}
      </span>
      <span className="mc-ctxpop__nums">
        {window
          ? translate("context.usedOfWindow", { used: formatContextTokens(used), window: formatContextTokens(window) })
          : translate("context.usedTokens", { used: formatNumber(used) })}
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
        ? translate("context.hintUsageOnly")
        : usage?.source === "usage"
          ? translate("context.hintCompact")
          : usage?.source === "estimate"
            ? translate("context.hintEstimate")
            : translate("context.hintMessages")}
    </p>
    {displayWindow.estimated && <p className="mc-ctxpop__hint">
      {translate("context.hintDefaultWindow", { window: formatContextTokens(displayWindow.tokens) })}
    </p>}
    {actionMessage && <p className="mc-contextpop__action" role="status" aria-live="polite">{actionMessage}</p>}
    {hasBreakdown && <button className="mc-ctxpop__compact" type="button" onClick={onCompact} disabled={compacting}>
      {compacting ? <LuLoaderCircle className="mc-contextmeter__spin" size={14} /> : <LuMinus size={14} />}
      {translate(compacting ? "context.compacting" : "context.compactNow")}
    </button>}
  </div>;
}

function ContextMeterRing({
  usage,
  modelContextWindow,
}: {
  usage: NonNullable<Session["usage"]>["contextUsage"] | null;
  modelContextWindow?: number;
}) {
  const circumference = 2 * Math.PI * 7;
  const contextWindow = resolveDisplayContextWindow(usage?.contextWindow, modelContextWindow).tokens;
  const ratio = contextWindow
    ? Math.min(1, Math.max(0, (usage?.usedTokens ?? 0) / contextWindow))
    : 0;
  const level = ratio > 0.9 ? "danger" : ratio > 0.7 ? "warn" : "idle";
  const remaining = contextWindow ? Math.max(0, contextWindow - (usage?.usedTokens ?? 0)) : null;
  const title = remaining === null
    ? translate("context.remainingWaiting")
    : translate("context.remaining", {
      remaining: formatContextTokens(remaining),
      window: formatContextTokens(contextWindow!),
      percent: (ratio * 100).toFixed(1),
    });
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

const rendererContainer = document.getElementById("root")!;
const hotData = import.meta.hot?.data as { rendererRoot?: Root } | undefined;
const rendererRoot = hotData?.rendererRoot ?? createRoot(rendererContainer);
if (import.meta.hot) import.meta.hot.dispose((data) => { data.rendererRoot = rendererRoot; });
rendererRoot.render(<React.StrictMode><AppErrorBoundary><App /><ConfirmationHost /></AppErrorBoundary></React.StrictMode>);
