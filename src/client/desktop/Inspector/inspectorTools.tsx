import { useEffect, useRef, useState } from "react";
import {
  LuFile,
  LuEllipsis,
  LuFolderOpen,
  LuGlobe,
  LuListChecks,
  LuMessageSquare,
  LuSearch,
  LuTerminal,
  LuTarget,
  LuUsers,
} from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import "./inspectorTools.css";

type InspectorToolsProps = {
  onOpenWorkspace: () => void;
  onOpenQuickOpen: () => void;
  onRevealWorkspace: () => void;
  onOpenSearch: () => void;
  onOpenReview: () => void;
  onOpenSubagents: () => void;
  onOpenGoal: () => void;
  onOpenPlan: () => void;
  onOpenSideChat: () => void;
  onOpenTerminal: () => void;
  onOpenBrowser: (url?: string) => void;
};

const tools = [
  { id: "workspace", label: "tool.files", shortcut: "Ctrl+P", icon: LuFile },
  { id: "search", label: "tool.search", shortcut: "Ctrl+K", icon: LuSearch },
  { id: "sidechat", label: "tool.sideChat", shortcut: "Ctrl+Alt+S", icon: LuMessageSquare },
  { id: "terminal", label: "tool.terminal", shortcut: "Ctrl+`", icon: LuTerminal },
  { id: "browser", label: "tool.browser", icon: LuGlobe },
  { id: "review", label: "tool.review", icon: LuListChecks },
  { id: "subagents", label: "tool.subagents", icon: LuUsers },
  { id: "goal", label: "main.goal", icon: LuTarget },
  { id: "plan", label: "main.plan", icon: LuListChecks },
] as const;

export function InspectorTools(props: InspectorToolsProps) {
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [addressDraft, setAddressDraft] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const actions = {
    workspace: props.onOpenWorkspace,
    search: props.onOpenSearch,
    review: props.onOpenReview,
    subagents: props.onOpenSubagents,
    goal: props.onOpenGoal,
    plan: props.onOpenPlan,
    sidechat: props.onOpenSideChat,
    terminal: props.onOpenTerminal,
    browser: () => props.onOpenBrowser(),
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
      <form
        className="inspector-tools__search"
        onSubmit={(event) => {
          event.preventDefault();
          const query = addressDraft.trim();
          if (!query) return;
          props.onOpenBrowser(query);
          setAddressDraft("");
        }}
      >
        <LuSearch size={14} aria-hidden="true" />
        <input
          type="text"
          value={addressDraft}
          placeholder={translate("inspector.addressPlaceholder")}
          aria-label={translate("inspector.addressPlaceholder")}
          onChange={(event) => setAddressDraft(event.target.value)}
        />
      </form>
      <h3 id="inspector-tools-title">{translate("tool.title")}</h3>
      <div className="inspector-tools__grid">
        {tools.map((tool) => (
          <div
            className="inspector-tools__item"
            key={tool.id}
          >
            <button
              className="inspector-tools__card"
              type="button"
              onClick={() => {
                if (tool.id in actions) {
                  actions[tool.id as keyof typeof actions]();
                }
              }}
            >
              <tool.icon size={14} aria-hidden="true" />
              <span>{translate(tool.label)}</span>
              {"shortcut" in tool && <kbd>{tool.shortcut}</kbd>}
            </button>
            {tool.id === "workspace" && (
              <div className="inspector-tools__file-menu" ref={menuRef}>
                <button
                  type="button"
                  className="inspector-tools__more"
                  aria-label={translate("tool.fileMenu")}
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
                      {translate("tool.quickOpen")}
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
                      {translate("tool.reveal")}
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
