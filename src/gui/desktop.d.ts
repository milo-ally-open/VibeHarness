export {};

declare global {
  interface Window {
    vibeHarness?: {
      controlWindow(action: "minimize" | "toggle-maximize" | "close"): void;
      getWindowState(): Promise<{ maximized: boolean }>;
      selectWorkspace(): Promise<{
        cancelled: boolean;
        workspace?: string;
        serverUrl?: string;
      }>;
      onWindowStateChange(listener: (maximized: boolean) => void): () => void;
    };
  }
}
