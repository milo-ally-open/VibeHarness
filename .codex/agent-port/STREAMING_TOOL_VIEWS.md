# Streamed assistant output and structured tool views

Updated: 2026-12-14

## Reference files reviewed

- `.references/MeowCode/desktop/src/components/ToolRow.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/registry.ts`
- `.references/MeowCode/desktop/src/components/toolviews/ToolBody.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/FileViews.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/TerminalViews.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/GenericView.tsx`
- `.references/MeowCode/desktop/src/components/MessageList.tsx`
- `.references/MeowCode/desktop/src/App.tsx`

## Findings and implementation

- MeowCode merges streaming assistant deltas into one timeline message. VibeHarness had rendered every `text_delta` as a separate bubble. `Chat/toolEvents.ts` now coalesces adjacent text deltas while keeping intervening tool events in place.
- MeowCode renders each tool invocation as one lifecycle row with specialized input/output. VibeHarness's event contract had no tool input, so the UI could not reconstruct the requested action. Added optional `input` to `AgentEventPayload.tool_start` and `tool_result`; ReAct sends the parsed model arguments on both events.
- Tool start/result events now merge by `callId`. A parallel result updates its original start row, preserving model invocation order rather than completion order. An unmatched result remains visible.
- Added `Chat/toolEventCard.tsx` for read/write/edit/exec presentations, parameter/result fallback, errors, and image attachments.

## Verification

- Added a write/edit placeholder row while tool arguments are still streaming. It only appears when the partial batch is consistently write-only or edit-only; its path is shown only after the path string has closed, following the reference sampler's boundary.
- Focused coverage includes transcript grouping, parallel tool-result ordering, ReAct argument propagation, and write/edit placeholder classification.
- Final verification: `bun run test` — 725 passed, 0 failed, 2,932 expectations across 138 files. Includes build, GUI checks/build, test-project type checking, and the `src` compiled-output guard. Vite reports the existing JS chunk over 500 kB.

## Remaining parity

This is a partial port. MeowCode has dedicated views for its full tool registry, tool summaries and previews, read-file panel actions, and plan-mode fallback paths for the temporary write/edit row. Those remain next. Preserve the requirement that model text streams into a single growing assistant bubble, and that tool arguments stay ephemeral until the call is complete and executed.
