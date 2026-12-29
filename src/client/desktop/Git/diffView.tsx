import { useEffect, useMemo, useRef } from "react";
import { translate } from "../I18n/i18n.js";
import { isPatchNoiseRow, parsePatch } from "./patch.js";
import "./diffView.css";

export function GitDiffView({
  patch,
  scrollToFirstChange = false,
}: {
  readonly patch: string;
  readonly scrollToFirstChange?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const parsed = useMemo(() => parsePatch(patch), [patch]);
  const rows = useMemo(() => parsed.rows.filter((row) => !isPatchNoiseRow(row)), [parsed]);

  useEffect(() => {
    if (!scrollToFirstChange) return;
    const container = containerRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>('.vh-git-diff__row[data-kind="add"], .vh-git-diff__row[data-kind="del"]');
    target?.scrollIntoView?.({ block: "center" });
  }, [patch, scrollToFirstChange]);

  return <div className="vh-git-diff" ref={containerRef}>
    {rows.map((row, index) => <div className="vh-git-diff__row" data-kind={row.kind} key={index}>
      <span className="vh-git-diff__number">{row.oldNo ?? ""}</span>
      <span className="vh-git-diff__number">{row.newNo ?? ""}</span>
      <code>{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}{row.text || " "}</code>
    </div>)}
    {parsed.omitted > 0 && <p className="muted-note">{translate("git.omittedLines", { count: parsed.omitted })}</p>}
  </div>;
}
