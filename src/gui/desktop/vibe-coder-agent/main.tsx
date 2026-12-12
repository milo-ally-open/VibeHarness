import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  LuAlarmClock,
  LuArrowDown,
  LuArrowUp,
  LuBlocks,
  LuCheck,
  LuChevronDown,
  LuCircleHelp,
  LuDownload,
  LuFileText,
  LuFolder,
  LuFolderPlus,
  LuGitBranch,
  LuHouse,
  LuMinus,
  LuPanelRight,
  LuPencil,
  LuPlus,
  LuSearch,
  LuSettings,
  LuShieldAlert,
  LuSquarePen,
  LuSquare,
  LuTrash2,
  LuWorkflow,
  LuX,
} from "react-icons/lu";
import emptyLogo from "./renderer/logo-vibe.svg";
import {
  SettingsContent,
  SettingsNavigation,
  type SettingsSection,
  type ThemePreference,
} from "./settingsView";
import { PluginNavigation, PluginView } from "./pluginView";
import { AutomationNavigation, AutomationView } from "./automationView";
import { ArchitectureNavigation, ArchitectureView } from "./architectureView";
import { Markdown } from "./markdown";
import { WorkspacePanel } from "./workspacePanel";
import { SubagentsPanel, type SubagentActivity } from "./subagentsPanel";
import { ModelSelector } from "./models/module.js";
import type { SubagentProgressEvent } from "@vibeharness/vibe-coder-agent";
import "./styles.css";
import "./renderer/renderer.css";

type Session = {
  id: string;
  createdAt: string;
  updatedAt: string;
  title?: string;
  preview?: string;
  messages?: Array<{ role: string; content: string; name?: string }>;
};
type SessionSearchHit = {
  sessionId: string;
  title: string;
  updatedAt: string;
  messageIndex: number | null;
  role: "user" | "assistant";
  snippet: string;
  matchStart: number;
  matchEnd: number;
  prefix: boolean;
  suffix: boolean;
  titleMatch: boolean;
};
type Model = { id: string; provider: string; displayName: string };
type ProviderProfile = {
  id: string;
  name: string;
  baseUrl: string;
  models: Array<{ id: string; displayName?: string }>;
  hasApiKey: boolean;
};
type Approval = { approvalId: string; tool: string; arguments: unknown };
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
  const [sessionToDelete, setSessionToDelete] = useState<Session | null>(null);
  const [sessionToRename, setSessionToRename] = useState<Session | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<ProviderProfile[]>([]);
  const [model, setModel] = useState(localStorage.getItem("vibeharness.model") ?? "");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("正在连接 Agent…");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [subagentRuns, setSubagentRuns] = useState<SubagentActivity[]>([]);
  const [inspector, setInspector] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<"session" | "workspace" | "subagents">("session");
  const [view, setView] = useState("chat");
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [openAI, setOpenAI] = useState(false);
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
  const [gitConfirmation, setGitConfirmation] = useState<GitConfirmation | null>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void refreshSessions();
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
    void api<{ profile: unknown }>("/api/openai/profile")
      .then(({ profile }) => setOpenAI(Boolean(profile)))
      .catch(() => {});
    void window.vibeHarness?.getWindowState().then((state) => setMaximized(state.maximized));
    return window.vibeHarness?.onWindowStateChange(setMaximized);
  }, []);

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.addEventListener("approval", (event) => {
      const approval = JSON.parse((event as MessageEvent<string>).data) as Approval;
      setApprovals((items) => items.some((item) => item.approvalId === approval.approvalId)
        ? items
        : [...items, approval]);
      setView("chat");
      setStatus(`等待批准：${approval.tool}`);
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
          status: "running",
          startedAt: new Date().toISOString(),
          output: "",
          toolCalls: 0,
        };
        let next: SubagentActivity = base;

        if (progress.phase === "started") {
          next = {
            ...base,
            role: progress.role,
            task: progress.task,
            startedAt: progress.startedAt,
          };
        } else if (progress.phase === "event") {
          const childEvent = progress.event;
          next = {
            ...base,
            toolCalls: base.toolCalls + (childEvent.type === "tool_start" ? 1 : 0),
            output: childEvent.type === "text_delta"
              ? `${base.output}${childEvent.text}`.slice(-12_000)
              : base.output,
          };
        } else if (progress.phase === "completed") {
          next = {
            ...base,
            status: "completed",
            output: progress.summary,
            toolCalls: progress.toolCalls,
            durationMs: progress.durationMs,
          };
        } else if (progress.phase === "failed") {
          next = {
            ...base,
            status: "failed",
            error: progress.error.message,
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
    return () => source.close();
  }, []);

  useEffect(() => {
    if (view === "git") void refreshGit();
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

  async function selectSession(id: string) {
    const result = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`);
    setSession(result.session);
    localStorage.setItem("vibeharness.session", id);
    setEvents([]);
  }

  async function createSession() {
    try {
      const result = await api<{ session: Session }>("/api/sessions", { method: "POST", body: "{}" });
      setSession(result.session);
      localStorage.setItem("vibeharness.session", result.session.id);
      setSessions((items) => [result.session, ...items.filter((item) => item.id !== result.session.id)]);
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
      localStorage.setItem("vibeharness.session", result.session.id);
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

  async function loadModels() {
    try {
      const result = await api<{ models: Model[] }>("/api/models");
      setModels(result.models);
      const current = result.models.find((item) => item.id === model)
        ?? result.models.find((item) => item.displayName === model)
        ?? result.models.find((item) => item.id.endsWith(`/${model}`));
      if (current) {
        selectModel(current.id);
      } else if (result.models[0]) {
        selectModel(result.models[0].id);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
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
    localStorage.setItem("vibeharness.model", modelId);
  }

  function selectTheme(value: ThemePreference) {
    setTheme(value);
    localStorage.setItem("vibeharness.theme", value);
  }

  async function send() {
    const text = draft.trim();
    if (!session || !text) return;
    if (busy) {
      try {
        await api(`/api/sessions/${encodeURIComponent(session.id)}/steer`, {
          method: "POST",
          body: JSON.stringify({ message: text }),
        });
        setDraft("");
        setStatus("已加入当前回合，Agent 将在合适的步骤处理");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    setDraft("");
    setBusy(true);
    setStatus("Agent 正在思考…");
    setEvents([]);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: text, model: model || undefined }),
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
    } finally {
      setBusy(false);
      textareaRef.current?.focus();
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

  function processFrame(frame: string) {
    const separator = frame.indexOf("\n\n");
    if (separator < 0) return;
    const header = frame.slice(0, separator);
    const line = frame.slice(separator + 2).split(/\r?\n/).find((entry) => entry.startsWith("data:"));
    if (!line) return;
    const data = JSON.parse(line.slice(5).trim()) as AgentEvent;
    if (header.includes("event: approval")) {
      setApprovals((items) => [...items, data as unknown as Approval]);
      setStatus(`等待批准：${String(data.tool)}`);
      return;
    }
    if (header.includes("event: server_error")) {
      setStatus(String(data.error ?? "服务端错误"));
      return;
    }
    setEvents((items) => [...items, data]);
    if (data.type === "tool_start") setStatus(`正在运行 ${String(data.tool)}…`);
    if (data.type === "done") setStatus("就绪");
    if (data.type === "budget_exhausted") setStatus(`已达到预算上限：${String(data.reason)}`);
    if (data.type === "error") {
      const error = data.error as { message?: string; name?: string } | undefined;
      setStatus(error?.name === "AbortError"
        ? "本轮已停止"
        : String(error?.message ?? "Agent 错误"));
    }
  }

  async function decide(item: Approval, approved: boolean) {
    await api(`/api/approvals/${encodeURIComponent(item.approvalId)}`, {
      method: "POST",
      body: JSON.stringify({ approved }),
    });
    setApprovals((items) => items.filter((candidate) => candidate.approvalId !== item.approvalId));
    setStatus(approved ? `已批准 ${item.tool}` : `已拒绝 ${item.tool}`);
  }

  async function login() {
    setStatus("正在打开 OpenAI 登录…");
    try {
      await api("/api/openai/sign-in", { method: "POST", body: "{}" });
      setOpenAI(true);
      await loadModels();
      setStatus("OpenAI 已连接");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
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

  const empty = !session?.messages?.length;
  const activeSubagentCount = subagentRuns.filter(
    (run) => run.parentSessionId === session?.id && run.status === "running",
  ).length;
  const openSearch = () => {
    setSearchQuery("");
    setSearchIndex(0);
    setSearchOpen(true);
  };

  const chooseSearchResult = (hit: SessionSearchHit) => {
    setSearchOpen(false);
    setSearchTarget(hit.messageIndex === null
      ? null
      : { sessionId: hit.sessionId, messageIndex: hit.messageIndex });
    void selectSession(hit.sessionId);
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
          {view === "architecture" ? <ArchitectureNavigation /> : view === "settings" ? <SettingsNavigation
            section={settingsSection}
            onSection={setSettingsSection}
          /> : view === "plugins" ? <PluginNavigation /> : view === "automation" ? <AutomationNavigation /> : <section className="mc-panel mc-panel--conversations mc-convpanel">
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
                      {session?.messages?.map((message, index) => <div
                        className="mc-turn"
                        data-message-index={index}
                        key={`${index}-${message.role}`}
                      >
                        <div className="mc-turn__body"><article className={`message message--${message.role}`}>
                          <div className="message-author">{message.role === "user" ? "你" : message.role === "assistant" ? "VibeHarness" : `工具 · ${message.name ?? "result"}`}</div>
                          <div className="message-content">
                            {message.role === "assistant"
                              ? <Markdown content={message.content} />
                              : message.content}
                          </div>
                        </article></div>
                      </div>)}
                      {events.map((event, index) => <EventCard key={`${index}-${String(event.type)}`} event={event} />)}
                      {busy && <div className="thinking"><span /> Agent 正在处理</div>}
                    </div>}
                  </div>
                </div>
              </div>
              {approvals.length > 0 && <div className="approval-stack">{approvals.map((approval) => <section className="approval-card" key={approval.approvalId}>
                <div className="approval-title"><LuShieldAlert size={17} /><strong>需要批准：{approval.tool}</strong></div><pre>{JSON.stringify(approval.arguments, null, 2)}</pre>
                <div className="approval-actions"><button className="btn-quiet" onClick={() => void decide(approval, false)}>拒绝</button><button className="btn-primary" onClick={() => void decide(approval, true)}><LuCheck size={14} /> 允许一次</button></div>
              </section>)}</div>}
              <div className="mc-composerwrap"><div className="mc-composerstack"><div className="mc-composer-host"><div className="mc-composer">
                <textarea className="mc-composer__input" ref={textareaRef} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} placeholder="描述你想完成的任务…" rows={3} />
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
            theme={theme}
            onTheme={selectTheme}
            onModel={selectModel}
            onConnect={() => void login()}
            onSaveProvider={saveProvider}
            onDeleteProvider={deleteProvider}
            onDiscoverProviderModels={discoverProviderModels}
            onWorkspace={() => void chooseWorkspace()}
          /> : view === "plugins" ? <PluginView /> : view === "automation" ? <AutomationView /> : view === "architecture" ? <ArchitectureView /> : <section className="feature-view"><div className="feature-icon"><LuWorkflow /></div><h1>{navItems.find(([id]) => id === view)?.[2]}</h1><p>管理 VibeHarness Agent 的运行能力与工作区配置。</p><div className="feature-card"><strong>Agent Runtime 在线</strong><span>当前 Agent 由独立运行时 package 与对应 BFF 服务提供。</span></div></section>}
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
            <SubagentsPanel runs={subagentRuns.filter((run) => run.parentSessionId === session?.id)} />
          ) : <div className="inspector-session-content">
            <section className="inspector-section"><h3>模型</h3><div className="inspector-row"><span>Provider</span><strong>{model.split("/")[0] || "未选择"}</strong></div><div className="inspector-row"><span>Model</span><strong>{models.find((item) => item.id === model)?.displayName ?? model ?? "—"}</strong></div></section>
            <section className="inspector-section"><h3>执行轨迹</h3>{events.length ? events.map((event, index) => <EventCard compact key={index} event={event} />) : <p className="muted-note">发送消息后，这里会显示工具调用和运行事件。</p>}</section>
            <section className="inspector-section"><h3>安全策略</h3><div className="policy-row"><LuShieldAlert size={15} /><span>写入与执行操作需要宿主批准</span></div></section>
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
                    Math.min(current + 1, Math.max(searchResults.length - 1, 0)),
                  );
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setSearchIndex((current) => Math.max(current - 1, 0));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const hit = searchResults[searchIndex];
                  if (hit) chooseSearchResult(hit);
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
              {searchResults.map((hit, index) => (
                <li key={`${hit.sessionId}-${hit.messageIndex}-${index}`}>
                  <button
                    className="mc-sesssearch__item mc-sesssearch__item--snippet"
                    data-active={index === searchIndex}
                    onMouseEnter={() => setSearchIndex(index)}
                    onClick={() => chooseSearchResult(hit)}
                  >
                    <span
                      className={`mc-sesssearch__role mc-sesssearch__role--${hit.role}`}
                    >
                      {hit.titleMatch ? "标题" : hit.role === "user" ? "你" : "AI"}
                    </span>
                    <span className="mc-sesssearch__result">
                      <strong>{hit.title.slice(0, 70)}</strong>
                      <span className="mc-sesssearch__snippet">
                        {hit.prefix ? "…" : ""}
                        {hit.snippet.slice(0, hit.matchStart)}
                        <mark className="mc-sesssearch__mark">
                          {hit.snippet.slice(hit.matchStart, hit.matchEnd)}
                        </mark>
                        {hit.snippet.slice(hit.matchEnd)}
                        {hit.suffix ? "…" : ""}
                      </span>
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

function EventCard({ event, compact = false }: { event: AgentEvent; compact?: boolean }) {
  const type = String(event.type ?? "event");
  if (type === "text_delta") return <div className="message message--assistant"><div className="message-author">VibeHarness</div><div className="message-content">{String(event.text ?? "")}</div></div>;
  if (type === "tool_result") return <details className={`tool-event ${compact ? "tool-event--compact" : ""}`}><summary><LuCheck size={14} /> {String(event.tool ?? "Tool")} <span>已完成</span></summary><pre>{String(event.result ?? "")}</pre></details>;
  if (type === "tool_start") return <div className="tool-event tool-event--running"><summary><LuArrowDown size={14} /> {String(event.tool ?? "Tool")} <span>运行中</span></summary></div>;
  if (type === "error") {
    const error = event.error as { message?: string; name?: string } | undefined;
    if (error?.name === "AbortError") return <div className="event-note">本轮已停止</div>;
    return <div className="error-event">{String(error?.message ?? "运行错误")}</div>;
  }
  return <div className="event-note">{type === "done" ? "本轮完成" : type === "budget_exhausted" ? "已达到预算限制" : type}</div>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
