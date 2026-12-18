import { useState } from "react";
import {
  LuBlocks,
  LuCheck,
  LuCopy,
  LuFile,
  LuFolder,
  LuPuzzle,
  LuSparkles,
} from "react-icons/lu";
import { parseUserMessage, userMessagePlainText } from "./userReferences.js";
import "./userMessage.css";

type UserImage = {
  readonly mimeType: string;
  readonly data: string;
};

export function UserMessage({
  content,
  images = [],
  messageIndex,
}: {
  readonly content: string;
  readonly images?: readonly UserImage[];
  readonly messageIndex: number;
}) {
  const [copied, setCopied] = useState(false);
  const parsed = parseUserMessage(content);
  const hasReferences = Boolean(parsed.command || parsed.attachments.length || parsed.chips.length);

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
    <article className="mc-userbubble" aria-label="用户消息">
      {images.length > 0 ? <div className="mc-userbubble__images">
        {images.map((image, index) => <img
          className="mc-userbubble__image"
          key={`${image.mimeType}:${index}`}
          src={`data:${image.mimeType};base64,${image.data}`}
          alt="用户附图"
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
          {attachment.isDirectory ? <LuFolder size={13} /> : <LuFile size={13} />}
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
      {parsed.body ? <div className="mc-userbubble__text">{parsed.body}</div> : null}
    </article>
    <div className="mc-userbubble__actions">
      <button
        type="button"
        aria-label={copied ? "已复制消息" : "复制消息"}
        title={copied ? "已复制" : "复制消息"}
        onClick={() => void copyMessage()}
      >
        {copied ? <LuCheck size={14} /> : <LuCopy size={14} />}
      </button>
    </div>
  </div>;
}
