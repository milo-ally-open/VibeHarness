export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type PersistedAppView =
  | "chat"
  | "architecture"
  | "git"
  | "plugins"
  | "automation"
  | "settings";

export type PersistedContentTab = "chat" | "trajectory";
export type PersistedGitTab = "changes" | "history";
export type PersistedInspectorTabId =
  | "session"
  | "workspace"
  | "browser"
  | "subagents"
  | "plan"
  | "goal"
  | "sidechat"
  | "terminal";
export type PersistedPluginCategory = "plugins" | "skills" | "mcp";
export type PersistedSettingsSection =
  | "general"
  | "appearance"
  | "models"
  | "browser"
  | "approvals"
  | "memory"
  | "learning"
  | "about";

export interface PersistedUiViewState {
  readonly view: PersistedAppView;
  readonly contentTab: PersistedContentTab;
  readonly gitTab: PersistedGitTab;
  readonly openInspectorTabs: readonly PersistedInspectorTabId[];
  readonly inspectorTab: PersistedInspectorTabId;
  readonly pluginCategory: PersistedPluginCategory;
  readonly settingsSection: PersistedSettingsSection;
}

export interface PersistedWorkspacePanelState {
  readonly expandedDirectories: readonly string[];
  readonly openTabs: readonly string[];
  readonly activePath: string | null;
  readonly treeWidth: number;
  readonly treeFilter: string;
}

export interface WorkspaceFileViewPosition {
  readonly scrollTop: number;
  readonly lineNumber?: number;
  readonly column?: number;
}

export interface LoadedModelSelection {
  readonly modelId: string;
  readonly shouldPersist: boolean;
}

const UI_VIEW_STORAGE_KEY = "vibeharness.uiState";
const WORKSPACE_SESSIONS_KEY = "vibeharness.workspaceSessions";
const COMPOSER_DRAFTS_KEY = "vibeharness.composerDrafts";
const WORKSPACE_PANELS_KEY = "vibeharness.workspacePanels";
const WORKSPACE_VIEW_POSITIONS_KEY = "vibeharness.workspaceViewPositions";
const BROWSER_URL_KEY = "vibeharness.browser.url";

const VALID_VIEWS = new Set<string>(["chat", "architecture", "git", "plugins", "automation", "settings"]);
const VALID_CONTENT_TABS = new Set<string>(["chat", "trajectory"]);
const VALID_GIT_TABS = new Set<string>(["changes", "history"]);
const VALID_INSPECTOR_TABS = new Set<string>([
  "session",
  "workspace",
  "browser",
  "subagents",
  "plan",
  "goal",
  "sidechat",
  "terminal",
]);
const VALID_PLUGIN_CATEGORIES = new Set<string>(["plugins", "skills", "mcp"]);
const VALID_SETTINGS_SECTIONS = new Set<string>([
  "general",
  "appearance",
  "models",
  "browser",
  "approvals",
  "learning",
  "about",
]);

export const DEFAULT_UI_VIEW_STATE: PersistedUiViewState = {
  view: "chat",
  contentTab: "chat",
  gitTab: "changes",
  openInspectorTabs: ["session"],
  inspectorTab: "session",
  pluginCategory: "plugins",
  settingsSection: "general",
};

export const DEFAULT_WORKSPACE_PANEL_STATE: PersistedWorkspacePanelState = {
  expandedDirectories: [],
  openTabs: [],
  activePath: null,
  treeWidth: 190,
  treeFilter: "",
};

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

function readJsonRecord<T>(key: string, storage = defaultStorage()): Record<string, T> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

function writeJsonRecord<T>(
  key: string,
  record: Record<string, T>,
  maxEntries: number,
  storage = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const entries = Object.entries(record);
    const trimmed = entries.length > maxEntries
      ? Object.fromEntries(entries.slice(entries.length - maxEntries))
      : record;
    storage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota or restricted-context failures.
  }
}

export function normalizeWorkspacePathKey(workspacePath: string): string {
  const trimmed = workspacePath.trim();
  if (!trimmed) return "";
  const isWindowsStyle = /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\");
  let normalized = trimmed.replace(/[\\/]+/g, isWindowsStyle ? "\\" : "/");
  if (normalized.length > 1 && !(isWindowsStyle && /^[A-Za-z]:\\$/.test(normalized))) {
    normalized = normalized.replace(/[\\/]+$/, "");
  }
  return isWindowsStyle ? normalized.toLowerCase() : normalized;
}

export function workspacePanelScope(workspace: string, sessionId?: string | null): string {
  return sessionId ? `session:${sessionId}` : workspace;
}

export function normalizeUiViewState(raw: unknown): PersistedUiViewState {
  const input = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const view = typeof input.view === "string" && VALID_VIEWS.has(input.view)
    ? input.view as PersistedAppView
    : DEFAULT_UI_VIEW_STATE.view;
  const contentTab = typeof input.contentTab === "string" && VALID_CONTENT_TABS.has(input.contentTab)
    ? input.contentTab as PersistedContentTab
    : DEFAULT_UI_VIEW_STATE.contentTab;
  const gitTab = typeof input.gitTab === "string" && VALID_GIT_TABS.has(input.gitTab)
    ? input.gitTab as PersistedGitTab
    : DEFAULT_UI_VIEW_STATE.gitTab;
  const pluginCategory = typeof input.pluginCategory === "string" && VALID_PLUGIN_CATEGORIES.has(input.pluginCategory)
    ? input.pluginCategory as PersistedPluginCategory
    : DEFAULT_UI_VIEW_STATE.pluginCategory;
  const settingsSection = typeof input.settingsSection === "string" && VALID_SETTINGS_SECTIONS.has(input.settingsSection)
    ? input.settingsSection as PersistedSettingsSection
    : DEFAULT_UI_VIEW_STATE.settingsSection;

  const rawTabs = Array.isArray(input.openInspectorTabs)
    ? input.openInspectorTabs.filter((item): item is PersistedInspectorTabId =>
      typeof item === "string" && VALID_INSPECTOR_TABS.has(item))
    : [];
  const openInspectorTabs: PersistedInspectorTabId[] = rawTabs.length > 0
    ? [...new Set(rawTabs)]
    : ["session"];
  const candidateTab = typeof input.inspectorTab === "string" && VALID_INSPECTOR_TABS.has(input.inspectorTab)
    ? input.inspectorTab as PersistedInspectorTabId
    : openInspectorTabs[0]!;
  if (!openInspectorTabs.includes(candidateTab)) {
    openInspectorTabs.push(candidateTab);
  }

  return {
    view,
    contentTab,
    gitTab,
    openInspectorTabs,
    inspectorTab: candidateTab,
    pluginCategory,
    settingsSection,
  };
}

export function readUiViewState(storage = defaultStorage()): PersistedUiViewState {
  if (!storage) return DEFAULT_UI_VIEW_STATE;
  try {
    const raw = storage.getItem(UI_VIEW_STORAGE_KEY);
    if (!raw) return DEFAULT_UI_VIEW_STATE;
    return normalizeUiViewState(JSON.parse(raw));
  } catch {
    return DEFAULT_UI_VIEW_STATE;
  }
}

export function writeUiViewState(
  state: Partial<PersistedUiViewState>,
  storage = defaultStorage(),
): PersistedUiViewState {
  const next = normalizeUiViewState({
    ...readUiViewState(storage),
    ...state,
  });
  if (storage) {
    try {
      storage.setItem(UI_VIEW_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors.
    }
  }
  return next;
}

export function readWorkspaceSessionId(
  workspacePath: string,
  storage = defaultStorage(),
): string | null {
  const key = normalizeWorkspacePathKey(workspacePath);
  if (!key) return null;
  const map = readJsonRecord<unknown>(WORKSPACE_SESSIONS_KEY, storage);
  const value = map[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function writeWorkspaceSessionId(
  workspacePath: string,
  sessionId: string | null,
  storage = defaultStorage(),
): void {
  const key = normalizeWorkspacePathKey(workspacePath);
  if (!key) return;
  const map = readJsonRecord<string>(WORKSPACE_SESSIONS_KEY, storage);
  delete map[key];
  if (sessionId && sessionId.trim()) {
    map[key] = sessionId.trim();
  }
  writeJsonRecord(WORKSPACE_SESSIONS_KEY, map, 50, storage);
}

export function composerDraftScopeKey(workspacePath: string, sessionId?: string | null): string {
  const trimmedSession = sessionId?.trim();
  if (trimmedSession) return `session:${trimmedSession}`;
  const wsKey = normalizeWorkspacePathKey(workspacePath);
  return wsKey ? `workspace:${wsKey}` : "";
}

export function readComposerDraft(
  workspacePath: string,
  sessionId?: string | null,
  storage = defaultStorage(),
): string {
  const scopeKey = composerDraftScopeKey(workspacePath, sessionId);
  if (!scopeKey) return "";
  const map = readJsonRecord<unknown>(COMPOSER_DRAFTS_KEY, storage);
  const value = map[scopeKey];
  return typeof value === "string" ? value : "";
}

export function writeComposerDraft(
  workspacePath: string,
  sessionId: string | null | undefined,
  draft: string,
  storage = defaultStorage(),
): void {
  const scopeKey = composerDraftScopeKey(workspacePath, sessionId);
  if (!scopeKey) return;
  const map = readJsonRecord<string>(COMPOSER_DRAFTS_KEY, storage);
  delete map[scopeKey];
  if (draft.length > 0) {
    map[scopeKey] = draft;
  }
  writeJsonRecord(COMPOSER_DRAFTS_KEY, map, 40, storage);
}

export function clampWorkspaceTreeWidth(width: unknown): number {
  if (typeof width !== "number" || !Number.isFinite(width)) return DEFAULT_WORKSPACE_PANEL_STATE.treeWidth;
  return Math.max(145, Math.min(360, Math.round(width)));
}

export function normalizeWorkspacePanelState(raw: unknown): PersistedWorkspacePanelState {
  const input = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const expandedDirectories = Array.isArray(input.expandedDirectories)
    ? [...new Set(input.expandedDirectories.filter((item): item is string =>
      typeof item === "string" && item.trim().length > 0))]
    : [];
  const openTabs = Array.isArray(input.openTabs)
    ? [...new Set(input.openTabs.filter((item): item is string =>
      typeof item === "string" && item.trim().length > 0))]
    : [];
  const activeCandidate = typeof input.activePath === "string" && input.activePath.trim().length > 0
    ? input.activePath
    : null;
  const activePath = activeCandidate && openTabs.includes(activeCandidate)
    ? activeCandidate
    : (openTabs[0] ?? null);
  return {
    expandedDirectories,
    openTabs,
    activePath,
    treeWidth: clampWorkspaceTreeWidth(input.treeWidth),
    treeFilter: typeof input.treeFilter === "string" ? input.treeFilter : "",
  };
}

export function readWorkspacePanelState(
  workspacePath: string,
  storage = defaultStorage(),
): PersistedWorkspacePanelState {
  const key = normalizeWorkspacePathKey(workspacePath);
  if (!key) return DEFAULT_WORKSPACE_PANEL_STATE;
  const map = readJsonRecord<unknown>(WORKSPACE_PANELS_KEY, storage);
  return normalizeWorkspacePanelState(map[key]);
}

export function writeWorkspacePanelState(
  workspacePath: string,
  state: Partial<PersistedWorkspacePanelState>,
  storage = defaultStorage(),
): PersistedWorkspacePanelState {
  const key = normalizeWorkspacePathKey(workspacePath);
  const current = key ? readWorkspacePanelState(workspacePath, storage) : DEFAULT_WORKSPACE_PANEL_STATE;
  const next = normalizeWorkspacePanelState({ ...current, ...state });
  if (!key) return next;
  const map = readJsonRecord<PersistedWorkspacePanelState>(WORKSPACE_PANELS_KEY, storage);
  delete map[key];
  map[key] = next;
  writeJsonRecord(WORKSPACE_PANELS_KEY, map, 25, storage);
  return next;
}

export function readWorkspaceFileViewPosition(
  workspacePath: string,
  filePath: string,
  storage = defaultStorage(),
): WorkspaceFileViewPosition | null {
  const wsKey = normalizeWorkspacePathKey(workspacePath);
  const trimmedFile = filePath.trim();
  if (!wsKey || !trimmedFile) return null;
  const all = readJsonRecord<Record<string, unknown>>(WORKSPACE_VIEW_POSITIONS_KEY, storage);
  const perWorkspace = all[wsKey];
  if (!perWorkspace || typeof perWorkspace !== "object" || Array.isArray(perWorkspace)) return null;
  const candidate = perWorkspace[trimmedFile];
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const raw = candidate as Record<string, unknown>;
  const scrollTop = typeof raw.scrollTop === "number" && Number.isFinite(raw.scrollTop) && raw.scrollTop >= 0
    ? Math.round(raw.scrollTop)
    : 0;
  const lineNumber = typeof raw.lineNumber === "number" && Number.isSafeInteger(raw.lineNumber) && raw.lineNumber >= 1
    ? raw.lineNumber
    : undefined;
  const column = typeof raw.column === "number" && Number.isSafeInteger(raw.column) && raw.column >= 1
    ? raw.column
    : undefined;
  return {
    scrollTop,
    ...(lineNumber === undefined ? {} : { lineNumber }),
    ...(column === undefined ? {} : { column }),
  };
}

export function writeWorkspaceFileViewPosition(
  workspacePath: string,
  filePath: string,
  position: WorkspaceFileViewPosition,
  storage = defaultStorage(),
): void {
  const wsKey = normalizeWorkspacePathKey(workspacePath);
  const trimmedFile = filePath.trim();
  if (!wsKey || !trimmedFile) return;
  const all = readJsonRecord<Record<string, WorkspaceFileViewPosition>>(WORKSPACE_VIEW_POSITIONS_KEY, storage);
  const currentWorkspaceMap = all[wsKey] && typeof all[wsKey] === "object" && !Array.isArray(all[wsKey])
    ? { ...all[wsKey] }
    : {};
  delete currentWorkspaceMap[trimmedFile];
  const scrollTop = Number.isFinite(position.scrollTop) && position.scrollTop >= 0
    ? Math.round(position.scrollTop)
    : 0;
  currentWorkspaceMap[trimmedFile] = {
    scrollTop,
    ...(position.lineNumber !== undefined && Number.isSafeInteger(position.lineNumber) && position.lineNumber >= 1
      ? { lineNumber: position.lineNumber }
      : {}),
    ...(position.column !== undefined && Number.isSafeInteger(position.column) && position.column >= 1
      ? { column: position.column }
      : {}),
  };
  const entries = Object.entries(currentWorkspaceMap);
  const trimmedWorkspaceMap = entries.length > 30
    ? Object.fromEntries(entries.slice(entries.length - 30))
    : currentWorkspaceMap;
  delete all[wsKey];
  all[wsKey] = trimmedWorkspaceMap;
  writeJsonRecord(WORKSPACE_VIEW_POSITIONS_KEY, all, 25, storage);
}

export function readBrowserLastUrl(storage = defaultStorage()): string {
  if (!storage) return "";
  try {
    return storage.getItem(BROWSER_URL_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeBrowserLastUrl(url: string, storage = defaultStorage()): void {
  if (!storage) return;
  try {
    const trimmed = url.trim();
    if (!trimmed) storage.removeItem(BROWSER_URL_KEY);
    else storage.setItem(BROWSER_URL_KEY, trimmed);
  } catch {
    // Ignore storage errors.
  }
}

function findMatchingModel<T extends { readonly id: string; readonly displayName?: string }>(
  availableModels: readonly T[],
  candidate: string | null | undefined,
): T | undefined {
  const trimmed = candidate?.trim();
  if (!trimmed) return undefined;
  return availableModels.find((item) => item.id === trimmed)
    ?? availableModels.find((item) => item.displayName === trimmed)
    ?? availableModels.find((item) => item.id.endsWith(`/${trimmed}`));
}

export function resolveLoadedModelSelection<T extends { readonly id: string; readonly displayName?: string }>(input: {
  readonly availableModels: readonly T[];
  readonly preferredSessionModel?: string | null;
  readonly currentModel?: string | null;
  readonly savedModel?: string | null;
}): LoadedModelSelection {
  const { availableModels, preferredSessionModel, currentModel, savedModel } = input;
  const matched = findMatchingModel(availableModels, preferredSessionModel)
    ?? findMatchingModel(availableModels, currentModel)
    ?? findMatchingModel(availableModels, savedModel);
  if (matched) {
    return { modelId: matched.id, shouldPersist: true };
  }

  // Keep saved or session model selections intact when provider models are
  // still loading asynchronously during startup (e.g. OAuth profiles).
  const preferred = preferredSessionModel?.trim();
  if (preferred) {
    return { modelId: preferred, shouldPersist: false };
  }
  const saved = savedModel?.trim();
  if (saved) {
    return { modelId: saved, shouldPersist: false };
  }
  const current = currentModel?.trim();
  if (current) {
    return { modelId: current, shouldPersist: false };
  }
  if (availableModels[0]) {
    return { modelId: availableModels[0].id, shouldPersist: true };
  }
  return { modelId: "", shouldPersist: false };
}
