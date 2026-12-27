import { describe, expect, test } from "bun:test";
import {
  normalizeWorkspacePathKey,
  readComposerDraft,
  readUiViewState,
  readWorkspaceFileViewPosition,
  readWorkspacePanelState,
  readWorkspaceSessionId,
  resolveLoadedModelSelection,
  writeComposerDraft,
  writeUiViewState,
  writeWorkspaceFileViewPosition,
  writeWorkspacePanelState,
  writeWorkspaceSessionId,
  type StorageLike,
} from "./uiStateStorage.js";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

describe("uiStateStorage", () => {
  test("persists and sanitizes UI view, content tabs, and inspector tabs", () => {
    const storage = createMemoryStorage();

    expect(readUiViewState(storage)).toEqual({
      view: "chat",
      contentTab: "chat",
      gitTab: "changes",
      openInspectorTabs: ["session"],
      inspectorTab: "session",
      pluginCategory: "plugins",
      settingsSection: "general",
    });

    writeUiViewState({
      view: "plugins",
      pluginCategory: "mcp",
      openInspectorTabs: ["session", "workspace", "browser"],
      inspectorTab: "browser",
    }, storage);

    expect(readUiViewState(storage)).toEqual({
      view: "plugins",
      contentTab: "chat",
      gitTab: "changes",
      openInspectorTabs: ["session", "workspace", "browser"],
      inspectorTab: "browser",
      pluginCategory: "mcp",
      settingsSection: "general",
    });

    storage.setItem("vibeharness.uiState", JSON.stringify({
      view: "unknown",
      inspectorTab: "terminal",
      openInspectorTabs: ["session"],
    }));

    expect(readUiViewState(storage)).toEqual({
      view: "chat",
      contentTab: "chat",
      gitTab: "changes",
      openInspectorTabs: ["session", "terminal"],
      inspectorTab: "terminal",
      pluginCategory: "plugins",
      settingsSection: "general",
    });
  });

  test("stores active sessions and composer drafts per workspace/session with normalized Windows paths", () => {
    const storage = createMemoryStorage();
    expect(normalizeWorkspacePathKey("E:\\Workspace\\Repo\\")).toBe("e:\\workspace\\repo");

    writeWorkspaceSessionId("E:\\Workspace\\Repo\\", "sess-123", storage);
    expect(readWorkspaceSessionId("e:/Workspace/Repo", storage)).toBe("sess-123");

    writeComposerDraft("E:\\Workspace\\Repo", "sess-123", "draft in session", storage);
    writeComposerDraft("E:\\Workspace\\Repo", null, "draft before session", storage);
    expect(readComposerDraft("e:/Workspace/Repo", "sess-123", storage)).toBe("draft in session");
    expect(readComposerDraft("e:/Workspace/Repo", null, storage)).toBe("draft before session");

    writeComposerDraft("E:\\Workspace\\Repo", "sess-123", "", storage);
    expect(readComposerDraft("E:\\Workspace\\Repo", "sess-123", storage)).toBe("");
  });

  test("persists WorkspacePanel expanded directories, open tabs, active path, and clamped tree width", () => {
    const storage = createMemoryStorage();
    writeWorkspacePanelState("E:\\Workspace\\Repo", {
      expandedDirectories: ["src", "src/client", "src"],
      openTabs: ["README.md", "src/index.ts"],
      activePath: "src/index.ts",
      treeWidth: 500,
      treeFilter: "index",
    }, storage);

    expect(readWorkspacePanelState("e:\\workspace\\repo\\", storage)).toEqual({
      expandedDirectories: ["src", "src/client"],
      openTabs: ["README.md", "src/index.ts"],
      activePath: "src/index.ts",
      treeWidth: 360,
      treeFilter: "index",
    });

    writeWorkspaceFileViewPosition("E:\\Workspace\\Repo", "src/index.ts", {
      scrollTop: 428.4,
      lineNumber: 42,
      column: 7,
    }, storage);
    expect(readWorkspaceFileViewPosition("e:/Workspace/Repo/", "src/index.ts", storage)).toEqual({
      scrollTop: 428,
      lineNumber: 42,
      column: 7,
    });
  });

  test("resolveLoadedModelSelection never overwrites saved OAuth model during partial startup loads", () => {
    // Initial partial load before OpenAI OAuth finishes only contains DeepSeek
    const partialResult = resolveLoadedModelSelection({
      availableModels: [{ id: "deepseek-chat", displayName: "DeepSeek Chat" }],
      preferredSessionModel: null,
      currentModel: "openai/gpt-5.4",
      savedModel: "openai/gpt-5.4",
    });
    expect(partialResult).toEqual({
      modelId: "openai/gpt-5.4",
      shouldPersist: false,
    });

    // Subsequent load once OpenAI OAuth connects resolves exact saved model
    const fullResult = resolveLoadedModelSelection({
      availableModels: [
        { id: "deepseek-chat", displayName: "DeepSeek Chat" },
        { id: "openai/gpt-5.4", displayName: "GPT-5.4" },
      ],
      preferredSessionModel: null,
      currentModel: "openai/gpt-5.4",
      savedModel: "openai/gpt-5.4",
    });
    expect(fullResult).toEqual({
      modelId: "openai/gpt-5.4",
      shouldPersist: true,
    });

    // Fresh install with no saved model selects first available and persists it
    expect(resolveLoadedModelSelection({
      availableModels: [{ id: "deepseek-chat", displayName: "DeepSeek Chat" }],
      preferredSessionModel: null,
      currentModel: "",
      savedModel: "",
    })).toEqual({
      modelId: "deepseek-chat",
      shouldPersist: true,
    });
  });
});
