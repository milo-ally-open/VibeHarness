import type { RefObject } from "react";
import { WorkspaceFileIcon } from "../Workspace/workspaceFileIcon.js";
import type { ComposerTextPart } from "./workspaceMention.js";

/** Visual layer for selected references. The textarea retains native selection and IME support. */
export function ComposerMentionMirror({ parts, mirrorRef }: {
  readonly parts: readonly ComposerTextPart[];
  readonly mirrorRef: RefObject<HTMLDivElement | null>;
}) {
  return <div className="mc-composer__mention-mirror" ref={mirrorRef} aria-hidden="true">
    {parts.map((part, index) => part.reference
      ? <span className="mc-composer__inline-mention" key={index}>
          <span className="mc-composer__mention-prefix">
            {part.text.startsWith('@"') ? '@"' : "@"}
            <span className="mc-composer__mention-icon"><WorkspaceFileIcon
              path={part.text.slice(part.text.startsWith('@"') ? 2 : 1).replace(/"$/, "")} /></span>
          </span>
          {part.text.startsWith('@"')
            ? <>{part.text.slice(2, -1)}<span className="mc-composer__mention-quote">"</span></>
            : part.text.slice(1)}
        </span>
      : <span key={index}>{part.text}</span>)}
    {"\u200b"}
  </div>;
}
