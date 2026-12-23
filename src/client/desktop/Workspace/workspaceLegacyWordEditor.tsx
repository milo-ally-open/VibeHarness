import { lazy, Suspense, useEffect, useState } from "react";
import { translate } from "../I18n/i18n.js";

const WordEditor = lazy(async () => {
  const module = await import("./workspaceWordEditor.js");
  return { default: module.WorkspaceWordEditor };
});

type ConversionState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly bytes: Uint8Array; readonly losses: readonly { readonly severity: string; readonly feature: string; readonly detail: string; readonly where?: string }[] }
  | { readonly status: "error"; readonly message: string };

export function WorkspaceLegacyWordEditor({ bytes, path, onSave, onPendingChange }: {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly onSave: (bytes: Uint8Array) => void | Promise<void>;
  readonly onPendingChange: (pending: boolean) => void;
}) {
  const [conversion, setConversion] = useState<ConversionState>({ status: "loading" });

  useEffect(() => {
    let disposed = false;
    setConversion({ status: "loading" });
    void import("reamkit").then(async ({ Ream }) => {
      const result = await Ream.parse(bytes).convertWithReport("docx");
      if (!disposed) setConversion({ status: "ready", bytes: result.bytes, losses: result.losses });
    }).catch((cause: unknown) => {
      if (!disposed) setConversion({ status: "error", message: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { disposed = true; };
  }, [bytes]);

  if (conversion.status === "loading") return <div className="workspace-editor__loading">{translate("office.docConverting")}</div>;
  if (conversion.status === "error") return <div className="workspace-editor__format-notice" role="alert">
    <strong>{translate("office.docFailed")}</strong>
    <p>{conversion.message}</p>
  </div>;

  return <div className="workspace-legacy-word-editor">
    <div className="workspace-editor__conversion-note">
      {translate("office.legacyNote", { path: path.replace(/\.doc$/i, ".docx") })}
      {conversion.losses.length > 0 && <details>
        <summary>{translate("office.report", { count: conversion.losses.length })}</summary>
        <ul>{conversion.losses.slice(0, 20).map((loss, index) => <li key={`${loss.feature}:${index}`}>{loss.severity} · {loss.feature}{loss.where ? ` · ${loss.where}` : ""}：{loss.detail}</li>)}</ul>
        {conversion.losses.length > 20 && <span>{translate("office.remaining", { count: conversion.losses.length - 20 })}</span>}
      </details>}
    </div>
    <Suspense fallback={<div className="workspace-editor__loading">{translate("office.loadingWord")}</div>}>
      <WordEditor bytes={conversion.bytes} onSave={onSave} onPendingChange={onPendingChange} />
    </Suspense>
  </div>;
}
