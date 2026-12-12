export {};

declare global {
  interface Window {
    vibeHarness?: {
      controlWindow(action: "minimize" | "toggle-maximize" | "close"): void;
      getWindowState(): Promise<{ maximized: boolean }>;
      onWindowStateChange(listener: (maximized: boolean) => void): () => void;
    };
  }
}
