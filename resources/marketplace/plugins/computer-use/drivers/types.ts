export interface WindowDescriptor {
  handle?: string;
  title: string;
  className?: string;
  zOrder?: number;
  isForeground?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface InputFeedback {
  foregroundWindow: WindowDescriptor | null;
  windowUnderCursor?: WindowDescriptor | null;
  cursorPos?: { x: number; y: number };
  expectedPos?: { x: number; y: number };
  doubleClickTimeMs?: number;
  sentEvents?: number;
  clickIntervalMs?: number;
  callerIntegrity?: string;
  uipiBlocked?: boolean;
}

export interface MouseOptions {
  action:
    | "move"
    | "left_click"
    | "right_click"
    | "double_click"
    | "triple_click"
    | "middle_click"
    | "mouse_down"
    | "mouse_up"
    | "drag"
    | "scroll";
  x: number;
  y: number;
  toX?: number;
  toY?: number;
  deltaX?: number;
  deltaY?: number;
  button?: "left" | "right" | "middle";
  modifiers?: string[];
}

export interface KeyboardOptions {
  action: "type" | "key" | "hotkey" | "key_down" | "key_up";
  text?: string;
  keys?: string[];
}

export interface DesktopDriver {
  readonly platform: NodeJS.Platform;
  readonly usesPhysicalCoords: boolean;
  mouse(options: MouseOptions): Promise<{ ok: boolean; error?: string; feedback?: InputFeedback }>;
  keyboard(options: KeyboardOptions): Promise<{ ok: boolean; error?: string; feedback?: InputFeedback }>;
  listWindows(): Promise<{ ok: true; foregroundWindow: WindowDescriptor | null; windows: WindowDescriptor[] }>;
  focusWindow(titleOrHandle: string): Promise<{ ok: true; focused: WindowDescriptor | null; feedback?: InputFeedback } | { ok: false; error: string }>;
  getFeedback(): Promise<InputFeedback>;
  enterTakeoverCursor?(): void;
  exitTakeoverCursor?(): void;
}
