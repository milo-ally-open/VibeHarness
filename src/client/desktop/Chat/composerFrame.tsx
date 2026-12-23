import type { DragEventHandler, ReactNode } from "react";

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
