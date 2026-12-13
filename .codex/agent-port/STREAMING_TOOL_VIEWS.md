# Streamed assistant output and structured tool views

Updated: 2026-12-14

## Reference files reviewed

- `.references/MeowCode/desktop/src/components/ToolRow.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/registry.ts`
- `.references/MeowCode/desktop/src/components/toolviews/ToolBody.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/FileViews.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/TerminalViews.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/GenericView.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/WebViews.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/SearchViews.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/parse.ts`
- `.references/MeowCode/desktop/src/components/toolviews/TerminalViews.tsx`
- `.references/MeowCode/desktop/src/components/toolviews/ToolViews.css`
- `.references/MeowCode/desktop/src/components/toolviews/FileViews.tsx`
- `.references/MeowCode/desktop/src/components/MessageList.tsx`
- `.references/MeowCode/desktop/src/App.tsx`

## Findings and implementation

- A source review found that the desktop splits incoming SSE data on the blank-line frame delimiter, then `processFrame` incorrectly searched the already-split frame for that delimiter a second time. Standard `agent`, `approval`, and `server_error` frames were consequently discarded. `Chat/sseFrame.ts` now parses a frame after delimiter removal, including CRLF, comments, and multiple data fields; tests cover the frame shape emitted by the BFF.
- MeowCode merges streaming assistant deltas into one timeline message. VibeHarness had rendered every `text_delta` as a separate bubble. `Chat/toolEvents.ts` now coalesces adjacent text deltas while keeping intervening tool events in place.
- MeowCode renders each tool invocation as one lifecycle row with specialized input/output. VibeHarness's event contract had no tool input, so the UI could not reconstruct the requested action. Added optional `input` to `AgentEventPayload.tool_start` and `tool_result`; ReAct sends the parsed model arguments on both events.
- Tool start/result events now merge by `callId`. A parallel result updates its original start row, preserving model invocation order rather than completion order. An unmatched result remains visible.
- Added `Chat/toolEventCard.tsx` for read/write/edit/exec presentations, parameter/result fallback, errors, and image attachments.
- Added output adapters for VibeHarness's actual `list_dir`, `glob`, `grep`, `web_search`, and `web_fetch` text formats. The renderer presents directory/file entries, path results, highlighted grep lines, linked web result cards, and fetched Markdown while preserving notes and truncation state.
- Kept parser logic in `Chat/toolOutput.ts`, with format tests in `Chat/toolOutput.test.ts`; the tool event card delegates presentation to these adapters instead of embedding string parsing in JSX.
- Matched MeowCode's stream cadence in the desktop event consumer: the first text delta is rendered immediately, following deltas batch for 50 ms, and pending deltas flush before a non-text event or at run completion. Session/reset boundaries discard pending deltas to avoid carrying text into the next transcript.
- Isolated that timing behavior in `Chat/streamDeltaBatch.ts` and covered immediate first-token delivery, timed batching, boundary flush, and reset discard in `Chat/streamDeltaBatch.test.ts`.
- Added Git-specific status and diff views in the tool event card, following MeowCode's `GitView`: status changes are grouped as staged, unstaged, untracked, and conflicted; unified diffs show old/new line numbers, add/remove coloring, and change counts. Parsers consume the exact text format emitted by `kernel/tools/GitTool/gitTool.ts`.
- Added file previews for `multi_edit` and `patch`, following MeowCode's `MultiEditView` and `ApplyPatchView`: edits group by path and preserve order, while Codex patch operations distinguish add/update/delete and preview changed hunks. Parsing is read-only and only inspects the model-supplied tool input; failures now retain the diff preview alongside the error.
- Added dedicated `task` and memory views following MeowCode's `TaskView` and `MemoryView`: task cards expose mode/role/lane/child id, assignment and report; memory cards show scope/name and render read content as Markdown after removing stored frontmatter.
- Added an `ask_user` view following MeowCode's `AskUserView`, including structured options/descriptions, pending-answer state, and ordered answers from the tool output. Added numbered-code rows for `read` and sectioned `read_many` previews; `move_file` and `delete_file` now show their path operations explicitly.
- Added a workflow admission view based on MeowCode's `AdmitView`, adapted to VibeHarness's camel-cased `taskShape` and lane evidence fields. Browser tool calls now receive action-specific labels rather than falling through to an opaque raw name.
- Added VibeHarness-specific `spec` and `enhance` views from their actual runtime contracts: Spec renders tool capabilities, constraints, state, and recent observations; Enhance distinguishes a validated active version from an unstructured/rejected result. These meta tools remain outside the task surface and their UI does not suggest they can evolve themselves.
- Added a `read_video` view and image gallery modeled on MeowCode `ReadVideoView` + `ShotGallery`. Storyboard mode shows its single 3×3 contact sheet; timestamp mode captions successful images using returned frame labels and skips failed frames before pairing. All tool images open in a click-to-zoom overlay and close on Escape.

## Verification

- Added a write/edit placeholder row while tool arguments are still streaming. It only appears when the partial batch is consistently write-only or edit-only; its path is shown only after the path string has closed, following the reference sampler's boundary.
- Focused coverage includes transcript grouping, parallel tool-result ordering, ReAct argument propagation, and write/edit placeholder classification.
- Final verification for the initial slice: `bun run test` — 725 passed, 0 failed, 2,932 expectations across 138 files.
- Final verification for the search/web output slice: `bun run build` passed, including GUI build and the `src` compiled-output guard; `bun run test` — 730 passed, 0 failed, 2,938 expectations across 139 files. `git diff --check` passed. Vite still reports a JavaScript chunk above 500 kB.
- Final verification after stream-delta batching: `bun run build` and test TypeScript checks passed; `bun run test` — 732 passed, 0 failed, 2,942 expectations across 140 files. The `src` compiled-output guard passed. Vite still reports a JavaScript chunk above 500 kB.
- Final verification after Git tool views: `bun run build` passed, including the `src` compiled-output guard; `bun run test` — 734 passed, 0 failed, 2,944 expectations across 140 files. Vite still reports a JavaScript chunk above 500 kB.
- Final verification after file mutation previews: `bun run build` passed, including GUI checks and the `src` compiled-output guard; `bun run test` — 736 passed, 0 failed, 2,946 expectations across 140 files. Vite still reports a JavaScript chunk above 500 kB.
- Final verification after task/memory views: `bun run build` and `bun run test` passed — 736 tests, 0 failures, 2,946 expectations across 140 files. The `src` compiled-output guard passed. Vite still reports a JavaScript chunk above 500 kB.
- Final verification after ask-user and file-operation views: `bun run build` passed, including GUI checks and the `src` compiled-output guard; `bun run test` — 738 passed, 0 failed, 2,950 expectations across 140 files. Vite reports the JavaScript chunk above 500 kB.
- Final verification after fixing SSE frame parsing: `bun run test` passed — 741 tests, 0 failures, 2,953 expectations across 141 files. Build/type checks and the `src` compiled-output guard passed. Vite still reports the JavaScript chunk above 500 kB.
- Final verification after admission and browser tool presentations: `bun run gui:check` passed; `bun run test` passed — 742 tests, 0 failures, 2,954 expectations across 141 files. Build/type checks and the `src` compiled-output guard passed. Vite still reports the JavaScript chunk above 500 kB.
- Final verification after Spec/Enhance tool presentations: `bun run gui:check` passed; `bun run test` passed — 744 tests, 0 failures, 2,958 expectations across 141 files. Build/type checks and the `src` compiled-output guard passed. Vite still reports the JavaScript chunk above 500 kB.
- Final verification after video tool/gallery presentation: focused parser tests passed 15 / 0 / 20; `bun run gui:check` passed; `bun run test` passed — 745 tests, 0 failures, 2,959 expectations across 141 files. Build/type checks and the `src` compiled-output guard passed. Vite still reports the JavaScript chunk above 500 kB.

## Remaining parity

This is a partial port. MeowCode has dedicated views for its full tool registry, tool summaries and previews, read-file panel actions, and plan-mode fallback paths for the temporary write/edit row. Specialized VibeHarness presentations for remaining tools (including job, plan, session/tool search, diagnostics, and MCP-related outputs) remain. Search/web and Git views parse this repository's plain-text outputs, so a future structured output contract should retain a plain-text fallback for compatibility. Preserve the requirement that model text streams into a single growing assistant bubble, and that tool arguments stay ephemeral until the call is complete and executed.

Registry comparison note: MeowCode's names are not a direct VibeHarness contract. For example, MeowCode `read_file` maps to VibeHarness `read`, and `run_command` maps to `exec`; MeowCode's `update_plan`, `session_search`, `tool_search`, `context_status`, and `diagnostics` are not currently VibeHarness tools, so their views must wait for the corresponding real capability port. VibeHarness does have `read_video`, `browser_*`, and `admit`; these need their own source-informed views rather than being mislabeled as MeowCode tools.

## Iteration — browser tool result cards (2026-12-14)

- Re-read MeowCode `GenericView.tsx` and `summary.ts`; browser calls use the generic readable parameter/result view, with concise summaries for navigate/click/type rather than dumping an opaque JSON object.
- Followed VibeHarness `BrowserTool/browserTool.ts` and `Browser/browserHost.cjs` contracts. Browser actions return a first-line message plus optional `url:`/`title:` fields; snapshots return text containing page metadata and `[eN]` interactive-element rows. The desktop now parses those exact formats into page summaries and ref-addressable snapshot rows.
- Preserved full browser preview HTML: the card shows a bounded preview and an expandable complete input, so a readable view does not discard the source payload.
- Verification: `bun run test` passed 747 tests / 0 failures / 2,962 expectations across 141 files. This includes GUI type checking/build and the guard that rejects compiled artifacts under `src`. Vite still reports the existing JavaScript chunk over 500 kB.
- Remaining port is broad: continue reading the reference registry and each tool view against VibeHarness's actual runtime contracts; this iteration does not claim full parity.

## Iteration — provider reasoning deltas now reach the stream UI

- Cross-checked MeowCode `provider.ts`, `responses.ts`, `runtime.ts`, `types.ts`, and `desktop/src/timeline-events.ts`. OpenAI Responses publishes reasoning summaries as `thinking_delta`; raw `response.reasoning_text.delta` is progress only. DeepSeek's Messages reasoning block produces `thinking_delta` directly.
- VibeHarness had already modeled `reasoning_delta` but stopped consuming it in ReAct. The event now travels through the loop contract and the existing generic SSE writer. Desktop frames it with text deltas, batches it without losing order, and folds contiguous deltas into one collapsible row with a moving preview.
- Persisted assistant messages keep `reasoning` separate from `content`; model adapters serialize answer content and provider-owned metadata, not the display field. Partial checkpoints carry bounded reasoning so interrupted streams recover it too.
- Coverage verifies DeepSeek and both OpenAI Responses paths, summary-only OpenAI display, ReAct forwarding/session persistence/recovery, SSE payload preservation, and desktop grouping. Full suite: 749 pass, 0 fail, 2,971 expectations across 141 files.
- Continue the source-by-source port. The overall MeowCode desktop/server/agent target remains incomplete.
