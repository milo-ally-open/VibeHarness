import { useEffect, useRef, useState } from "react";
import { LuCheck, LuCopy } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import { Markdown } from "./markdown.js";
import "./assistantMessage.css";

export function AssistantMessage({ content, streaming = false }: {
  readonly content: string;
  readonly streaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return <div className="mc-assistant-message">
    <article className="message message--assistant">
      <div className="message-content"><Markdown content={content} streaming={streaming} /></div>
    </article>
    {!streaming && content.trim() ? <div className="mc-assistant-message__actions">
      <button type="button" aria-label={translate(copied ? "chat.copiedMessage" : "chat.copyMessage")}
        title={translate(copied ? "chat.copied" : "chat.copyMessage")} onClick={() => void copy()}>
        {copied ? <LuCheck size={14} /> : <LuCopy size={14} />}
      </button>
    </div> : null}
  </div>;
}
