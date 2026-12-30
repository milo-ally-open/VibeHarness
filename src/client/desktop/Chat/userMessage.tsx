import { useState } from "react";
import {
  LuBlocks,
  LuCheck,
  LuCopy,
  LuFolder,
  LuPuzzle,
  LuSparkles,
  LuPencil,
  LuX,
} from "react-icons/lu";
import { parseUserMessage, replaceUserMessageBody, userMessagePlainText } from "./userReferences.js";
import { formatMessageTimestamp } from "./messageTimestamp.js";
import { WorkspaceFileIcon } from "../Workspace/workspaceFileIcon.js";
import { translate, useLocale } from "../I18n/i18n.js";
import "./userMessage.css";

type UserImage = {
  readonly mimeType: string;
  readonly data: string;
};

export function UserMessage({
  content,
  images = [],
  createdAt,
  messageIndex,
  onEdit,
}: {
  readonly content: string;
  readonly images?: readonly UserImage[];
  readonly createdAt?: string | number;
  readonly messageIndex: number;
  readonly onEdit?: (messageIndex: number, content: string, images: readonly UserImage[]) => void | Promise<void>;
}) {
  const locale = useLocale();
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const parsed = parseUserMessage(content);
  const hasReferences = Boolean(parsed.command || parsed.attachments.length || parsed.chips.length);
  const timestamp = formatMessageTimestamp(createdAt, locale);

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(userMessagePlainText(content));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      // Clipboard access is optional; a copy failure must not interrupt the conversation.
    }
  }

  return <div
    className="message-turn-item mc-userrow"
    data-message-index={messageIndex}
  >
    <article className="mc-userbubble" aria-label={translate("chat.userMessage")}>
      {images.length > 0 ? <div className="mc-userbubble__images">
        {images.map((image, index) => <img
          className="mc-userbubble__image"
          key={`${image.mimeType}:${index}`}
          src={`data:${image.mimeType};base64,${image.data}`}
          alt={translate("chat.userImage")}
        />)}
      </div> : null}
      {hasReferences ? <div className="mc-userbubble__references">
        {parsed.command ? <span className="mc-userbubble__chip">
          <LuBlocks size={13} />
          <strong>{parsed.command.name}</strong>
          <code>/{parsed.command.command}</code>
        </span> : null}
        {parsed.attachments.map((attachment) => <span
          className="mc-userbubble__chip"
          key={`attachment:${attachment.path}`}
          title={attachment.path}
        >
          {attachment.isDirectory ? <LuFolder size={13} /> : <WorkspaceFileIcon path={attachment.path} />}
          <span>{attachment.name}</span>
        </span>)}
        {parsed.chips.map((chip) => <span
          className="mc-userbubble__chip"
          key={`${chip.kind}:${chip.id}`}
        >
          {chip.kind === "skill" ? <LuSparkles size={13} /> : <LuPuzzle size={13} />}
          <span>{chip.name}</span>
        </span>)}
      </div> : null}
      {editing ? <div className="mc-userbubble__edit">
        <textarea
          aria-label={translate("chat.editMessage")}
          value={draft}
          rows={Math.max(2, Math.min(10, draft.split("\n").length))}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); setEditing(false); }
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              const next = draft.trim();
              if (!next) return;
              setEditing(false);
              void onEdit?.(messageIndex, replaceUserMessageBody(content, next), images);
            }
          }}
          autoFocus
        />
        <div className="mc-userbubble__edit-actions">
          <button type="button" onClick={() => setEditing(false)}><LuX size={13} />{translate("chat.cancel")}</button>
          <button type="button" disabled={!draft.trim()} onClick={() => {
            const next = draft.trim();
            if (!next) return;
            setEditing(false);
            void onEdit?.(messageIndex, replaceUserMessageBody(content, next), images);
          }}>{translate("chat.editRerun")}</button>
        </div>
      </div> : parsed.body ? <div className="mc-userbubble__text">{parsed.body}</div> : null}
    </article>
    <div className="mc-userbubble__actions">
      {timestamp && <time className="mc-message-time">{timestamp}</time>}
      <button
        type="button"
        aria-label={translate(copied ? "chat.copiedMessage" : "chat.copyMessage")}
        title={translate(copied ? "chat.copied" : "chat.copyMessage")}
        onClick={() => void copyMessage()}
      >
        {copied ? <LuCheck size={14} /> : <LuCopy size={14} />}
      </button>
      {onEdit && messageIndex >= 0 ? <button
        type="button"
        aria-label={translate("chat.editRerun")}
        title={translate("chat.editRerun")}
        onClick={() => { setDraft(parsed.body); setEditing(true); }}
      ><LuPencil size={14} /></button> : null}
    </div>
  </div>;
}
