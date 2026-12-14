# Agent port learning notes

This note records source behavior and implementation lessons that should survive context changes. The source-by-source checklist and completion states are in `PORTING.md`.

## Working method

1. Read the corresponding MeowCode implementation and tests before editing.
2. Trace behavior into VibeHarness Agent, BFF, and GUI boundaries; do not copy the source file tree blindly.
3. Keep Agent policy under `src/kernel`. Touch kernel contracts only when a demonstrated requirement cannot be expressed through them.
4. Preserve repository naming: PascalCase domain folders, lowerCamel implementation files, sibling `.test.ts`, and `module.ts` at integration boundaries.
5. Record safety boundaries, failure behavior, event ordering, persistence, limits, and user-visible behavior before implementation.
6. Add tests for observable behavior and edge cases; run focused tests, then full build/test; update `PORTING.md` and this note with evidence.
7. Overall port and visual parity remain active until every required source behavior has evidence. A similarly named module is not proof of parity.

## Learned constraints

- Current source layout (2026-12-13): reusable contracts and SDK packages live in `src/packages/`; the concrete Agent package lives directly in `src/kernel/`; its BFF lives directly in `src/server/`; the Electron application lives in `src/client/desktop/`. Do not reintroduce an `agents/`, `gui/`, or `vibe-coder-agent/` wrapper directory.
- `src/kernel/` root contains lowercase responsibility domains (`architecture`, `context`, `git`, `loop`, `permissions`, `platform`, `providers`, `sessions`, `subagents`, `tools`, `workspace`) plus lowerCamel integration files. PascalCase subdomains belong inside those responsibility folders; never place PascalCase folders directly under `src/kernel/`.
- The Agent workspace package is named `@vibeharness/agent`; the BFF package is `@vibeharness/server`. Desktop code imports Agent contracts through the package name instead of relative paths into Agent internals, except focused tests that deliberately exercise a source-level integration.
- The Electron entry is `src/client/desktop/main.cjs`; it starts `src/server/server.ts` as a child process with the selected workspace as its working directory. The Agent kernel and runtime are initialized inside that backend; they are not a separate daemon. The Vite config and GUI TypeScript project must point directly at `src/client/desktop/`.
- `bun run dev` is the unified development entry: the Electron host starts the backend first, then Vite with a proxy to that backend, and opens the renderer dev URL. Keep Electron root resolution anchored three levels above `src/client/desktop/launch.ts`; resolving four levels up points outside the repository. The renderer dev server chooses a free port and uses Vite's bypass-lock option so another project-local Vite process does not block startup.
- For ChatGPT plan usage, current OpenAI documentation specifies `GET /v1/models` with the OAuth bearer token and filtering `visibility === "list"`; send the selected `slug` to `POST /v1/responses`. Keep account model discovery distinct from the Codex app-server's potentially bundled catalog. OpenAI errors can use `detail` as well as `error`, so preserve HTTP status, useful body fields, and `x-request-id` in diagnostics. In Bun's loopback OAuth callback, use graceful `server.stop(false)` after callback delivery; force-closing active connections can race the browser's callback response.
- Desktop credential encryption must not depend on a user manually exporting `VIBEHARNESS_CREDENTIALS_KEY`. The Electron host provisions a random 32-byte key and stores only its OS-protected envelope under Electron `userData`, then passes it to the Bun backend. Use the asynchronous `safeStorage` API; reject Linux's `basic_text` backend. Standalone server mode may continue to accept an explicitly managed environment key.
- Bun workspace and TypeScript project references must target `src/packages/*`, `src/kernel`, and `src/server`. Remove the old root `kernel/` after all package sources and tests have moved; the current tree no longer has that directory.

- Project data uses VibeHarness-owned `.vibeharness/` paths; reference branding and paths must not leak into product state.
- Path safety requires lexical and realpath containment, including checks against symlinks/junctions at directories and referenced files.
- Keep ReAct embeddable: workspace instructions, memory, workflow, policy, and persistence extensions should be optional injections when the base loop can run without them.
- Workspace mutations are host-controlled: approval precedes execution, protected Agent implementation is not writable through task tools, and child tool allowlists are enforced by the host in addition to prompt instructions.
- Provider-native compaction belongs in the model adapter. The Agent may prepare/limit the request, but should not impersonate or reimplement a vendor compact endpoint.
- Tool result order is observable transcript state. Parallel execution must preserve model call/result pairing, and Steer is applied at a tool boundary only after started tools drain.
- Preserve the user's broad target: MeowCode Agent capabilities and GUI behavior are being ported into VibeHarness architecture; individual green slices do not imply full parity.
- Provider-native search belongs inside each provider directory. Shared normalized result formatting can be a provider-level helper, but a standalone `Search` provider domain obscures ownership.
- Run-level token totals are not enough for a durable session inspector. Persist each model round and tool-side usage as an Agent session sidecar with source, provider, model, run, and round attribution; keep write failures best-effort so telemetry cannot break a task.
- Some provider-native side calls are billed by request and report no tokens. Keep request counts separate from token `usage` in the reusable ToolResult contract, so runtime token budgets stay token-only while the Agent can persist cost-relevant call counts.
- Persist response speed as a per-model-round sample only after the final usage event is known. Measure from the first generated text delta to stream completion; restore a bounded recent series for the session inspector chart.
- Proactive compaction warmup should be a reusable optional capability on the context policy, not ReAct-specific summary logic. The loop supplies the completed session prefix and provider usage; the policy owns trigger threshold, cancellation, background work, and prefix/provider-affine adoption. Warmup output is only committed as the durable projection when normal compaction actually adopts it.
- Compaction has billable side calls of its own. We added a generic optional usage observer to the kernel compaction request, report usage from provider `compact` and generated digest/summary stages, meter through the run provider, and persist an Agent usage source named `compaction`. This keeps provider billing semantics in adapters and attribution policy in the Agent; the GUI can distinguish context-maintenance cost from chat and search.
- Repeated background warmup provider failures need a bounded cooldown, while cancellation must not count as a provider failure. Keep the failure threshold and cooldown configurable in the Agent policy, default conservatively, and reset the counter after one successful warmup.
- The reference browser host is a loopback HTTP bridge owned by the desktop host; its Agent client validates local endpoints, sends typed commands with a private token, and treats absent host configuration as unavailable. Keep the bridge inside the Agent's BrowserTool domain and expose tools only after the actual desktop command server is wired; do not register inert browser tools in CLI or non-desktop runtimes.

## Study: instructions, project rules, and memory

- Project instructions have explicit precedence and source labels. Bound ancestor guidance, includes, rules, and total injected text separately; project guidance cannot weaken tool approval/safety.
- Rules are project-owned files with enabled/priority/budget metadata. The index is recoverable and must preserve human edits rather than being treated as the source of truth.
- Long-term memory uses separate user/project scopes, one markdown file per fact, and a recoverable index. Updates retain creation metadata; cold-start context should explain memory even when there are no facts.
- Memory extraction is separate from direct memory tools: serialize bounded recent unsynthetic history, request constrained JSON without tools, validate each operation, apply each independently, and make failures best-effort. Direct memory writes skip extraction for that transcript interval.
- Extraction cursor state must survive runtime recreation and validate transcript prefixes to avoid duplicate or stale scheduling. The selected provider/model is retained; the reference does not select an independent utility model.

## Study: tool outputs and context

- Oversized tool output should remain retrievable. Spill full text to a workspace-contained artifact and return a bounded preview with a reader locator; if storage is unavailable, still bound output and ask for a narrower result.
- `exec` returns structured exit metadata and already has its own spill path. Avoid wrapping it in a generic string cap that could destroy command evidence.
- Under context pressure, old tool results may be shortened, but keep recent message units intact and preserve `write`/`edit` results because they are evidence of workspace mutation. Do not persistently rewrite the saved conversation merely to prepare one model request.
- Reuse spill artifacts by session/call id and content digest to avoid creating a new file each time the same history is compacted. Verify the artifact still exists before reusing its locator.
- Remaining output parity: use token-aware per-tool limits and compare provider cache/compaction and session-recovery behavior against the reference tests.

## Study: ReAct, steering, and subagents

- Parallel-safe tools are those explicitly marked read-only and parallel-safe. Mixed/write calls stay serial. When Steer arrives during a safe batch, stop launching pending calls, await already-started calls, append their paired results in model order, append explicit results for skipped calls, then consume Steer before the next model request. Cancellation takes precedence.
- A loop guard should identify only consecutive identical tool name + canonical arguments + output. It warns before blocking, resets on meaningful change, and does not count calls that never ran.
- Child results are host-verified. Observed files/commands override model claims; role contracts fail closed when required structured evidence is absent. Child tools are role-scoped and nested delegation is denied by default.
- Governed workflow gate changes should be derived from host-observed child evidence, not free-form child text. Graph-defined role prompt/name/tool/budget overrides must be applied by both TaskTool and SubagentRunner.

## Study: editable workflows and GUI

- The workflow graph is the policy source for root prompt/tools, tier instructions, gate order/closers, delegation budgets, and workflow profile selection. Profile edits update idle sessions but should not mutate an active run's frozen graph.
- The editor needs first-class canvas behavior (fit, pan, zoom, node drag, connect, inspect, persist), plus role/tool/budget editing. Keep transient drag rendering out of persisted graph state.
- Role metadata should come from the current Agent role architecture rather than a UI hard-coded list. Show default instructions and provide an explicit restore-default action. A workflow `custom` role uses graph instructions and tool restrictions while borrowing base budgets from `general`, or the first registered role when no `general` exists.
- Current workflow editor is still not visually audited pixel by pixel, and broader workflow failure recovery, arbitrary role creation, and full orchestration parity remain open.

## Latest iteration — Steer, roles, and output budgets

- Parallel Steer behavior is implemented and regression-tested, including stop-scheduling, drain, order, skipped-result pairing, and next-request timing.
- Workflow role definitions are served by the BFF and used by the editor. The graph can override name/prompt/tools/budgets, and custom roles execute even if no `general` role is registered.
- ReAct bounds every non-`exec` tool result with the shared artifact helper. ContextWindow compaction spills oversized old tool results before provider-native compaction or summary fallback, keeps recent turns and mutation results intact, and reuses artifacts by session/call id + digest.
- Focused output tests passed (25 ReAct/ToolOutput/Exec/Read tests; 10 Window/ToolOutput tests). Full `bun run test` passed: 274 tests / 1,155 expectations across 64 files, including type checks and desktop production build. `git diff --check` passed. No kernel package was changed for these increments.

## Latest iteration — parallel Steer boundary and Responses cache affinity

- Re-verified ReAct's bounded parallel scheduler: only read-only + parallel-safe calls enter it; Steer stops subsequent scheduling, active calls finish, paired results are persisted in model order, and skipped calls receive explicit result records before Steer. Cancellation wins over Steer. Focused regression coverage includes normal concurrency/order, parallel interruption, serial interruption, and cancellation.
- ReAct now passes opaque `sessionId`, `runId`, and `iteration` metadata from context preparation to the selected provider. Custom OpenAI Responses adds a stable SHA-256-derived `prompt_cache_key` only for `api.openai.com`, and only when a session id exists; arbitrary OpenAI-compatible gateways and one-shot calls stay unchanged. Do not add model cache TTL/retention defaults without checking current model-specific API requirements.
- OpenAI Responses and ChatGPT subscription usage events now include `cacheReadTokens` when the provider reports `input_tokens_details.cached_tokens`; native compact usage uses the same normalization helper for the subscription adapter.
- Focused verification: 22 tests / 94 expectations across ReAct and OpenAI provider tests. `bun run build` passed. Full `bun run test` passed: 276 tests / 1,163 expectations across 64 files. `git diff --check` passed with only Git line-ending notices.
- Cache-profile parity is still partial: diagnostics/fingerprints, per-provider breakpoints and policy resolution are not ported. Session recovery has Agent-owned turn, approval, queued-prompt, and partial-response state, but not compaction checkpoints; these records intentionally stay outside the kernel Session contract. GUI parity and the broader port remain active.
- DeepSeek Messages docs specify that final `message_delta.usage` is the billed total and must not be added to the initial `message_start.usage`. The adapter now emits only the terminal usage snapshot; a regression test uses deliberately different initial/final values. DeepSeek Messages caching is automatic and reports `cache_read_input_tokens`; do not send OpenAI cache keys or Anthropic cache-control breakpoints to it.
- OpenAI current prompt-caching docs report both `input_tokens_details.cached_tokens` and `cache_write_tokens`; Responses, subscription streaming, and compact usage now preserve both optional fields. Do not reuse the reference's older `prompt_cache_retention: 24h` rule blindly: current model generations expose newer `prompt_cache_options.ttl` behavior and changed prices.
- After those usage fixes, focused provider tests passed (8 tests / 39 expectations), and `bun run test` passed: 276 tests / 1,162 expectations across 64 files, with type checks and GUI build included.
- Cross-provider usage now has disjoint prompt buckets: uncached input, cache reads, and cache writes. OpenAI Responses usage reports total input, so its adapters subtract reported cache buckets before exposing `inputTokens`; DeepSeek Messages already reports uncached input separately. Runtime token budgets add all prompt buckets plus output; SDK hit-rate denominators include read/write buckets. This prevents cached tokens from being both included in input and added again as cache usage.
- Verification after normalization: focused provider/runtime tests passed (19 tests / 70 expectations); `bun run test` passed with 277 tests / 1,166 expectations across 64 files, including type checks and GUI build.
- Added Agent-owned `context/Cache` diagnostics: it stores only hashes of the stable instructions/tool prefix, compares session/provider/model prefixes, records provider cache usage per ReAct request, and classifies warm/cold/no-hit/unreported without claiming eviction when the provider TTL is unknown. The BFF includes a bounded run summary and the inspector displays hit rate, latest state and prefix-change reason. Prefix and run maps are capped; raw prompt text is never retained.
- Focused cache/ReAct integration tests passed (21 tests / 81 expectations). Full `bun run test` passed: 281 tests / 1,178 expectations across 65 files, including type checks and GUI build. `git diff --check` passed with only Git line-ending notices.

## Study: session recovery boundary

- MeowCode's `repairToolPairs` drops incomplete assistant tool calls and orphan tool messages before each model request. It preserves completed message object references because the Responses incremental chain treats identity as evidence that a prefix is unchanged.
- VibeHarness currently repairs persisted sessions by preserving completed results, inserting an explicit error result for each call interrupted by process restart, and turning orphan results into visible assistant text. This gives the next model request a valid tool-call/result transcript and preserves evidence; it intentionally differs from the reference's destructive cleanup.
- Current persistence is atomic whole-session JSON plus sidecars. Turn lifecycle and approval request/resolution events are recorded in an Agent-owned JSONL journal; pending approvals on interrupted turns are recovered as denied. Partial model streams and compaction checkpoints are not journaled. The kernel `Session` contract has no interrupted-turn journal, so keep this recovery policy Agent-owned unless a reusable contract is justified.
- The reference `session-store.ts` also persists model/provider settings per session. VibeHarness previously kept model selection only in global `localStorage`; the Agent now stores the selected model in its session metadata sidecar, restores it on session selection, inherits it when branching, and uses it when a run request omits a model. The global choice remains a default for new sessions.
- Focused session/API verification passed: 10 tests / 74 expectations. Final `bun run test` passed: 282 tests / 1,189 expectations across 65 files, including type checks and desktop production build. Model metadata routes validate input and serialize writes with session mutation; explicit run models are saved and omitted models resolve from the selected session.
- Session trace identity is persisted in the session metadata sidecar. New sessions default to their own id, explicit trace ids can group related sessions, branches inherit the source trace, and SubagentRunner assigns the parent's trace to child sessions when the runtime exposes SessionDirectoryToken. The BFF returns trace ids for session and branch views.

## Iteration — durable turn lifecycle

- Added `context/Turns/turnJournal.ts` as an Agent-owned JSONL append log keyed by hashed session id. It records run id, start time, selected model, terminal status, and bounded error text without inserting diagnostics into model conversation messages.
- The BFF writes start/end records around each run. Opening a saved session closes any unended record as `interrupted`; recovery is idempotent. The journal tolerates invalid rows, repairs a torn final line while preserving it as a `.partial` artifact, and is removed when its owning session is deleted.
- The session endpoint returns projected turn history. The GUI inspector shows the most recent run, including recovered interruption status, time, model, and error.
- Focused journal/BFF tests passed (5 tests after integration). Full `bun run test` passed: 286 tests / 1,204 expectations across 66 files, with type checks and desktop build. `git diff --check` passed with Git line-ending notices.
- Limits: partial provider streams and compaction lifecycle are not journaled. Turn records are operational history, not a resumable execution checkpoint. Approval journal records intentionally retain tool name and outcome but not tool arguments.

## Iteration — approval history and trace propagation

- ApprovalBroker publishes source-session request and settlement events with user/timeout/cancel/error reasons. BFF observers append request/resolution records to the originating session journal even when UI delivery is aliased to a parent session. Observer failures do not affect permission decisions.
- Turn recovery appends a denied `interrupted` resolution for approvals left pending by a crashed run before closing that turn. The GUI inspector shows trace identity and approval outcomes with the recent turn history.
- Session trace ids default to the session id, can be explicitly assigned, and are inherited by branches and subagent sessions. Runtime fakes without `has()` remain compatible.
- Focused verification passed: 24 tests / 151 expectations. Full `bun run test` passed: 288 tests / 1,219 expectations across 66 files, including type checks and desktop build. `git diff --check` passed; only Git line-ending notices were reported. Kernel was not changed for these approval/trace additions.

## Iteration — durable queued prompts

- Reference `session-store.ts` logs queued prompts and separate removal/delivery events. Recovery surfaces only prompts without a terminal event; it does not auto-run them after restart.
- VibeHarness stores bounded queued prompt text and settlement in the Agent-owned turn journal. `/api/sessions/:id` returns pending prompts; DELETE discards one. The GUI offers recovered prompts in the composer and requires an explicit user action to restore, resend, or discard them.
- Active Steer accepts an optional durable queue id. ReAct records it as delivered only after appending the user message to the session. Cancellation or process interruption leaves an unconsumed prompt recoverable. Duplicate re-queue ids are ignored within the active in-memory queue.
- Focused verification passed: 26 tests / 130 expectations across turn journal, ReAct, and session routes. `bun run check:types` passed, including desktop build. Full `bun run test` passed: 290 tests / 1,225 expectations across 66 files. Kernel was unchanged.
- Remaining session recovery gaps: compaction lifecycle/history, trace search/filter semantics, settings history, and richer recovered queue editing/reordering. Next study provider-specific compaction lifecycle and replay semantics.

## Study: interrupted partial responses

- Reference `session-store.ts` keeps a separate atomic partial checkpoint with `turnId`, round number, assistant content, reasoning, and update time; each string is capped at 64,000 characters. Writes are best-effort so checkpoint I/O cannot fail the model turn.
- `session-recovery.ts` first repairs missing tool results, then restores partial assistant text only when the checkpoint belongs to the interrupted turn and is not already present in its transcript. It clears the checkpoint after handling it and closes the interrupted turn. A stale checkpoint from another turn is not replayed.
- Reference runtime throttles writes to at most once per second or each additional 2 KiB, chains writes to preserve snapshot order, clears the checkpoint after a completed model round, and on caught abort/error appends the partial response before clearing it. A process crash leaves the last bounded snapshot for recovery.
- VibeHarness implements this as `context/Turns/partialResponse.ts`, keyed by hashed session plus run id and iteration. ReAct stores a maximum 64,000 characters with one-second / 2 KiB throttling; writes are chained and best-effort, normal round completion clears the checkpoint, and caught failures append the in-memory partial assistant message.
- On session GET after restart, the BFF closes the interrupted turn, restores a matching partial transcript once, and clears the checkpoint. It compares assistant content after the latest user message to handle the crash window after transcript append but before checkpoint deletion. It never replays a provider request from partial output.
- Verification: focused partial/journal/ReAct/session-route/checkpoint tests passed (38 tests / 179 expectations). `bun run check:types` and the desktop production build passed as part of `bun run test`. Two full-suite attempts each reached 294/295 tests but hit one unrelated 5-second timeout in a filesystem/subagent test; each timed-out test passed when rerun alone. Treat the full suite as inconclusive under parallel load, not green. `git diff --check` passed with Git line-ending notices.
- Remaining partial-output limits: only text deltas are captured (provider reasoning is not exposed by the current ModelEvent contract); recovery is transcript display, not provider continuation. Next implement Agent-owned compaction lifecycle and interrupted-compaction recovery.

## Study: compaction projection lifecycle

- Reference `session-store.ts` records compaction start/end and a durable summary or native compaction entry in its append-only history. The effective prompt uses the projection after the latest compaction point while preserving the original transcript. Native payloads retain provider/endpoint/model identity; a mismatch falls back to the original transcript rather than sending opaque state to another model.
- Reference `runtime.ts` emits compaction lifecycle events, meters native compact usage, writes the compaction point only after success, and closes incomplete compactions as interrupted during recovery.
- Current OpenAI Responses compact output is a canonical window that can contain retained messages in addition to the opaque compaction item. The adapter must preserve the entire returned item array in order for the next Responses request; do not extract only `type: compaction`. The current adapters preserve it as opaque metadata and validate source endpoint/model on replay.
- VibeHarness persists compaction projections atomically in `context/Window/compactionState.ts`, keyed to a digest/count of the complete source transcript. Later turns append only the new suffix; changed source prefixes invalidate the projection. Provider-bound metadata is persisted only when its adapter supplies a stable replay identity, and is replayed only when provider, model and identity still match. The full session transcript is never rewritten.
- The Agent's Context Window now allows up to 10,000 messages in the production manifest so compaction policy sees older history instead of silently truncating at the prior 80-message default. Session deletion removes the portable compaction sidecar.
- Focused compaction/session/ReAct/OpenAI tests passed: 46 tests / 188 expectations. `bun run check:types` passed, including GUI production build. Full `bun run test` reached 298/299 with one 5-second timeout in an unrelated workflow/ReAct test; that test passed alone in 30 ms. Full suite remains inconclusive under parallel load. `git diff --check` passed.
- Remaining: token-aware shrink limits and a full turn-level compact-and-continue test. Current DeepSeek adapter exposes no native `compact()` and therefore uses local summary fallback.

## Latest iteration — compaction journal and parallel Steer

- The session journal records each actual compaction's provider/model, completion mode (`provider` or `summary`), terminal status, and bounded error. Opening a session closes a started-but-unended compaction as `interrupted`; AbortError and an aborted signal also produce that status. The session inspector displays recent compactions. These are diagnostics, not resumable provider checkpoints.
- ReAct's bounded scheduler drains already-started parallel-safe tools after Steer, stops scheduling pending calls, persists tool results in model order, writes explicit skipped-call results, and consumes Steer before the next model request. Mixed/write calls remain serial; cancellation takes priority.
- Focused tests passed: 40 tests / 184 expectations across ReAct, compaction state/journal/window, and session routes. `bun run check:types` passed, including the desktop GUI production build. Full suite was not rerun. No kernel changes were made in that increment.
- Remaining compaction parity: token-aware shrink limits and a complete turn-level compact-and-continue scenario. Keep comparing provider-native semantics against adapter behavior before extending the journal into a replay mechanism.

## Latest iteration — provider-bound compaction replay

- Added optional `ModelProvider.getCompactionReplayIdentity(modelId)`. It is an adapter-owned, non-secret stable identity for opaque state replay; the kernel never parses it. `MeteredModelProvider` and the model router forward/resolve the selected provider's identity. OpenAI Responses and ChatGPT subscription adapters bind it to provider id, endpoint and model.
- Provider-bound projections now persist atomically only when the adapter offers that identity. After runtime restart, the complete transcript prefix, provider id, model, and replay identity must all match. If not, the sidecar is ignored and the provider is asked to compact the transcript again. This follows the reference's endpoint affinity while keeping arbitrary provider metadata fail-closed.
- A ReAct integration test compacts a persisted session, reuses the projection after creating a new runtime, and recompacts after changing endpoints. Verification: focused suite passed (47 tests / 230 expectations across ReAct, turn journal, context window/state/runtime, OpenAI adapters, router and session routes). `bun run check:types` passed with GUI build. Full suite has not been rerun.

Continue the broader source checklist in `PORTING.md`. Cache diagnostics are partial and deliberately make no TTL/eviction claims. Keep workflow editor pixel parity and remaining Agent capabilities in active scope; do not mark the port complete based on these slices.

## Latest iteration — token-aware shared file slicing

- Studied MeowCode `read-slice.ts` and its `file-mentions.ts` caller. Both paths share one line formatter and continuation offset, with a caller-provided cost function so the same rules can be measured in estimated tokens.
- Added `workspace/Files/lineSlice.ts`, independent of Context policy. ReadTool still streams/hashes files while collecting only the requested bounded lines; @mention previews use the same slicer and split an 8,000 estimated-token total across up to eight references.
- ReadTool enforces an estimated 6,000-token and 24,000-character output cap, plus the existing line cap. @mention previews enforce an estimated 8,000-token total and per-file cap. CJK tests verify both paths stay within their estimated budgets. Token counts remain heuristics, not provider-exact counts.
- Focused file-slice/read/@mention tests passed (15 tests / 46 expectations before the dedicated CJK integration assertions). Full `bun run test` passed: 312 tests / 1,324 expectations across 72 files, including type checks, GUI production build, and ReAct Steer scheduling. `git diff --check` exited 0 with only LF/CRLF notices.
- Remaining in file mentions: durable seen-path deduplication, explicit outside-workspace attachments, and richer directory metadata. The GUI/workflow and broader Agent port remain incomplete; see `PORTING.md`.

## Latest iteration — actionable tool rejection feedback

- MeowCode has a small feedback formatter used where schema validation rejects tool arguments or a requested tool is unavailable. Its purpose is to turn raw errors into a correction the model can act on in the same loop turn.
- ReAct now formats only those two known catalog responses. Invalid-argument feedback includes the reason and a bounded serialization of model arguments; unavailable feedback lists `prepared.tools`, which is the actual workflow/subagent-scoped surface. Other errors keep their original detail.
- Do not mention `tool_search` in feedback until VibeHarness actually implements that capability. Approval rejection and host execution failures are different from malformed input and should not be described as schema errors.
- Focused unit/integration tests passed (26 tests / 99 expectations). Full suite remains pending after this increment.
- Full `bun run test` then passed: 317 tests / 1,345 expectations across 73 files, including TypeScript checks and desktop production build. `git diff --check` exited 0 with only Git line-ending notices.

## Latest iteration — token-budgeted tool output

- MeowCode's output budget uses the same CJK/prose density as its context estimator, keeps both head and tail, and reports the original and omitted token estimates to guide follow-up paging.
- ToolOutput now applies a 4,000-token estimated default and retains the full output in a workspace-owned artifact, with the current 16,000-character ceiling as an additional safeguard. When persistence is unavailable, the same bounded excerpt is returned with a narrow-the-result hint.
- `exec` remains structurally represented by its own tool result but uses the same spill/preview helper. The estimator is approximate rather than provider-tokenizer exact. Existing retention cleanup behavior remains separately covered.
- Focused ToolOutput/Exec tests passed, including long CJK and surrogate-pair boundary cases. Full `bun run test` passed: 320 tests / 1,358 expectations across 73 files, including TypeScript checks and desktop production build. `git diff --check` exited 0 with LF/CRLF notices only.

## Study: parallel Steer boundary and workspace discovery

- Revalidated the ReAct scheduler against the required boundary semantics. The subscriber must be installed before scheduling; after each completion, check the queue before filling a free concurrency slot. Once a Steer is observed, do not schedule pending calls, but await every already-started promise and append all original call/result pairs in model order before appending the Steer. Cancellation takes priority over Steer. The existing implementation follows this flow and is covered by normal parallel, Steer-interruption, serial fallback, and cancellation tests.
- Ported the reference `read_many` as one bounded call over 1–12 normalized unique paths. Each file reuses ReadTool's realpath guard, protected-bundle exclusion, PDF/text checks, line formatter, and read-state hash. A fair estimated-token share prevents one large CJK file from consuming the entire response. Per-path failures remain local to their section. Remaining parity: persistent read-coverage projection for batch sections; ReAct's shared output wrapper already spills any unexpectedly oversized combined result.
- Ported `list_dir` with workspace realpath containment, stable case-insensitive ordering, VCS/build/dependency exclusions, a 500-entry ceiling, and a token budget. Unlike the reference implementation, this tool does not save the complete unbounded listing before truncation; the 900-token listing cap keeps its response below ReAct's artifact-spill threshold.
- Adding tools changes the workflow tools-discovery API's reviewer list, so its expected fixture must evolve with the role-scoped tool surface. The tools also need explicit host approval and subagent read-only allowlists; registering only in the manifest is insufficient.
- Focused tests passed (35 tests / 165 expectations). Full `bun run test` passed (327 tests / 1,391 expectations), including type checks and desktop GUI production build. A prior concurrent run hit a 5-second Git test timeout; that Git test passed alone and the subsequent full run passed.

## Study: portable workspace search

- Reference search uses the packaged `@vscode/ripgrep` binary; it does not assume `rg` exists in the host PATH. The package provides platform-specific binaries for supported OS/architectures. Because Agent plugins load from a runtime cache directory, declare the dependency in the Agent and host manifests so the dynamic module resolver can locate it there.
- Search path authorization must realpath both the requested path and protected Agent bundle. If a search starts at a parent workspace, exclude the protected bundle with a final negated glob after the caller's include pattern; include patterns can otherwise override earlier exclusions. Continue excluding symlinks by using ripgrep's default traversal behavior.
- `--json` output can split across process chunks and UTF-8 codepoints, so the reader buffers line boundaries through `StringDecoder`. Tie the process to the tool's AbortSignal, enforce a timeout and output-byte ceiling, and stop after bounded results while retaining context after the final requested match.
- Added `glob` and `grep` as Agent tools, with per-tool integration tests, workflow discovery assertions, approval allowlists, and reviewer read-only policy. Search performs no shell execution. The root host also declares `@vscode/ripgrep`: dynamically loaded plugin code resolves from a runtime cache folder, so an Agent-only package dependency was not sufficient for the host module resolver.
- Focused tests passed (13 tests / 118 expectations). Full `bun run test` passed (334 tests / 1,421 expectations across 78 files), including TypeScript checks and the desktop GUI production build. Remaining audit: live-process abort, stream chunk/UTF-8 boundaries, timeout and output-ceiling branches need dedicated tests; GUI file listing and search-tool spill parity remain separate.

## Study: ordered multi-file editing

- Reference `multi_edit` groups requests by canonical file, applies each file's edit list in order in memory, and writes nothing if any path/read/match check fails. A failure during the write phase restores files already written. The reference also preserves BOM/line endings, validates text size/encoding, and returns a concise changed-file receipt.
- Added `workspace/Files/textEdit.ts` and reused it from `EditTool` and `MultiEditTool`. Matching prefers exact text, then CRLF/LF normalization, line-number-prefix stripping, trailing-whitespace tolerance, and re-indented block matching. Ambiguous matches fail unless `replaceAll` is explicit. Each replacement uses the matched line's actual EOL, so surrounding bytes remain unchanged.
- `multi_edit` pre-resolves and groups canonical paths, verifies every edit before writing, and applies each changed file through an atomic temp-file rename wrapped in `captureWorkspaceMutation`. It preserves UTF-8 BOM and mode, records read-state changes, respects cancellation between files, and rolls back previous file contents if a later commit fails. Successful writes remain recoverable as one run checkpoint.
- Integration tests verify ordered same-file edits, cross-file edits, no writes after a prevalidation failure, path/symlink protection, BOM/CRLF preservation, and checkpoint restoration. Deterministic injected write-failure rollback remains untested.
- Focused verification passed (12 tests / 115 expectations). Full `bun run test` passed: 342 tests / 1,454 expectations across 80 files, including TypeScript checks and desktop GUI production build.

## Study: tolerant edit matching and parallel Steer scheduling

- Rechecked the ReAct parallel scheduler's boundary contract: check Steer after each started tool settles and before filling a free slot; stop dispatching, drain running calls, preserve model call order in persisted results, pair every skipped call with an explicit tool result, then append the new user instruction before the next model request. The scheduler tests cover normal concurrency, interruption, serial fallback, and cancellation priority.
- Ported the reference's final text-edit fallback tier for typographic quote/dash, NBSP, and ellipsis differences. Exact and line-ending matches retain precedence; matching works against original source spans and keeps untouched bytes and CRLF intact.
- Added a strict bounded UTF-8 reader and existing-file shaper. Edit and write now refuse binary, invalid UTF-8, or oversized replacement targets and preserve a target's BOM and line endings. Record/read-state hashes use the actual stored text, including BOM.
- Focused edit/text-file tests passed (16 tests / 49 expectations). Full `bun run test` passed: 350 tests / 1,482 expectations across 81 files, including TypeScript checks and desktop GUI production build. `git diff --check` exited 0 with line-ending notices only. No kernel package edits were made.

## Study: transactional patch application

- The reference patch protocol uses explicit file-section markers and context hunks; it validates all files before writing. Its hunk search progressively relaxes exact line matching, trailing whitespace, then surrounding whitespace. CRLF/LF is detected per source file and used for the result.
- Ported this as a dedicated Agent tool with the same marker/hunk model, bounded patch size and operation count, workspace/protected-root canonicalization, strict UTF-8 update reads, and cross-file prevalidation. Operations use atomic file writes and the existing session/run checkpoint system; the tool requires approval and `admit` under active workflow policy.
- Since a commit can fail after earlier operations, the Agent implementation rolls applied operations back and includes the failed operation only when its mutation callback confirms that the filesystem change completed. Adds use a same-directory temporary plus exclusive hard link, preventing an add race from overwriting a newly created user file.
- Focused tests passed: 20 tests / 144 expectations, including host manifest/approval, workflow admission, read-only subagent restrictions, no partial writes on late validation failure, and checkpoint restore. Full `bun run test` passed (357 tests / 1,515 expectations across 83 files), including type checks and GUI production build. `git diff --check` exited 0 with Git line-ending notices only.

## Study: delete/move operations and checkpoint identity

- The reference `delete_file` removes a symlink entry itself. `move_file` preserves the path entry, refuses an existing destination unless `overwrite=true`, and moves source and destination as a paired operation. Checkpointing only the source is insufficient when a move overwrites a destination.
- Added `resolveWorkspacePath`: it validates lexical containment and realpaths parent directories, but preserves a final symlink path so tools can move/delete the link rather than follow it. `delete_file` and `move_file` use this shared resolver; path mutations need approval and workflow admission, and read-only subagents cannot use them.
- Agent checkpoint capture now accepts multiple paths, captures all preimages before one mutation, and snapshots symlink target text plus link kind. Restore recreates the link itself. Checkpoint refs keep support for prior unprefixed file hashes. This also fixed null snapshot handling so a file created and edited multiple times in one run still restores to absent.
- Focused checkpoint/delete/move/harness/workflow/subagent tests passed (28 tests / 189 expectations). They verify file and symlink restoration, move overwrite, no link-target mutation, path protections, and directory rejection. Full `bun run test` passed: 366 tests / 1,563 expectations across 85 files, including type checks and desktop GUI production build.

## Study: parallel Steer boundaries and approval diff previews

- A parallel scheduler should race active tool completions against a queue notification, not await a whole `Promise.all` batch before observing Steer. Keep the active-call limit, check the queue before filling a freed slot, then drain already-started calls and persist every model tool-call result in original request order before appending the Steer. Cancellation still wins. The regression test now intentionally completes the second started call before the first and checks that persisted tool results remain ordered.
- Approval previews belong at the Agent/BFF boundary; no kernel approval contract change is needed. The Agent preview helper reuses the real edit matcher, text shaper, path guard, and patch planner. It bounds diff work and output, returns summaries for non-text operations, and treats preview failures as advisory so approval itself still works.
- The server attaches a preview to the existing approval event. The desktop renders added and removed lines with distinct colors and falls back to the original arguments for commands or unavailable previews. Preview reads follow workspace symlink rules and never read an outside link target.
- Focused ReAct, diff-preview, and ApprovalBroker tests passed (31 tests / 117 expectations). Full `bun run test` passed (370 tests / 1,576 expectations across 86 files). After the final test-order/UI styling edits, the focused set passed again; `bun run build` passed TypeScript, GUI check, and production bundle. `git diff --check` exited 0 with Git's LF/CRLF notices. No kernel package files were changed for this iteration.
- MeowCode's fetch boundary rejects private/loopback literal hosts, cross-origin redirects, embedded URL credentials, unsupported content types, oversized bodies, and stalled requests. Web page text is untrusted input, not instructions. The anonymous HTTP path is portable across Desktop and CLI; local dev servers are intentionally outside `web_fetch` and should use browser tools.
- MeowCode's search path is provider-native: DeepSeek uses its Search API, official OpenAI uses Responses web search, and Anthropic-compatible endpoints use native Messages search. The runtime removes `web_search` from the model schema if no backend is available. Keep this capability distinction visible; registering an always-present tool that returns an unavailable error is not equivalent. Provider adapters belong under their own provider directories; shared formatting stays a flat helper rather than a new `Search` domain folder. Search side-request usage is separately attributed by the reference, so it must not be silently omitted when usage reporting is brought to parity.
- A provider-aware Agent tool needs the user's selected model, not only a provider-global default. Passing an opaque optional model id through `ToolExecutionContext` is reusable and keeps the kernel protocol-neutral; preserve that field through the SDK catalog adapter.
- Side requests made inside Tools need their provider usage to participate in the same run budget. An optional token usage field on generic `ToolResult` keeps the contract provider-neutral; the runtime meters it and ReAct publishes the usage event without altering the conversation transcript. Durable per-session attribution is a separate Agent policy concern.
- Dynamic Agent plugins execute from a runtime cache directory. Runtime package dependencies must be present in both the Agent package and root host package so the cache loader can resolve them; type declarations also belong with the Agent package build.
- Implemented the anonymous HTTP `web_fetch` slice with Turndown/GFM, bounded redirects/body/time, and cancellation. DeepSeek Fetch API and native provider web-search adapters are not implemented yet. Full `bun run test` passed after adding the tool and updating the workflow reviewer fixture: 375 tests / 1,594 expectations across 87 files; `bun run build` passed.

## Study: browser tool bridge and image attachments

- The reference browser tools are an Agent-facing protocol over a desktop-owned browser host. Keep the Agent side as a conditional provider of tools: no host means no advertised browser capabilities. A loopback-only HTTP client, unguessable host token, timeout, abort propagation, and redirect rejection protect that bridge, but a client alone is not an end-to-end browser implementation; the Electron command server remains required.
- Added BrowserTool operations for navigation, click, type, keypress, scroll, wait, screenshot, and preview. Navigation accepts only HTTP(S) and `about:blank`; screenshot data is MIME/base64 checked and bounded. The desktop host process is still absent, so the port ledger marks this as partial.
- Images are protocol-neutral message attachments. `ToolResult.images` is carried into tool messages/events and then encoded by each provider only when the selected model declares vision support; OpenAI Responses uses `input_image`, and DeepSeek Messages uses image source blocks behind its explicit capability flag. Text-only models must not receive image payloads.
- Image context estimates use a fixed per-image allowance, never base64 byte length. During compaction, old tool screenshots are sent to a vision-capable summarizer, their digest is included in the subsequent context summary, and the original image payload is dropped. If the digest is unavailable, retain an omission note rather than silently losing evidence. Test both the digest request and the final compacted projection.
- Kernel changes in this slice are reusable contracts (`ImageAttachment`, `ConversationMessage.images`, and `ToolResult.images`), not Agent policy. The tool package may depend on model for this shared contract without creating a cycle; verify the kernel dependency guard and all package builds after such changes.

## Study: original VibeHarness MVP specification and provider ownership

- Re-read the user's original pasted MVP specification before continuing. Its durable principles are plugin independence, explicit dependencies and ownership, reversible lifecycle effects, and a kernel that provides runtime infrastructure/contracts instead of concrete business implementations. Current user guidance permits adding, changing, or removing kernel pieces when they are reusable and improve Agent programming consistency; this does not move Agent policy into the kernel.
- Web search is provider behavior. DeepSeek's Search API implementation stays in `providers/DeepSeek/deepSeekSearch.ts`; OpenAI Responses search stays in `providers/OpenAI/openAIWebSearch.ts`. `providers/webSearch.ts` contains only shared result types, public URL filtering, and safe presentation formatting. `WebSearchTool` selects a backend through the active provider and hides the tool when none is configured; it does not own a search engine.
- The prior PoC checklist mentions `examples/meow-agent`, but that path is absent from this checkout. Its self-check cannot be claimed as passed until the example exists or the acceptance path is updated to the current project layout. The current Vibe Coder Agent self-check did pass.

## Study: reusable Agent persistence

- MeowCode's `atomic-json.ts` writes a same-directory temporary file, calls `datasync`, renames atomically, and retries Windows `EPERM`/`EACCES`/`EBUSY` rename failures because file scanners can briefly hold the target. JSON reading returns `undefined` only for `ENOENT`; malformed JSON remains an error.
- Added this behavior as an Agent-owned utility in `context/Persistence/persistence.ts`, with configurable file mode for private sidecars. Memory markdown/index writes and the memory-extraction cursor now share the implementation rather than keeping separate temp-file/rename code. This is a reusable Agent Context capability, so no kernel contract was needed.
- Tests cover replacement, nested directory creation, JSON formatting and mode where supported, ENOENT versus malformed JSON, unserializable input, and temp cleanup when replacement fails. The Windows retry branch is implemented but its transient sharing error is not forced by the current deterministic test.

## Study: workspace image reading

- MeowCode implements image support through its existing `read_file` path: model capability gates attachment, images are returned as structured tool-result attachments, and provider serialization carries them into the next model request. VibeHarness should preserve this interaction on its existing `read` tool rather than creating an unrelated image service/tool family.
- The `read` tool resolves the selected model through `ModelProviderToken` and attaches PNG, JPEG, GIF, or WebP only when that model reports `vision: true`. It checks workspace/protected-root realpaths first, enforces a 4 MiB cap before loading bytes, verifies the image signature, hashes the bytes into ReadState, and returns a typed image attachment. Text-only and malformed images fail with a direct explanation.
- ModelProvider is an optional plugin dependency for ReadTool. Text-only workspace-reading compositions can still activate without any model provider; only an image path consults vision capability. Making the provider mandatory initially broke that useful isolated composition, caught by the existing stale-read integration test.
- OpenAI Codex subscription models already declare vision and serialize attachments as Responses `input_image`; custom provider vision metadata is carried by the router. DeepSeek now infers vision for `deepseek-flash` (and the legacy alias) while allowing an explicit config override; its Anthropic-compatible Messages adapter serializes tool-result images as base64 image blocks. The official DeepSeek docs confirm Flash supports image input through both `/messages` and Responses, and document PNG/JPEG/GIF/WebP formats: https://api-docs.deepseek.com/guides/vision/ and https://api-docs.deepseek.com/guides/anthropic_api/.
- Tests cover the read tool's selected-model gate, signature validation, size cap, DeepSeek default/override and Messages image payload, and Codex subscription Responses image payload. The current local read cap provides a safe path without relying on an image resizer; automatic downscaling remains a parity gap.

## Study: SpecTool and EnhanceTool runtime meaning

- `spec` and `enhance` are surfaced by ReAct to the model on the separate meta-tool catalog. ReAct instructions explicitly direct the model to inspect capabilities/outcomes with `spec` and use `enhance` only for changes accepted by a target tool's own `ToolProgram`; runtime surfaces prevent either tool from becoming a normal workspace tool.
- `spec` reports registered programmable targets, their declared capabilities/constraints, structured state, and recent observations. It does not reveal implementation source. The default catalog gives meta tools a non-programmable placeholder and never registers them in the evolution manager.
- `enhance` requests a target-specific candidate. `SystemEvolutionManager` checks the target and base version, validates the candidate, and only then invokes the target's commit function. This is structured state evolution, not source editing or Loop/Context HMR; the host approval callback gates activation.
- The host approval policy allowlists `spec` but not `enhance`; `enhance` reaches its host `approveTool` callback and is denied if no callback is configured. The actual runtime therefore includes an approval boundary for evolution.
- Real-harness tests verify task/meta separation, `calculate` activation through approved Enhance, and rejected candidate preservation. The host approval callback is required; absent a callback, `enhance` is denied.

## Follow-up: tool-by-tool Spec visibility

- The user requires every task tool to be inspectable by `spec` and controllably improvable by `enhance`; the meta-tools themselves remain non-programmable by design.
- Runtime audit: ReAct advertises task tools and meta tools to the selected model, and the real harness registers every task tool with `SystemEvolutionManager`. SDK-generated placeholder ToolPrograms make non-programmable tools show up in the registry, but their `propose` always rejects; registration alone is not an implemented improvement capability.
- `spec({tool})` previously treated only registry presence as sufficient and returned just the program/state/observations. It now resolves the active task tool directly and returns its definition, JSON input schema, ToolProgram description, state, and recent observations, with an explicit `programmable` flag. Overview mode returns those fields for every task tool. Unknown and meta tool names are rejected as unavailable task tools.
- Added the reusable SDK helper `createNumericToolProgram`: each consuming tool supplies its own operation, state property, initial value, bounds, and safety constraints. The helper validates structured candidates and commits one bounded setting; it does not expose source code or filesystem paths.
- Meaningful runtime ToolPrograms now exist for `calculate` (expression length), `git` (default log entry count), `glob`/`grep` (result ceilings), `list_dir` (entry ceiling), `read`/`read_many` (line ceilings), `web_fetch` (decoded body character cap), and `web_search` (provider result count). Each setting is consumed by the target's actual execute path; its host safety checks remain independent.
- Integration tests invoke the real `enhance` tool, observe changed behavior or provider options, and then inspect the changed state through `spec`. SDK tests cover candidate validation, single-setting commits, stale candidates, invalid operations, and unsafe bounds.
- Current capability coverage is 9 programmable tools out of 21 task tools. The rest remain inspectable but still have placeholder ToolPrograms, so the user's all-tools requirement is explicitly incomplete. Settings are process-local and reset on runtime restart; durable evolution and source HMR are not provided by this interface.
- Electron browser integration is hosted by `src/client/desktop/browser/browserHost.cjs`: a hidden fixed-viewport BrowserWindow, loopback HTTP control server with a random token, browser navigation/preview/snapshot/input/screenshot, image shrinking, and workspace-only static preview serving. Agent server receives the host URL and token only from Electron. Preview file resolution checks real paths so symlinks cannot expose files outside the selected workspace. The client-side tool contract and host behavior have a Bun integration test with an injected BrowserWindow fake.
- `ReadTool` now consumes the same host's image shrink capability through an Agent service token. It asks Electron to cap both encoded bytes and the 1,568-pixel long edge; it attaches a validated resized PNG/JPEG only when the original exceeds either limit. Without the desktop shrinker, ordinary in-limit images still attach and oversized images degrade to a successful text explanation. Hash the source image, not the transformed payload, for read-state freshness.
- Browser-host validation completed on 2026-12-13: `bun run build`, GUI TypeScript checking, test TypeScript checking, the focused Electron-host integration tests, and the full 578-test suite passed. One parallel full-suite run exceeded the existing 5-second timeout in two unrelated tests; those two passed in isolation and the subsequent complete suite passed without changing test timeouts.
- Verification after the source-layout migration and the eight ToolProgram integrations: `bun run test` passed with 575 tests, 0 failures, and 2,188 expectations across 100 files. This includes project-reference/type checks and the Electron renderer production build. A prior run exposed the dependency-graph test's old `kernel/` path; it now reads package manifests from `src/packages/`.

## Study: command-risk classification

- MeowCode's command-risk module is a heuristic for approval previews and remembered-approval eligibility; it is explicitly not a sandbox. The authoritative execution boundary is the OS-enforced process sandbox. Preserve that split so category matching never becomes the sole permission check.
- The existing VibeHarness implementation already mirrored the source's categories, shell wrapper normalization, command segmentation, dangerous-root/outside-workspace checks, credential patterns, and high/medium aggregation. Its small test suite had left this port falsely marked TODO, so the audit compared both source and test matrices and promoted the ledger only after porting broad cases.
- The comparison found one concrete false negative in file-deletion prompting: `remove.exe` was accepted by the reference pattern but not by the Agent pattern. Added the missing suffix and regression case. Expanded tests also assert that ordinary workspace deletion commands remain unclassified for risk (the separate delete-confirmation setting handles them), while `isFileDeletionCommand` still recognizes deletions independent of risk severity.
- Verification: 116 focused cases passed with 175 expectations. Full `bun run test` then passed with 528 tests and 1,905 expectations across 96 files, including type checks and the desktop production build. The classification remains advisory; any host running commands still needs the configured OS-enforced sandbox and approval policy.

## Study: learning subsystem contracts and signal observation

- MeowCode learning is broader than existing memory extraction: it models user traits, triggered project guidelines, learned Markdown skills, inert proposals, per-adaptation effect statistics, turn outcomes, audit history, rollback snapshots, idle watermarks, and a daily model-call budget. It intentionally never emits executable tools or hooks.
- Started a VibeHarness-owned `context/Learning/` domain instead of folding this into `Memory`: memory stores explicit/derived facts, while learning evaluates interaction outcomes and versions adaptations. The contracts are adapted under `types.ts`; the observer is `signals.ts`.
- The observer has a zero-token gate: explicit corrections/save requests, repeated failed `exec` commands, failure-to-success recovery, dense tool turns, or actual reads under `.vibeharness/learning/skills/` trigger a later learning stage. It records only bounded error signatures and command fingerprints, derives deterministic holdout assignment, and computes implicit feedback for future attribution.
- `run_command`/`read_file` became the Agent's `exec`/`read`; `.meowcode` learning paths became `.vibeharness`. Normal `bun test` turns do not trigger learning, so ordinary runs will not spend model tokens. The signal observer is not wired into ReAct yet; persistence, guards, the learner, recall, effect evaluation, UI, and lifecycle integration remain outstanding.
- Verification: signal tests passed (11 tests, 36 expectations) and `bun run check:types` passed, including Agent and desktop builds.
- The artifact guard rejects control-plane changes (including explicit VibeHarness `spec`/`enhance` tool calls), bypass guidance, config edits, secrets, oversized learning artifacts, invalid names, and lossy skill rewrites. Common words are matched contextually to avoid false positives.
- Guard tests passed (10 tests, 42 expectations) together with the signal suite (21 tests, 78 expectations); `bun run check:types` passed. Full `bun run test` passed at that stage: 549 tests, 0 failures, 1,983 expectations across 98 files, including the desktop production build.
- Added the store with profile/guideline merging, status-bearing skill files, revision snapshots and rollback, inert proposal Markdown, helped/hurt attribution, promotion/retirement thresholds, a cross-process daily call budget, capped JSONL outcomes, audit journal, idle watermarks, and per-operation validation/rejection. VibeHarness storage paths are `.vibeharness/learning`; writes reject symlinked root, nested directory, and file paths while reads fail closed to empty results. This is durable plumbing only: it is not called by the live Agent yet.
- Store tests pass (16 tests, 54 expectations), including symlink escape attempts. `bun run check:types` passed after the store was added. Full `bun run test` then passed: 565 tests, 0 failures, 2,037 expectations across 99 files; this includes Agent/Server tests and desktop production build. The next learning milestone is the bounded model learner and its strict operation parser, followed by recall/effect integration into ReAct.

- Electron-only Agent services must remain optional dependencies in reusable tools. Making BrowserHostToken mandatory prevented ReadTool from starting in headless runtimes; its optional injection preserves CLI behavior while enabling downscaling when Electron provides the service. For cross-tool freshness checks, tests must assert the initial read succeeded before testing the later mutation warning.
- Subagent UI parity should be driven by runtime-owned progress data: the runner, not the renderer, owns usage and host-validated child results. Keep renderer types limited to fields the panel actually needs. A completed child result is useful evidence; do not label arbitrary summary text as verified.
- Build-output placement is part of package resolution, not only a compiler setting. TypeScript `outDir` and `tsBuildInfoFile` must both resolve outside `src/`; private Bun workspace packages can export their `.ts` entrypoints while tsc emits distribution files under root `build/`. GUI typechecking must include the Bun ambient declarations when type-only imports cross into the Agent package.
- Per-child cancellation should compose the parent run signal with a child-owned AbortController. Register the child controller by its child session id in the host ActiveRuns map; then the existing session abort route cancels only that child while parent cancellation still propagates downward. Send terminal child progress only after result validation and usage collection so aborted/failed rows can settle accurately.

## Iteration log — tool-owned programming surfaces for workspace mutations

- `SpecTool` reads the active task catalog and each tool's own `ToolProgram`; `EnhanceTool` sends structured proposals through the system evolution manager. Every task tool remains inspectable, while `programmable` means the tool actually accepts a constrained, executable change. The meta tools themselves stay outside task catalog/evolution.
- Added tool-owned bounded settings to `write` (`maxWriteBytes`, default 1 MiB, cap 4 MiB), `edit` (`maxReplacementBytes`, default 64 KiB, cap 1 MiB), and `multi_edit` (`maxEditsPerCall`, default 16, cap 64). Each execution reads the current committed setting; candidate validation and activation still go through the common system manager. Path guards, protected implementation roots, exact edit matching, multi-file prevalidation and rollback are not programmable.
- Added integration coverage that calls `EnhanceTool`, inspects the resulting state with `SpecTool`, and confirms the new limit changes real execution before any mutation. Updated the active-catalog coverage assertion.
- Runtime audit found 22 task tools: 12 have executable ToolPrograms (`calculate`, `read`, `read_many`, `list_dir`, `glob`, `grep`, `write`, `edit`, `multi_edit`, `git`, `web_fetch`, `web_search`). Ten remain inspectable but not enhanceable: `patch`, `delete_file`, `move_file`, `memory_read`, `memory_write`, `memory_delete`, `exec`, `admit`, `task`, and `ask_user`. Next work should decide a safe, meaningful tool-owned setting for each; never expose source, relax path/sandbox/approval/workflow invariants, or make meta-tools programmable just to satisfy a count.
- Verification: focused Write/Edit/MultiEdit/Spec tests passed (12 tests / 183 expectations); `bun run build` passed including `assertSourceTreeClean.ts`; full `bun run test` passed (583 tests / 2,251 expectations across 102 files). Vite still emits its existing ~501 kB chunk-size warning. A direct active-catalog audit printed the 22/12/10 tool inventory above.

## Iteration log — programmable file operations and memory tools

- Continued the active-catalog audit. Added bounded ToolPrograms to `patch` (`maxFilesPerCall`, capped by the existing 32-file parser), `delete_file` and `move_file` (`maxPathLength`, max 8192 characters), and the three memory tools (`memory_read` output excerpt characters, `memory_write` saved content characters, and `memory_delete` name length). These are per-instance ToolProgram state committed only through the existing Enhance/system evolution path.
- The parameters change real execution. Patch rejects before applying any plan; path-limited file operations reject before resolving/mutating; memory limits reject or truncate at the tool boundary. Workspace/protected-root guards, patch validation and rollback, symlink identity, explicit move overwrite, memory scope isolation, and storage layout remain fixed.
- Spec/Enhance integration tests verify inspection, activation and execution effect for each new setting, including no partial patch or file mutation on rejection. Active runtime inventory: 22 task tools, 18 programmable, 4 pending (`exec`, `admit`, `task`, `ask_user`). The two meta tools remain non-programmable and outside the task list.
- Verification: focused mutation-tool tests passed (13 tests / 190 expectations); memory-tool tests passed (5 tests / 148 expectations). Full `bun run test` passed (587 tests / 2,279 expectations across 102 files), including type checking, GUI build, and the `src/` output assertion. Existing Vite chunk-size warning (~501 kB) remains.

## Iteration log — complete task-tool ToolProgram coverage and child Steer UI

- Implemented ToolPrograms for the final four task tools: `exec` bounds command length while leaving the OS sandbox and approvals fixed; `admit` bounds T2 lane count while keeping workflow validation fixed; `task` bounds assignment text while keeping role/gate/budget/depth policy fixed; `ask_user` bounds question count while keeping host interaction and cancellation fixed.
- Found and fixed a wrapper propagation omission in `TaskTool`: its registered wrapper previously forwarded `program` but not `commitCandidate`, which would make Enhance fail to activate the candidate. The wrapper now forwards the system-owned commit callback.
- Spec coverage now asserts every active task tool is programmable and checks all four changes through actual Enhance -> Spec -> execution behavior. It also explicitly confirms `spec` and `enhance` have no capabilities, report `programmable: false`, and are absent from the evolution registry.
- Live runtime audit: 22 task tools / 22 programmable / 0 pending; meta surface contains only `spec` and `enhance` with empty capability lists.
- GUI comparison found the reference subagent view has an active-run Steer composer. Added an equivalent bounded input to the current child-run panel and connected it to the existing session `/steer` API; failures remain visible inline. Child-session opening and stop controls are retained.
- Verification after ToolProgram work: full `bun run test` passed (588 tests / 2,303 expectations across 102 files). After the latest UI change, `bun run build` passed including GUI type checking/build and `assertSourceTreeClean.ts`; output remains under repository `build/`, not `src/`. Vite bundle is 502.49 kB and retains the chunk-size warning.
- This only closes the ToolProgram coverage item and one subagent UI capability. Pixel-level GUI parity and remaining MeowCode Agent feature audits are still active.

## Study: continuing child Agents safely

- A completed child Agent cannot resume through the generic session `/run` path: that route would reconstruct a general Agent turn and could silently drop the delegated role, tool allowlist, budget, nesting depth, and workflow lane. Continue is a distinct host operation tied to the parent subagent panel.
- The current Runner retains bounded role context in memory and starts a fresh run in the same child session, preserving role instructions, tool policy, budget, depth, workflow link, cancellation registration, event forwarding, and usage attribution. Unknown child ids fail closed. This context is lost on server restart; persistence is still required for durable resume parity.
- Do not confuse Continue with Steer: Steer changes an active run at a tool boundary, while Continue starts another run after the child has stopped. Both must retain host authorization.

## Study: restart-safe child continuation

- A child continuation permission is host execution state, so persist it in the Agent session directory as a separate hashed sidecar rather than adding it to model-visible conversation metadata.
- Restore only bounded, schema-validated regular files whose embedded session id matches the hashed filename. Persist atomically with restrictive file mode; malformed records grant no child capability. Remove the sidecar when its session is deleted.
- Inject the session directory into the Runner plugin from its host container. The AgentRuntime passed to the Runner is the execution runtime and may not own persistence services; reading the path from it silently disables restore.
- The sidecar preserves the original role prompt, tool restrictions, budget, nesting depth, lane, and parent link. It is local application state, not a cryptographic authorization token; host tool approval and role policy remain enforced during each resumed run.

## Iteration status — restart-safe child role context (2026-12-13)

- Added `subagents/Contexts/childContextStore.ts`: hashed sidecar filenames, strict bounded schema validation, atomic writes with restrictive permissions, startup enumeration, and session-delete cleanup. The Runner plugin hydrates its child registry through the injected SessionDirectoryToken and resumes with the original instructions, tool policy, budget, depth, lane, and parent session.
- Added store round-trip/corruption tests, session deletion cleanup coverage, and a runtime-recreation integration test proving a reviewer child remains read-only after restart.
- Verification: focused persistence/Runner/session tests passed (20 / 122 expectations). Full `bun run test` passed (592 / 0 / 2,337 across 103 files), including type checks, desktop build, and the no-compiled-output-under-`src/` guard. `git diff --check` passed. Vite still reports the existing ~503 kB JavaScript chunk warning.
- Remaining subagent parity work includes durable parent/child history consistency, recovery of a continuation interrupted during process shutdown, and broader comparison against MeowCode's workflow/subagent lifecycle. Full feature and pixel-level GUI parity remain incomplete.

## Study: durable parent/child run history

- MeowCode indexes each child under its parent by child id and parent tool-call id, with description, latest lifecycle status, start/end times, duration, usage, and a separate child transcript. The parent UI can rebuild its child list from that durable record after reload.
- VibeHarness stores each child transcript as its own Session. The child context sidecar now also keeps the initial parent/tool-call relation and a bounded list of recent child runs; terminal summaries and validated result status are durable, while token-by-token live text remains an SSE concern.
- A persisted `running` record at process startup is evidence of an interrupted child run, not a still-live task. Convert it once to `interrupted`; continuation starts a new run in the same child Session.
- Preserve the originating model tool-call id through the kernel `ToolExecutionContext` and default SDK catalog. Without this metadata, TaskTool cannot durably tie the child back to its parent tool invocation.
- Bound both record size and retained run count. Validate serialized byte size before atomic replacement so a long history cannot create a file that the bounded reader later refuses to load.

## Iteration status — durable parent/child history (2026-12-13)

- Extended child sidecars with parent tool-call identity and up to five recent run summaries: task, status, timestamps, duration, tool-call count, token usage, error, and host-validated child-result summary. The record has strict per-field bounds and a 256 KB serialized size limit.
- ReAct now carries model tool-call ids through ToolExecutionContext; the SDK default catalog preserves the optional id and TaskTool passes it into SubagentRunner. Startup converts unresolved `running` child records to `interrupted` once.
- Added `GET /api/sessions/:id/subagents`; desktop session selection restores the parent's child list from this route, including interrupted state and prior result details. The panel offers Continue for interrupted children.
- Verification: focused integration covered the subagent history BFF route, task-call association, restart recovery, and Runner continuation. Full `bun run test` passed (594 / 0 / 2,343 across 103 files), including type checks, GUI production build, and the source-output guard. `git diff --check` passed.
- Live event streaming is still transient by design; durable snapshots are written at run start/end. Full MeowCode parity and pixel-level GUI audit remain active.

## Study: background child Agent workflow

- MeowCode `task` distinguishes foreground delegation from background `spawn` and later `wait`; background work is intentionally independent of the parent turn's abort signal, bounded to four active children, and addressed by a returned child id. Waiting is bounded and repeatable.
- VibeHarness now carries the same behavior through the reusable `SubagentRunner` contract (`background`, `childSessionId`, `waitFor`) and its host implementation. The TaskTool exposes `background: true` for spawn and `mode: "wait"` with `agent_id`/`timeout_ms`; the host authorizes waits against the persisted parent session, caps concurrency at four, and caps each wait to 60 seconds.
- Child runs persist the background marker and terminal summary. A server restart recovers unfinished records as `interrupted`; the in-memory wait handle is not durable across restarts, so wait after restart returns the persisted terminal/interrupted state. Background execution is independent from parent-turn cancellation; child stop remains available through its own session endpoint.
- The BFF child-history response and activity panel now include a background indicator. Tests cover detached cancellation, immediate return, parent authorization, timeout then completion, persistence, and TaskTool wait routing.
- Verification: `bun run build` and full `bun run test` passed (595 tests, 0 failures, 2,355 expectations across 103 files). Build output remains under root `build/`; the source-tree guard reports no compiled output under `src/`. Existing Vite chunk-size warning (~503.59 kB) remains.
- Remaining parity gaps: background job events are not replayed as a durable live stream; after a server restart, an interrupted background task can be inspected but not resumed automatically. Continue comparing task modes and lifecycle behavior to the reference source.

## Study: making learned context active in ReAct

- MeowCode separates stable learned user/project preferences from trigger-driven guidelines. Preferences join workspace instructions; triggered lessons are selected from the current user text plus commands/errors observed during the turn, bounded to three entries and 600 characters. The reference also tracks applied items and later attributes whether they helped or caused a correction.
- Ported the reusable preference renderer and guideline matcher to `context/Learning/recall.ts`. Workspace instructions load user and project profiles after project rules, and ReAct reevaluates trigger matches on each model iteration so a command failure can inform the next request. Each guideline is added once per turn and its scope-specific ledger records application.
- Recall filters retired items and content that violates existing learning safety rules. Malformed profile/guideline entries are ignored; retrieval failures must not become instructions or break a turn. Tool execution trace uses the existing zero-token signal collector.
- Tests cover profile precedence, status filtering, command/error/file trigger matches, bounded selection, unsafe-content filtering, and a ReAct integration where an `exec` failure causes the following model request to receive the matching lesson.
- Verification: `bun run build` and `bun run test` passed (601 tests, 0 failures, 2,373 expectations across 104 files). `assertSourceTreeClean.ts` passed; production output remains under root `build/`. Existing Vite bundle warning remains (~503.59 kB).
- At that point the model-driven learner was still absent; the next study records its port and the remaining lifecycle gaps.

## Study: gated model-based learning

- MeowCode runs a second, tool-free learning request after a completed turn only when the zero-token signal detector sees a correction, explicit save request, repeated command failure/recovery, a dense tool turn, or a learned-skill read. It records usage separately and schedules the work in the background so the final answer is not held open.
- Added `LearningService` and a model-backed learner. It sends only the current turn's bounded transcript, observed signals, and a compact existing-knowledge inventory. The parser accepts only profile/guideline/skill/proposal operations, strips secrets, requires guideline triggers, rejects protected control-plane/bypass content, and limits each batch. Existing `applyLearningOps` performs the final per-operation storage checks.
- ReAct schedules the service after successful turn completion with a 90-second timeout, tracks the provider usage under the `learning` source, and keeps plugin disposal/HMR aware of the in-flight background operation. No-signal turns skip model calls. Learning remains opt-in: manifest `enabled: true` or `VIBEHARNESS_SELF_LEARNING=1`; the manifest currently leaves it off by default.
- Tests cover parser rejection, signal-gated invocation, safe profile/guideline persistence, usage, background scheduling without delaying the user completion, and session usage totals.
- At the time of this iteration, remaining learning parity included outcome attribution, held-out recall, idle consolidation, progress/settings UI, and learned-skill discovery. The next iteration records which of those lifecycle pieces have since been implemented.

## Iteration — durable learning outcome attribution (2026-12-13)

- Revisited MeowCode's `LearningController.beginTurn/endTurn` instead of treating model learning as the whole feature. The runtime now starts a durable learning turn, attributes a user's next-turn correction to the prior recalled lessons, writes a bounded outcome record, and updates helped/hurt counters by user/project scope.
- ReAct records completed, failed, and aborted turn outcomes in its `finally` path. Holdout selection is deterministic by session and turn; holdout turns exclude tentative lessons and do not penalize recalled lessons for negative outcomes.
- Outcome logs retain only 500 records, so the turn index is also kept in the existing learning state file under a hashed session key. This prevents pruning or restart from resetting the experiment assignment and avoids putting raw session IDs in the watermark key.
- The lifecycle remains best-effort: storage/evaluation problems do not fail user tasks. Tests cover persistence, scope attribution, session isolation, and ReAct's completed lifecycle.
- Remaining: recover or expire attribution for a turn interrupted by process death; idle consolidation; progress/settings UI; learned-skill discovery/index. Broader MeowCode Agent parity and pixel-level GUI audit remain active.

## Iteration — skill discovery and prompt index (2026-12-13)

- Compared MeowCode `plugins/skills.ts` and `instructions.ts`: skill discovery priority is project-authored, project-learned, user-authored, then user-learned; same-name earlier entries win, retired learned skills are omitted, and `always: true` bodies are inlined with a per-skill cap.
- Added `context/Skills/skills.ts` and integrated its bounded index after learned preferences in workspace instructions. Project paths are workspace-relative; user skill paths are absolute so the Agent can retrieve the selected document.
- Extended `read` with absolute-path access only to the two user-owned skill roots (`.vibeharness/skills` and `.vibeharness/learning/skills`). It revalidates canonical roots per call and checks the resolved file remains inside the allowed root; arbitrary home files and symlink escapes remain denied. This keeps the index actionable without widening normal workspace access.
- Tests cover scope precedence, learned-vs-authored name collisions, retired filtering, always-on truncation, instruction injection order, user skill reads, and symlink containment. Built-in marketplace skills are not yet part of VibeHarness packaging; idle consolidation and learning settings remain separate gaps.
- Verification: `bun run build` passed; `bun run test` passed 611 / 0 / 2,423 across 106 files. The build guard confirmed no generated files under `src/`; Vite's existing ~503.79 kB JavaScript chunk warning remains.

## Iteration status — manual learning consolidation and settings (2026-12-13)

- MeowCode's learning settings are a lifecycle surface, not just an enable switch: users can inspect the learned profile, guidelines, skills, effect ledger, consolidate a completed session, manage learned skills, and clear learned state.
- Added an explicit `LearningService` API for bounded idle-mode consolidation, a read-only snapshot, enable control, skill delete/reactivate/rollback, and scoped clear. Consolidation uses the selected session transcript, configured `ModelProvider`, shared daily budget, existing safe-op parser, authored-skill precedence, and separate persisted `learning` usage attribution.
- The BFF now serves `/api/learning*`; the preference is persisted under the host config directory and injected into the Agent manifest before runtime startup. Desktop settings expose the controls and pass the selected session into manual consolidation.
- Service tests cover consolidation, usage, skill lifecycle, and disabled gating. A BFF integration test covers persisted preferences, snapshot, validation, missing sessions, and clearing.
- Build output remains under root `build/`; `assertSourceTreeClean.ts` must pass. This iteration does not close the wider MeowCode feature or pixel-level GUI parity audit.

## Study — staged-change commit message generation (2026-12-13)

- Reference behavior in `commit-message.ts`: make a separate model request with no tools, give it only recent subjects and staged diff data, bound the request by file/count/token limits, filter generated/lock noise, clean fences/JSON/thinking output, and retry only when the model yields no usable message. Generation must only populate a draft; committing remains an explicit user action.
- VibeHarness uses its existing `ModelProvider` contract and sends the selected session model. The utility-model abstraction has no shared reasoning-control fields, so the initial adapter preserves the reference's two output budgets but does not try provider-specific thinking overrides.
- Staged data comes from `git diff --cached`, never unstaged worktree text. The BFF rejects the request before a model call if no staged files exist. Model output and patch text are treated as untrusted input.
- Tests cover helpers, staged context, no-tool model request/retry, the no-staged rejection, and a successful BFF route using an injected generator; the test confirms the message is returned as a draft while the staged index remains unchanged. A real provider-backed desktop round trip remains open.
- Full `bun run test` passed 621 / 0 / 2,478 across 109 files. `bun run build` also passed and `assertSourceTreeClean.ts` confirmed there are no compiled outputs under `src/`.

## Study — safe recent context windows (2026-12-13)

- MeowCode's context tests show that a message-count window is not a simple array tail: all leading system messages are stable guidance, and an assistant tool-call message plus its tool results must remain one indivisible conversation unit.
- Both the Agent context plugin and SDK default context plugin previously sliced the last N messages directly. A cut through that unit could send a provider an unmatched tool call; a cut at the start could silently drop system messages.
- Added the reusable SDK function `selectRecentConversationMessages`. It returns the original list when it already fits, retains the leading system prefix, and backs the cut up to include a whole tool-call/result group. Both context managers use the same selector. Tests cover the helper and the concrete Agent plugin.
- This does not port the rest of MeowCode's large `context.ts` utility surface. Exact usage-anchor accounting, output-token clamping, breakdowns, context warnings, document/thinking estimation, and general tool-pair repair are still separate audit items. Provider-native compaction stays implemented through each provider's supported `compact` interface.
- Verification: focused context tests passed; `bun run build` passed and `assertSourceTreeClean.ts` found no generated files under `src/`. Full `bun run test` passed 625 tests / 0 failures / 2,482 expectations across 110 files.

## Iteration — compaction headroom reservation (2026-12-13)

- MeowCode's compaction trigger compares the configured soft ratio with the room left after reserving output and context headroom. VibeHarness previously used only `contextWindow * thresholdRatio`, so a high host ratio could delay compaction until the model had too little room for its next answer.
- The Agent compaction policy now uses the earlier of the configured ratio threshold and the remaining window after the larger of an 8,192-token output reserve or a 15%/16,000-token headroom reserve. The same calculation gates background summary warmup; its existing 95% hard skip remains.
- Added an integration test using a 100,000-token model window and a 95% configured threshold. It proves compaction begins at the reserved-headroom boundary rather than waiting until 95%.
- This only advances proactive compaction. It does not yet clamp each `ModelRequest.maxOutputTokens` to the exact remaining window; that needs model metadata and explicit host output-limit semantics rather than assuming every provider has the same output ceiling.
- Verification: focused window tests passed (15 / 0); full `bun run test` passed 626 tests / 0 failures / 2,483 expectations across 110 files. `bun run build` passed, and `assertSourceTreeClean.ts` confirmed no compiled output under `src/`.

## Iteration — per-request model output budget (2026-12-13)

- MeowCode's loop clamps every request's output allowance against estimated prompt tokens, tool definitions, the selected provider's context window, and configured output ceiling. VibeHarness already had `ModelInfo.maxOutputTokens` and provider request fields, but ReAct did not use them.
- ReAct now resolves and briefly caches selected model metadata, estimates the exact prepared request inputs (instructions, tool schemas, conversation text/metadata/images), and forwards a clamped `maxOutputTokens`. If even the model's minimum response allowance plus safety margin cannot fit, it emits `PromptTooLargeError` without calling the provider.
- DeepSeek exposes the 8,192-token default its adapter already sends. Custom OpenAI Responses model settings can declare `maxOutputTokens`, and that metadata flows through the provider and model router. Models without a declared output limit retain their existing provider behavior; ChatGPT subscription model metadata still does not expose a context/output ceiling, and exact usage-anchor accounting remains open.
- Verification: focused token-budget, ReAct, DeepSeek, OpenAI Responses, and provider-settings tests passed (49 / 0 / 179 expectations). Full `bun run test` passed 631 tests / 0 failures / 2,493 expectations across 110 files. Build and `assertSourceTreeClean.ts` passed; generated output stayed under root `build/`.

## Study — truthful context usage in the inspector (2026-12-13)

- Context usage has several possible meanings: a tokenizer estimate of the current transcript, the model's advertised context window, or the provider's usage report for one completed request. They must not be presented as interchangeable.
- Provider usage follows this repository's `Usage` contract: `inputTokens` excludes cached reads and writes, so total prompt tokens are `inputTokens + cacheReadTokens + cacheWriteTokens`. Keep the three buckets visible separately, but sum all three for context-window occupancy.
- The latest chat record must be returned separately from the bounded recent activity list so many tool/learning events cannot hide it. Preserve backward compatibility by treating `contextWindow` as optional in old usage files.
- MeowCode anchors provider input usage to the number of effective conversation messages covered by the request. The runtime then estimates only messages appended after that anchor; invalid anchors fall back to a complete local estimate. VibeHarness now persists the message count and a prefix hash, checks selected-model identity, and performs the same anchored tail estimate in the BFF.
- The fallback currently estimates serialized conversation messages only; it intentionally says it excludes system instructions and tool definitions. Full MeowCode parity still needs breakdown attribution, invalidation when prompt/tool policy changes, and compaction recommendation state.
- The earlier UI-only version failed to add the disjoint cache buckets and therefore understated total context occupancy when caching was enabled. The anchored implementation below corrects the total and exposes each bucket separately.

## Study — durable usage anchors and invalidation (2026-12-13)

- MeowCode stores provider input usage with the count of effective conversation messages covered by that request. Later tool results and user messages are estimated as a suffix rather than re-estimating the entire history.
- A count alone cannot detect a replaced or branched history with the same length. VibeHarness now stores a SHA-256 hash of the anchored message prefix and checks it on the BFF read path. The selected model is checked too when session metadata names one.
- Keep this implementation fingerprint private: validate and calculate with the persisted anchor, then omit the anchor count/hash from the session API summary.
- Write the anchor after the assistant response is appended. That way the persisted count covers the complete request/response boundary; subsequent tool results, steer messages, or turns form the suffix.
- If the prefix or model no longer matches, fall back to estimating conversation messages and do not show a context-window meter. That fallback omits system instructions/tool schemas and is explicitly labeled as a session-message estimate.
- Remaining gap: instructions, tools, and provider configuration can change without altering the session transcript. A reusable request fingerprint would be needed to keep an anchor valid across those changes and provide system/tool/message breakdowns.

## Study — workflow editor parity (2026-12-13)

- MeowCode's workflow canvas keeps the full canvas width and opens node settings as a closable overlay drawer. A permanently reserved inspector column changes the canvas composition and is a visible parity gap even when the underlying graph operations work.
- The reference node footprint is 288 × 80 px. Edge endpoints and fit-to-nodes calculations use the same dimensions, so the rendered card and geometry constants must change together.
- VibeHarness retains its existing node/edge editing fields and selection state, but uses a floating inspector on selection and closes it by clearing local and parent selection. The drawer remains absent with no selected node or edge.
- Verification: `bun run build` passed, including GUI typecheck/build and the source-tree output guard. `bun run test` passed 632 / 0 / 2,499 across 110 files. Pixel comparison in a live desktop window remains necessary; this slice does not complete workflow editor parity.

## Iteration — workflow node card parity (2026-12-13)

- Reference node cards use a 288 × 80 footprint with a leading type icon, name/id line, type chip, description, role ordinal, and optional gate failure behavior. VibeHarness had matching dimensions but rendered three generic text rows.
- Ported those card information layers using VibeHarness labels, role data, and existing workflow edges. Role instances now show per-role ordinals, terminal tiers are identified from the graph, and gate failure policy is visible on the node.
- Kept native VibeHarness interaction state and its existing workflow schema; no MeowCode branding or package dependencies were introduced.
- `bun run build` passed and the source-output guard found no generated files under `src/`. Run the full suite before committing this iteration. Live screenshot comparison remains open, along with more of the editor parity checklist.

## Iteration — restore built-in workflow templates (2026-12-13)

- MeowCode's reset action requests a server-provided seed rather than maintaining a second copy of default graphs in the UI. It marks the editor dirty; the user chooses when to save the restored graph.
- Added `GET /api/workflow?profile=...&seed=true` for built-in profiles. It returns the canonical Agent seed without reading or overwriting the saved workflow. Custom profiles have no implicit seed and are rejected by this endpoint.
- Added a toolbar restore action that replaces the local graph, clears selection/connections, refits the canvas, and explains that saving is still required. It is disabled for custom profiles.
- The BFF integration test verifies seed content, confirms the stored edited profile remains unchanged, and rejects custom-profile seed requests. `bun run test` passed 632 / 0 / 2,505 across 110 files; build and the source-tree output guard also passed. Vite retains the existing >500 kB bundle warning.

## Study — workflow editor save state (2026-12-13)

- MeowCode marks the save action when the graph is dirty and keeps a small unsaved indicator visible until save succeeds. This matters because reset is intentionally a local draft operation and graph edits must not look persisted prematurely.
- VibeHarness now tracks graph mutations across node edits, gate bindings, edge changes, deletion, and node movement; a successful profile load/save clears the dirty state. Reset marks the canonical seed as dirty and leaves persistence to the explicit Save action.
- This state is UI-only and does not change the Agent runtime or workflow file until PUT. `bun run test` passed 632 / 0 / 2,505 across 110 files; GUI build and the `src/` output guard passed. The existing Vite chunk-size warning remains.

## Study — gate editor semantics (2026-12-13)

- Comparing the editor field-by-field exposed two mismatches: the reference binds exactly one closing role per gate, and an empty failure policy means retry/rework the current workflow tier. VibeHarness displayed multi-select chips even though its update function replaced the previous binding, and it rendered the implicit retry policy as `block`.
- Replaced the misleading gate-role chips with the reference single-select and added an explicit unbound option. The failure-policy select now shows the runtime's actual default and can restore it by clearing the field.
- This keeps graph edges as the source of truth: one `gate-role` edge is maintained per gate, and runtime `onFail` semantics are unchanged. `bun run test` passed 632 / 0 / 2,505 across 110 files; build and the `src/` generated-output guard passed.

## Study — editable workflow node identifiers (2026-12-13)

- The reference editor lets users rename the root Agent and tier IDs. A rename must update graph endpoints atomically so connected edges do not become dangling; selection must follow the new ID.
- Added ID controls for those same node types. Local graph updates keep `node.id` and `node.data.id` synchronized, rewrite edge sources/targets, preserve selection, and reject duplicate or empty IDs before save.
- Extended the workflow BFF integration test to save and reload a renamed tier plus its rewired incoming edge. `bun run test` passed 632 / 0 / 2,507 across 110 files; build and the `src/` generated-output guard passed.

## Study — instruction source fingerprints (2026-12-13)

- MeowCode checks a lightweight source signature once per loop iteration and reloads assembled instructions only when the active session or source signature changes. This preserves stable prompt-prefix bytes while allowing in-session edits to take effect.
- VibeHarness had been rebuilding workspace instructions on every ReAct iteration. Added a per-runtime loader cache with stat signatures for direct guidance files, ancestor AGENTS.md, referenced workspace includes, and the rules, skills, memory, and learning inputs that feed the prompt. Directory traversal is sorted and bounded; symlinks are recorded but only followed inside the workspace.
- Tests verify stable signatures, invalidation for included and nested rule changes, and actual prompt refresh after an included file edit. The signature only invalidates the cache; it never replaces existing loader realpath/access checks.
- Focused instruction tests passed 9 / 0 / 35; full `bun run test` passed 634 / 0 / 2,516 across 110 files. `bun run build` passed and confirmed no generated files under `src/`.

## Integration — instruction edits take effect inside a ReAct turn (2026-12-13)

- Exercised the complete iteration boundary: the first model response calls a workspace tool that edits `AGENTS.md`; ReAct asks the same cached instruction provider on the next iteration; the second model request must contain the new rule and omit the old text.
- This verifies the actual behavior behind source-signature caching, beyond testing the loader in isolation. The test injects a temporary home directory and cleans its workspace after runtime disposal.
- Focused ReAct tests passed 31 / 0 / 116; full `bun run test` passed 635 / 0 / 2,519 across 110 files. Build and the `src/` generated-output guard passed.

## Iteration — tier gate-sequence controls (2026-12-13)

- MeowCode's tier inspector edits the tier-to-gate membership directly with gate chips and shows the resulting execution order. VibeHarness previously required starting a graph connection and selecting a target to include a gate.
- Added the same direct membership controls. The selected tier displays its ordered gate list; toggling a gate adds/removes only that tier's `tier-gate` edge, and new edges get an order after the current maximum to avoid duplicate order values after removals.
- Existing edge selection/order editing remains available for precise reorder operations. The graph document remains the persisted source of truth.
- `bun run test` passed 635 / 0 / 2,519 across 110 files. GUI build and the `src/` generated-output guard also passed.

## Iteration — align server and desktop domain layout (2026-12-13)

- Kernel's organizational convention should apply to the application layers too: PascalCase folders name domains, lower camel case files name implementations, and each domain's tests stay beside the implementation. Domain `module.ts` files provide the host-facing integration surface; app entrypoints should wire these surfaces rather than import scattered internals.
- Grouped desktop feature code under `Chat`, `Workspace`, `Workflow`, `Subagents`, `Settings`, `Plugins`, `Automations`, and `Learning`, with a `module.ts` per domain. Moved session search row helper/test from kernel to desktop Chat because it is presentation shaping, not context storage. Renamed legacy `models`, `renderer`, and `browser` folders to `Models`, `Renderer`, and `Browser` and updated their entrypoint imports.
- Grouped server services and their unit/integration tests under `Approvals`, `Runtime`, `Sessions`, `Automations`, `Workspace`, `Git`, `Learning`, and `Workflow`. Added host-facing module surfaces for reusable broker, run-tracking, session-title, and scheduler services; route integration tests now live beside their domains. `server.ts` remains the HTTP host and route dispatcher, so route-handler extraction is still a follow-up structural task.
- Updated test project file lists and moved relative imports with the files. `bun run test` passed 635 / 0 / 2,519 across 110 files; build includes GUI compilation and confirmed no compiled output under `src/`. The existing Vite chunk-size warning remains.

## Iteration — video inspection tool (2026-12-13)

- MeowCode's `read_video` avoids uploading an entire video: `meta` uses ffprobe only, `storyboard` creates one nine-frame 3×3 JPEG, and `frames` extracts up to four requested timestamps. The latter two return normal image attachments, and must be rejected before rendering when the selected model is text-only.
- Implemented the same modes as `tools/VideoTool/video.ts` + `videoTool.ts`. The utility uses argv-based process spawning, a 120-second bound, capped stdout/stderr, abort propagation, a 4 GB source ceiling, a bounded JPEG output, and unique OS temp directories cleaned in `finally`. It uses `resolveWorkspacePath` to reject traversal, symlinks escaping the workspace, and protected Agent files.
- Added `read_video` as a task tool to the Agent manifest. Its ToolProgram is visible through SpecTool and lets EnhanceTool tighten the exact-frame limit from four to one without changing protected limits or enabling arbitrary commands. A provider capability check prevents wasting frame extraction when vision is unavailable.
- An injectable `VideoProcessRunnerToken` keeps process behavior testable without depending on a machine's ffmpeg installation. Tests cover parser, metadata, storyboard/frame output, cleanup, missing ffmpeg, bad timestamps (rejected before probing), model capability, protected paths, symlink inputs, and Spec/Enhance behavior. The SpecTool inventory test was extended so it fails if any task tool lacks a ToolProgram.
- Focused tests passed 8 / 0 / 54; `bun run test` passed 643 / 0 / 2,578 across 111 files. The build and source-tree output guard passed. Vite's existing >500 kB chunk warning remains; actual ffmpeg binary compatibility still needs a manual smoke check on supported desktop platforms.

## Iteration — provider fallback (2026-12-13)

- MeowCode retries the selected provider first, then may switch models only for timeout, rate-limit, server/network failures before any user-visible output. It bounds a turn to two fallback hops and 45 seconds; cancellation, auth/request errors, context overflow, and streamed output must keep the original failure path.
- Added reusable `ModelFallbackPolicy` and `ModelFallbackPolicyToken` to the model contracts. Runtime owns eligibility, hop/time limits, attempted-model tracking, and emits a typed fallback event; the provider router supplies ordered candidates filtered for context/output limits, tool support, vision, and native web-search support.
- ReAct carries the selected fallback model into later requests in the same turn, updates model metadata/cache attribution, persists usage against the actual provider model, and surfaces a concise desktop event. Fallback stays disabled by default and can currently be toggled dynamically with `VIBEHARNESS_PROVIDER_FALLBACK=true`.
- Tests cover same-provider retries before switching, hop limits, no switching after streamed output, provider candidate capability filtering, and a complete ReAct turn after a transient provider failure. `bun run build` passed; `bun run test` passed 648 / 0 / 2,591 across 111 files; the source-output guard passed.
- Remaining parity: there is no settings/BFF control for fallback or per-model fallback ordering yet; the policy only runs when a turn has a concrete selected model ID; provider switch/resume behavior with real credentials and stream failures still needs a manual smoke check. Overall MeowCode Agent and pixel-level GUI parity remain active.

## Iteration — live provider fallback setting (2026-12-13)

- MeowCode exposes provider fallback as a server-owned runtime switch, persists the user's preference, and applies changes to active runtime instances without a restart. VibeHarness's prior environment-only gate could not meet that interaction contract.
- Added an optional `setEnabled` control to the generic `ModelFallbackPolicy` contract. The provider router keeps a mutable policy state, while the BFF owns persistence at `VibeHarness/provider-fallback.json`; the setting page reads/writes the BFF endpoint and never mutates process environment.
- The BFF loads the saved value before serving requests, so the policy starts with the persisted state after restart. Writes use a unique same-directory temporary file and atomic rename. Invalid JSON falls back to the environment default; invalid API payloads are rejected without changing live state.
- Provider domain files and tests live under `src/server/Providers`; the desktop control is grouped under `Settings/ProviderFallback`. The route integration test checks default-off, live GET/PUT, invalid input, disk persistence, and restart restoration.
- Focused API/router tests passed 3 / 0 / 10; `bun run build` passed and the source tree guard found no generated files under `src/`. Full `bun run test` passed 649 / 0 / 2,597 across 112 files, including test type-checking and source-tree validation. The GUI bundle warning remains.
- Remaining fallback parity: explicit provider fallback ordering, per-provider enable/disable and richer failure-reason fidelity; full Agent and GUI parity remain active.

## Iteration — isolate provider BFF routes (2026-12-13)

- Keeping provider persistence in `server/Providers` while leaving its GET/PUT behavior inside `server.ts` still made the route entrypoint own domain details. Extracted the provider fallback route handler into `Providers/providerFallback.ts`; `server.ts` now delegates and returns when the domain handler claims the path.
- The shared JSON body/response boundary moved to `server/Http/http.ts`, keeping the 1 MiB cap and object-only payload validation reusable across BFF domains. Tests cover empty/object input, invalid top-level JSON shapes, size bounds, plus the provider HTTP integration/restart path.
- Focused Http/Providers tests passed 3 / 0 / 10; full `bun run test` passed 651 / 0 / 2,601 across 113 files, and `bun run build` passed with no compiled output under `src/`. The GUI bundle-size warning remains.
- Continued the same extraction by moving Provider profile list/discovery/save/delete routes to `Providers/providerRoutes.ts`. Response shaping stays inside the domain and returns only `hasApiKey`, never the credential; its BFF integration test uses an isolated encrypted settings store and verifies the lifecycle and invalid discovery input.
- Provider route integration test passed 1 / 0 / 10. The fresh full `bun run test` passed 652 / 0 / 2,611 across 114 files; build/type checks and the `src/` output guard passed. Vite continues to warn that the GUI JS chunk exceeds 500 kB.

## Iteration — isolate learning BFF routes (2026-12-13)

- `server/Learning` previously contained only its integration test while `server.ts` owned all of the learning API behavior. Moved the setting toggle, snapshot, manual consolidation, usage attribution, skill lifecycle, and clear operations into `Learning/learningRoutes.ts`, exposed through its domain `module.ts`.
- The dispatcher passes only the active runtime and the learning settings path. Persistence still uses an atomic same-directory replacement; model attribution and usage are handled at the route boundary just as before.
- Existing integration coverage verifies default/off state, live setting updates, restart restoration, invalid setting values, item snapshot, clearing, and missing-session rejection. Full `bun run test` passed 652 / 0 / 2,611 across 114 files, including type checks, GUI build, and the `src/` output guard. Vite's >500 kB JS chunk warning remains.

## Iteration — Git BFF domain extraction (2026-12-13)

- Moved the `/api/git/*` handlers from the central server dispatcher into `src/server/Git/gitRoutes.ts`; `module.ts` is the domain entry point. The handler receives the workspace root and narrow model/session callbacks rather than owning the Agent runtime.
- Kept Git operations in the existing Agent service and preserved request validation, staged-only commit-message generation, and draft-only response behavior.
- Added a server integration check for status → stage → staged diff; all Git BFF route tests passed 3 / 0. `bun run build` passed, including GUI build and the guard confirming there are no compiled artifacts in `src/`.
- Remaining: continue extracting server route domains and verify desktop parity against MeowCode; this does not complete the overall port.

## Iteration — Workspace BFF domain extraction (2026-12-13)

- Workspace identity, file listing, and file reading were still inline in `server.ts`, even though checkpoint and watcher behavior already belonged to the `Workspace` domain. Moved these three routes to `Workspace/workspaceRoutes.ts` and exposed them from `Workspace/module.ts`.
- The route boundary receives the resolved workspace root and the display path separately, retaining the prior API response while keeping filesystem operations scoped through the Agent workspace helpers.
- Added HTTP integration coverage for workspace identity, browsing, reading, and traversal rejection. `bun run test` passed 654 / 0 / 2,624 across 115 files; the build and `src/` output guard passed. The existing Vite bundle-size warning remains.
- Remaining: workflow, automation, and session routes still make `server.ts` a large dispatcher; Agent feature parity and pixel-level desktop parity remain in progress.

## Iteration — Workflow BFF domain extraction (2026-12-13)

- Workflow architecture, session selection, profile CRUD, role/tool discovery, and graph read/save handlers were inline in the server dispatcher. Moved them to `Workflow/workflowRoutes.ts` and exposed them through `Workflow/module.ts`.
- The route module owns workflow-specific validation and response shaping; it receives the existing AgentRuntime and workspace root. Existing API behavior, active-run selection rejection, profile reload, and tool-surface filtering are retained.
- The Workflow HTTP integration test still passes all profile, graph, role/tool, and validation scenarios. Full `bun run test` passed 654 / 0 / 2,624 across 115 files; build and the `src/` output guard passed. Vite's existing chunk warning remains.
- Remaining: automation and session APIs are still inline, alongside broader Agent/GUI parity work.

## Iteration — Session read and recovery BFF extraction (2026-12-13)

- Session listing, search, export, child-run history, checkpoint list/restore, and session detail recovery were embedded in the top-level dispatcher. Moved those related paths to `Sessions/sessionReadRoutes.ts`; `Sessions/module.ts` remains the public domain barrel.
- Session detail recovery still owns partial-response reconciliation, interrupted-turn recovery, compaction/queue history, trace/model metadata, and usage summary assembly. Checkpoint restore keeps the active-run and mutation lock and emits the same workspace event.
- Expanded the existing HTTP integration test to exercise session search and Markdown export. Focused session/checkpoint tests passed 3 / 0 / 61; full-suite verification is pending for this iteration.
- Remaining session mutation and live-run routes still reside in `server.ts`; Agent feature parity and GUI pixel parity remain active.

## Iteration — Session mutation BFF extraction (2026-12-13)

- Session creation, branching, selected-model changes, title edits, and deletion were still inline in `server.ts`. Moved these routes to `Sessions/sessionMutationRoutes.ts` and exposed them through the existing Sessions module.
- Kept existing active-run/mutation conflict checks, model/title validation, branch metadata inheritance, delete cleanup, and optional replacement-session creation. Live Steer and streamed run lifecycle remain separate routes.
- Focused session HTTP tests passed 2 / 0 / 55; `bun run build` and the `src/` output guard passed. Full-suite verification is pending.
- MeowCode still has unported MCP lifecycle/configuration and packaged skill discovery; these are feature gaps rather than route-organization tasks and are next in the capability audit.

## Iteration — MCP transport and runtime integration (2026-12-13)

- Reference audit: MeowCode MCP is a lifecycle-managed plugin with stdio and Streamable HTTP transports, user/project config precedence, dynamic JSON Schema tools, reconnect/reload, per-call approval, image outputs, and OAuth. Provider web search is a separate capability and does not replace MCP.
- Added the MCP SDK client, remote tool registration in the live ToolCatalog, remote schema forwarding, schema description bounds, image/text result mapping, server status, config layering at `~/.vibeharness/mcp.json` and `<workspace>/.vibeharness/mcp.json`, environment-variable expansion, and config reload. Remote implementations stay remote; their ToolProgram only permits bounded timeout changes and Spec exposes the remote schema/state.
- Follow-up architecture correction: MCP transport/config/lifecycle/types live in the separate `src/kernel/mcp` domain. `src/kernel/tools/MCPTool` contains only the generic adapter from an MCP tool definition/result to the ordinary Tool contract; `tools/module.ts` exports that adapter but does not own MCP server management.
- Added `/api/mcp` and `/api/mcp/reload`, plus a desktop Connections panel with status, config paths, a JSON example, and reload action. Config status responses do not expose literal environment/header values. MCP calls use the existing host approval callback; this first slice asks for approval on each MCP invocation.
- Important integration finding: plugin source bundles are emitted under root `node_modules/.vibeharness-cache` with external packages left unresolved. The MCP SDK therefore must also be a root dependency so cached ESM imports resolve; declaring it only in the `src/kernel` workspace caused existing harness/server integration tests to fail.
- Added tests for remote schema preservation, ToolProgram validation/evolution, execution results including images, dynamic registration/spec/reload/disposal, missing environment, partial registration rollback, layered config, and HTTP status/reload redaction. Full `bun run test` passed 659 / 0 / 2,664 across 118 files. Build and `src/` output guard passed; Vite still reports the existing >500 kB JS chunk warning.
- Still open against MeowCode: OAuth and `needs_auth`, UI-based server CRUD, richer connection lifecycle events/reconnect tests, output/transport edge-case parity, built-in/packaged skill discovery, and skill browsing UI. This slice is not MCP parity.
- Reference naming check: MeowCode explicitly uses `Skills` (`plugins/skills.ts`) for reusable Markdown procedures. Keep that source-aligned name while separating discovery/index/lifecycle from Tools; avoid inventing a replacement label without a concrete semantic reason.

## Iteration — packaged Skills and read-only browser (2026-12-13)

- Compared the reference skill discovery/index and its input picker boundary. VibeHarness already had project/user/learned indexes, `always` inlining, on-demand `read`, learning lifecycle, and path protections; the concrete gaps were packaged built-in discovery and browsing authored/built-in entries.
- Added optional `VIBEHARNESS_MARKETPLACE_DIR` / `VIBEHARNESS_BUILTIN_SKILLS_DIR` resolution with a repository-resource fallback, passed the resolved root through the Agent manifest into instruction loading and the existing `read` plugin, and included it in instruction cache signatures. Discovery precedence remains project-authored → project-learned → user-authored → user-learned → builtin, first name wins.
- Added `/api/skills` as a read-only source-aware list/detail endpoint and a desktop Settings browser. Detail requests select by discovered name instead of arbitrary file path and cap returned Markdown; the model still uses `read` for its normal on-demand access. No separate `SkillTool` was added.
- Tests cover builtin precedence, prompt index refresh after builtin edits, safe builtin `read`, and BFF list/detail behavior. Focused tests passed 28 / 0 / 110; full `bun run test` passed 663 / 0 / 2,679 across 119 files. Build and `src/` output guard passed; the existing Vite bundle-size warning remains.
- Still open against MeowCode: its chat-input `/` selector and installation/authoring flow are not ported. Builtin scanning is implemented, but this repository does not yet ship a marketplace resource set.

## Iteration — scoped MCP configuration management (2026-12-13)

- MeowCode's local MCP configuration lifecycle translates to scoped configuration CRUD, enabled-state changes, a sanitized installed list, and runtime reload. Marketplace ownership/install markers are marketplace-specific and are not fabricated for local entries.
- Added user and workspace create/update, enable/disable, and delete routes. Workspace entries override user entries; both scopes appear in the list with the active entry identified. API responses expose environment/header key names but never values, and remove URL userinfo/query/hash from displayed endpoints.
- Added schema-validated atomic config writes using the existing path/symlink guard. Omitted credentials and args are preserved on edit; explicit key removal and argument clearing are supported. Desktop Settings can add/edit stdio and Streamable HTTP servers and manage scope/timeout/secrets without displaying saved secret values.
- Config tests verify update preservation/removal; BFF integration tests cover create → redacted list → enable → delete. Focused tests passed 6 / 0 / 34; `bun run build` passed and confirmed no compiled output under `src/`. Full-suite verification is pending.
- Remaining MCP gaps: OAuth/`needs_auth`, reconnect race/event coverage, and HTTP transport/error/output parity. These routes do not implement Marketplace install/uninstall lifecycle.

## Design correction — extension marketplace vs runtime composition (2026-12-13)

- Source review of `.references/MeowCode/src/plugins/{types,registry,loader}.ts`, `src/server/marketplace.ts`, and `desktop/src/components/marketplace/{MarketplaceNav,MarketplaceBody}.tsx` shows two distinct layers. The plugin runtime loads developer extensions that register tools/hooks/commands/RPC/storage/UI under declared permissions; the marketplace separately discovers bundled entries, installs/uninstalls or imports extension files, records ownership markers, and joins installed entries with runtime descriptors for status/toggles.
- The marketplace UI has extension-type tabs (`plugins`, `skills`, `mcp`) and source channels (`official`, `community`, `mine`), plus search/import/refresh/author actions. The installed plugin rows and installable marketplace cards are not the same list.
- VibeHarness `src/client/desktop/Plugins/pluginView.tsx` currently displays `ReloadManagerToken.list()` from the Agent bundle. Those are internal `@vibeharness/agent.*` runtime composition modules, not user-installed extension packages, and must not be presented as the plugin market shown in the reference.
- Next implementation must keep runtime composition diagnostics separate, introduce the actual extension loading/permission/lifecycle boundary and marketplace data/install lifecycle, then connect the existing Plugins screen to those extension records. Do not seed fake catalog entries or conflate MCP/Skills config management with the package registry.

## Capability slice — local extension host and marketplace boundary (2026-12-13)

- Re-read MeowCode `src/plugins/{types,registry,loader}.ts`, `src/server/marketplace.ts`, and `desktop/src/components/marketplace/{MarketplaceNav,MarketplaceBody}.tsx`. Extension code and catalog records are separate: a catalog item is installable metadata/artifact; an extension is a loaded package with lifecycle-owned registrations.
- Added a reusable VibeHarness extension manifest and loader under `src/kernel/extensions/{Manifest,Runtime}`. The lowercase kernel domain root follows the repository's kernel naming rule; responsibility subfolders contain camel-case implementation files and `.test.ts` integration tests. Discovery checks configured roots, stable precedence, exact directory/manifest IDs, supported entry file types, canonical paths, symlinks, and manifest permission shape. Extension modules are not imported during discovery.
- Added `ExtensionHost`: local extensions activate only after an explicit host request, can be disabled/re-enabled through `AgentRuntime`, and register task tools only. The loader rejects meta-surface tools and requires each extension tool to implement `ToolProgram`; tool registrations are owned by the extension lifecycle and operation lease.
- The server scans workspace and user extension directories and exposes list/refresh/toggle endpoints. The desktop now distinguishes installed extensions from runtime bundle composition, shows official/community/mine channels, and confirms before executing extension source.
- The BFF routes live in `src/server/Extensions`; their integration test covers discover → enable → disable, and confirms host filesystem paths are not returned to the renderer.
- Verification in this slice: `bun run test` passed 675 / 0 across 123 files; build, GUI typecheck, and source-tree output guard passed. Extension tests cover lazy loading, registration/disposal/re-enable, BFF lifecycle, precedence, and path/permission rejection.
- Remaining marketplace work is explicit: no official/community catalog resource or remote index, install/import/uninstall flow, durable enable state, extension HMR, skills/MCP marketplace category tabs, detail pages, or icon/card catalog is connected yet. The official/community channels intentionally show an unconfigured empty state; no fake entries are seeded. The old `/api/plugins` route remains runtime-composition diagnostics and is not used for marketplace rows.

## Capability slice — manual extension import and managed uninstall (2026-12-13)

- Source review of MeowCode `marketplace.ts` and `ManualImportDialog.tsx`: imports are explicit user-selected files/directories, recorded with ownership markers, and uninstall removes only items owned by the marketplace. Plugin code is warned before it is activated.
- Added a native Electron file/directory picker through a sender-validated IPC call. The server copies selected VibeHarness entry files or extension directories into the user extension root via a staging directory; it skips `.git`/`node_modules`, rejects symlinks, validates the resulting manifest/entry, normalizes safe IDs, blocks collisions with workspace/user packages, and records a managed marker.
- The “我的” panel can now show imported entries, enable them after a confirmation, and remove only marked imports. Removal first verifies ownership, disables the runtime plugin (waiting for lifecycle operations), then deletes only the fixed extension directory and marker. Unmarked local packages cannot be removed through the marketplace endpoint.
- Focused extension/API tests passed 7 / 0; `bun run build` and the source-output guard passed. Full `bun run test` passed 677 / 0 / 2,744 expectations across 124 files.
- Keep the extension domain root lowercase (`extensions`); group implementation under responsibility folders (`Manifest`, `Runtime`) and keep implementation files camelCase with `.test.ts` tests.
- MeowCode marketplace source review: marketplace item types are `plugin`, `skill`, and `mcp`; channels are separate from types (`official`, `community`, plus third-party skill sources and `mine`). The body combines catalog entries with live plugin descriptors and all configured MCP servers. VibeHarness currently has only the local extension lifecycle here; Skills and MCP remain separate settings screens, and official/community channels are explicit empty states.
- Next parity slice should establish typed catalog/install ownership across plugin, skill, and MCP entries before filling catalogs or wiring marketplace actions. Keep VibeHarness extension API v1/ToolProgram validation as its own compatibility boundary; do not load MeowCode API v2 plugin code as if compatible.
- Official catalog slice: copied the reference's complete `resources/marketplace` bundle (2,860 files, 47,149,531 bytes); its checked-in index contains 168 Skills, 10 MCP entries, and 8 plugins. The server loads this resource from the project root, exposes typed list/detail/install/uninstall routes, installs Skills under the user VibeHarness skills root, and merges MCP entries into the existing MCP config with managed ownership markers. Marketplace installs refuse to overwrite unmanaged local Skill/MCP configuration.
- Desktop now has the three reference categories. Skills and MCP show official bundle cards, icon assets, markdown detail, installation state, and owned uninstall; MCP install requires confirmation and triggers an MCP runtime reload. The plugin page merges official bundle cards with local extensions. MeowCode API v2 plugin code is visibly non-installable until its capability/runtime contract is ported.
- Verification: `bun run test` passed 683 / 0 / 2,773 expectations across 126 files; build/type checks and the source-tree compiled-output guard passed. Existing Vite chunk-size warning remains.
- Remaining marketplace parity: official plugin runtime compatibility, community catalog client and submissions, third-party SkillHub/ClawHub sources, locally authored/unmanaged Skills and MCP in the “mine” channel, OAuth and secure credential entry, and install/detail parity for all item types.
- This is VibeHarness's own plugin API (current manifest API v1 with ToolProgram-backed task tools), not a loader for MeowCode API v2 code. The reference's wider hook/command/RPC/UI/storage/prompt plugin permissions, durable enable settings, HMR, and official/community install cards remain to be ported.

## Community catalog port — 2026-12-13

- Re-read MeowCode `src/server/marketplace-community.ts` and `desktop/src/components/marketplace/MarketplaceBody.tsx`. The community source is a separate GitCode tree/blob catalog, not a label over the official index. It enumerates `skills/<id>`, `plugins/<id>`, and `mcp/<id>`; validates item metadata, deduplicates against official entries, caches for ten minutes, supports explicit refresh, and returns Skill Markdown and icon blobs.
- Added `src/server/Marketplace/Community/Catalog/communityCatalog.ts` with the source adapter, bounded/retried fetches, metadata and path checks, bounded concurrency, memory/disk cache fallback, official duplicate exclusion, Skill detail extraction, and data-URL icons. Its `.test.ts` lives beside it under the responsibility folder. Added `/api/marketplace?channel=community` and channel-specific detail routing.
- Desktop Skills/MCP catalogs and Plugin page now read the real community channel, show real entries and filter plugin catalog entries with search. Community TypeScript plugins remain disabled because their source targets MeowCode's plugin API and would otherwise be executed without a compatible permission/lifecycle port.
- Verification: `bun run test` passed 688 / 0 / 2,784 expectations across 127 files; `bun run gui:check` passed. The test run also built the GUI and passed `assertSourceTreeClean`; Vite still reports the existing >500 kB chunk warning.
- Community Skills now install through sibling staging directories with atomic activation, rollback, and collision rejection for unmanaged files. Community MCP config merges through the existing validated MCP config API, records a marketplace ownership marker, and the BFF reloads the MCP manager after installation. The shared marketplace uninstall route removes only marked entries.
- Open: community plugin permission/API migration, community submissions/auth, third-party SkillHub/ClawHub, and “mine” aggregation. Community plugins stay non-installable until the VibeHarness manifest, capability, and permission review flow can safely load them; do not claim full marketplace parity.

## Iteration — third-party SkillHub and ClawHub catalog (2026-12-13)

- Re-read MeowCode's third-party marketplace server, tests, and desktop marketplace body before implementing. The reference uses separate upstream adapters: ClawHub cursor pagination and native-only search filtering; SkillHub page-number pagination and its `code: 0` response envelope. Search is upstream, and source failures are reported independently so one unavailable catalog does not hide the other.
- Added provider adapters and bounded HTTP helpers under `src/server/Marketplace/ThirdParty/Catalog`, with provider-specific code in `Providers/`. IDs use stable `clawhub-` / `skillhub-` prefixes so they work as Windows directory names. First-page metadata is cached for ten minutes; source icons are same-origin, MIME-checked, and capped at 512 KiB.
- Third-party Skills install through a staged same-directory directory swap. The manifest requires `SKILL.md`, bounds file count and size, rejects unsafe Windows/POSIX paths, verifies advertised SHA-256 values, and refuses to overwrite a directory without a VibeHarness marketplace ownership marker. Failed downloads leave no partial target; a failed activation restores the previous managed directory.
- Added BFF list/detail/install endpoints, reused the existing ownership-checked uninstall route, and added source filtering, upstream status, remote search, icons, details, and provider cursor paging to the Skills marketplace view. Third-party catalogs are Skills-only; MCP remains a separately managed category.
- Tests cover partial upstream failure, native ClawHub search filtering, pagination without re-fetching exhausted sources, checksums, unmanaged collision refusal, and an HTTP detail/install/uninstall lifecycle. Focused suite passed 7 / 0. Full `bun run test` passed 695 / 0 / 2,817 expectations across 128 files after the pagination regression test.
- Still open: third-party catalog UI parity needs visual comparison; third-party update/reinstall UX and icon/search edge cases need more source-aligned coverage; official plugin runtime compatibility, community submissions, and “mine” aggregation across authored Skills/MCP/extensions remain incomplete. This is one capability slice, not completion of the MeowCode port.

## Reference audit — Marketplace “mine” channel (2026-12-13)

- Re-read MeowCode `marketplace.ts` (`mineList`) and the `MinePage` / `MarketplaceBody` join. “Mine” is specifically manual ownership-marker data, not every item in the remote catalog: Skill markers join discovered user Skills; plugin markers join runtime descriptors; MCP markers join configured servers and then runtime statuses. Missing marked targets stay visible with a `missing` status so users can clean them up.
- VibeHarness currently has three separate ownership paths: marketplace markers for catalog Skills/MCP, `manual-plugin-*.json` markers for imported extensions, and scoped MCP configuration for user/workspace servers. The Skills/MCP Marketplace `mine` filter only sees entries present in the currently selected catalog; plugin imports are shown in the separate Extensions page.
- Porting constraint: do not make every workspace-authored Skill removable just because it was discovered. A faithful unified channel needs an explicit ownership source for manual Skill imports, needs to join extension descriptors and configured MCP status, and must keep removal limited to VibeHarness-owned markers. This is the next focused slice after third-party catalog work.

## Iteration — ownership-led Marketplace “mine” listing (2026-12-13)

- Implemented `Marketplace/Mine/managedEntries.ts` so the Skills/MCP “mine” channel reads VibeHarness marketplace ownership markers directly; it no longer relies on whichever official/community/third-party catalog is currently selected or reachable.
- Marker entries are joined against actual local Skill files and user MCP config. Missing owned items remain visible, and uninstall stays on the existing marker-checked route. Skill detail reads are limited to a marked ID and reject symlinked/escaping Skill directories.
- Added route handling for `/api/marketplace?channel=mine` and managed Skill detail, connected the Skills/MCP catalog UI to it, and added symlink, missing-target, marker-join, and third-party install → mine → detail → uninstall coverage.
- Verification: `bun run test` passed 697 / 0 / 2,821 expectations across 129 files; this includes production build, GUI typecheck, and the source-tree output guard. The existing Vite >500 kB chunk warning remains.
- Scope boundary: this aggregates market-owned Skill/MCP items, not every authored workspace Skill or hand-edited MCP server. MeowCode's manually imported Skill/MCP ownership flow and unified extension/Plugin section still require explicit VibeHarness ownership/import parity; do not imply full MinePage parity.

## Iteration — manual MCP ownership in “mine” (2026-12-13)

- Extended the ownership-led mine listing to MCPs explicitly created through VibeHarness' scoped MCP configuration API. The server records a separate `manual-mcp-<id>.json` marker only for a genuinely new MCP; edits to existing hand-written configs and marketplace-owned MCP entries are not claimed.
- Mine entries join the marker's user/workspace scope with current config and runtime status. The existing scoped MCP delete route removes its marker only when the requested scope matches, so stale/other-scope ownership is retained safely. Renderer responses still expose no credentials; displayed status includes only connection state, tool count, and missing environment variable names.
- Integration coverage now exercises create → mine listing → scoped delete → disappearance, alongside marker scope, corrupt marker, missing target, and symlink cases. Full `bun run test` passed 699 / 0 / 2,832 expectations across 130 files; GUI build and the source-tree compiled-output guard passed. The existing Vite bundle-size warning remains.
- Remaining MinePage parity: explicit Skill import/ownership flow, one integrated extension/plugin section, an add-MCP action inside this view, and runtime reconnect/authorization interactions. Existing settings MCP CRUD remains the way to add a manual MCP; the mine page can now display and remove VibeHarness-owned MCPs.

## Iteration — manual Skill import in “mine” (2026-12-13)

- Re-read MeowCode `marketplace.ts` (`mineList`, `manualImport`) and `desktop/src/components/marketplace/MinePage.tsx`. The source treats “mine” as explicit manual ownership: a Skill import copies a selected directory or `SKILL.md`, writes an ownership marker, joins the installed state, and lets the owner inspect/remove it. It does not claim every discovered Skill.
- Added a desktop-native file/directory chooser and `/api/marketplace/skills/import`. Server import rejects unsafe IDs, pre-existing targets/markers, and symlink content; it stages the copy before activation, preserves file permission bits, and rolls back the activated directory if ownership-marker creation fails. The marker uses the existing marketplace ownership contract, so listing, safe detail, and guarded uninstall are shared.
- UI adds “导入目录” and “导入 SKILL.md” only in Skills → 我的. Integration tests cover both accepted source forms, mine listing, detail-compatible metadata, uninstall, collision rejection, and symlink rejection.
- Full `bun run test` passed 702 / 0 / 2,844 expectations across 131 files, including GUI typecheck/build and the source-tree compiled-output guard. The existing Vite >500 kB chunk warning remains.
- Remaining source parity: unified plugin/Skill/MCP mine surface and item-specific plugin lifecycle / MCP authorization actions. Continue by auditing the MeowCode Plugin page/runtime joins rather than flattening the data into a static catalog.

## Iteration — MCP create and lifecycle actions in “mine” (2026-12-13)

- Compared MeowCode `ManualMcpDialog.tsx` and `MinePage.tsx` with VibeHarness `McpSettingsView` and MCP BFF routes. Added the Mine-local stdio/Streamable HTTP form, config scope selection, environment/header inputs, status refresh, and enable/disable action.
- Manual creation now uses a create-only endpoint. It rejects an existing user/workspace config or marketplace-owned MCP rather than replacing it; a failed marker write rolls back the newly written config. The normal Settings upsert route remains available for editing. A stale manual marker can be removed after its config was deleted outside VibeHarness.
- Focused MCP route tests and full `bun run test` passed: 702 / 0 / 2,846 expectations across 131 files. GUI build and source-tree output guard passed; the existing Vite chunk-size warning remains.
- This is not full MCP parity yet: MeowCode's dialog also imports JSON and has OAuth authorization/revocation flows. VibeHarness's MCP config/runtime currently has no equivalent OAuth contract. Port and test those against `.references/MeowCode/src/plugins/mcp-oauth.ts`, `mcp.ts`, and the UI before claiming parity.

## Iteration — JSON MCP import in “mine” (2026-12-14)

- Re-read MeowCode `ManualMcpDialog.tsx`: JSON mode accepts either a complete `{ mcpServers }` map or a single bare server config with a separately entered id. VibeHarness now has the same two input forms and submits entries sequentially through the create-only route; name/transport validation happens before the first write. If a later item conflicts, the dialog reports the already-saved ids and refreshes Mine state.
- Moved JSON parsing into `MCP/manualMcpConfig.ts` with a colocated `.test.ts`; added that source to `tsconfig.tests.json` so the typed test project explicitly includes its client helper, matching the existing `sessionSearchRows.ts` pattern.
- Full `bun run test` passed 705 / 0 / 2,853 expectations across 132 files. Production GUI build and `src` compiled-output guard passed. Vite's existing >500 kB bundle notice remains.
- OAuth audit: MeowCode's `McpOAuthProvider` implements OAuth 2.1 authorization-code + PKCE, callback listener on loopback (default port 53683), dynamic registration/CIMD/static-client selection, token persistence in JSON files written with mode 0600, refresh-token persistence, and reentrant authorization flow handling. The source does not encrypt those token files. MeowCode prepares the callback listener before the SDK auth step, waits up to five minutes, then reconnects. VibeHarness `McpServerConfig` only has command/args/env/url/headers/timeout/enabled and `createMcpClient` connects HTTP without `authProvider`; OAuth is a real kernel/runtime gap, not a UI-only omission. Next read the rest of `mcp-oauth.ts`, its tests, and the auth route in `mcp.ts` before adding a reusable config contract/provider.

## Iteration — MCP OAuth authorization path (2026-12-14)

- Added `kernel/mcp/OAuth/oauthProvider.ts` as a protocol-scoped reusable OAuth client provider with PKCE delegated to the MCP SDK, loopback callback, state validation, static client id/CIMD URL support, issuer-bound token/client persistence, token clearing, and platform browser launch commands. OAuth stays inside the MCP package area; this is not a generic kernel auth abstraction.
- HTTP MCP 401 now becomes `needs_auth`, keeping startup non-interactive. `McpManager.authorize/revoke` own token lifecycle and reconnect/teardown; server routes expose explicit actions. Mine and MCP Settings show authorize/revoke actions.
- OAuth config is validated as HTTP-only and supports scopes/client identity metadata. No token or client secret is included in status responses.
- Added provider flow tests (DCR + PKCE, callback CSRF rejection, issuer separation, persistence/clear, browser command), manager status test, and config validation test. Full `bun run test` passed 710 / 0 / 2,868 expectations across 133 files; source-tree artifact guard passed. Vite retains its >500 kB chunk warning.
- Follow-up parity: this iteration added VibeHarness-branded CIMD metadata in `resources/well-known/oauth-client.json`, parallel candidate probing, and DCR-first negotiation (a live DCR endpoint suppresses CIMD selection). Test candidate URLs are injected, so tests do not depend on the public network. `ensureAuthorized()` is single-flight to prevent duplicate browser flows from overlapping host requests.
- The pushed raw GitHub metadata document returned the expected client metadata JSON. The MCP manager now also merges concurrent authorization requests per server and refuses revoke during an active authorization flow.
- Token-expiry behavior matches the inspected MeowCode HTTP factory: it loads persisted Bearer tokens into headers and connects without `authProvider`; therefore automatic SDK refresh is not active in that factory path. Expired/rejected tokens surface `needs_auth` and the UI offers forced reauthorization.

## Iteration — loaded extensions on the official Plugin page (2026-12-14)

- Re-read MeowCode `MarketplaceBody.tsx`: its Official Plugins tab has a distinct “loaded plugins” section alongside catalog entries. VibeHarness already fetched built-in extension runtime rows but only rendered rows in “mine”, so the Official view omitted active built-ins.
- The Plugin page now renders built-in rows in Official and user/workspace rows in Mine; both retain enable/disable and status. Filtering is extracted to `Plugins/Extensions/extensionRows.ts`, with colocated `.test.ts` cases for channel visibility and search.
- Preserve separation: `MarketplaceBody` plugin descriptors remain the reference for loaded runtime rows; installable marketplace cards remain catalog-owned. Community rows do not leak into loaded built-ins.
- Verification: `bun run test` passed 714 tests / 0 failures / 2,877 expectations across 134 files; build, GUI bundle, and `src` compiled-output guard passed. Vite still reports the existing >500 kB JavaScript chunk notice.

## Iteration — streamed tool-call progress (2026-12-14)

- Re-read MeowCode `agent/tool-progress.ts`, `agent/agent-loop.ts`, `agent/runtime.ts`, `agent/types.ts`, and the desktop event handler. The reference emits ephemeral progress while function arguments are still streaming, throttles noisy chunks, and only exposes a path after its JSON string closes. It does not execute a call until the provider emits the completed call.
- Added reusable `ModelEvent.tool_call_delta` to the model contract and provider mapping for DeepSeek Messages, OpenAI Responses, and the ChatGPT subscription Responses adapter. `ReAct` aggregates each call's deltas, emits a sampled `tool_call_progress` event, and still runs only the final parsed `tool_call`.
- The desktop surfaces the current tool/path in its status line and does not append progress to the conversation event history. Provider retry policy treats streamed argument deltas as output, so a partially visible call is never silently replayed after a transport failure.
- Tests cover closed/unfinished paths, sampler thresholds, ReAct event ordering, all provider delta adapters, and no retry after a partial call. Remaining parity is richer in-chat and subagent progress UI, not execution safety.
- Verification: `bun run test` passed 718 tests / 0 failures / 2,891 expectations across 135 files. This includes type checks, production build, GUI build, and the no-compiled-output-under-`src` guard. A focused React-only run had exposed an existing timing-sensitive cache-diagnostics assertion once; the complete suite passed it. Vite retains the existing >500 kB JavaScript chunk notice.
- Follow-up source pass: MeowCode `App.tsx` stores progress outside the transcript, derives task/write/edit labels, and routes child progress to its Subagent tab; `MessageList.tsx` uses a temporary write/edit row while parameters stream. VibeHarness now keeps an ephemeral progress summary in the desktop, shows a live preparation card in the main conversation, shows the same status in child Agent cards, and clears it on tool start, completion, failure, or a new turn. A colocated Chat helper owns labels and has tests. Plan-mode fallback file hints and exact source timeline styling remain open.
- Follow-up verification: `bun run test` passed 720 tests / 0 failures / 2,898 expectations across 136 files. This includes test-project type checking, GUI build, and the `src` artifact guard. Vite still reports the existing >500 kB JavaScript chunk notice.

## Iteration — tool-surface consistency audit (2026-12-14)

- Read the complete MeowCode `agent/tool-sets.test.ts`. It is a test-only invariant suite (there is no `tool-sets.ts` production module): statically declared tool schemas must match the contract table, policy sets must reference real names, and every write tool must be governance-gated.
- VibeHarness builds tools from the four manifest dimensions at runtime and does not keep an equivalent central static tool contract array. Added `kernel/tools/toolSets.test.ts` to check the assembled task/meta catalog against the live workflow admission set, ensure every file mutation tool is admitted through workflow governance, keep Spec/Enhance off the task surface, and require every task tool to expose a programmable ToolProgram. This tests the same drift risks against actual runtime assembly rather than maintaining a duplicate inventory.
- This is intentionally marked PARTIAL: individual approval policy membership and additional strategy sets still need cross-checks against the host and role policies.
- Verification: `bun test src/kernel/tools/toolSets.test.ts` passed 1 test / 22 expectations. Full `bun run test` passed 721 tests / 0 failures / 2,920 expectations across 137 files, including build, GUI checks, and the `src` compiled-output guard. The existing Vite large-chunk notice remains.

## Iteration — streamed events and meta-tool views (2026-12-14)

- Fixed the desktop SSE consumer: frames are already split on the blank-line delimiter before `processFrame`, so parsing must read `event:` and `data:` from the frame lines directly. Looking for the delimiter again silently discarded agent text, approvals, and server errors. `Chat/sseFrame.ts` isolates the parser and tests the server's frame shape, CRLF, comments, and multiline data.
- Re-read VibeHarness `SpecTool/specTool.ts`, `EnhanceTool/enhanceTool.ts`, system `EvolutionManager`, and their tests. Spec output is either a full catalog `{tools,recentCalls}` or one target `{tool,program,programmable,state,observations}`. Enhance succeeds with `{toolId,version,committed:true}` and surfaces validation rejection as an error string.
- Desktop cards now present those structures while keeping `spec`/`enhance` on the meta surface; their presentation does not imply the meta tools themselves are programmable. Follow repository rules: lowerCamel implementation and colocated `.test.ts`; output remains ephemeral call data.
- Verification after the SSE fix: full suite passed 741 tests / 0 failures / 2,953 expectations across 141 files. After Spec/Enhance view work, focused parser tests passed 14 / 0 / 19, `bun run gui:check` passed, and the latest `bun run test` passed 744 / 0 / 2,958 across 141 files, including GUI build and source-tree output guard.

## Iteration — source-aligned video tool gallery (2026-12-14)

- Re-read MeowCode `FileViews.tsx` (`ReadVideoView`) and `ShotGallery.tsx`/CSS. Its video row keeps the video path and metadata output in the tool body; associated images are shown as a separate click-to-zoom gallery with Escape dismissal.
- VibeHarness `VideoTool/video.ts` emits a single image for storyboard mode, but in timestamp mode may emit fewer images than requested when extraction fails. Frame labels are output in request order and failed frames have no image. The desktop now filters failed labels before pairing them with returned images, so later timestamps don't shift onto the wrong image.
- Added a video-specific path/mode/timestamp view and a responsive image gallery with captions/lightbox; retained generic image gallery behavior for other image-producing tools. Parser test covers an interleaved failure and successful frames.
- `bun test src/client/desktop/Chat/toolOutput.test.ts` passed 15 / 0 / 20; `bun run gui:check` passed. Full `bun run test` passed 745 / 0 / 2,959 across 141 files, including production GUI build and the source-tree output guard.

## Iteration — browser cards preserve streamed tool context (2026-12-14)

- Tool lifecycle events already carry the invocation's structured input and final result; browser cards now use both instead of showing only a tool name or raw output. `browser_snapshot` renders URL/title/viewport, accessible refs, names, roles, values, links, and bounds. Browser actions render their parameters and page summary.
- The source browser host serializes node names/values as JSON strings. Parser tests include escaped quotes and spaces, so labels are decoded without losing the exact text/value.
- Large HTML inputs remain inspectable through an expansion control while the default card stays bounded.

## Iteration — streamed reasoning summary path (2026-12-14)

- Source comparison found a dropped event: `@vibeharness/model` already declared `reasoning_delta`, and DeepSeek Messages already yielded it, but ReAct discarded it. MeowCode forwards DeepSeek `thinking_delta` and OpenAI Responses `reasoning_summary_text.delta` to its thinking row; raw Responses `reasoning_text.delta` is treated as provider progress, not displayed summary text.
- Added a reusable `ConversationMessage.reasoning` display field and `AgentEventPayload.reasoning_delta`. ReAct now forwards and persists provider-supplied reasoning separately from user-facing answer text. Provider serializers continue to build requests from `content` and opaque protocol metadata; the display field is not inserted as prompt text.
- DeepSeek Messages and both OpenAI Responses adapters now forward supported summary deltas. The desktop batches these with text deltas, groups each contiguous reasoning sequence into one collapsible live row, previews the latest text while it streams, and renders saved reasoning after reload.
- Partial-response checkpoints now include bounded reasoning so an interrupted model stream can recover both the visible answer and the reasoning summary. The old checkpoint format remains readable because the field is optional.
- Targeted tests: 58 pass / 0 fail / 213 expectations across 7 files. `bun run build` passed; full `bun run test` passed 749 / 0 / 2,971 across 141 files, including GUI build and the source artifact guard. Vite still reports the existing >500 kB JS chunk.
- Remaining source parity at that point: provider reasoning settings and richer reasoning timing/trajectory views were open. Provider settings have since been ported; timing/trajectory parity remains open.

# Streaming parity note — Responses reasoning

- MeowCode exposes Responses `reasoningEffort` and `reasoningSummary` as explicit provider/model settings; its default summary is `none` because summaries use output tokens.
- Mapping `response.reasoning_summary_text.delta` is insufficient by itself. The Responses request must send `reasoning: { effort, summary? }` to activate summaries.
- VibeHarness now accepts these options in encrypted provider settings and exposes provider defaults in the provider editor. The provider API also accepts model-level overrides. Missing effort omits the entire `reasoning` field; summary `none` omits only `summary`.
- Continue comparing the stream event lifecycle and tool-call progress with `.references/MeowCode/src/agent/responses.ts`; do not expose private `reasoning_text` events as user-facing summaries.
- Stream audit found another reference capability: MeowCode starts an eligible read-only tool as soon as streamed arguments form valid JSON (`onToolCallComplete`), then publishes the result at normal dispatch order. VibeHarness now does the same for tools declaring both `readOnly` and `parallelSafe`, through the regular catalog execution path so hooks, validation, approvals, and workflow policy remain active. It records the early result and writes it once, in model call order; mutations are never started early.
- The Codex subscription adapter is also a Responses provider. Account-level reasoning preferences now persist with its encrypted credential profile and enter every selected-model request; settings added only to custom API profiles did not activate subscription reasoning summaries.
- The OpenAI subscription reasoning preference now flows through the `Providers/openAIRoutes.ts` BFF module and connection settings. Verification: `bun run build` passed; `bun run test` passed 753 tests / 0 failures / 2,986 expectations across 142 files, including streamed request-body and route validation tests.
- Early read-only dispatch is now covered by ReAct tests proving it starts before the model finishes, while streamed writes wait until completion. The ReAct file was then reduced to one shared executor for both early and normal dispatch. Current verification at commit `4c680dd`: `bun run build` passed and `bun run test` passed 755 / 0 / 2,991 across 142 files, including 35 ReAct tests.

## Iteration — live execution trajectory ledger (2026-12-14)

- Re-read MeowCode `desktop/src/components/panel/TrajectoryView.tsx`: it groups the event stream into ordered rows, exposes lane/status summaries, allows row details to expand, and calculates tool duration from start/finish timestamps. VibeHarness previously showed raw compact cards in the inspector and did not retain browser-receipt timestamps.
- The desktop now stamps each parsed SSE event locally. `toolEvents.ts` folds start/result by `callId`, preserves invocation order for parallel calls, and retains start/finish timestamps; `Chat/trajectoryRows.ts` maps live rows into model/tool/runtime lanes with running, failed, and completed states.
- `Chat/trajectoryView.tsx` renders the live ledger, expandable tool/model details, per-lane counts, elapsed tool time, and follows the newest row only while the reader remains at the tail. This keeps the execution panel live without pulling the reader away when inspecting older rows.
- Added focused tests for reasoning/model streaming, tool and turn duration, unfinished calls, tool/runtime failure, and rebuilding rows from saved messages. Turn groups follow saved user-message order, with extra same-run user messages (such as steering) kept in the current journal turn; status and elapsed time come from the persisted turn journal. Verification after this follow-up: `bun run gui:check` passed; `bun run test` passed 760 / 0 / 3,006 across 143 files, including GUI production build and the `src` compiled-output guard. The existing Vite >500 kB bundle warning remains.
- Follow-up from the same source comparison: session selection already hydrates `Session.messages` from the BFF. The trajectory now reconstructs user messages, assistant reasoning/text, and correlated tool calls/results from that persisted transcript, then appends active-run SSE rows. This prevents the ledger from disappearing when the run finishes and `refreshSessions()` reselects the session.
- Follow-up: historical checkpoints are now grouped by their persisted `runId`; compactions are grouped by the turn whose start/end interval contains their journal timestamp. The ledger displays compaction mode/status/duration and checkpoint file count/details. This avoids inventing message indices that the current server contract does not store.
- Remaining parity: MeowCode's exact message-index insertion for compaction/checkpoint, per-file added/removed change summaries, tool schemas, and session-wide trajectory search. The transcript has no per-tool timestamps, so historical tool durations cannot be fabricated; only live SSE calls show measured duration.

## Iteration — checkpoint-backed file-change summaries (2026-12-14)

- Re-read MeowCode's `file_changed` event and `turn_complete.files`: it computes real diff-line counts, attaches call-level counts to tool rows, and aggregates per-path counts on the turn summary. VibeHarness did not emit a matching file-change event, but its run checkpoint already stores each touched file's before/after snapshot.
- Reused those durable snapshots to add optional `changed`, `added`, and `removed` fields to public checkpoint files. Text changes use a bounded LCS diff (1,000,000 cell cap); unchanged files are excluded from the trajectory summary. Binary, oversized, symlink, or missing snapshots keep the path but omit line counts rather than inventing them.
- The trajectory now shows changed file count and aggregate `+/-` lines, with per-file counts in the expanded checkpoint detail. This is run/checkpoint scoped; it does not claim MeowCode's callId-level `file_changed` updates yet.
- Verification: `bun run test` passed 760 / 0 / 3,009 across 143 files, including production GUI build and the `src` output guard. After a readability-only follow-up, `bun run gui:check`, the 13 checkpoint/trajectory focused tests, and `git diff --check` passed. Existing Vite large-chunk warning remains.
- Remaining trajectory parity: exact message-index placement for historical markers, callId-level file change events, tool schemas, and session-wide timeline search.

## Iteration — streamed tool-attributed file changes (2026-12-14)

- Re-read MeowCode's `file_changed` event contract, `runtime.ts` emitters for write/edit/delete/move/patch paths, and desktop `App.tsx` callId reconciliation. The required data shape is workspace-relative path, operation, and optional added/removed line counts attributed to the originating tool call.
- Added reusable `ToolFileChange` metadata to the tool result contract and carried it through the ReAct `tool_result` SSE event. The desktop trajectory folds that metadata into the matching tool row and shows per-file line counts; paths use `/` on all host platforms.
- Built bounded LCS line statistics in `workspace/Files/changeStats.ts`. `write`, `edit`, `multi_edit`, `patch`, `delete_file`, and `move_file` now report concrete changes; `exec` uses its before/after workspace snapshots to report all changed files, including changes from failed commands. Binary, symlink, oversized, or invalid UTF-8 content retains its path without fabricated counts. Unchanged writes/edits do not appear as file changes.
- Added contract-to-loop, checkpoint process, each built-in mutation tool, and desktop trajectory assertions. `bun run test` passed 764 tests / 0 failures / 3,026 expectations across 144 files; build, GUI typecheck/bundle, and the `src` compiled-output guard passed. The Vite >500 kB bundle notice remains.
- This is per-call attribution over the normal `tool_result` stream. MeowCode also emits standalone `file_changed` events at mutation time to refresh Review/Git panels while a long-running tool is still active; that event timing and session-wide timeline search remain follow-up parity work, alongside exact historical marker placement and full tool-schema details.

## Iteration — standalone file-change stream events (2026-12-14)

- Refined the previous transport after checking MeowCode's event ordering: VibeHarness now emits one `file_changed` event per changed path, with `callId`, before that call's `tool_result`. The desktop folds these events into the existing tool row, so they do not become noise in the chat transcript.
- Parallel calls publish each file-change event as its corresponding execution promise settles. If steering interrupts scheduling, the loop still waits for all already-started calls and publishes their file changes before writing the results and consuming the new instruction.
- Added assertions for event identity and file-change-before-result ordering, plus desktop folding. `bun run test` passed 765 / 0 / 3,028 across 144 files after the event change; build, GUI bundle, and source artifact guard passed. The final extra ordering assertion then passed with the focused ReAct/desktop tests (41 / 0 / 143), and `git diff --check` passed.
- The event now triggers an immediate checkpoint refresh, and refreshes Git status when the Git view is open. GUI typecheck and the focused ReAct/desktop tests passed after this host wiring.
- Remaining fidelity boundary: file changes are computed at each tool's completion/checkpoint boundary rather than emitted from inside every individual filesystem write. Continue auditing the reference timeline's exact row placement and search behavior.

## Iteration — trajectory search (2026-12-14)

- Re-read MeowCode `TrajectoryView.tsx`: its filter searches label, summary, and detail sections, and filters rows while retaining nonempty turn groups. VibeHarness's execution ledger had no way to search a long tool transcript.
- Added a case-insensitive filter over tool labels, summaries, arguments, text/results, errors, and file-change paths. Existing turn grouping and all-history lane totals remain stable; unmatched queries show an explicit empty state.
- Added row-search unit coverage. `bun run build` passed (GUI typecheck, production bundle, source artifact guard) and the focused trajectory/event tests passed 12 / 0 / 34. The bundle still exceeds Vite's 500 kB notice threshold.
- Remaining trajectory parity: exact persisted marker placement/sequence and timestamp details for historical events. The current runtime stream carries each event in exact order, but the session transcript only reconstructs order from messages and checkpoint/compaction journals.

## Iteration — live tool Schema in trajectory details (2026-12-14)

- Re-read MeowCode's `/session/tools` route and `TrajectoryView.tsx`: the inspector requests the active runtime's tool definitions and displays each tool's description and provider-ready parameter Schema. It does not maintain a separate frontend catalog.
- Added a read-only `/api/tools/catalog` BFF route backed by VibeHarness's live `ToolCatalogToken`. It returns both task and meta surfaces, matching the schemas ReAct actually advertises to the model; externally defined schemas use `inputJsonSchema`, and other tools are converted from their Zod contracts.
- Expanded tool rows now show the live definition and parameter JSON Schema next to the invocation details. The UI reads the catalog over HTTP and tolerates an unavailable endpoint without breaking the event ledger.
- Follow-up audit caught a contract detail: ReAct removes the host-injected `ask_user.callId` from the provider schema, so the inspector now removes it from both `properties` and `required` too. The server integration test checks this model-visible shape rather than the raw host tool definition.
- The SSE path remains unchanged: streamed text/reasoning deltas still coalesce into live rows, and tool/file-change event ordering remains intact. Existing stream folding tests passed as part of the full suite.
- Verification: `bun run build` passed, including GUI typecheck/build and `assertSourceTreeClean`; `bun run test` passed 769 / 0 / 3,043 across 146 files. The existing Vite >500 kB chunk warning remains.
- Remaining trajectory parity: exact ordering for legacy messages that predate timestamps and historical per-tool start/finish durations, which were never persisted. Live SSE ordering and durations remain authoritative.

## Iteration — LSP diagnostics service and tool card (2026-12-14)

- Re-read MeowCode's `src/lsp` config, JSON-RPC framing/client, TypeScript and generic LSP adapters, manager, diagnostic formatter, `runDiagnosticsTool`, and desktop `DiagnosticsView`. `diagnostics` is an actual language-server request, not grep/typecheck output: it supports project-configured servers, TypeScript `tsserver`, per-workspace process reuse, cancellation/timeouts, partial availability, and a bounded source-file scan.
- Ported the reusable implementation into `src/kernel/lsp`, with lowercase domain root and responsibility folders (`Config`, `Diagnostics`, `Format`, `Protocol`, `Runtime`). The exported agent-facing unit remains `diagnostics`, registered in the tool catalog; provider-specific LSP servers remain configurable through `.meowcode/lsp.json`.
- The tool resolves workspace paths through the existing realpath-aware workspace guard, rejects symbolic-link targets, scans at most 20 files and depth 6, skips generated/dependency directories, and releases server processes when its plugin deactivates. It returns the reference formatter's file/line/column/severity/code shape and preserves unavailable-server notes.
- Added MeowCode-derived protocol/config/manager tests (including fake LSP and tsserver subprocesses), a catalog-level diagnostics integration test, and a desktop parser/card for file-grouped diagnostics. Tool results continue through the regular `tool_start`/`tool_result` SSE lifecycle; streamed assistant text/reasoning is untouched. LSP diagnostics arrive as a completed result, as they do in the source tool contract.
- Security adaptation: VibeHarness's path resolver is deliberately stricter than the reference helper; diagnostic targets and the LSP config reject symlink files so a workspace link cannot make the language server read outside the workspace.
- Verification for this iteration: focused LSP and tool-output tests passed 22 / 0; `bun run build` passed (including GUI typecheck/build and the source-artifact guard). Existing Vite chunk-size warning remains.
- Follow-up parity remains: the rest of MeowCode's built-in LSP commands and broader plugin/skills/MCP marketplace lifecycle parity.

## Iteration — post-write LSP feedback through tool middleware (2026-12-14)

- Re-read MeowCode's `runPostWriteVerification`: after successful `write_file`, `edit_file`, and `multi_edit`, it runs LSP diagnostics before appending the tool result and emitting completion. It skips feedback on cancellation, catches LSP failures without undoing writes, and feeds at most two diagnostic batches into a turn with an explicit fix instruction.
- Completed the kernel's existing `ToolExecutionMiddleware` contract as an executable extension point. `ToolExecutionMiddlewareRegistryToken` is provided by the SDK's default tool catalog; the runtime composes active plugin middleware around the approved, budgeted tool call, so `next()` observes the actual tool result and result transforms reach the model/session/SSE row. Surface policy and approval still happen before middleware execution.
- The diagnostics plugin registers an owner-scoped middleware for `write`, `edit`, and `multi_edit`, reuses its LSP manager, resolves each written target through the workspace path guard, skips symlink targets, respects caller cancellation, and appends bounded LSP feedback to the tool result. Middleware registration disposes with the plugin, so hot reload does not retain stale hooks or LSP subprocesses.
- Added a reusable registry lifecycle/order test, runtime surface injection coverage, and an integration test that writes invalid source through the catalog and asserts the diagnostic appears in the returned tool result. Desktop diagnostic file rows now activate the workspace inspector and open the referenced source preview.
- The hook runs before the normal `tool_result` SSE event, matching MeowCode's event order. Model text/reasoning deltas remain streamed as received; the pending tool row remains running while post-write diagnostics complete.
- Verification: `bun run test` passed 785 tests / 0 failures / 3,098 expectations across 151 files; the run includes TypeScript project build, GUI typecheck/build, source-artifact guard, middleware lifecycle tests, diagnostics write-feedback integration, and the existing SSE streaming suite. The Vite bundle remains above its 500 kB advisory threshold.

## Iteration — plugin market detail parity (2026-12-14)

- Re-read MeowCode `desktop/src/components/marketplace/MarketplaceBody.tsx`, `PluginDetailPage.tsx`, `McpRow.tsx`, and the `plugins` tab/channel flow. Its plugin screen combines installed runtime descriptors with catalog cards: installed packages have enable/disable and owned-uninstall actions, catalog cards open a detail page, and community detail requests retain their catalog channel. “Installed plugin” and “catalog package” are distinct lifecycle records.
- Compared VibeHarness `src/kernel/extensions/Runtime/extensionHost.ts`, `src/server/Extensions/extensionRoutes.ts`, `src/server/Marketplace/marketplaceStore.ts`, and `src/client/desktop/Plugins/pluginView.tsx`. Vibe's `ExtensionHost` is a real API-v1 tool extension loader with explicit activation; the bundled marketplace's MeowCode plugins require an incompatible PluginFactory API and are correctly marked non-installable by the BFF. Do not load those packages by merely copying them into the Vibe extension directory.
- Added a dedicated plugin detail view for both loaded extensions and official/community catalog entries. Runtime details expose current state and registered tools with lifecycle actions; catalog details request the selected official/community BFF detail endpoint and clearly explain the runtime compatibility boundary. Cards now open their detail view, matching the reference's installed-row/catalog-detail distinction.
- Added a focused request-URL test to ensure plugin IDs are encoded and community details query the community catalog. The full suite passed 785 / 0 / 3,098 across 151 files; after adding the focused test, that test passed 1 / 0 / 2 and `bun run build` passed again, including GUI typecheck/bundle and the source artifact guard.
- Remaining plugin parity is substantial: actual Vibe-compatible official/community plugin packages and installation/ownership markers, permissions review, authoring/import detail parity, extension HMR, and plugin-specific UI panels. Current MeowCode packages remain non-installable until their runtime API is ported or explicitly adapted. No change was made to ReAct/SSE; model and reasoning deltas remain streamed immediately.

## Iteration — plugin tool-call hooks (2026-12-14)

- Re-read MeowCode `src/plugins/types.ts` and the `runtime.ts` tool dispatch path. `tool_call` runs after initial schema validation and before approval; it can block or rewrite input, and rewritten input is validated again before the host approval policy sees it. Post-execution result hooks run after the real call and before its result is recorded for the model.
- Added reusable `BeforeToolCallHookRegistry` contract/token to `@vibeharness/tool`, with an owner-aware SDK default registry. `SurfaceScopedToolCatalog` runs these hooks before approval/budget/execution, revalidates rewritten arguments, fails closed on hook errors, and passes the rewritten arguments to approval, middleware, and the tool. Existing execution middleware provides the after-call result transform.
- Exposed `beforeToolCall` and `afterToolCall` in the Vibe extension API behind the explicit `tool-hooks` manifest permission. Registrations are owner-scoped and disappear on disable/unload; manual imports preserve the declared capability. The desktop loaded-plugin detail reports registered hook names.
- Added runtime tests for argument rewrite reaching approval and execution, policy block preventing approval and execution, SDK registry owner unload, ExtensionHost hook lifecycle, and manual-import permission preservation. The test project explicitly includes the colocated request helper. Focused validation passed 12 / 0 / 58; full `bun run test` passed 790 / 0 / 3,116 across 154 files, including build, GUI typecheck/bundle, `assertSourceTreeClean`, and the existing SSE/ReAct streaming suite. The Vite >500 kB advisory remains.
- The hook surface is VibeHarness-owned, not a claim that MeowCode's full v2 plugin API is compatible. Remaining parity includes hook event breadth/semantics, UI/RPC/command/storage capabilities, marketplace package compatibility and install lifecycle, and HMR. ReAct and SSE code were not changed; model deltas continue streaming through the existing path.

## Iteration — chronological replay of persisted trajectory markers (2026-12-14)

- Revisited MeowCode's turn-aware trajectory ordering and VibeHarness's reconstruction. Compaction and checkpoint rows had timestamps, but saved conversation messages did not, so historical markers were appended after the transcript even when they occurred between a user request and its tool/result rows.
- Added optional `ConversationMessage.createdAt` as storage chronology metadata. The persistent SessionStore stamps new messages and preserves explicit timestamps; recovered synthetic tool messages inherit the originating assistant/tool timestamp. Existing message files without timestamps remain valid, and provider adapters serialize explicit protocol fields rather than this storage-only property.
- Historical trajectory reconstruction now attaches saved message timestamps and stably orders persisted rows with compaction/checkpoint journal times when the full transcript is timestamped. Legacy transcripts retain their existing stable order rather than receiving invented dates.
- Added tests for persistent timestamp round-trip and a compaction/checkpoint positioned between surrounding user/tool/assistant messages. Verified `bun run test`: 771 passed / 0 failed / 3,050 expectations across 146 files, including build, GUI typecheck/bundle, and the source artifact guard. Existing Vite >500 kB warning remains.

## Iteration — extension slash commands (2026-12-14)

- Re-read MeowCode `src/plugins/commands.ts`, `registry.ts`, `types.ts`, and the Composer/server command dispatch. The plugin contract is a named command (`name`, optional `description`, `run(args)`), gated by a manifest `commands` permission, listed with a `plugin:<id>` source, and resolved before the normal Agent request. Markdown workspace/user commands are a separate source and remain a follow-up.
- Added `registerCommand` to the Vibe extension API. The `commands` capability is explicit in `plugin.json`, survives marketplace import, is exposed in extension descriptors, and is owner-scoped: disabling/unloading removes commands, duplicate names fail activation, and active command execution participates in plugin operation draining.
- Added `/api/extensions/commands` for the active command catalog. The desktop Composer offers filtered slash completion and refreshes its list when extension state changes; plugin detail shows registered command names. The server resolves a matching command before invoking the existing ReAct runtime, so command output becomes the Agent prompt while the original SSE text/reasoning/tool event stream remains unchanged.
- Tests cover discovery/HTTP listing, argument expansion, unknown command passthrough, enable/disable cleanup, missing-permission rejection, imported permission preservation, and slash-query filtering/insertion.
- Verification: `bun run build` passed, including GUI typecheck/build and the source artifact guard. `bun run test` passed 793 / 0 / 3,133 across 155 files, including existing streamed ReAct and SSE tests. The Vite bundle size advisory remains.
- Remaining command parity: Markdown command discovery under workspace/user roots, MeowCode's plugin-command chip/prompt marker rendering, and richer Composer choices/search. This iteration ports plugin command registration and invocation, not the full command UI.

## Iteration — Markdown and plugin command catalog (2026-12-14)

- Re-read MeowCode `src/plugins/commands.ts`, `frontmatter.ts`, server command-index setup/reload, and Composer slash-command discovery. Markdown files are discovered from project then user command roots; project names shadow user names. A description comes from minimal frontmatter. `$ARGUMENTS` is replaced everywhere, otherwise trimmed args are appended under `Arguments:`. Markdown commands resolve before same-name plugin commands.
- Added a server-owned `Commands` domain with one catalog for Markdown and active extension commands. Vibe stores workspace commands at `.vibeharness/commands/*.md` and user commands under the app config root at `VibeHarness/commands/*.md`; the catalog rescans on list/resolve, merges command metadata for one `/api/commands` endpoint, and lets workspace/user Markdown names shadow plugin names.
- Command discovery skips invalid/empty files, rejects symlink files and roots that resolve outside their configured boundary, and returns only metadata to the UI (never template bodies). Agent-side prompt expansion occurs inside the existing per-session mutation lock before `runtime.run`; unknown slash text still passes through unchanged.
- Composer completion now uses the unified endpoint. Existing extension lifecycle events refresh active plugin command suggestions; Markdown files become visible on the next catalog request/app refresh. The server BFF and tests cover both sources, precedence, expansion, live rescanning, root/file symlink boundaries, and extension disable cleanup.
- Verification: `bun run build` passed with GUI typecheck/build and `assertSourceTreeClean`; `bun run test` passed 795 / 0 / 3,143 across 156 files. Existing ReAct/SSE streaming tests passed; the SSE framing and streamed text/reasoning paths were not modified. Vite still reports its >500 kB advisory.
- Remaining MeowCode command parity: plugin-command chips and marker rendering, richer slash panel choices and keyboard behavior, and explicit command-index reload/watch lifecycle. This catalog slice keeps plugin commands and Markdown commands in the same Server domain while extension code registration remains owned by ExtensionHost.

## Iteration — plugin command chips and prompt markers (2026-12-14)

- Re-read MeowCode Composer submission and user-message parsing. Selecting a plugin command creates a removable chip and clears the text field; typing a registered `/command args` directly creates the same message envelope. The envelope carries plugin display name, plugin id, and command name, then separates the command prompt body with a blank line.
- Added plugin display names to the unified command catalog response. The BFF recognizes the marker, dispatches its slash body through the active plugin command registry (preserving Markdown precedence for unmarked commands), and keeps the marker when replacing the slash command with its returned prompt text.
- The desktop now renders the marker as a compact command badge in user messages and keeps the existing slash completion/Markdown command insertion behavior. ReAct, tool event ordering, SSE framing, and streaming deltas were left unchanged.
- Added focused tests for marker encoding, typed-command conversion, user-message parsing, plugin display-name discovery, and BFF marker-preserving command expansion.
- Verification: `bun run build` passed (including GUI typecheck/build and the source artifact guard); `bun run test` passed 796 / 0 / 3,148 across 156 files. Existing stream delta, SSE, and ReAct streaming tests passed. Vite continues to report the >500 kB advisory.
- Remaining command parity includes richer Composer command search/choices and an explicit command-index reload/watch lifecycle. Steering currently stores user-entered prompt text separately for recovery; command execution is resolved on normal `/run` before entering ReAct.

## Iteration — grouped and searchable slash commands (2026-12-14)

- Re-read MeowCode's `Composer.tsx` slash-item selection and `commands.ts` catalog behavior. The menu separates Markdown commands from plugin commands, Markdown matches command-name prefixes, and plugin entries also match their display title.
- VibeHarness now renders Markdown/plugin groups, keeps keyboard selection synchronized with pointer hover, and searches command descriptions and plugin display names while preferring command-name prefix matches. The existing behavior remains: Markdown selections insert a slash command; plugin selections attach the prompt-marker chip.
- Re-read MeowCode's `agent-loop.ts`/`runtime.ts` event lifecycle and compared it with VibeHarness ReAct plus the SSE renderer. Both stream assistant text and reasoning as deltas and expose tool-call progress before execution. MeowCode emits `tool_started` then a completed `tool_output`/`tool_finished`; VibeHarness emits `tool_start` then completed `tool_result`, and the desktop folds that pair into one structured card. This is a protocol naming difference with equivalent current final-card semantics; no streaming transport change is justified by this comparison.
- Verification: focused command/catalog tests passed 6 / 0 / 22; `bun run build` passed with GUI typecheck/build and the source artifact guard; `bun run test` passed 797 / 0 / 3,150 across 156 files, including ReAct, stream batching, SSE parsing, and tool-card coverage. The >500 kB Vite advisory remains.
- Remaining command parity: MeowCode additionally offers session-mode and skill choices in the same slash menu; VibeHarness's command menu currently exposes Markdown and extension commands only. Also pending are command-root file watching/reload and the much broader overall desktop/server/runtime port.

## Iteration — Skill choices in the slash menu (2026-12-14)

- Re-read MeowCode `Composer.tsx` Skill choices and `App.tsx` prompt assembly, plus `src/agent/runtime.ts` skill-reference handling. Selecting a Skill installs it when needed, attaches a removable chip, and sends `【技能引用】<name> · <id>` in the user message header. The shared runtime Skill index exposes each Skill's `SKILL.md` path so the model can load its instructions.
- Added Skill choices to VibeHarness slash search from the installed `/api/skills` list and official/community marketplace catalogs. Uninstalled official/community Skills install through the existing Marketplace BFF before attachment. The Composer supports search, multi-select chips, removing chips, keyboard navigation, prompt references, and history badges.
- VibeHarness keeps its own approval boundary: a Skill reference does not silently switch the Agent to unrestricted tool permissions. The selected Skill is made explicit to the model through the same message-reference protocol, while existing host approvals still govern tool execution.
- Assistant streaming and tool-result SSE were not changed. Verification: focused slash tests passed 5 / 0 / 15; `bun run test` passed 798 / 0 / 3,153 across 156 files, including Marketplace install, Skill index injection, ReAct streaming, and SSE/UI tests; a final `bun run build` passed after the UI state-reset cleanup. Vite retains its >500 kB warning.
- Remaining slash parity: session-mode choices and third-party Skill catalog choices. The overall MeowCode desktop/server/runtime scope remains open.

## Iteration — provider SSE progress deadlines (2026-12-14)

- Re-read MeowCode `src/agent/sse.ts` and the model-stream callbacks in `agent-loop.ts`/`runtime.ts`. Its reader distinguishes the wait for first content, the idle period after content begins, and a no-progress cap that ignores bookkeeping frames. VibeHarness DeepSeek Messages and both OpenAI Responses adapters previously read provider streams without any deadline.
- Added shared `kernel/providers/Stream/sse.ts` and its colocated tests. DeepSeek Messages, custom OpenAI Responses, and OpenAI subscription Responses keep their protocol-specific event mapping, while the shared reader handles chunk boundaries, `[DONE]`, caller abort, first-content timeout, post-content idle timeout, and the no-progress cap. Usage/metadata frames do not reset the content-progress deadline.
- Initial verification found and corrected strict TypeScript option/result typing issues. Focused provider/SSE tests pass 20 / 0 / 78. `bun run build` passes, including GUI typecheck/build and the source-artifact guard. Full-suite failures were initially attributed to `childContextStore.test.ts`, but reproducing with `--only-failures` exposed the actual source: this iteration's no-progress SSE fixture left a timeout active after cancellation, then attempted to close an already-cancelled stream. The fixture now clears its timer in `cancel`; the subsequent full suite passes 807 / 0 / 3,179 across 157 files. Vite's >500 kB advisory remains.
- Streaming deltas and the desktop SSE event/card protocol are unchanged. Follow-up: inspect and stabilize the intermittent child-context test under full-suite concurrency, then continue source-by-source parity work across provider/model selection and the remaining MeowCode runtime features.

## Iteration — visible provider reconnect lifecycle (2026-12-14)

- Re-read MeowCode `agent-loop.ts` reconnect guard and `types.ts` event contract. It retries only before user-visible text/reasoning or completed tool calls, uses five total attempts with 2/4/8/16 second delays, and sends started/recovered/stopped events to the host.
- VibeHarness already had a generic, reusable `ProviderPolicy`; its default Agent configuration was only three attempts with short delays, and neither the loop nor desktop exposed retry progress. Updated the host policy to five total attempts with the reference delay ladder. Added the protocol-neutral `provider_retry` event through ModelEvent → ReAct → AgentEvent → desktop trajectory/status.
- Usage from an attempt is held only until its first non-usage event: this lets a failed pre-output attempt discard incomplete usage safely, while normal streams preserve usage-before-text ordering and budget accounting. After the first output, the wrapper still never retries, avoiding duplicated user-visible content/tool progress.
- Focused runtime/window/ReAct/trajectory tests pass 91 / 0 / 297; `bun run build` passed with the GUI build and source-artifact guard. Full `bun run test`: 804 pass, 1 fail, 3,166 expectations across 157 files. The only failure is the recurring `childContextStore.test.ts` reload/removal case; that file passes alone. Vite's >500 kB advisory remains.
- Remaining parity includes MeowCode's exact reconnect eligibility/error categorization and fallback timing boundaries; VibeHarness retains its generic transient retry policy plus the separate two-hop/45-second fallback budget. Continue auditing UI behavior and source checklist rather than treating this slice as complete.

## Iteration — reconnect error parity and provider fallback (2026-12-14)

- Re-read MeowCode `agent-loop.ts` and `ProviderRequestError.kindForStatus`: 408 is timeout, 429 is rate limit, and 5xx/529 are server errors. The reconnect loop retries only timeout/transport interruptions before any visible output; rate-limit/server failures should reach the model fallback policy without repeating the same provider call.
- Added reusable `ProviderErrorKind.server` classification and optional `ProviderRetryPolicy.kinds`. The Agent's default policy retries only timeout/network, while the runtime still treats rate-limit/server as transient fallback candidates. DeepSeek Messages, OpenAI Responses, and ChatGPT subscription Responses now preserve these HTTP categories.
- Fixed the generic status-classification test to distinguish server responses from transport `network` errors. Added runtime coverage proving 429 and 503 go straight to fallback with no `provider_retry` event; existing generic retry behavior remains available when callers omit `kinds`.
- Focused provider/runtime/window/child-context tests passed 72 / 0; `bun run build` passed, including GUI build and the no-compiled-output-under-`src` guard. The first full `bun run test` after the classification change had 806 pass / 1 fail (807 total): the reported child-context failure was caused by the dangling timeout in the SSE test fixture documented above, not by child-context persistence. The timer cleanup now verifies green in the full suite. A prior run also surfaced and then cleared the outdated 5xx classification assertion.
- Streaming behavior is unchanged: no retries after text/reasoning/tool output, SSE deltas remain live, and retry state continues through the existing event path. Follow-up: stabilize child-context storage under concurrent suite load, then continue provider parity and source-by-source porting. Overall parity remains open.

## Iteration — dispatch read-only tools at the completed-call stream boundary (2026-12-14)

- Compared the `ModelEvent` contract, provider adapters, ReAct, and MeowCode `AgentRuntime.startEarlyToolRun`. The model contract explicitly says `tool_call_delta` carries incomplete arguments and must not be executed; MeowCode starts eligible read-only/parallel-safe calls after the complete tool-call callback, while the model may still be streaming later output.
- VibeHarness had tried to parse each partial JSON delta and could execute a temporarily valid prefix before the final arguments arrived. ReAct now starts early only after the final `tool_call` event, only for calls that had a streamed-arguments phase, only on the task surface, and only when the preceding calls are safe to run together. This prevents a later read from crossing an earlier mutating call. Final-only model providers continue through the existing batch dispatcher.
- Updated integration tests to hold the provider stream open after complete arguments, assert no execution from a parseable partial delta, and assert execution starts before the model stream finishes. Mixed read/write streamed calls retain serial order; ordinary read-only batches retain parallel dispatch and result order; steering tests remain green.
- Corrected the provider SSE timeout test fixture to clear its delayed close on cancellation. Without this cleanup it threw `Controller is already closed` asynchronously and Bun misleadingly attributed the failure to the next child-context test.
- Verification: focused ReAct/SSE tests passed 41 / 0; full `bun run test --only-failures` passed 807 / 0 / 3,179 across 157 files, including build, GUI typecheck/build, and the source artifact guard. Existing Vite >500 kB advisory remains. Overall source/UI/runtime parity is still open.
- Follow-up note: the initial implementation waited for the final `tool_call` event. The next iteration replaces that timing with a provider `tool_call_ready` hint once accumulated JSON parses, matching MeowCode's earlier `onToolCallComplete` callback while preserving the final `tool_call` as authoritative.

## Iteration — streamed tool readiness before final provider completion (2026-12-14)

- Re-read MeowCode's `isToolCallComplete` and provider stream parsers. It parses the accumulated function arguments during the stream and calls the host immediately when the JSON object closes; the final assistant tool-call list remains the authoritative transcript. Model protocol deltas remain incomplete and must never execute directly.
- Added reusable `tool_call_ready` to the model event contract and `Stream/toolArguments.ts`. DeepSeek Messages, custom OpenAI Responses, and OpenAI subscription Responses emit the hint once when accumulated arguments parse as an object. The final `tool_call` is still emitted and recorded after the provider's completed call event.
- ReAct responds to readiness only for task-surface tools marked read-only and parallel-safe. It checks earlier declared/streamed calls too, so a read cannot cross an earlier write even when that write has not started streaming its arguments. DeepSeek emits the tool identity at `content_block_start` as an empty argument delta, preserving call order before argument generation begins. Final-only providers continue through the normal dispatcher.
- Added parser tests, provider event-order assertions, and ReAct tests for execution at the readiness boundary, refusal to early-run writes, serial mixed batches, parallel read-only batches, Steer, and final tool-result behavior.
- Verification: `bun run build` passed; focused provider/runtime/ReAct tests passed 85 / 0 (51 / 0 after the DeepSeek ordering assertion); full `bun run test --only-failures` passed 809 / 0 / 3,192 across 158 files, including build, GUI typecheck/build, and the source artifact guard. Existing Vite >500 kB advisory remains. The larger MeowCode GUI/server/runtime parity goal is still open.

## Iteration — incremental Markdown rendering while assistant text streams (2026-12-14)

- Re-read MeowCode `desktop/src/components/AssistantMessage.tsx`, `components/ui/Markdown.tsx`, and `streaming-markdown.ts`. The live assistant body remains Markdown throughout generation; complete blocks are held stable, only the growing tail is reparsed, and an unfinished fenced code block is rendered as escaped plain code until its fence closes. This avoids the VibeHarness live trajectory rendering Markdown as unformatted text while the persisted transcript is formatted.
- Ported the relevant stable/tail and safe block-boundary behavior into `src/client/desktop/Chat/streamingMarkdown.ts`. `Markdown` now supports an optional streaming mode and caches rendered stable blocks. The live `EventCard` passes that mode while text deltas are arriving; tool/runtime boundaries and terminal run events close the streaming row. Open code fences are escaped before HTML insertion.
- Added splitter tests for incremental paragraphs, lists/quotes, unfinished and closed code fences, and global link/footnote definitions; extended lifecycle tests for stream status transitions. Registered the helper in the explicit `tsconfig.tests.json` file list.
- Verification: targeted parser/lifecycle tests passed 11 / 0 / 21; `bun run gui:check` passed; `bun run build` passed (including GUI bundle and source-artifact guard); full `bun run test --only-failures` passed 815 / 0 / 3,203 across 159 files. Vite's existing >500 kB chunk advisory remains.
- This slice specifically ports live Markdown behavior; it does not complete the larger desktop/runtime/server parity goal. Continue with source-by-source comparison and preserve the existing SSE delta path.

## Iteration — namespaced persistent storage for extensions (2026-12-14)

- Re-read MeowCode `src/plugins/types.ts` (`PluginStorage`, `PluginAPI`) and `src/plugins/registry.ts` (`createPluginStorage` injection), plus representative bundled `resources/marketplace/plugins/todo.ts` and `auto-commit.ts`. Stateful plugins require host-owned per-plugin key-value persistence across activation/restart; VibeHarness `ExtensionToolApi` had no storage capability.
- Added reusable `kernel/extensions/Storage/extensionStorage.ts`: per-extension JSON namespace, serialized operations, atomic temp-file replacement, key/value bounds, path-safe extension IDs, and symlink/type checks for the configured storage root and data file. Exposed `api.storage.get/set/delete` only when `storage` is declared in `plugin.json`; storage is configured at host construction and defaults to an explicit activation-time error if unavailable.
- Threaded `extensionStorageRoot` from the server's user config directory into the Agent harness. Added `storage` to manifest parsing and manual-extension import validation. Documented permission, persistence location, and runtime behavior in README.
- Tests cover persistence across disable/enable, extension namespace isolation, concurrent writes, invalid keys/values, and activation rejection without the declared permission.
- Verification: focused storage/manifest/host/import tests passed 11 / 0 / 59; `bun run build` passed (GUI build and source-artifact guard); full `bun run test --only-failures` passed 818 / 0 / 3,216 across 160 files. Existing Vite >500 kB advisory remains.
- Fidelity boundary: this enables stateful VibeHarness extensions but does not adapt MeowCode's broader `PluginAPI` (`on` event hooks, RPC, UI slots, host API) or its `PluginTool` shape. Bundled MeowCode plugins remain incompatible until each required API surface is ported; keep marketplace installability truthful.

## Iteration — extension `turn_end` lifecycle hook (2026-12-14)

- Re-read MeowCode `plugins/types.ts` and `agent/runtime.ts`: `turn_end` reports `sessionId`, `turnId`, status (`completed`/`aborted`/`error`/`interrupted`) and optional error. It is awaited before the host emits its terminal `turn_complete`, while hook errors are isolated.
- Added reusable `AgentRuntime.onRunEnd()` observation in `@vibeharness/runtime`. Observers run before `done`/`error` is yielded, run errors and budget/consumer interruption finalize through the same path, exceptions are contained, and disposing a subscription unregisters it.
- Extensions can register only `api.on("turn_end", handler)` with the explicit `lifecycle-hooks` manifest permission. Extension ownership ties registration to activation; disable/unload removes it. VibeHarness maps its run id to the MeowCode-shaped `turnId` because this runtime currently models one top-level run per turn.
- Focused runtime/extension tests verify ordering, error isolation, interruption/error statuses, activation, and unsubscribe-on-disable. Focused suite: 9 pass / 0 fail / 53 assertions. Full `bun run test --only-failures` passed 820 / 0 / 3,223 across 160 files; it includes `bun run build`, GUI typecheck/build, test typecheck, and the source artifact guard. Existing Vite >500 kB advisory remains.
- The full run also exposed two existing test/environment edges, fixed without relaxing assertions: the Skills-route test now uses a temporary home instead of discovering the developer's real user Skills; the workspace-instruction budget now counts its fixed instruction header and truncation marker in the 4,000-token ceiling.
- Scope boundary: this is one lifecycle event, not full MeowCode `PluginAPI.on` parity. Remaining plugin events include tool/session/permission/compaction/provider events and need separate source-by-source ports with appropriate host contracts and permissions.

## Iteration — extension `turn_start` lifecycle hook (2026-12-14)

- Re-read MeowCode's `TurnStartHookEvent` and runtime dispatch: the hook runs at the beginning of a turn and carries session id, turn id, and submitted text.
- Added `AgentRuntime.onRunStart()` and exposed `api.on("turn_start", handler)` under the same declared `lifecycle-hooks` permission. Registration is owner-scoped, awaited before the loop begins, isolated from turn execution errors, and held as a plugin operation so disable/reload waits for an active hook.
- Extension lifecycle integration test verifies both start and end events and confirms disable removes both observers. Focused runtime/extension suite passed 9 / 0 / 55. Full `bun run test --only-failures` passed 820 / 0 / 3,225 across 160 files, including build, GUI typecheck/build, test typecheck, and source artifact guard.
- This ports the two core turn boundary events only; continue reading the remaining MeowCode hook dispatch points before expanding the typed event map.
