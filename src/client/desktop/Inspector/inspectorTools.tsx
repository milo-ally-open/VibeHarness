import { useEffect, useRef, useState } from "react";
import {
  LuFile,
  LuEllipsis,
  LuFolderOpen,
  LuListChecks,
  LuMessageSquare,
  LuSearch,
  LuTerminal,
  LuUsers,
} from "react-icons/lu";
import "./inspectorTools.css";

type InspectorToolsProps = {
  onOpenWorkspace: () => void;
  onOpenQuickOpen: () => void;
  onRevealWorkspace: () => void;
  onOpenSearch: () => void;
  onOpenReview: () => void;
  onOpenSubagents: () => void;
};

const tools = [
  { id: "workspace", label: "文件", shortcut: "Ctrl+P", icon: LuFile },
  { id: "search", label: "对话检索", shortcut: "Ctrl+K", icon: LuSearch },
  { id: "sidechat", label: "侧边聊天", shortcut: "Ctrl+Alt+S", icon: LuMessageSquare, unavailable: true },
  { id: "terminal", label: "终端", shortcut: "Ctrl+`", icon: LuTerminal, unavailable: true },
  { id: "review", label: "审阅", icon: LuListChecks },
  { id: "subagents", label: "子 Agent", icon: LuUsers },
] as const;

export function InspectorTools(props: InspectorToolsProps) {
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const actions = {
    workspace: props.onOpenWorkspace,
    search: props.onOpenSearch,
    review: props.onOpenReview,
    subagents: props.onOpenSubagents,
  };

  useEffect(() => {
    if (!fileMenuOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setFileMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFileMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [fileMenuOpen]);

  return (
    <section className="inspector-tools" aria-labelledby="inspector-tools-title">
      <h3 id="inspector-tools-title">工具</h3>
      <div className="inspector-tools__grid">
        {tools.map((tool) => (
          <div
            className="inspector-tools__item"
            key={tool.id}
          >
            <button
              className="inspector-tools__card"
              type="button"
              disabled={"unavailable" in tool && tool.unavailable}
              onClick={() => {
                if (tool.id in actions) {
                  actions[tool.id as keyof typeof actions]();
                }
              }}
              title={"unavailable" in tool && tool.unavailable
                ? "该入口尚未移植到 VibeHarness"
                : undefined}
            >
              <tool.icon size={14} aria-hidden="true" />
              <span>{tool.label}</span>
              {"shortcut" in tool && <kbd>{tool.shortcut}</kbd>}
            </button>
            {tool.id === "workspace" && (
              <div className="inspector-tools__file-menu" ref={menuRef}>
                <button
                  type="button"
                  className="inspector-tools__more"
                  aria-label="文件卡片菜单"
                  aria-expanded={fileMenuOpen}
                  onClick={() => setFileMenuOpen((open) => !open)}
                >
                  <LuEllipsis size={14} />
                </button>
                {fileMenuOpen && (
                  <div className="inspector-tools__menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setFileMenuOpen(false);
                        props.onOpenQuickOpen();
                      }}
                    >
                      <LuSearch size={14} />
                      快速打开
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setFileMenuOpen(false);
                        props.onRevealWorkspace();
                      }}
                    >
                      <LuFolderOpen size={14} />
                      在文件管理器中显示
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
