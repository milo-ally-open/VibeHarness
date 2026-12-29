import { useState } from "react";
import { LuChevronDown, LuChevronRight, LuFileDiff, LuUndo2 } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import {
  changedCheckpointFiles,
  splitCheckpointPath,
  type CheckpointEntry,
  type CheckpointFileEntry,
} from "./checkpointDiff.js";
import "./turnCheckpointCard.css";

const DEFAULT_VISIBLE_FILES = 3;

export function TurnCheckpointCard({
  checkpoint,
  confirmingUndo = false,
  errorMessage,
  onUndo,
  onViewChanges,
  onSelectFile,
}: {
  readonly checkpoint: CheckpointEntry;
  readonly confirmingUndo?: boolean;
  readonly errorMessage?: string;
  readonly onUndo?: (checkpoint: CheckpointEntry) => void;
  readonly onViewChanges?: (checkpoint: CheckpointEntry) => void;
  readonly onSelectFile?: (checkpoint: CheckpointEntry, file: CheckpointFileEntry) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const files = changedCheckpointFiles(checkpoint);
  if (files.length === 0) return null;

  const totalAdded = files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const totalRemoved = files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  const hasCounts = files.some((file) => typeof file.added === "number" || typeof file.removed === "number");
  const canUndo = checkpoint.status !== "restored" && files.some((file) => file.restorable);
  const visibleFiles = expanded ? files : files.slice(0, DEFAULT_VISIBLE_FILES);
  const hiddenCount = Math.max(0, files.length - DEFAULT_VISIBLE_FILES);

  return <section className="mc-turncheckpoint" aria-label={
    files.length === 1
      ? translate("chat.editedFileSingle")
      : translate("chat.editedFilesCount", { count: files.length })
  }>
    <header className="mc-turncheckpoint__head">
      <div className="mc-turncheckpoint__title">
        <LuFileDiff className="mc-turncheckpoint__icon" size={15} aria-hidden="true" />
        <span className="mc-turncheckpoint__label">
          {files.length === 1
            ? translate("chat.editedFileSingle")
            : translate("chat.editedFilesCount", { count: files.length })}
        </span>
        {hasCounts && <span className="mc-turncheckpoint__totals">
          <span className="mc-turncheckpoint__add">+{totalAdded}</span>
          <span className="mc-turncheckpoint__del">-{totalRemoved}</span>
        </span>}
      </div>
      <div className="mc-turncheckpoint__actions">
        {checkpoint.status === "restored"
          ? <span className="mc-turncheckpoint__restored">{translate("chat.checkpointRestored")}</span>
          : canUndo && onUndo
            ? <button
              type="button"
              className="mc-turncheckpoint__btn"
              data-confirm={confirmingUndo || undefined}
              onClick={() => onUndo(checkpoint)}
            >
              <LuUndo2 size={13} aria-hidden="true" />
              <span>{translate(confirmingUndo ? "chat.checkpointConfirmUndo" : "chat.checkpointUndo")}</span>
            </button>
            : null}
        {onViewChanges && <button
          type="button"
          className="mc-turncheckpoint__btn mc-turncheckpoint__btn--primary"
          onClick={() => onViewChanges(checkpoint)}
        >
          {translate("chat.viewChanges")}
        </button>}
      </div>
    </header>
    <div className="mc-turncheckpoint__files">
      {visibleFiles.map((file) => {
        const { dir, name } = splitCheckpointPath(file.path);
        return <button
          type="button"
          className="mc-turncheckpoint__file"
          key={file.path}
          title={file.path}
          onClick={() => onSelectFile?.(checkpoint, file)}
        >
          <span className="mc-turncheckpoint__path">
            {dir && <span className="mc-turncheckpoint__dir">{dir}</span>}
            <span className="mc-turncheckpoint__name">{name}</span>
          </span>
          <span className="mc-turncheckpoint__stats">
            {typeof file.added === "number" && <span className="mc-turncheckpoint__add">+{file.added}</span>}
            {typeof file.removed === "number" && <span className="mc-turncheckpoint__del">-{file.removed}</span>}
          </span>
        </button>;
      })}
    </div>
    {errorMessage && <div className="mc-turncheckpoint__error" role="alert">{errorMessage}</div>}
    {hiddenCount > 0 && <button
      type="button"
      className="mc-turncheckpoint__more"
      aria-expanded={expanded}
      onClick={() => setExpanded((value) => !value)}
    >
      <span>{expanded
        ? translate("chat.showFewerFiles")
        : translate("chat.showMoreFiles", { count: hiddenCount })}</span>
      {expanded
        ? <LuChevronDown size={13} aria-hidden="true" />
        : <LuChevronRight size={13} aria-hidden="true" />}
    </button>}
  </section>;
}
