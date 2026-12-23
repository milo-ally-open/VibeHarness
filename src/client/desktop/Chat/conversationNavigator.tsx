import { useEffect, useMemo, useState, type RefObject } from "react";
import type { TrajectoryMessage } from "./trajectoryRows.js";
import { userMessagePlainText } from "./userReferences.js";
import { translate } from "../I18n/i18n.js";
import "./conversationNavigator.css";

export function ConversationNavigator({
  messages,
  scrollRef,
}: {
  readonly messages: readonly TrajectoryMessage[];
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const userMessages = useMemo(() => messages.flatMap((message, index) => {
    if (message.role !== "user"
      || message.metadata?.["vibeharness.context-note"] === "session-mode"
      || message.content.trimStart().startsWith("[memory] Background extraction changed memory:")) return [];
    const nextUserIndex = messages.findIndex((candidate, candidateIndex) =>
      candidateIndex > index && candidate.role === "user");
    const endIndex = nextUserIndex < 0 ? messages.length : nextUserIndex;
    const agentText = [...messages.slice(index + 1, endIndex)].reverse()
      .find((candidate) => candidate.role === "assistant" && candidate.content.trim())?.content ?? "";
    return [{ message, index, agentText }];
  }), [messages]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const updateActive = () => {
      const threshold = scroll.getBoundingClientRect().top + Math.min(180, scroll.clientHeight * 0.28);
      let nextActive = 0;
      userMessages.forEach(({ index }, markerIndex) => {
        const target = scroll.querySelector<HTMLElement>(`[data-message-index="${index}"]`);
        if (target && target.getBoundingClientRect().top <= threshold) nextActive = markerIndex;
      });
      setActiveIndex((current) => current === nextActive ? current : nextActive);
    };
    scroll.addEventListener("scroll", updateActive, { passive: true });
    updateActive();
    return () => scroll.removeEventListener("scroll", updateActive);
  }, [scrollRef, userMessages]);

  if (userMessages.length < 2) return null;

  return <nav className="mc-conversation-nav" aria-label={translate("chat.navigator")}>
    {userMessages.map(({ message, index, agentText }, markerIndex) => {
      const plainText = userMessagePlainText(message.content).replace(/\s+/g, " ").trim();
      const userExcerpt = plainText || (message.images?.length ? translate("chat.imageMessage") : translate("chat.emptyMessage"));
      const agentExcerpt = agentText.replace(/\s+/g, " ").trim();
      const shortUserExcerpt = shorten(userExcerpt, 230);
      const shortAgentExcerpt = shorten(agentExcerpt, 230);
      const ariaSummary = `${translate("chat.userLabel")}：${shortUserExcerpt}${shortAgentExcerpt ? `；${translate("chat.agentLabel")}：${shortAgentExcerpt}` : ""}`;
      return <div className="mc-conversation-nav__item" key={`message-${index}`}>
        <button
          className="mc-conversation-nav__marker"
          type="button"
          data-active={markerIndex === activeIndex}
            aria-label={`${translate("chat.navigator")}：${ariaSummary.slice(0, 120)}`}
          aria-current={markerIndex === activeIndex ? "location" : undefined}
          onClick={() => {
            const scroll = scrollRef.current;
            const target = scroll?.querySelector<HTMLElement>(`[data-message-index="${index}"]`);
            if (!scroll || !target) return;
            const top = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 28;
            scroll.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
            setActiveIndex(markerIndex);
          }}
        />
        <span className="mc-conversation-nav__preview" role="tooltip">
          <span className="mc-conversation-nav__preview-row">
            <strong>{translate("chat.userLabel")}</strong><span>{shortUserExcerpt}</span>
          </span>
          {shortAgentExcerpt && <span className="mc-conversation-nav__preview-row">
            <strong>{translate("chat.agentLabel")}</strong><span>{shortAgentExcerpt}</span>
          </span>}
          <small>{translate("chat.turnLabel", { count: markerIndex + 1 })}</small>
        </span>
      </div>;
    })}
  </nav>;
}

function shorten(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
}
