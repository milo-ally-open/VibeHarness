export {};

declare global {
  interface Window {
    vibeHarness?: {
      controlWindow(action: "minimize" | "toggle-maximize" | "close"): void;
      getWindowState(): Promise<{ maximized: boolean }>;
      selectWorkspace(): Promise<{
        cancelled: boolean;
        workspace?: string;
        workspaces?: string[];
        serverUrl?: string;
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
      listWorkspaces(): Promise<string[]>;
      saveSessionExport(
        filename: string,
        content: string,
      ): Promise<{ cancelled: boolean; filePath?: string }>;
      onWindowStateChange(listener: (maximized: boolean) => void): () => void;
    };
  }
}
