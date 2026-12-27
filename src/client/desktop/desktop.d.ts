import type { WallpaperKind, WallpaperSettings } from "./Background/wallpaper.js";
import type { NotificationSoundSettings } from "./Notifications/notificationSound.js";

export {};

declare global {
  interface Window {
    vibeHarness?: {
      controlWindow(action: "minimize" | "toggle-maximize" | "close"): void;
      notifyAgentRunEnded(payload: {
        sessionId: string;
        workspacePath: string;
        status: "completed" | "failed" | "budget_exhausted" | "aborted";
        theme?: "light" | "dark";
        title?: string;
        body?: string;
      }): Promise<boolean>;
      onNotificationSession(listener: (target: {
        sessionId: string;
        workspacePath: string;
      }) => void): () => void;
      getWindowState(): Promise<{ maximized: boolean }>;
      selectWorkspace(): Promise<{
        cancelled: boolean;
        workspace?: string;
        workspaces?: string[];
        serverUrl?: string;
      }>;
      addWorkspace(): Promise<{
        cancelled: boolean;
        workspace?: string;
        workspaces?: string[];
      }>;
      removeWorkspace(workspace: string): Promise<{
        removed: boolean;
        workspaces: string[];
        workspaceNames: Record<string, string>;
      }>;
      selectComposerAttachments(kind: "files" | "folder"): Promise<{
        cancelled: boolean;
        paths: string[];
      }>;
      selectExtensionSource(kind: "file" | "directory"): Promise<{
        cancelled: boolean;
        sourcePath?: string;
      }>;
      selectSkillSource(kind: "file" | "directory"): Promise<{
        cancelled: boolean;
        sourcePath?: string;
      }>;
      activateWorkspace(workspace: string): Promise<{
        cancelled: boolean;
        workspace?: string;
        workspaces?: string[];
        serverUrl?: string;
      }>;
      prewarmWorkspace(workspace: string): Promise<{ started: boolean }>;
      listWorkspaces(): Promise<string[]>;
      listWorkspaceDefinitions?(): Promise<Array<{
        id: string;
        name: string;
        legacyRoot?: string;
        folders: Array<{
          id: string;
          alias: string;
          path: string;
        }>;
      }>>;
      addWorkspaceFolder?(workspace: string): Promise<{
        cancelled?: boolean;
        workspace: {
          id: string;
          name: string;
          folders: Array<{ id: string; alias: string; path: string }>;
        };
        workspaces: Array<{
          id: string;
          name: string;
          folders: Array<{ id: string; alias: string; path: string }>;
        }>;
      }>;
      removeWorkspaceFolder?(workspace: string, folderIdOrPath: string): Promise<{
        workspace: {
          id: string;
          name: string;
          folders: Array<{ id: string; alias: string; path: string }>;
        };
        workspaces: Array<{
          id: string;
          name: string;
          folders: Array<{ id: string; alias: string; path: string }>;
        }>;
      }>;
      listWorkspaceSessions(workspace: string): Promise<Array<{
        id: string;
        createdAt: string;
        updatedAt: string;
        title?: string;
        preview?: string;
        model?: string;
        traceId?: string;
      }>>;
      setMcpCredentials(env: Record<string, string | null>): Promise<{
        ok: boolean;
        reloaded: boolean;
        warning?: string;
      }>;
      getWorkspaceNames(): Promise<Record<string, string>>;
      setWorkspaceName(workspace: string, name: string): Promise<Record<string, string>>;
      revealWorkspace(workspace?: string, folderPath?: string): Promise<string>;
      getStartupWallpaper(): WallpaperSettings | null;
      getStartupNotificationSound?(): NotificationSoundSettings | null;
      getNotificationSoundSettings?(): Promise<NotificationSoundSettings>;
      importNotificationSound?(): Promise<{
        canceled: boolean;
        settings: NotificationSoundSettings;
      }>;
      updateNotificationSound?(patch: Partial<NotificationSoundSettings>): Promise<NotificationSoundSettings>;
      resetNotificationSound?(): Promise<NotificationSoundSettings>;
      rendererState?: {
        getSync(): Record<string, string>;
        set(key: string, value: string): void;
        remove(key: string): void;
        clear(): void;
        flushSync(): boolean;
      };
      importWallpapers(kind: WallpaperKind): Promise<{
        canceled: boolean;
        imported?: number;
        wallpaper: WallpaperSettings | null;
      }>;
      updateWallpaper(patch: Partial<WallpaperSettings>): Promise<WallpaperSettings | null>;
      removeWallpaper(fileName: string): Promise<WallpaperSettings | null>;
      saveSessionExport(
        filename: string,
        content: string,
      ): Promise<{ cancelled: boolean; filePath?: string }>;
      onWindowStateChange(listener: (maximized: boolean) => void): () => void;
      terminal: {
        create(options: { cwd: string; cols: number; rows: number }): Promise<{ id: string; cwd: string }>;
        write(id: string, data: string): Promise<void>;
        resize(id: string, cols: number, rows: number): Promise<void>;
        kill(id: string): Promise<boolean>;
        onData(listener: (payload: { id: string; data: string }) => void): () => void;
        onExit(listener: (payload: { id: string; exitCode: number }) => void): () => void;
      };
      browser?: {
        setScope?(scope: string): Promise<unknown>;
        releaseScope?(scope: string): Promise<unknown>;
        navigate(url: string): Promise<{
          url: string;
          title: string;
          loading: boolean;
          canGoBack: boolean;
          canGoForward: boolean;
          error: string;
        }>;
        openEmbedded?(url: string): Promise<{
          url: string;
          title: string;
          loading: boolean;
          canGoBack: boolean;
          canGoForward: boolean;
          error: string;
        }>;
        home?(): Promise<unknown>;
        back(): Promise<unknown>;
        forward(): Promise<unknown>;
        reload(): Promise<unknown>;
        setBounds(bounds: { x: number; y: number; width: number; height: number; visible: boolean }): Promise<unknown>;
        setZoom?(zoomFactor: number): Promise<{
          url: string;
          title: string;
          loading: boolean;
          canGoBack: boolean;
          canGoForward: boolean;
          error: string;
          zoomFactor?: number;
        }>;
        getState(): Promise<{
          url: string;
          title: string;
          loading: boolean;
          canGoBack: boolean;
          canGoForward: boolean;
          error: string;
          zoomFactor?: number;
        }>;
        openExternal(url?: string): Promise<void>;
        getSettings?(): Promise<{
          openLinksInEmbeddedBrowser: boolean;
          useEmbeddedBrowserForOAuth: boolean;
          persistCookiesAndStorage: boolean;
          searchEngine: "google" | "bing" | "duckduckgo" | "baidu";
          homeUrl: string;
          userAgentMode: "default" | "desktop_chrome";
          blockPopups: boolean;
        }>;
        updateSettings?(patch: Record<string, unknown>): Promise<{
          openLinksInEmbeddedBrowser: boolean;
          useEmbeddedBrowserForOAuth: boolean;
          persistCookiesAndStorage: boolean;
          searchEngine: "google" | "bing" | "duckduckgo" | "baidu";
          homeUrl: string;
          userAgentMode: "default" | "desktop_chrome";
          blockPopups: boolean;
        }>;
        listCookies?(filter?: Record<string, unknown>): Promise<{
          count: number;
          domains: Array<{ domain: string; count: number }>;
        }>;
        clearCookies?(domain?: string): Promise<{
          count: number;
          domains: Array<{ domain: string; count: number }>;
        }>;
        clearStorage?(): Promise<{
          count: number;
          domains: Array<{ domain: string; count: number }>;
        }>;
        onStateChange(listener: (state: {
          url: string;
          title: string;
          loading: boolean;
          canGoBack: boolean;
          canGoForward: boolean;
          error: string;
        }) => void): () => void;
        onAgentOpen?(listener: () => void): () => void;
      };
    };
  }
}
