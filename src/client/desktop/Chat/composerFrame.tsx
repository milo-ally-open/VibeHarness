import type { DragEventHandler, ReactNode } from "react";

const MIN_COMPOSER_TEXTAREA_HEIGHT = 54;
const MAX_COMPOSER_TEXTAREA_HEIGHT = 220;

/** Grow the composer with its content and scroll only after reaching its cap. */
export function resizeComposerTextarea(textarea: HTMLTextAreaElement | null): void {
  if (!textarea) return;
  textarea.style.height = "auto";
  const desired = Math.max(
    MIN_COMPOSER_TEXTAREA_HEIGHT,
    Math.min(textarea.scrollHeight, MAX_COMPOSER_TEXTAREA_HEIGHT),
  );
  textarea.style.height = `${desired}px`;
  textarea.style.overflowY = textarea.scrollHeight > MAX_COMPOSER_TEXTAREA_HEIGHT ? "auto" : "hidden";
}

export type ComposerFrameProps = {
  readonly children: ReactNode;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly ask?: boolean;
  readonly onDragOver?: DragEventHandler<HTMLDivElement>;
  readonly onDrop?: DragEventHandler<HTMLDivElement>;
};

export function ComposerFrame({
  children,
  className,
  disabled,
  ask,
  onDragOver,
  onDrop,
}: ComposerFrameProps) {
  return <div className="mc-composer-host">
    <div
      className={className ? `mc-composer ${className}` : "mc-composer"}
      data-disabled={disabled ? "true" : undefined}
      data-ask={ask ? "true" : undefined}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >{children}</div>
  </div>;
}
