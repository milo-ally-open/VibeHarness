import { useMemo } from "react";
import { isPatchNoiseRow, parsePatch } from "./patch.js";
import "./diffView.css";

export function GitDiffView({ patch }: { readonly patch: string }) {
  const parsed = useMemo(() => parsePatch(patch), [patch]);
  const rows = useMemo(() => parsed.rows.filter((row) => !isPatchNoiseRow(row)), [parsed]);
  return <div className="vh-git-diff">
    {rows.map((row, index) => <div className="vh-git-diff__row" data-kind={row.kind} key={index}>
      <span className="vh-git-diff__number">{row.oldNo ?? ""}</span>
      <span className="vh-git-diff__number">{row.newNo ?? ""}</span>
      <code>{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}{row.text || " "}</code>
    </div>)}
    {parsed.omitted > 0 && <p className="muted-note">还有 {parsed.omitted} 行未显示。</p>}
  </div>;
}
