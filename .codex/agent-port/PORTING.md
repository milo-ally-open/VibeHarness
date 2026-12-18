# MeowCode Agent capability port ledger

## Objective and hard boundaries

- Port the complete Agent capability set from `.references/MeowCode/src/agent` into `src/kernel`, implemented against existing VibeHarness kernel contracts.
- Keep the kernel thin; extend its contracts only when an Agent feature cannot be expressed cleanly through the current contracts and the need is demonstrated.
- This is a capability port, not a file copy. Preserve behavior and safety invariants while using VibeHarness names, package boundaries, APIs, and tests.
- Keep Agent-specific policy in `src/kernel`. The requested full port also includes the GUI workflow editor and BFF-facing behavior; track those separately after the Agent capability pass.
- Follow repository naming: PascalCase domain folders, lowerCamel implementation files, sibling `*.test.ts`, and `module.ts` at each integration boundary.
- Work iteratively: inspect reference implementation and tests, record behavior/invariants here, implement one coherent unit, add tests, verify, then update status and next gap.

## Inventory snapshot

Reference directory: `.references/MeowCode/src/agent`.
Captured on 2026-12-12 using the current checkout. Full per-file checklist follows below. A checked file means its behavior was reviewed and either ported or deliberately mapped with evidence; merely having a similarly named VibeHarness file does not count.

Existing VibeHarness coverage is broad but partial: Messages/Responses adapters, native/local compaction, approval and ReAct steering hooks, persistent sessions, workspace/Git tools, ToolProgram meta-programming, role-scoped subagents, editable workflow graphs, checkpoints, image/video reading, skills, learning lifecycle, and opt-in provider fallback. These are not evidence of full parity. Major known gaps include complete workflow orchestration and pixel-level GUI parity, richer run-loop resilience and hooks, session tracing, provider proxy/reasoning policies, explicit fallback ordering/per-provider controls, and durable recovery edge cases. The per-file checklist below remains the audit source; recheck behavior against the reference before marking areas complete.

## Current work unit

- 2026-12-17 UI/runtime follow-up: `/plan` and `/goal` popup selection and bare typed commands were verified in the running Electron app; both mode chips appeared and the composer was restored to default without sending a prompt or creating a session. Manual compaction falls back to a bounded local extract on provider transport failure and persists a snapshot; no live user-session compact was sent. Workspace activation opens the clicked transcript directly; the active sidebar now uses background summaries while its session list refreshes, instead of reporting a transient empty array as “暂无对话”. Focused slash/chip/compaction suites passed (14 tests / 59 assertions), `bun run gui:check` passed, and `git diff --check` passed. Overall MeowCode parity remains incomplete.

- Latest 2026-12-17 correction: re-aligned the plan/goal badge with MeowCode's composer footer and made truncated compaction JSON responses enter the local-only fallback path. Focused tests passed (17 / 71 assertions), GUI typecheck passed, and `git diff --check` passed. Live provider compaction remains intentionally unverified; no user session was altered.

- Follow-up to user clarification: place the active `PLAN` / `GOAL` chip in a dedicated row below the composer text area so it remains obvious after slash command activation. Manual compaction now requests the local extract directly, avoiding the provider socket-reset path, and retries a dropped Agent connection only twice with short delays. Verification: `bun run gui:check`, `bun run gui:build`, and four focused suites passed (18 tests / 73 assertions). The final visual state still needs an Electron interaction check.

- 2026-12-17 source-conformance correction supersedes the row-placement note above: MeowCode puts the active mode badge in the composer footer. The badge now follows that placement. Selecting or submitting a bare `/plan` or `/goal` toggles the same mode off, while an inline command with task text sends that task under the requested mode. Slash popup behavior is unchanged. Live renderer/Agent reload and a real-session compact remain unverified; do not infer them from source tests.

- 2026-12-17 latest user report: the issue is the missing active mode marker, not slash popup behavior, and manual context compaction reports `ECONNRESET`. Keep the mode badge in the footer and persist the selected mode; the renderer requests `/compact?local=1` so provider resets cannot block manual extraction. Focused UI/BFF regression suites passed (19 tests / 81 assertions), `bun run gui:check` and `git diff --check` passed. Current Electron window is minimized; the exact visual state and real-session compression remain unverified.

- P0 command-sandbox follow-up (2026-12-17): production now provides `WorkspaceProcessSandboxToken` through the Windows restricted-token/ACL runner, and `exec` remains fail-closed on unsupported platforms. Initial lifecycle settings/probe/revoke parity and live Windows isolation evidence are still missing; do not call the sandbox port complete. Cancellation now uses a host-owned marker so the runner can revoke temp ACLs and close its kill-on-close Job before returning. Focused cancellation/cleanup tests and the full type/build/source-tree check passed; OS-level e2e remains unverified.

- Credential-key correction (2026-12-15): Electron provisions the key and passes it to the trusted Agent backend, which needs it for provider credential decryption. Do not delete it from the backend child environment. Filter it, plus host/MCP/browser tokens, from MCP, LSP, and other external subprocesses and the renderer dev server. The regression was visible as repeated “Set VIBEHARNESS_CREDENTIALS_KEY to a 32-byte hex key” run failures; targeted verification is recorded in `LEARNING.md` after this correction.

- Source layout was consolidated per user direction: `src/packages/` contains reusable kernel packages, `src/kernel/` contains the concrete Agent implementation, `src/server/` contains its BFF, and `src/client/desktop/` contains Electron. The old `vibe-coder-agent` wrapper names were removed from package identities and imports. Keep this structure while continuing the capability audit.

- Project rules, workspace instructions, learned preferences, and project/user skill discovery are implemented. The Agent context plugin caches the assembled instruction text per runtime and checks a source fingerprint each loop iteration; edits to direct guidance files, includes, nested rules/skills/memory/learning inputs, and ancestor AGENTS.md invalidate the cached prompt.
- Long-term memory storage, cold-start context guidance, and the three scoped memory tools are implemented. Automatic post-turn extraction is wired into ReAct with an atomic session-sidecar cursor, prefix validation, output-limit retry, and session-delete cleanup. The reference utility provider keeps the selected model/provider and strips reasoning controls; VibeHarness currently has no inherited reasoning controls or separate utility-model setting, so the active model is retained by design.
- Spec/Enhance are wired into ReAct's actual meta-tool surface. `spec` describes and inspects every active task tool; `enhance` proposes, validates, and commits only through the selected tool's own ToolProgram behind host approval. The active catalog now has ToolProgram coverage for all 22 task tools; both meta tools remain outside that catalog and cannot be evolved. Per-tool implementation/verification is recorded in the checklist. Runtime state is process-local and source HMR remains a separate system concern.
- The Electron host now starts the isolated browser controller before launching the Agent BFF and injects its loopback URL and random token into the child process. The controller owns a hidden fixed-viewport BrowserWindow, the eight browser operations, local HTML preview serving and native image shrinking. Preview paths and served resources are checked by realpath against the active workspace. `browserHost.test.ts` verifies authenticated host requests, preview loading, traversal rejection and symlink escape rejection where the platform permits symlink creation.
- Learning port includes the zero-call signal observer, safe model extraction, profile/guideline recall, held-out outcome attribution, learned-skill discovery, idle consolidation, persisted settings, and skill lifecycle controls. Root and nested storage symlinks are rejected. Recovery of interrupted-turn attribution and built-in skill packaging remain open.
- Learning artifact guards now reject VibeHarness control-plane/configuration instructions, verification bypasses, oversized content, unsafe names and paths, and redact recognized credentials. Skills also get the reference's lossy-shortening check and bounded trigger-regex validation. The guard reuses the Agent Memory name contract but remains a separate Learning policy module.
- Steering state and queue implementation are now owned by `loop/ReAct/react.ts`; there is no separate Steering plugin. The loop root is limited to `ReAct/` and `PlanExecute/`.
- Workflow graph contract, profile persistence, baseline state machine, GET/PUT BFF routes, first editable GUI canvas, Agent-side `admit`/pre-mutation gate, child-result contract, host observation collection, task-result gate closure, role-scoped child tool surfaces, and graph-driven root/role/tier policies now exist across the Agent package. Per-session profile selection is persisted with session metadata and read back into the GUI. Child runtime failures and aborts now produce host-verified failed/blocked results and are submitted to workflow gates; deeper blocked-run recovery and full editor parity remain open.
- The checkpoint slice captures/restores write/edit/delete/move/patch and OS-sandboxed `exec` mutations, handles both source and destination as one move checkpoint, preserves file/symlink entry identity, checks restore conflicts, and can resume a multi-file restore after interruption. It is exposed through session BFF routes and the inspector UI; automatic restart recovery, rollback-to-postimage after an error, cleanup/GC and full timeline parity remain open.
- `ReadTool` streams line-numbered UTF-8 slices with bounded output and `offset`/`limit` continuation; PDFs support bounded text extraction, `pages` ranges and a content-addressed parse cache. It attaches bounded PNG/JPEG/GIF/WebP workspace images after selected-model vision capability and file-signature checks, and uses the Electron host to downscale images above 4 MiB or a 1,568-pixel long edge. DeepSeek Flash capability is inferred from its model id with an explicit config override, and Codex Responses models advertise vision. `ReadState` hashes original image bytes at read time; `edit` warns if the disk version changed, and successful `write`/`edit` refresh the baseline. `exec` spills oversized stdout/stderr to a realpath-checked `.vibeharness/tool-output/` artifact and returns a bounded preview. ReAct trims/short-circuits repeated line reads when the source version and original result remain valid in model context. Image attachments cross the generic ToolResult → ReAct/session/event → provider request path; vision-capable models receive provider-formatted images, and old screenshot outputs are digested before compaction removes their image payloads. Shared token-aware slicing and spill integration for every tool remain.
- DeepSeek Messages now reports only terminal `message_delta.usage` to the runtime meter. Its initial `message_start.usage` snapshot is intentionally ignored because the official API defines the terminal usage as the final billed total. Context caching is automatic and has no request-side cache key or cache-control field.
- Provider fallback is implemented as a reusable model policy plus router candidates. The metered runtime exhausts same-provider retries first and only switches on clean transient failures before output, with a two-hop/45-second fallback bound. The Agent's default retry policy now matches MeowCode's five total attempts and 2/4/8/16 second delay ladder, and retry lifecycle events reach the desktop. Exact reconnect error eligibility and interaction between long stream deadlines and the fallback wall-clock cap remain. The `server/Providers` domain owns provider profile list/discovery/save/delete and the persisted live `/api/provider-fallback` route; shared bounded JSON transport lives in `server/Http`, and the toggle appears in Model settings. API responses redact provider credentials. Initial fallback default remains off unless the environment enables it. Explicit per-provider fallback order remains open.
- The `server/Learning` domain now owns its BFF routes for settings, snapshots, manual consolidation, skill lifecycle, and clearing; `server.ts` delegates to the domain module. Existing route integration tests cover persisted enablement, restart restore, malformed values, snapshots, clear, and missing-session handling.
- MeowCode `context.ts` and `context.test.ts` have now been reviewed. VibeHarness already has token estimation, summary-input fitting, provider-native/local compaction, and durable compaction projection, but its default recent-message window previously sliced by count and could discard leading system messages or split an assistant tool call from its result. Added the shared SDK helper `selectRecentConversationMessages`; both SDK and Agent context managers now preserve leading system guidance and move the cut boundary before an entire tool-call turn. The compaction soft trigger reserves output/headroom; ReAct clamps per-request output tokens for models that declare their output ceiling and rejects requests that cannot fit. Broader accounting remains partial; see the ledger rows.
- Custom OpenAI Responses passes a stable hashed session affinity key only to the official API host. It does not send a long-retention option; model-specific cache TTL semantics require a fresh policy audit before implementation. Usage cache reads are forwarded by OpenAI Responses and subscription adapters.
- Provider usage is normalized into disjoint buckets: uncached input, cache reads, and cache writes. OpenAI's reported `input_tokens` includes its cache buckets, so adapters subtract them; DeepSeek Messages already reports uncached input. Runtime max-token budgets still count all prompt buckets, and SDK cache-hit ratios use total prompt tokens as the denominator.
- Full Agent parity remains active. Do not treat this iteration as completion.

## Per-file audit

Status values: `TODO`, `REVIEWED`, `PARTIAL`, `PORTED`, `NOT_APPLICABLE` (must include rationale). Update the row only after verifying source behavior and VibeHarness evidence.

- [ ] `Other` — `__snapshots__/request-snapshot.test.ts.snap` — TODO
- [ ] `Test` — `agent-definition.test.ts` — TODO
- [ ] `Source` — `agent-definition.ts` — TODO
- [ ] `Test` — `agent-loop.test.ts` — TODO
- [ ] `Source` — `agent-loop.ts` — TODO
- [ ] `Test` — `agent-profiles.test.ts` — TODO
- [ ] `Source` — `agent-profiles.ts` — TODO
- [ ] `Test` — `anthropic.test.ts` — TODO
- [ ] `Source` — `anthropic.ts` — TODO
- [~] `Test` — `approval-rules.test.ts` — Agent adaptation in `permissions/ApprovalRules/approvalRules.test.ts`; persistence, exact/prefix matching, path versions, prefix narrowing, and symlink refusal are covered; reference-specific ask/allow/deny policy cases remain.
- [~] `Source` — `approval-rules.ts` — Agent adaptation in `permissions/ApprovalRules/approvalRules.ts`; workspace-local safe storage, command/path matching, and list/revoke/clear are implemented; the full reference rule kinds and policy configurability remain.
- [~] `Test` — `ask-questions.test.ts` — PARTIAL in `tools/AskUserTool/askUserTool.test.ts`, `loop/ReAct/askUserLoop.test.ts`, `server/askUserBroker.test.ts`, and session-route coverage; option normalization, bounds, call-id correlation, suspension/resume, cancellation, timeout, and pending-answer validation are covered. GUI interaction parity still needs end-to-end verification.
- [~] `Source` — `ask-questions.ts` — Adapted in `tools/AskUserTool/askUserTool.ts` with normalized question data, private call-id injection, host interaction token, and formatted tool result. The BFF broker and GUI answer card are implemented; exact visual and interaction parity remains open.
- [x] `Source` — `atomic-json.ts` — Adapted in `context/Persistence/persistence.ts`: same-directory exclusive temp file, file sync, atomic rename, bounded Windows sharing-error retries, text/JSON helpers, and ENOENT-only missing-file handling. Tests live beside the helper; Memory files and extraction cursors now reuse it.
- [~] `Test` — `browser-host.test.ts` — Agent HTTP client tests in `tools/BrowserTool/browserHost.test.ts` cover loopback-only endpoint parsing, typed commands, token header, invalid response envelope, caller abort and timeout. Desktop controller integration is covered by `client/desktop/browser/browserHost.test.ts` for authentication, workspace preview, traversal rejection and symlink escape rejection where supported; native BrowserWindow behavior is tested through an injected fake.
- [~] `Source` — `browser-host.ts` — Agent-side client adaptation in `tools/BrowserTool/browserHost.ts`; typed command/result contract, loopback-only HTTP client, VibeHarness environment configuration, timeout/cancellation and image-shrink request are implemented. Electron controller is implemented in `client/desktop/browser/browserHost.cjs`; real Electron visual interaction is not yet exercised by an end-to-end desktop test.
- [~] `Test` — `browser-tools.test.ts` — Agent adaptation in `tools/BrowserTool/browserTool.test.ts`; conditional registration, host command mapping, navigation validation, screenshot decoding/size bounds and preview input validation are covered. A real Electron browser interaction test remains.
- [~] `Source` — `browser-tools.ts` — Agent adaptation in `tools/BrowserTool/browserTool.ts`; registers navigate/click/type/screenshot/back/reload/preview only when a configured host client exists; validates HTTP(S)/about:blank navigation and screenshot/preview payloads. Desktop control server and hidden browser host are connected; visual interaction parity remains to verify with Electron itself.
- [~] `Test` — `cache-diagnostics.test.ts` — PARTIAL in `context/Cache/Cache.test.ts` plus ReAct integration coverage; stable-prefix comparison, changed instruction/tool attribution, warm/cold/no-hit/unreported usage, and no raw prompt retention are covered; TTL/eviction and broader provider granularity cases remain.
- [~] `Source` — `cache-diagnostics.ts` — PARTIAL in `context/Cache/cacheDiagnostics.ts`; Agent context service records hashed stable-prefix deltas and usage per model request, with bounded state and BFF/UI summary; no eviction claim without a known provider TTL, and model-specific minimum-cache granularity remains.
- [~] `Test` — `cache-profile.test.ts` — PARTIAL adapter coverage in `providers/OpenAI/openAIResponses.test.ts` verifies stable per-session cache-key derivation and omission for compatible gateways; cache-plan policy/breakpoint behavior remains TODO.
- [~] `Source` — `cache-profile.ts` — PARTIAL in provider metadata forwarding and `OpenAIResponsesProvider`; only official endpoint session affinity is implemented. Cache diagnostics, policy profiles, breakpoint planning, and model-specific TTL/retention remain TODO.
- [~] `Test` — `child-result.test.ts` — PARTIAL adaptation in `subagents/Results/childResult.test.ts`; core parsing, evidence merge, fail-closed role checks, and rendering covered; remaining reference edge cases need audit.
- [~] `Source` — `child-result.ts` — PARTIAL adaptation in `subagents/Results/childResult.ts`; child contract, host-evidence merge, role validation, and render helper implemented.
- [ ] `Test` — `code-mode.bridge.test.ts` — TODO
- [ ] `Test` — `code-mode.test.ts` — TODO
- [ ] `Source` — `code-mode.ts` — TODO
- [x] `Test` — `command-risk.test.ts` — Adapted in `permissions/CommandRisk/commandRisk.test.ts`; covers every risk category, high/medium aggregation, wrapped shell commands, dangerous system/outside paths, safe workspace commands, and deletion false positives. 116 focused cases pass.
- [x] `Source` — `command-risk.ts` — Adapted in `permissions/CommandRisk/commandRisk.ts`; risk classification is an approval-preview signal, not an execution sandbox. Fixed the reference-compatible `remove.exe` deletion detector edge case; actual process isolation remains the responsibility of the configured OS-enforced sandbox.
- [~] `Test` — `commit-message.test.ts` — Partial adaptation in `git/Git/commitMessage.test.ts` plus `server/gitRoutes.test.ts` and `git/Git/git.test.ts`; prompt shape, noise filtering, cleanup, retry budget, selected model, staged-only context, and the no-staged BFF rejection are tested. A successful model-backed BFF/desktop round trip still lacks a host-injected fake provider integration test.
- [~] `Source` — `commit-message.ts` — Partial adaptation in `git/Git/commitMessage.ts` and the Git settings UI; gathers only staged diff/stat and recent subjects, filters generated/lock noise, bounds patch input, generates without tools through the selected session model, and retries empty output. Separate utility-model/reasoning controls and an end-to-end model-backed GUI test remain open.
- [~] `Test` — `compaction.test.ts` — PARTIAL in `context/Window/window.test.ts`, `tokenBudget.test.ts`, `compactionState.test.ts`, `loop/ReAct/react.test.ts`, and `context/Sessions/sessions.test.ts`; native/local compaction, recent-turn retention, spill-aware shrinking, token-estimated summary budgets, older-tool-output digests, durable portable and provider-bound projections, stale-prefix rejection, provider/model/endpoint affinity, aborted lifecycle status, usage-threshold warmup scheduling, exact-prefix warmup adoption, persistent compaction usage attribution, and repeated-failure cooldown are covered; staged overflow recovery and full turn-level recovery parity remain.
- [~] `Source` — `compaction.ts` — PARTIAL in `context/Window/window.ts` and `compactionState.ts`; provider-native compaction, local summary fallback, spill-aware shrinking, older-tool-output digests through the runtime-metered provider, estimated token budgets, atomic projection persistence, suffix replay, adapter-declared provider/model/endpoint binding, and journaled lifecycle/recovery are implemented. ReAct schedules background summary warmup from real provider usage, and the policy waits for/adopts a valid warmup against its exact source prefix; adaptive deterministic projections and exact tokenizer accounting remain.
- [~] `Test` — `context.test.ts` — Reviewed against `context/Window/tokenBudget.test.ts`, `window.test.ts`, and the new `defaults/context.test.ts`; token estimation, image accounting, summary fitting, native/local compaction, and recent-window behavior are covered. Added assertions for preserving system messages and keeping assistant tool calls with their results. Full reference utility coverage remains partial.
- [~] `Source` — `context.ts` — Reviewed and mapped to `context/Window/tokenBudget.ts`, `window.ts`, `compactionState.ts`, SDK defaults, and ReAct request preparation. Token estimation, bounded summary input, native/local compaction, spill-aware shrinking, durable projection, a soft trigger with output/headroom reserve, safe recent-window selection, and per-request output clamping for declared model limits are implemented. ReAct now estimates five request categories from the prepared prompt/tools/messages and scales them to reported provider prompt usage; Session persists this breakdown and the composer renders the matching segmented context popover. Per-category values remain estimates rather than provider-reported exact counts; full tool-pair repair, document/thinking accounting, and provider-specific legacy conversion helpers remain unaudited or intentionally provider-specific.
- [~] `Test` — `diff.test.ts` — PARTIAL coverage in `workspace/Files/diffPreview.test.ts`; write/edit/patch safety, local edits within long files, and large rewrite bounds are covered; full reference diff parser and helper edge cases remain.
- [~] `Source` — `diff.ts` — PARTIAL adaptation in `workspace/Files/diffPreview.ts`; write/edit/multi-edit/delete/move/patch approval previews use folded three-line context, bounded LCS work, and a large-rewrite summary. Full reference diff/stat/snippet helpers and exact formatting parity remain.
- [~] `Test` — `edit-content.test.ts` — Partial coverage in `workspace/Files/textEdit.test.ts` and `workspace/Files/textFile.test.ts`; CRLF/BOM preservation, line-number prefixes, re-indentation, ambiguity, replace-all, Unicode quote/dash/NBSP/ellipsis tolerance, and binary/UTF-8/size failures are covered. Other reference-specific write-shaping cases remain.
- [~] `Source` — `edit-content.ts` — Partial Agent adaptation in `workspace/Files/textEdit.ts` and `workspace/Files/textFile.ts`; strict matching, LF/CRLF normalization, line-number prefix stripping, trailing whitespace/indentation tolerance, Unicode quote/dash/NBSP/ellipsis matching, ambiguity reporting, explicit replace-all, and strict bounded UTF-8 reads are implemented. Less common reference write-shaping cases remain.
- [ ] `Test` — `exec/ansi.test.ts` — TODO
- [ ] `Source` — `exec/ansi.ts` — TODO
- [ ] `Test` — `exec/capture.test.ts` — TODO
- [ ] `Source` — `exec/capture.ts` — TODO
- [ ] `Source` — `exec/encoding.ts` — TODO
- [ ] `Source` — `exec/env.ts` — TODO
- [ ] `Source` — `exec/index.ts` — TODO
- [ ] `Test` — `exec/posix-shell.test.ts` — TODO
- [ ] `Source` — `exec/posix-shell.ts` — TODO
- [ ] `Source` — `exec/powershell.ts` — TODO
- [ ] `Source` — `exec/process-tree.ts` — TODO
- [ ] `Source` — `exec/shell-guidance.ts` — TODO
- [ ] `Source` — `exec/shell.ts` — TODO
- [ ] `Source` — `exec/types.ts` — TODO
- [~] `Test` — `file-mentions.test.ts` — PARTIAL in `context/FileMentions/fileMentions.test.ts`, `context/Pdf/pdf.test.ts`, and ReAct integration coverage; quoted-path parsing, shared token-budgeted previews, symlink/traversal rejection, binary fallback, directory tree, PDF text extraction, ephemeral model-context injection, and refresh after workspace-changing tools are covered; deduplication and explicit outside-workspace attachments remain.
- [~] `Source` — `file-mentions.ts` — PARTIAL in `context/FileMentions/fileMentions.ts`; bounded workspace-only `@path` and directory references, including PDF text previews, are injected into prepared model messages and refreshed after successful workspace-changing tools; previews share the Agent line slicer and use token budgets; reference seen-path tracking and explicit outside-workspace attachments remain.
- [ ] `Test` — `git-tools.test.ts` — TODO
- [ ] `Source` — `git-tools.ts` — TODO
- [~] `Test` — `harness-document.test.ts` — PARTIAL coverage in `architecture/Workflow/workflowDocument.test.ts` and `server/workflowRoutes.test.ts`; profile/custom-document API lifecycle cases remain.
- [~] `Source` — `harness-document.ts` — PARTIAL adaptation in `architecture/Workflow/workflowDocument.ts`; graph contract, three builtin seeds, validation, profile persistence, and GET/PUT routes exist; custom architecture lifecycle and runtime consumers remain.
- [ ] `Test` — `http.test.ts` — TODO
- [ ] `Source` — `http.ts` — TODO
- [~] `Test` — `instructions.test.ts` — PARTIAL: baseline, memory, skills, safety, source-signature invalidation and cached include reload are covered; settings parity remains.
- [~] `Source` — `instructions.ts` — PARTIAL: workspace/ancestor guidance, CLAUDE, bounded @includes, rules, memory/learning/skill indexes, and stat-based source-signature cache are implemented; source toggles and exact reference diagnostics remain.
- [ ] `Test` — `job-tools.test.ts` — TODO
- [ ] `Source` — `job-tools.ts` — TODO
- [ ] `Test` — `job-watch.test.ts` — TODO
- [ ] `Source` — `job-watch.ts` — TODO
- [ ] `Test` — `jobs.test.ts` — TODO
- [ ] `Source` — `jobs.ts` — TODO
- [x] `Test` — `learning/guard.test.ts` — Adapted as `context/Learning/guard.test.ts`; covers control-plane and config rejection, bypass guidance, safe text, secret redaction, per-kind limits, names/paths, lossy updates, and trigger regex validation.
- [x] `Source` — `learning/guard.ts` — Adapted as `context/Learning/guard.ts`; maps MeowCode guardrails to `enhance`/`spec`, `vibeharness.agent.json`, `.vibeharness`, and `VIBEHARNESS_*`; recognized secrets are redacted, and path/name/size checks are shared with Agent Memory where appropriate.
- [ ] `Test` — `learning/index.test.ts` — TODO
- [ ] `Source` — `learning/index.ts` — TODO
- [ ] `Test` — `learning/learner.test.ts` — TODO
- [ ] `Source` — `learning/learner.ts` — TODO
- [ ] `Test` — `learning/recall.test.ts` — TODO
- [ ] `Source` — `learning/recall.ts` — TODO
- [x] `Test` — `learning/signals.test.ts` — Adapted as `context/Learning/signals.test.ts`; tests multilingual corrections, explicit save, zero-token gate, repeated failures/recovery, skill reads, error signatures, implicit score, outcome construction, cross-platform paths, and deterministic holdout behavior (11 tests, 36 expectations).
- [x] `Source` — `learning/signals.ts` — Adapted as `context/Learning/signals.ts`; maps `run_command`/`read_file` and `.meowcode` paths to Agent `exec`/`read` and `.vibeharness` paths. This is currently a pure observation layer and is not yet wired into ReAct.
- [x] `Test` — `learning/store.test.ts` — Adapted as `context/Learning/store.test.ts`; covers scope isolation, trait/guideline merging, skill revisions and rollback, retirement, storage symlink refusal, effect thresholds, daily budget, bounded outcomes, journal order, mixed operations, and capacity protection.
- [x] `Source` — `learning/store.ts` — Adapted as `context/Learning/store.ts`; persists the learning artifacts under VibeHarness roots, uses the shared atomic persistence utility, versions and snapshots skills, caps outcome history, and validates root/subdirectory/file symlinks before access. Runtime lifecycle wiring is still TODO.
- [x] `Source` — `learning/types.ts` — Adapted as `context/Learning/types.ts`; covers profile traits, triggered guidelines, effect ledger, turn outcomes, audit journal, idle watermarks, structured learning operations, quotas, and lifecycle identifiers. Persistence and behavior remain unimplemented.
- [ ] `Test` — `logging.test.ts` — TODO
- [ ] `Source` — `logging.ts` — TODO
- [~] `Test` — `loop-guard.test.ts` — PARTIAL in `loop/ReAct/loopGuard.test.ts`, `context/ReadState/readCoverage.test.ts`, and ReAct integration coverage; repeated-call warnings/block, read-range stubs/trimming, visible-result gating, changed-file invalidation, persisted restore, and cross-turn read reuse are covered. `read_many` now exists; generic cross-tool deduplication and coverage reuse from batch reads remain.
- [~] `Source` — `loop-guard.ts` — PARTIAL in `loop/ReAct/loopGuard.ts` and `context/ReadState/readCoverage.ts`; ReAct warns at 3/5/8 identical results, blocks the next exact call, and avoids re-sending visible unchanged read ranges with version-checked snapshots. Bounded cross-turn result deduplication remains.
- [ ] `Test` — `lsp-feedback.runtime.test.ts` — TODO
- [~] `Test` — `memory-extraction.test.ts` — PARTIAL coverage in `context/Memory/memoryExtraction.test.ts`; full source cases still need parity audit.
- [x] `Source` — `memory-extraction.ts` — PORTED into `context/Memory/memoryExtraction.ts`; bounded transcript serialization, synthetic/direct-memory exclusions, validated JSON operations, same-selected-model utility request without tools, 2-tier output budget retry, durable validated cursor, safe apply, notice, and session-delete cleanup are represented. No separate utility model is selected by the reference; reasoning controls are absent from the VibeHarness model contract.
- [x] `Test` — `memory.test.ts` — PORTED coverage in `context/Memory/memory.test.ts`.
- [x] `Source` — `memory.ts` — PORTED into `context/Memory/memory.ts`; user/project roots and index storage are implemented.
- [ ] `Test` — `models-list.test.ts` — TODO
- [ ] `Source` — `models-list.ts` — TODO
- [~] `Source` — `multi-edit.ts` — Partial Agent adaptation in `tools/MultiEditTool/multiEditTool.ts`; ordered per-file planning, prevalidation before writes, atomic writes, rollback, BOM/line-ending preservation and checkpoint integration are implemented. Injected write-failure rollback and the reference's exact receipt format remain.
- [~] `Test` — `native-compaction.test.ts` — PARTIAL in `providers/OpenAI/openAIResponses.test.ts` and `openAISubscription.test.ts`; compact endpoint response and opaque item replay are covered. Anthropic in-band compaction is not supported by the current Agent providers.
- [~] `Source` — `native-compaction.ts` — PARTIAL in `providers/OpenAI/openAIResponses.ts`, `providers/OpenAI/openAISubscription.ts` and `context/Window/window.ts`; OpenAI Responses native compact plus Agent-owned summary fallback are implemented. The current DeepSeek Messages adapter exposes no native compact method and uses summary fallback.
- [ ] `Test` — `output-budget.test.ts` — TODO
- [ ] `Source` — `output-budget.ts` — TODO
- [~] `Test` — `patch.test.ts` — Agent coverage in `workspace/Patch/patch.test.ts` and `tools/PatchTool/patchTool.test.ts`; parser validation, CRLF updates, add/update/delete planning, path/protected-root checks, strict encoding, no writes on late validation failure, checkpoint restore, workflow admission, host approval default-deny, and read-only subagent exclusion are covered. Injected commit-phase failure rollback remains.
- [~] `Source` — `patch.ts` — Agent adaptation in `workspace/Patch/patch.ts` and `tools/PatchTool/patchTool.ts`; bounded Codex-style patch parsing, three-level hunk matching, canonical path protection, whole-patch prevalidation, atomic writes, rollback, read-state updates, host approval, workflow admission, and session checkpoint integration are implemented. Injected commit-phase failure rollback and reference-specific diagnostics remain.
- [ ] `Test` — `paths.test.ts` — TODO
- [ ] `Source` — `paths.ts` — TODO
- [~] `Test` — `pdf.test.ts` — PARTIAL in `context/Pdf/pdf.test.ts` and `tools/ReadTool/readTool.test.ts`; real parser fixture, bounded extraction, page ranges/cap, scan detection, cache hits/invalidation, symlink rejection, and read-tool integration covered; cache corruption and parser failures remain.
- [~] `Source` — `pdf.ts` — PARTIAL in `context/Pdf/pdf.ts`; lazy `pdfjs-dist` text-layer extraction, page ranges, content-addressed bounded disk cache, cache-path symlink protection, output bounds and scanned-PDF detection implemented and exposed by `ReadTool`; native document fallback remains.
- [~] `Test` — `plan-freshness.test.ts` — PARTIAL coverage in `loop/ReAct/planFreshness.test.ts` plus ReAct integration coverage for plan nudges and the final reconciliation gate; session plan persistence is covered across JSON store restart, while event recovery and remaining source edge cases are open.
- [~] `Source` — `plan-freshness.ts` — Adapted as `loop/ReAct/planFreshness.ts`; reconstructs current plan/open-step state and mutation freshness from durable tool call/result messages. Successful `update_plan` also persists validated `Session.plan` state and emits structured `plan_updated` after the tool result; persistence survives session-store restart.
- [ ] `Test` — `promoted-jobs.test.ts` — TODO
- [ ] `Source` — `promoted-jobs.ts` — TODO
- [ ] `Test` — `prompt-budget.test.ts` — TODO
- [ ] `Test` — `prompt-cache-prefix.test.ts` — TODO
- [ ] `Source` — `prompt-optimize/candidate.ts` — TODO
- [ ] `Source` — `prompt-optimize/evaluate.ts` — TODO
- [ ] `Test` — `prompt-optimize/prompt-optimize.test.ts` — TODO
- [ ] `Test` — `prompt-polish.test.ts` — TODO
- [ ] `Source` — `prompt-polish.ts` — TODO
- [ ] `Test` — `prompt-segments.test.ts` — TODO
- [ ] `Source` — `prompt-segments.ts` — TODO
- [ ] `Test` — `prompt-suggestion.test.ts` — TODO
- [ ] `Source` — `prompt-suggestion.ts` — TODO
- [ ] `Test` — `prompt-trajectory.test.ts` — TODO
- [ ] `Source` — `prompt-trajectory.ts` — TODO
- [ ] `Source` — `provider-error.ts` — TODO
- [~] `Test` — `provider-fallback.test.ts` — Partial coverage in `packages/runtime/test/policies.test.ts`, `providers/router.test.ts`, `loop/ReAct/react.test.ts`, and `server/Providers/providerFallback.test.ts`; verifies retry-before-switch, retry lifecycle, pre-output retry eligibility, streamed-output guard, hop limit, capability filtering, full turn continuation, live toggle, invalid input, persistence and restart restore. Wall-clock expiry, exact reference error exclusions, live provider stream switching, and configured order UI remain.
- [~] `Source` — `provider-fallback.ts` — Partial adaptation in `packages/model/src/model.ts` (`ModelFallbackPolicy`/retry lifecycle), `packages/runtime/src/budget.ts`, `providers/router.ts`, `server/Providers/providerFallback.ts`, and `client/desktop/Settings/ProviderFallback`; includes typed events, reference retry count/delays and visible lifecycle, retry-before-switch, transient/pre-output guard, two-hop/45-second fallback bounds, capability-aware candidates, persisted live BFF/settings toggle and ReAct continuation. Exact MeowCode reconnect classification, fallback timing, and explicit fallback priority remain.
- [ ] `Test` — `provider.test.ts` — TODO
- [ ] `Source` — `provider.ts` — TODO
- [ ] `Test` — `proxy.test.ts` — TODO
- [ ] `Source` — `proxy.ts` — TODO
- [x] `Test` — `read-coverage-persistence.test.ts` — PORTED coverage in `context/ReadState/readCoverage.test.ts` and ReAct integration tests; snapshot restore after cleared in-memory state, changed-file invalidation, visible-result gating, range trim/stub, path containment and tool-flow integration are covered.
- [x] `Test` — `read-slice.test.ts` — PORTED in `workspace/Files/lineSlice.test.ts`; token-budgeted CJK/prose slicing, numbered lines, continuation offsets and past-end behavior are covered.
- [~] `Source` — `read-slice.ts` — PARTIAL adaptation in `workspace/Files/lineSlice.ts`, `tools/ReadTool/readTool.ts`, and `context/FileMentions/fileMentions.ts`; both streaming reads and @mention previews use the same token-aware line formatting, line numbers, continuation offsets, and bounded output. Reference tool invocation-envelope formatting remains intentionally Agent-specific.
- [~] `Source` — `read-state.ts` — PARTIAL adaptation in `context/ReadState/readState.ts` and `readCoverage.ts`; SHA-256 versions, bounded line ranges, context-visibility checks, atomic version-checked coverage snapshots, repeated-read stubs and covered-prefix trimming are implemented. Durable baseline hashes and cross-turn output deduplication remain.
- [ ] `Test` — `reasoning-catalog.test.ts` — TODO
- [ ] `Source` — `reasoning-catalog.ts` — TODO
- [ ] `Test` — `redact.test.ts` — TODO
- [ ] `Source` — `redact.ts` — TODO
- [ ] `Test` — `request-projection.test.ts` — TODO
- [ ] `Source` — `request-projection.ts` — TODO
- [ ] `Test` — `request-snapshot.test.ts` — TODO
- [ ] `Source` — `request-snapshot.ts` — TODO
- [ ] `Test` — `responses.test.ts` — TODO
- [ ] `Source` — `responses.ts` — TODO
- [x] `Test` — `rules.test.ts` — PORTED coverage in `context/Rules/rules.test.ts`.
- [x] `Source` — `rules.ts` — PORTED into `context/Rules/rules.ts`; `.vibeharness/rules` path; budgets and symlink guards are covered.
- [ ] `Test` — `run-command.test.ts` — TODO
- [ ] `Test` — `runtime.agent-profile.test.ts` — TODO
- [~] `Test` — `runtime.approval.test.ts` — Partial equivalent coverage in `src/kernel/harness.test.ts` and `src/server/Approvals/approvalRoutes.test.ts`; read-only tools are resolved from the live task/meta catalog, Ask-mode suspension and decision delivery are covered, and stale file-preview changes trigger refreshed confirmation. Remembered path-rule parity remains open.
- [ ] `Test` — `runtime.cache-keepalive.test.ts` — TODO
- [ ] `Test` — `runtime.checkpoint.test.ts` — TODO
- [ ] `Test` — `runtime.delete-confirm.test.ts` — TODO
- [ ] `Test` — `runtime.native-compaction.test.ts` — TODO
- [ ] `Test` — `runtime.plan-nudge.test.ts` — TODO
- [ ] `Test` — `runtime.plan-retire.test.ts` — TODO
- [ ] `Test` — `runtime.plugins.test.ts` — TODO
- [ ] `Test` — `runtime.prompt-segments.test.ts` — TODO
- [ ] `Test` — `runtime.provider-policy.test.ts` — TODO
- [ ] `Test` — `runtime.ptc-bridge.test.ts` — TODO
- [ ] `Test` — `runtime.sandbox.test.ts` — TODO
- [ ] `Test` — `runtime.speech-style.test.ts` — TODO
- [ ] `Test` — `runtime.stability.test.ts` — TODO
- [ ] `Test` — `runtime.subagent-modes.test.ts` — TODO
- [ ] `Test` — `runtime.subagent.test.ts` — TODO
- [ ] `Test` — `runtime.test.ts` — TODO
- [ ] `Test` — `runtime.tool-feedback.test.ts` — TODO
- [ ] `Test` — `runtime.trace.test.ts` — TODO
- [ ] `Source` — `runtime.ts` — TODO
- [ ] `Test` — `runtime.workflow.test.ts` — TODO
- [ ] `Test` — `sandbox/denial.test.ts` — TODO
- [ ] `Source` — `sandbox/denial.ts` — TODO
- [ ] `Test` — `sandbox/e2e.test.ts` — TODO
- [ ] `Source` — `sandbox/errors.ts` — TODO
- [ ] `Test` — `sandbox/policy.test.ts` — TODO
- [ ] `Source` — `sandbox/policy.ts` — TODO
- [ ] `Test` — `sandbox/runner-args.test.ts` — TODO
- [ ] `Source` — `sandbox/runner-args.ts` — TODO
- [ ] `Source` — `sandbox/runner-client.ts` — TODO
- [ ] `Source` — `sandbox/types.ts` — TODO
- [ ] `Test` — `sandbox/windows/abi.test.ts` — TODO
- [ ] `Source` — `sandbox/windows/abi.ts` — TODO
- [ ] `Source` — `sandbox/windows/acl.ts` — TODO
- [ ] `Source` — `sandbox/windows/errors.ts` — TODO
- [ ] `Source` — `sandbox/windows/ffi.ts` — TODO
- [ ] `Source` — `sandbox/windows/index.ts` — TODO
- [ ] `Source` — `sandbox/windows/job.ts` — TODO
- [ ] `Source` — `sandbox/windows/path-boundary.ts` — TODO
- [ ] `Source` — `sandbox/windows/probe.ts` — TODO
- [ ] `Source` — `sandbox/windows/runner.ts` — TODO
- [ ] `Test` — `sandbox/windows/sid.test.ts` — TODO
- [ ] `Source` — `sandbox/windows/sid.ts` — TODO
- [ ] `Source` — `sandbox/windows/spawn.ts` — TODO
- [ ] `Source` — `sandbox/windows/token.ts` — TODO
- [~] `Test` — `search.stream.test.ts` — Partial coverage in `workspace/Search/search.test.ts` and `tools/{GlobTool,GrepTool}/*.test.ts`; bundled binary, UTF-8/path handling, abort-before-spawn, filtering, result/context limits, and tool integration are covered. Chunk-boundary decoding, live cancellation, and timeout/output-cap behavior need dedicated tests.
- [~] `Test` — `search.test.ts` — Partial coverage in `workspace/Search/search.test.ts` and Glob/Grep integration tests; workspace/protected-root checks, ignored folders, literal and regex matching, context lines, and result caps are covered. Reference full search error/overflow cases remain.
- [~] `Source` — `search.ts` — Agent utility in `workspace/Search/search.ts` plus `GlobTool` and `GrepTool`; packaged ripgrep, workspace/protected-root validation, ignored paths, cancellation, timeout/output bounds, glob results, and grep context are implemented. GUI file listing diagnostics and full spill semantics remain separate/incomplete.
- [ ] `Source` — `session-export-html.ts` — TODO
- [ ] `Source` — `session-export-markdown.ts` — TODO
- [ ] `Test` — `session-export.test.ts` — TODO
- [ ] `Source` — `session-export.ts` — TODO
- [~] `Test` — `session-recovery.test.ts` — PARTIAL adaptation in `context/Sessions/sessions.test.ts`, `context/Turns/turnJournal.test.ts`, `context/Turns/partialResponse.test.ts` and session route tests; unmatched call recovery, torn journal tail repair, pending approval denial, bounded partial output recovery and duplicate avoidance, and interrupted compaction closure are covered.
- [~] `Source` — `session-recovery.ts` — PARTIAL Agent adaptation in `context/Sessions/sessions.ts`, `context/Turns/turnJournal.ts` and `context/Turns/partialResponse.ts`; repairs transcript tool pairs, journals turns/approvals/prompts/compaction lifecycle, and restores matching partial assistant output through session GET. Provider execution itself is not resumed after interruption.
- [~] `Test` — `session-search.test.ts` — Agent/session route tests cover grouped session hits, repeated-match ranges, bounded snippets, title-first ranking, context hydration, corrupt-file tolerance, and GUI row ordering. Reference scan diagnostics and large-corpus index behavior remain.
- [~] `Source` — `session-search.ts` — JSON session scan in `context/Sessions/sessions.ts` returns grouped session hits, bounded multi-occurrence snippets, match ranking, optional context, and `excludeSessionId`; UI renders selectable session headers and message rows. Reference LRU/shadow index and scan diagnostics remain; shadow-index format was not copied because this store uses atomic JSON snapshots rather than append-only JSONL.
- [ ] `Test` — `session-store.native.test.ts` — TODO
- [~] `Test` — `session-store.test.ts` — PARTIAL Agent adaptation coverage in `context/Sessions/sessions.test.ts`, `context/Turns/turnJournal.test.ts`, `context/Turns/partialResponse.test.ts` and BFF session route tests; persistent transcripts, recovery normalization, search/export, title/workflow/model metadata, per-session model selection, recovered turn lifecycle, trace inheritance, approval history, queued prompts, partial output recovery, and compaction recovery are covered.
- [~] `Test` — `session-store.trace.test.ts` — PARTIAL Agent coverage in `context/Sessions/sessions.test.ts`, `subagents/Runner/runner.test.ts`, and `sessionRoutes.test.ts`; defaults, explicit trace assignment, branch and subagent inheritance, and BFF exposure are covered; trace query/filter behavior remains.
- [~] `Source` — `session-store.ts` — PARTIAL Agent implementation in `context/Sessions/sessions.ts`, `context/Turns/turnJournal.ts` and `context/Turns/partialResponse.ts`; persistent JSON transcripts, atomic metadata, per-session model resolution, trace identity, turn/approval/queue journaling, and bounded partial output recovery are implemented. Settings history and broader recovery semantics remain.
- [~] `Test` — `snapshot-store.test.ts` — PARTIAL adaptation in `context/Checkpoints/checkpoints.test.ts`, Delete/Move tool tests, `tools/ExecTool/execTool.test.ts`, and `checkpointRoutes.test.ts`; content-addressed blobs, multi-path move snapshots, symlink identity, write/edit/delete/move/patch and sandboxed exec run grouping, restore conflicts, resumable multi-file restore, size limit, deletion cleanup, and BFF route are covered; GC/reference lifecycle and rollback-to-postimage failure recovery remain.
- [~] `Source` — `snapshot-store.ts` — PARTIAL adaptation in `context/Checkpoints/checkpoints.ts`; session-owned content-addressed pre/post images, multi-path transactional capture, file/symlink identity, conflict-checked crash-resumable restore, and before/after workspace observation around sandboxed exec are implemented; base/index lifecycle, GC, rollback-to-postimage journal, automatic restart recovery, metadata fidelity, and scanner limits remain.
- [ ] `Test` — `speech-style.test.ts` — TODO
- [ ] `Source` — `speech-style.ts` — TODO
- [~] `Test` — `sse.test.ts` — Provider SSE reader coverage in `src/kernel/providers/Stream/sse.test.ts` and the DeepSeek Messages/OpenAI custom and subscription Responses adapter tests covers split UTF-8/frame assembly, multiline and `[DONE]` behavior, abort, first-content/no-progress deadlines, continued slow output, and unchanged provider event mapping. MeowCode's retry/reconnect integration behavior remains open.
- [~] `Source` — `sse.ts` — Shared progress-aware reader in `src/kernel/providers/Stream/sse.ts` replaces unbounded reads for DeepSeek Messages, custom OpenAI Responses, and OpenAI subscription Responses. It preserves provider-specific event mapping, handles cancellation, first-content and post-content idle deadlines, and stops streams with no content progress. Retry lifecycle and default attempt delays now live in the reusable runtime policy; exact MeowCode error eligibility and fallback timing remain.
- [ ] `Test` — `stage.test.ts` — TODO
- [ ] `Source` — `stage.ts` — TODO
- [ ] `Test` — `thinking-budget.test.ts` — TODO
- [ ] `Source` — `thinking-budget.ts` — TODO
- [~] `Test` — `title-generator.provider.test.ts` — Agent adapter tests in `providers/{DeepSeek,OpenAI}/*.test.ts` verify the request output-token cap reaches Messages and Responses; provider-utility and reasoning retry parity are not implemented.
- [~] `Test` — `title-generator.test.ts` — `context/Sessions/titleGenerator.test.ts` covers bounded isolated requests, JSON/fenced output, answer-like fallback rejection, and input caps; display-width and provider failure edge cases remain.
- [~] `Source` — `title-generator.ts` — Agent implementation in `context/Sessions/titleGenerator.ts`, launched as a non-blocking first-user-message sidecar by the BFF, persisted without overwriting manual titles, and broadcast to the GUI; provider-specific utility selection, request usage accounting, retry, and live-subagent deferral remain.
- [~] `Test` — `tool-budget.test.ts` — PARTIAL in `context/ToolOutput/toolOutput.test.ts`; CJK-aware size estimates, head/tail retention, omitted-token reporting, and UTF-16 boundary safety are covered; exported head-only/tail-only helpers from the reference are not required by current call sites.
- [~] `Source` — `tool-budget.ts` — PARTIAL in `context/ToolOutput/toolOutput.ts`; shared estimated-token truncation keeps output head/tail and reports original/omitted counts, while oversized raw output is persisted for paging. Token counts are heuristic and the reference's separate head-only/tail-only helpers are not ported.
- [ ] `Test` — `tool-catalog.test.ts` — TODO
- [ ] `Source` — `tool-catalog.ts` — TODO
- [ ] `Test` — `tool-contract.test.ts` — TODO
- [ ] `Source` — `tool-contract.ts` — TODO
- [~] `Test` — `tool-feedback.test.ts` — PARTIAL in `loop/ReAct/toolFeedback.test.ts` and ReAct integration tests; bounded raw arguments, invalid-schema correction guidance, unavailable-tool surface listing, and feedback visibility in the next model request are covered; other rejection classes remain.
- [~] `Source` — `tool-feedback.ts` — PARTIAL in `loop/ReAct/toolFeedback.ts` and `react.ts`; invalid arguments and unavailable task/meta tools receive structured feedback using the current prepared tool list. Provider/plugin/tool runtime failures retain their original errors; deferred tool discovery is not advertised because this Agent has no `tool_search` capability.
- [ ] `Test` — `tool-input.test.ts` — TODO
- [ ] `Source` — `tool-input.ts` — TODO
- [~] `Test` — `tool-output.test.ts` — PARTIAL coverage in `context/ToolOutput/toolOutput.test.ts` and `tools/ExecTool/execTool.test.ts`; inline passthrough, full artifact contents, estimated-token preview, CJK sizing, and exec wiring are covered; seven-day cleanup retention is exercised, while cleanup edge cases remain.
- [~] `Source` — `tool-output.ts` — PARTIAL in `context/ToolOutput/toolOutput.ts`; workspace-contained artifact creation, token-budgeted head/tail preview, original/omitted token notice, path pointer and seven-day cleanup are implemented; cleanup edge cases and provider-exact token accounting remain.
- [~] `Test` — `tool-progress.test.ts` — `loop/ReAct/toolProgress.test.ts`, `Chat/toolProgress.test.ts`, ReAct integration, DeepSeek Messages/OpenAI Responses adapter tests, and runtime retry policy coverage verify closed-path extraction, throttling, event-before-execution, provider mapping, view labels, and no retry after argument streaming. Exact reference plan-file fallback presentation remains.
- [~] `Source` — `tool-progress.ts` — PARTIAL in `loop/ReAct/toolProgress.ts`, model `tool_call_delta`, DeepSeek/OpenAI Responses adapters, ReAct event forwarding, and desktop main-chat/subagent status cards; progress is throttled and ephemeral. Plan-document-specific fallback paths and all reference timeline styling remain.
- [~] `Test` — `tool-sets.test.ts` — PARTIAL adaptation in `tools/toolSets.test.ts`: assembled task/meta surfaces, live workflow-admission references, write-operation admission coverage, and ToolProgram availability stay synchronized. The reference's separate static policy-set comparisons do not map to this manifest-driven runtime.
- [~] `Test` — `tools.file-ops.test.ts` — Partial per-tool coverage in Read/Write/Edit/MultiEdit/Patch/DeleteFile/MoveFile tests; workspace containment, source protection, snapshots, symlink handling, stale reads, CRLF/BOM, ordered multi-file edits, prevalidation and checkpoint restore are covered. Injected mid-commit failure/rollback and reference approval-preview details remain.
- [ ] `Test` — `tools.sandbox.test.ts` — TODO
- [~] `Test` — `tools.test.ts` — PARTIAL across the individual Agent tool tests, including vision reads, automatic desktop downscaling and oversized-image fallback in `tools/ReadTool/readTool.test.ts`; reference tests for remaining file/search/media tools are not ported.
- [~] `Source` — `tools.ts` — PARTIAL adaptation across `tools/`, `workspace/`, and `git/`; `read_many`, `list_dir`, `glob`, `grep`, `multi_edit`, `patch`, `delete_file`, `move_file`, and vision-gated image reading with optional Electron downscaling via `ReadTool` now join read/write/edit/exec/git/memory/meta/subagent operations. Batch-read coverage reuse, video/web/MCP tools, and remaining reference tools are open.
- [ ] `Test` — `trace.test.ts` — TODO
- [ ] `Source` — `trace.ts` — TODO
- [ ] `Test` — `turn-budget.test.ts` — TODO
- [ ] `Source` — `turn-budget.ts` — TODO
- [ ] `Source` — `turndown-plugin-gfm.d.ts` — TODO
- [ ] `Source` — `types.ts` — TODO
- [ ] `Test` — `verify.runtime.test.ts` — TODO
- [ ] `Test` — `verify.test.ts` — TODO
- [ ] `Source` — `verify.ts` — TODO
- [~] `Test` — `video.test.ts` — Adapted in `tools/VideoTool/videoTool.test.ts`; metadata parsing, timestamps, no-image meta mode, one-call nine-frame storyboard, exact frame attachment, output cleanup, ffmpeg-unavailable behavior, frame bounds, vision capability, protected workspace paths, and Spec/Enhance integration are covered. Platform ffmpeg behavior still requires a manual end-to-end check with installed binaries.
- [~] `Source` — `video.ts` — Adapted in `tools/VideoTool/video.ts` plus `videoTool.ts`; uses system ffmpeg/ffprobe with bounded process output/time and abort propagation, temp cleanup, workspace realpath protection, native model vision capability, meta/storyboard/exact-frame modes, and an evolvable max-frame limit. Native binary behavior is not exercised by unit tests.
- [~] `Test` — `web-fetch.test.ts` — PARTIAL in `tools/WebFetchTool/webFetchTool.test.ts`; HTML-to-Markdown, trust notice, same-origin redirects, private/loopback IP blocks, schemes, credentials, content type/size caps and cancellation are covered; timeout, DNS rebinding and provider-specific fetch remain.
- [~] `Source` — `web-fetch.ts` — PARTIAL in `tools/WebFetchTool/webFetchTool.ts`; bounded anonymous HTTP fetch, same-origin redirect policy, private-host rejection, HTML-to-GFM Markdown, untrusted-content notice and cancellation are integrated; DeepSeek Fetch API and runtime settings are not yet ported.
- [~] `Test` — `web-search.test.ts` — PARTIAL in provider adapters, `WebSearchTool/webSearchTool.test.ts`, and ReAct integration tests for request mapping, routing, citations, provider filtering, token usage, request billing, and durable session attribution; broader provider coverage remains.
- [~] `Source` — `web-search.ts` — PARTIAL in `providers/webSearch.ts`, `providers/DeepSeek/deepSeekSearch.ts`, and `providers/OpenAI/openAIWebSearch.ts`; provider adapters live in their provider folders, and ReAct hides the tool when the selected provider has no configured backend. Search/model token usage and generated-speed samples are persisted per session, exposed by the session API, and summarized in the session inspector. The generic tool result also carries side-request counts, including the successful DeepSeek search request. Anthropic-native paths, configurable backend policy, full pricing calculation, and pixel-level UI parity remain.
- [~] `Test` — `web-tools.runtime.test.ts` — PARTIAL in `harness.test.ts` and `loop/ReAct/react.test.ts`; manifest loading, `web_fetch`/`web_search` task-surface registration, read-only/parallel-safe declarations, host approval, reviewer-role exposure, and provider-capability filtering are checked.
- [~] `Test` — `web-tools.test.ts` — PARTIAL in WebFetch, provider adapter, and WebSearchTool tests; generic HTTP fetch, provider-native request shapes, DeepSeek/OpenAI routing, unsupported-provider behavior, result filtering, citations, token usage forwarding, and session persistence are covered. DeepSeek request-cost accounting remains.
- [~] `Test` — `workflow-runtime.test.ts` — PARTIAL adaptation in `architecture/Workflow/workflowRuntime.test.ts`; admission, gates, evidence, lane DAG, graph freeze, root/role prompt and tool overrides, subagent limits/budgets, and tier instructions are covered; broader host lifecycle and editor integration remain.
- [~] `Source` — `workflow-runtime.ts` — PARTIAL adaptation in `architecture/Workflow/workflowRuntime.ts`; graph drives gate order, root prompt/tool policy and delegation limits, role prompt/tool/budget overrides, tier instructions, and evidence-based admission; broader host evidence, role lifecycle, and snapshot semantics remain.
- [~] `Source` — `child-result.ts` — PARTIAL adaptation in `subagents/Results/childResult.ts`; tests pass for core contract behavior, but evidence capture from more tool types and source edge-case parity remain.
- [~] `Test` — `child-result.test.ts` — PARTIAL adaptation in `subagents/Results/childResult.test.ts`; 13 tests / 37 assertions currently cover key cases.
- [x] `Test` — `workspace-watcher.test.ts` — PORTED in `workspace/Watcher/workspaceWatcher.test.ts` plus BFF SSE coverage; batching, ignored directories, Git metadata signaling, close cleanup, and live event delivery are asserted.
- [x] `Source` — `workspace-watcher.ts` — PORTED in `workspace/Watcher/workspaceWatcher.ts`; recursive watch with root-only fallback, bounded path batching, ignored generated/VCS directories, separate `.git` signal, and deterministic close. The server broadcasts `workspace-changed`; the desktop refreshes affected workspace listings/previews and the active Git view.

## Iteration log — 2026-12-12

1. Audited the reference Agent inventory: 258 files total; 131 `*.test.ts`; 126 non-test files, including implementation modules and one snapshot/other artifact. The checklist above is the source of truth; statuses remain TODO until a reviewed behavior has corresponding implementation/test evidence.
2. Studied reference `rules.ts` and `rules.test.ts`. Preserved the rule contract: lower kebab-case names, markdown CRUD, heading-derived titles, bounded file bytes, `priority`/`enabled`/`budget` frontmatter, descending priority order, per-rule and aggregate token budgets, and workspace realpath containment. Renamed `.meowcode/rules` to `.vibeharness/rules` to keep product data names owned by VibeHarness.
3. Studied reference `instructions.ts`. First port covers workspace `AGENTS.md`, `.vibeharness/AGENTS.md`, `CLAUDE.md`/`CLAUDE.local.md`, nearby ancestor `AGENTS.md`, bounded `@relative/path` includes, provenance labels, precedence text, memory guidance/index, safe realpath checks, symlink rejection for ancestor rules, and a 4k-token cap. Skills, learned preferences and signature-based reload/cache behavior are now implemented; source toggles and exact reference diagnostics remain open.
4. Integrated instruction loading as an Agent-owned context plugin and an optional ReAct dependency. Optional injection is intentional: standalone loop compositions must keep working; the complete Agent manifest provides the plugin. A first full-suite run caught mandatory-injection failures in synthetic loop hosts. Changed only Agent plugin wiring (no kernel changes), then added a ReAct test proving guidance reaches the model request.
5. Verification this iteration: `bun run build` passed; `bun run test` passed with 115 tests, 0 failures, 468 expectations across 30 files. Focused rules/instructions/ReAct tests also passed with 15 tests and 43 expectations. The full suite includes the Agent harness manifest check and the ReAct model-request injection test.
6. Next study/implementation: compare MeowCode's multi-stage overflow escalation and durable tool-digest recovery with the current Agent-owned compaction projection. Preserve opaque provider payloads and keep provider protocol handling in Agent adapters. Recheck warmup cancellation/failure backoff and side-call accounting against the reference before claiming lifecycle parity.



## Iteration log — memory study started

- Read the complete reference `memory.ts` plus `memory.test.ts` cases. Storage API surface: `MemoryScope` (`user`/`project`), four memory types, kebab-case fact names (reserving `memory` to avoid Windows collision), markdown `MEMORY.md` index, fact-file YAML-subset frontmatter, list/read/write/save/delete/clear, index reconciliation that preserves human notes, and a cold-start guide even when no memories exist.
- Read the extraction API and tests to map the next boundary. Extraction is a separate follow-up: serialize recent unsynthetic messages under a token budget; request JSON-only operations through a utility model channel; validate/clip every op before writes; skip distillation after direct memory tool writes; apply each operation independently; notify the following turn without narrating to the user.
- Adapt storage roots to VibeHarness-owned locations: user memory under `~/.vibeharness/memory`; project memory under `<workspace>/.vibeharness/memory`. Agent memory content must never use `.meowcode` paths.

## Iteration log — memory storage implemented

- Ported `memory.ts` plus the observable behaviors in `memory.test.ts` into `context/Memory/`; each user/project fact lives in its own markdown file, `MEMORY.md` is a recoverable index, updates preserve creation date/type, index rewrites retain human notes, and list/clear operations preserve unrelated files.
- Used VibeHarness paths (`~/.vibeharness/memory`, `<workspace>/.vibeharness/memory`), added realpath/symlink checks around the app-owned memory directories and fact files, and kept the reference tool schema separate from raw filesystem paths.
- Connected the cold-start Memory guide and the two scope indexes into every prepared workspace instruction block. Added `memory_read`, `memory_write`, and `memory_delete` as separate PascalCase tool folders, each with a sibling integration test, and added them to the Agent manifest and host policy.
- Automatic post-turn extraction is implemented partially; see the checked status entries and the latest memory extraction iteration in `LEARNING.md` for limits and verification.
- Focused verification after this work: `bun run build` passed; 23 tests/108 expectations passed across Memory, Instructions, memory tools, and the Agent harness. Full repository suite is pending final pass for this iteration.


## Latest verified increment — ReAct Steer scheduling and workflow roles

- ReAct parallel Steer scheduling: queued Steer stops pending launches, active tools drain, started results remain in original call order, skipped calls receive paired result records, and Steer is consumed before the next model request. Regression tests cover ordinary parallel/serial behavior, interruption and cancellation.
- Workflow roles: BFF role metadata feeds the editor's role selector and default prompt; a restore-default action clears the prompt override. Well-formed role ids are persisted, and a graph `custom` role executes through the registered general role, or the first available role if general is absent, while preserving the graph node name, prompt, explicit tool allowlist and limits.
- Verification: focused role tests passed (14 tests / 116 expectations); `bun run build` and `bun run test` passed; full suite: 268 tests / 1,132 expectations. Kernel unchanged.
- Continue auditing reference workflow role lifecycle and GUI behavior. Arbitrary role creation/registration, multiple distinct custom-role semantics, full workflow recovery, and pixel-level editor comparison remain open.

## Iteration — parallel Steer boundary and workspace discovery tools

- Rechecked `loop/ReAct/react.ts`: the bounded scheduler keeps the existing `readOnly && parallelSafe` gate and maximum concurrency, races active tool completion against the synchronous SteeringQueue notification, stops launching pending calls once Steer is observed, drains already-started calls, persists results in original model order, writes paired skipped results, then appends Steer before requesting the model again. Cancellation still takes priority. Regression tests exercise normal parallel completion and the Steer boundary.
- Added the Agent-owned `read_many` tool. It accepts 1–12 paths, deduplicates normalized paths, splits an estimated token budget across files, reuses ReadTool realpath/protected-root/PDF/UTF-8 checks, and reports per-file failures without failing the full batch. It is registered in the manifest and catalog, allowed by the host read-only approval policy, and included in reviewer subagent read-only capabilities. Cross-turn read-coverage reuse from its per-file sections is still open.
- Added `list_dir` with workspace realpath containment, ignored build/dependency/VCS entries, stable case-insensitive ordering and bounded output. It is registered with the same approval and reviewer policies; large results report an omitted-entry count. Reference artifact spill for oversized listings is not implemented yet.
- Focused tests passed: 35 tests / 165 expectations covering ReAct parallel/Steer/cancel behavior, both discovery tools, tool manifest and approval, and reviewer policy. Full `bun run test` then passed: 327 tests / 1,391 expectations across 75 files, including TypeScript checks and desktop GUI production build. One earlier full-suite run had a workflow tools-list expectation failure (updated for the new read-only tools) and a Git route timeout under parallel load; workflow passed on focused rerun and the Git test passed in isolation.

## Iteration — cross-platform file and content search

- Reference `search.ts` uses a packaged ripgrep binary rather than assuming a system executable. Added `@vscode/ripgrep` as a declared dependency of both the Agent package and root host so dynamically loaded plugin modules can resolve the bundled executable from the runtime cache on Windows/macOS/Linux.
- Added `workspace/Search/search.ts` with realpath workspace/protected-root checks, ignored VCS/build/dependency patterns, UTF-8 chunk decoding, abort forwarding, a 30-second process timeout and a 16 MiB output ceiling. Search tools never execute a shell command.
- Added `glob` and `grep` as independent tool packages. They support sorted glob paths, regular-expression or fixed-string content matching, case sensitivity, bounded context lines, bounded results, and workflow/reviewer read-only policies. The protected Agent path is passed as a final ripgrep exclusion so a broad workspace search cannot enumerate it.
- Verification: focused search/manifest/workflow tests passed (13 tests / 118 expectations). Full `bun run test` passed: 334 tests / 1,421 expectations across 78 files, including TypeScript checks and desktop GUI production build. Kernel unchanged.

## Iteration — resilient multi-edit

- Added the Agent-owned `workspace/Files/textEdit.ts` and wired it into single-file `edit` plus the new `MultiEditTool`. Match order prefers exact text, then line-ending normalization, copied read line-number prefixes, trailing whitespace, and indentation. Multiple hits fail closed unless the request explicitly chooses `replaceAll`.
- `multi_edit` groups requests by canonical path, applies same-file requests in input order, checks every path/read/match before the first write, and uses same-directory temporary files plus rename for each commit. It captures each workspace mutation in the existing per-run checkpoint. If a later commit fails or cancellation is observed between files, it restores prior bytes and updates the checkpoint where the session store remains available.
- Strict UTF-8 decoding, binary and 4 MiB guards, BOM preservation, and per-match CRLF/LF preservation are covered. Unicode quote/dash normalization and injected mid-write failure tests remain open; the text edit utility is deliberately marked partial.
- Verification at this point: `bun run build` passed; focused edit tests passed (12 tests / 115 expectations). Full `bun run test` passed: 342 tests / 1,456 expectations across 80 files, including the GUI production build. No kernel changes in this increment.

## Iteration — Unicode-tolerant text edits

- Rechecked the reference's final edit matching tier: straight and typographic quote families, ASCII and typographic dashes, and regular/NBSP spaces can match while replacement uses the original byte span. This must run after exact/EOL and whitespace matching so exact edits remain preferred.
- Added a Unicode-flexible matcher to `workspace/Files/textEdit.ts`, including multi-line CRLF-aware matching and `replaceAll`; it returns offsets into the original content, so typographic characters outside the edited span remain untouched. `EditTool` and `MultiEditTool` share this behavior and report the tolerance level.
- Focused edit tests pass (16 tests / 49 expectations): typographic quotes, em dash, NBSP, Unicode ellipsis, strict UTF-8/binary/size handling, BOM/CRLF preservation, ambiguity and replace-all. The shared strict reader/shaper is now used by `EditTool` and `WriteTool`; their previous replacement path decoded invalid bytes lossily.
- Final verification: `bun run test` passed (350 tests / 1,482 expectations across 81 files), including type checks and desktop GUI build. `git diff --check` exited 0 with line-ending notices only. No kernel package edits were made in this iteration.

## Iteration — transactional workspace patch tool

- Studied MeowCode `patch.ts` and tests. The reference accepts `*** Begin/End Patch` blocks with add/update/delete sections, applies context hunks using exact → trailing-whitespace → trimmed matching, preserves line endings, and plans all operations before writing so a bad later hunk cannot leave earlier files changed.
- Added `workspace/Patch/patch.ts` and `tools/PatchTool/patchTool.ts`. Patch size and file count are bounded; paths are canonicalized and limited to the task workspace; protected Agent paths, duplicate targets, unsafe text encodings and binary updates are rejected. All hunks are validated before the first write. Each operation records a workspace checkpoint; a commit-phase failure or cancellation rolls back applied operations.
- Registered `patch` as an Agent tool requiring `workspace:edit` approval, added it to workflow admission requirements and ensured read-only child policies exclude it. Added parser/planner and runtime integration tests, including checkpoint restoration and fail-closed multi-file prevalidation.
- Focused patch/harness/workflow/subagent tests passed (20 tests / 144 expectations). Full `bun run test` passed (357 tests / 1,515 expectations across 83 files), including type checks and GUI production build. `git diff --check` exited 0 with only Git line-ending notices. Commit-phase injected-failure rollback and richer hunk diagnostics remain gaps.

## Iteration — checkpoint-safe delete and move tools

- Studied `tools.ts` delete/move call sites and runtime snapshot behavior. `delete_file` must remove a symlink itself rather than its referent. `move_file` supports optional overwrite and has to checkpoint both source and destination as a single filesystem operation.
- Added shared `workspace/Files/workspacePath.ts` resolution that checks lexical workspace containment and canonicalizes parent paths while preserving a final symlink entry. Registered separate `DeleteFileTool/` and `MoveFileTool/` plugins with default-deny host approval, workflow `admit` requirements, subagent read-only exclusion, manifest entries, and sibling integration tests.
- Extended Agent checkpoints with multi-path capture and symlink-aware content-addressed snapshots/restoration. Fixed a first-preimage bug: a path created earlier in a run must retain its original null preimage across later writes; null preimages and null postimages are now preserved rather than replaced by the skipped sentinel.
- Focused checkpoint/tool/harness/workflow/subagent tests passed (28 tests / 189 expectations), including regular file restore, overwrite restore, symlink delete/move restore, protected paths, escape paths, and directory refusal. Full `bun run test` passed (366 tests / 1,563 expectations across 85 files), including type checks and desktop GUI production build. `git diff --check` exited 0; no touched file has lines over 120 characters.

## Latest verified increment — generic tool output bounds

- `ReAct` now bounds every non-`exec` tool result through the Agent's `context/ToolOutput/toolOutput.ts`. Oversized output is saved intact under the workspace-owned artifact directory and returned with a paging hint; if workspace storage is unavailable, output is still capped with a narrow-the-result hint. `exec` retains its structured result and specialized spill path.
- Focused ToolOutput/ReAct/Exec/Read tests passed (25 tests / 102 expectations). Full `bun run test` passed: 270 tests / 1,141 expectations across 64 files, including TypeScript checks and GUI production build.
- Remaining output/context gaps: character rather than token-aware limits, retention-cleanup edge cases, and spilling old outputs before history compaction.

## Latest verified increment — spill-aware context compaction

- `context/Window` spills oversized older tool results before provider-native compaction or summary fallback, while retaining recent messages and `write`/`edit` outputs. It reuses artifacts by session/call id plus content digest and rewrites the cache entry when the source output changes or artifact disappears.
- Focused Window/ToolOutput tests passed (10 tests / 35 expectations). Full `bun run test` passed: 274 tests / 1,155 expectations across 64 files, including type checks and GUI production build. `git diff --check` passed.
- Remaining: character-based rather than token-based shrink limits; cleanup-retention edge cases and full provider cache/session recovery parity need more coverage.

## Iteration log — 2026-12-13 compaction projection

- `context/Window` now stores versioned, atomic portable compaction snapshots bound to the complete source-message prefix. It reuses the projection across runtime recreation and appends only later session messages. Stale prefixes are ignored. Compaction snapshots are removed with their session.
- Provider-bound opaque projections are persisted only when their adapter declares a stable replay identity. Provider id, selected model, endpoint identity, and source transcript prefix are checked after restart; mismatches use the complete transcript and compact again.
- Production `context-window` manifest config now allows 10,000 messages; the previous 80-message cap could drop older context before token-based compaction inspected it. Full raw session history remains durable.
- Verification at the projection slice: 46 focused context/session/ReAct/OpenAI tests passed (188 expectations); `bun run check:types` passed including GUI build. The full suite reached 298/299 and timed out one ReAct workflow test at 5 seconds; isolated rerun passed in 30 ms. Do not count the full suite as green. Compaction lifecycle journaling and interrupted-compaction recovery are now implemented.

## Iteration log — 2026-12-13 compaction lifecycle and parallel Steer

- ReAct's bounded parallel scheduler is in `loop/ReAct/react.ts`: on Steer, it stops launching pending safe calls, drains started calls, persists all paired results in original model order, emits explicit skipped results, then adds Steer before the next provider request. Cancellation takes priority. Existing read-only/parallel-safe gating and serial fallback are unchanged.
- The Agent session journal now records compaction start/end with provider, optional model, completion mode, status, and bounded error. On session recovery, a start without an end is closed as `interrupted`; cancellation is also recorded as `interrupted`, while other errors are `failed`. The GUI session inspector shows recent compaction records. These records are diagnostics, not resumable provider checkpoints.
- Focused ReAct regression tests passed: 21 tests / 78 expectations, including normal parallel order, Steer during a batch, serial boundary handling, and cancellation. Focused context/journal/session-route tests passed: 18 tests / 103 expectations before adding the explicit abort-status case; rerun after that test is pending. `bun run check:types` passed before the abort-status assertion was added. Full suite has not been rerun.
- No kernel changes were made in this increment. Remaining: verify provider-specific compact checkpoint behavior, native projection restart semantics, and token-aware shrink limits.

## Iteration log — 2026-12-13 provider-bound compaction replay

- Added optional `ModelProvider.getCompactionReplayIdentity(modelId)`. OpenAI Responses adapters return a stable non-secret binding for provider id, endpoint and model. The kernel carries the hook; it does not interpret provider metadata or identity contents.
- Context snapshots can now persist opaque provider projections only when the adapter opts in. Restart replay checks provider id, model, identity, and full source-prefix digest; mismatch ignores the projection and recompacts from the preserved transcript. Regression tests cover restart reuse and endpoint mismatch, plus adapter identities.
- The runtime metering wrapper and model router preserve the optional replay identity, including for provider/model selections routed by the Agent.
- Verification: focused tests passed (47 tests / 230 expectations across ReAct, turn journal, compaction state/window/runtime, both OpenAI adapters, router and session routes); `bun run check:types` passed including GUI production build. Full suite not rerun.

## Iteration log — 2026-12-13 token budgets and tool-output digests

- Studied MeowCode's compaction fallback ladder: retain the newest conversation units, first shorten oversized old tool outputs, then ask the selected/auxiliary provider for per-output digests while leaving user/assistant text verbatim, and finally summarize the old transcript. Full raw tool output remains in the session; persisted digest entries affect only effective model context.
- VibeHarness now estimates request size with separate text, JSON, message-envelope, and opaque metadata densities. Summary input is fitted to a model-aware budget and output is capped by the resolved model limit. Estimates are heuristic, not tokenizer-exact.
- Before native or local compaction, `context/Window` now sends eligible old tool outputs in one bounded digest request through the runtime-metered provider. It only replaces outputs with recognized call-id digests, leaves conversation text and recent units intact, treats digest failures as best-effort, and propagates cancellation. The resulting projection is durably source-prefix-bound; raw session messages stay unchanged.
- Focused Window/token-budget/runtime-compaction tests passed: 13 tests / 65 expectations. Full `bun run test` after these changes passed: 307 tests / 1,307 expectations across 71 files, including type checks and GUI production build. Parallel Steer scheduling tests passed in the same full run.
- Remaining: MeowCode's asynchronous warmup/adoption stages and separately journaled durable tool-digest entries are not yet ported. Current VibeHarness persists the compacted projection as a whole and recomputes it if its source/provider binding changes.

## Iteration log — 2026-12-13 shared token-aware file slicing

- Studied MeowCode `read-slice.ts` and its file-mention call site. The important shared behavior is consistent line numbering and continuation offsets, with a caller-supplied token-cost function for previews; an `@mention` should look like a read result so the model can continue from the same offset instead of rereading.
- Added `workspace/Files/lineSlice.ts`. `ReadTool` still streams and hashes the entire file for change tracking, but buffers only the bounded requested line range and delegates output fitting/continuation formatting to the shared slicer. `@file` previews use the same slicer and divide an 8k estimated-token budget across up to eight references. PDF previews are also bounded by an estimated token budget.
- Read output keeps a 6k estimated-token ceiling plus its existing character/line caps. `@mention` previews have an 8k estimated-token total budget; estimates use the shared CJK/prose heuristic and are not tokenizer-exact. Existing workspace realpath guards, binary checks, PDF handling, and line-based continuation remain in place.
- Focused line-slice/read/@mention tests passed: 15 tests / 46 expectations before adding the dedicated CJK budget assertions. The full repository command `bun run test` then passed: 312 tests / 1,324 expectations across 72 files, including TypeScript checks, GUI production build, and parallel Steer regressions. `git diff --check` exited 0; Git emitted only its usual LF-to-CRLF notices.

## Iteration log — 2026-12-13 actionable tool rejection feedback

- Studied MeowCode `tool-feedback.ts` and its runtime call sites. Invalid schema arguments and unavailable tool names are returned as tool messages, with cause, bounded raw arguments, corrective instructions and the actual active tool list so the model can recover within the same turn.
- Added a ReAct-local formatter and wired it only to the kernel catalog's explicit invalid-arguments and unavailable-surface responses. Available names come from `prepared.tools`, so workflow/subagent restrictions are reflected. Approval denials and tool execution errors are not relabeled as schema failures. The reference mentions `tool_search`; VibeHarness does not expose it, so feedback does not suggest that nonexistent capability.
- Unit and ReAct integration tests passed (26 tests / 99 expectations). Full `bun run test` passed: 317 tests / 1,345 expectations across 73 files, including type checks, GUI production build, parallel Steer and shared file-slice tests. `git diff --check` exited 0 with line-ending notices only.

## Iteration log — 2026-12-13 token-budgeted tool output

- Studied MeowCode `tool-budget.ts`: output estimates CJK at about one token per character, other text at about four characters per token, preserves useful head/tail regions, and reports original/omitted token estimates so the model can decide whether paging is needed.
- `context/ToolOutput` now uses the Agent's shared text-token heuristic and retains both ends of oversized output. The full result is still written to a workspace-owned artifact; if that fails or no workspace exists, the bounded preview still instructs the model to narrow its request. Existing path containment, cleanup retention, and `exec` wiring remain.
- Added checks for estimated size reporting, CJK output budgets, both excerpt ends, and not splitting UTF-16 surrogate pairs. Full `bun run test` passed: 320 tests / 1,358 expectations across 73 files, including type checks and GUI production build. `git diff --check` exited 0 with LF/CRLF notices only.

## Iteration log — 2026-12-13 parallel Steer and web fetch

- Revalidated the bounded ReAct scheduler and made the parallel Steer test complete the second started tool before the first. It verifies that the scheduler drains every started operation and still persists paired tool results in model-call order before the Steer.
- Added `tools/WebFetchTool` with the reference's anonymous HTTP behavior: only HTTP(S), no URL credentials, same-origin redirects, private/loopback host rejection, a 10-second overall timeout, 5 MB byte cap, 100k character cap, and HTML-to-GFM Markdown conversion. Fetched content is explicitly marked untrusted. The registered tool is read-only and parallel-safe, allowed by host approval, and visible to read-only subagents.
- The reference's provider-native web search and DeepSeek Search/Fetch APIs are not part of this increment; `web_search` remains unavailable. DNS resolution is not pinned, matching the reference's hostname-based private-address check but leaving DNS rebinding hardening for a later security pass.

## Iteration log — provider-native web search

- Read MeowCode `web-search.ts`, its tests, and the runtime tool-availability/usage call sites. Its important behavior is provider-specific routing, no third-party search key, bounded and deduplicated public citations, untrusted-source framing, and hiding `web_search` when the selected provider has no native backend.
- Added a VibeHarness `web_search` tool backed by the DeepSeek Search API or OpenAI Responses `web_search`, selected from the persisted session model. DeepSeek uses its existing API key and enforces the API's 128-character query limit; OpenAI reuses its subscription OAuth token. Search results are capped, deduplicated, URL-validated, and formatted as Markdown citations. The tool is read-only/parallel-safe and is available to read-only subagents.
- Provider adapters are maintained under `providers/DeepSeek` and `providers/OpenAI`. Shared result formatting/shape is a flat `providers/webSearch.ts` file; there is no standalone `providers/Search` domain. ReAct filters the schema by selected model and credential availability. A small generic `ToolExecutionContext.model` field now carries the opaque selected model to provider-aware tools; the kernel does not parse it.
- OpenAI search token usage flows through the reusable `ToolResult.usage` contract, runtime usage meter/budget, ReAct event, and durable session usage journal. DeepSeek standalone Search API billing is per successful request rather than tokens, so it still needs a separate cost/request accounting model. Anthropic-native search and configurable backend policy remain open.
- The WebSearchTool integration tests verify DeepSeek routing carries the selected model and original user question, OpenAI routing strips the provider prefix and forwards token usage, and custom providers fail without silently falling back.
- Verification after adding the WebSearchTool integration tests: `bun run test` passed, 386 tests / 1,632 expectations across 91 files, including type checks and GUI production build.
- Added an Agent-owned append-only session usage journal alongside the existing session sidecars. ReAct records model rounds and tool-side usage with run/round, provider, selected model, and source (`chat`, `web_search`, or `tool`); the journal is removed with its session. The session API returns source totals and recent records, and the desktop inspector restores cumulative input/output/cache/search figures plus recent generation speed after switching sessions. ToolResult carries request counts separately from token usage; this records DeepSeek Search API's successful request count without putting it into token budgets. Persistence is best-effort so a local disk error does not fail the user turn. Exact provider cost calculation and subagent-specific aggregation remain.
- Focused Steer/preview tests passed earlier (31 tests / 117 expectations); WebFetch/harness/role-policy tests passed (10 tests / 83 expectations). Full `bun run test` passed for the combined state: 375 tests / 1,594 expectations across 87 files, including TypeScript and GUI builds. The first full run caught and fixed a stale workflow reviewer-tool fixture.

- 2026-12-13 regression follow-up: ReadTool now lists BrowserHostToken under optionalInject, since CLI/headless compositions legitimately lack Electron. Added an assertion that the headless EditTool integration's initial read succeeds before changing the file. Focused EditTool + ReadTool tests pass (14 tests / 54 expectations); full suite is running.
 - Verification after optional BrowserHost injection: `bun run test` passed with 579 tests, 0 failures, and 2,228 expectations across 102 files; includes TypeScript checks and the desktop production build.
- 2026-12-13 subagent panel increment: runner completion progress now includes child usage and the optional host-validated ChildResult. The desktop panel shows elapsed time while running, input/output tokens, validated/unvalidated result status and an expandable finished group. `bun run build`, focused runner tests (4 / 37 expectations), and full `bun run test` passed (579 tests / 2,231 expectations across 102 files). Still missing from reference parity: open child transcript, stop action, richer aborted/interrupted states, status grouping for needs-human states, and component-level GUI tests.
- 2026-12-13 output-boundary update: all package, Agent, server, GUI, and TypeScript build metadata now target repository-root `build/`; workspace package exports point to in-package TS source because Node exports cannot legally point outside the package root. Added `scripts/assertSourceTreeClean.ts`, run by `bun run build`, with a guarded `--clean` mode for stale generated outputs. Removed the pre-existing package `dist/`, server `build/`, and package `.tsbuildinfo` from `src/`. Updated the HMR watcher fixture to import the model contract source directly. Verification: `bun run build` passes, the watcher test passes (1 / 2 expectations), and `bun run test` passes (579 tests / 2,231 expectations across 102 files). A post-test clean-source check confirms no build/dist folders or TypeScript build metadata remain under `src/`.
- 2026-12-13 child controls: SubagentRunner now gives each child an independent controller composed with its parent signal; the host registers that controller under the child session id, so the existing `/api/sessions/:id/abort` endpoint stops one child. Terminal progress includes completed/failed/aborted status, summary, usage, and validated result. The desktop panel can open a child transcript and stop a running child. Focused Runner + ActiveRuns tests passed (7 tests / 56 expectations); full `bun run test` passed (580 tests / 2,237 expectations across 102 files). Build source-clean assertion passed.

## Iteration status — ToolProgram coverage and source output boundary (2026-12-13)

- Expanded real, runtime-effective ToolProgram support from 9 to 12 task tools with bounded `write`, `edit`, and `multi_edit` settings. Each tool's setting changes actual execution and is validated/activated via EnhanceTool's existing system path. The safety invariants stay fixed.
- The executable Spec registry confirms 22 task tools; 10 still need an intentionally designed ToolProgram or a documented reason they are immutable: `patch`, `delete_file`, `move_file`, `memory_read`, `memory_write`, `memory_delete`, `exec`, `admit`, `task`, `ask_user`. Both meta tools remain excluded from the task catalog and evolution target set.
- Verification: `bun run build` exit 0; full `bun run test` 583 pass / 0 fail / 2,251 expectations across 102 files; source-output guard reports no compiled output under `src/`.
- Broader MeowCode feature/UI parity remains in progress; this iteration does not claim completion.

## Iteration status — ToolProgram coverage (continued, 2026-12-13)

- Current live Spec registry: 22 task tools; 18 have real ToolPrograms: `calculate`, `read`, `read_many`, `list_dir`, `glob`, `grep`, `write`, `edit`, `multi_edit`, `patch`, `delete_file`, `move_file`, `git`, `memory_read`, `memory_write`, `memory_delete`, `web_fetch`, `web_search`. Pending: `exec`, `admit`, `task`, `ask_user`. `spec` and `enhance` remain meta-only and non-programmable.
- Added file mutation and memory ToolPrograms with constrained operational settings. Real behavior is verified through Enhance->Spec->execution tests; security invariants remain outside candidate state.
- Verification: full `bun run test` passed (587 / 0 / 2,279, 102 files); includes type check, desktop build and source-output guard. Active-catalog audit confirmed the 18/4 split.
- The overall MeowCode feature and pixel-level GUI parity goal remains active and incomplete.

## Iteration status — task tools and child Steer (2026-12-13)

- ToolProgram audit closed for task tools: live Spec catalog confirms all 22/22 task tools have a real ToolProgram and system commit hook. Both meta tools remain nonprogrammable and are not evolution targets. The task wrapper must forward both `program` and `commitCandidate` to preserve evolution activation.
- Reference `SubagentTab` includes live Steer and stop controls. VibeHarness subagent panel now exposes live Steer through the child session's existing server route; server/ReAct already consume it at the tool execution boundary. Continue/resume of completed children still requires a role-preserving server/runner design before it can be exposed safely.
- Verification: `bun run test` passed 588 / 0 / 2,303 across 102 files before the UI-only follow-up; latest `bun run build` passed TypeScript, GUI check/build, and no-compiled-output-under-`src` assertion. GUI bundle is 502.49 kB (existing warning).
- Full MeowCode parity remains unverified/incomplete; continue with child transcript controls and pixel-level GUI comparison.

## Iteration status — role-preserving child continuation (2026-12-13)

- Added a dedicated BFF child-continuation route and Runner operation. Continuation uses the same child session and retained role instructions, role tool allowlist, budgets, nesting depth, workflow linkage, progress events, cancellation link, and usage reporting. The panel shows Continue for ended child runs and keeps Steer for active runs.
- Generic `/run` rejects child-session identifiers, and continuation rejects ordinary sessions or child ids whose host-retained role context is unavailable. This is fail-closed after a server restart; durable role-context persistence remains open before restart-safe Continue parity can be claimed.
- Runner tests verify same-session role constraints and fail-closed unknown children. BFF route tests verify regular sessions cannot use the child continuation route and unknown child IDs cannot enter the generic run path. Focused tests passed (7 / 103 expectations); full `bun run test` passed (589 / 0 / 2,323 across 102 files), including build, type checks, desktop build, and source-output guard. `git diff --check` exited 0.
- Full Agent feature parity and pixel-level GUI parity remain incomplete. The workflow editor and child run persistence/recovery still require additional source-by-source review.

## Iteration status — restart-safe child role context (2026-12-13)

- Added `subagents/Contexts/childContextStore.ts`: hashed sidecar filenames, strict bounded schema validation, atomic writes with restrictive permissions, startup enumeration, and session-delete cleanup. The Runner plugin hydrates its child registry through the injected SessionDirectoryToken and resumes with the original instructions, tool policy, budget, depth, lane, and parent session.
- Added store round-trip/corruption tests, session deletion cleanup coverage, and a runtime-recreation integration test proving a reviewer child remains read-only after restart.
- Verification: focused persistence/Runner/session tests passed (20 / 122 expectations). Full `bun run test` passed (592 / 0 / 2,337 across 103 files), including type checks, desktop build, and the no-compiled-output-under-`src/` guard. `git diff --check` passed. Vite still reports the existing ~503 kB JavaScript chunk warning.
- Remaining subagent parity work includes durable parent/child history consistency, recovery of a continuation interrupted during process shutdown, and broader comparison against MeowCode's workflow/subagent lifecycle. Full feature and pixel-level GUI parity remain incomplete.

## Iteration status — durable parent/child history (2026-12-13)

- Extended child sidecars with parent tool-call identity and up to five recent run summaries: task, status, timestamps, duration, tool-call count, token usage, error, and host-validated child-result summary. The record has strict per-field bounds and a 256 KB serialized size limit.
- ReAct now carries model tool-call ids through ToolExecutionContext; the SDK default catalog preserves the optional id and TaskTool passes it into SubagentRunner. Startup converts unresolved `running` child records to `interrupted` once.
- Added `GET /api/sessions/:id/subagents`; desktop session selection restores the parent's child list from this route, including interrupted state and prior result details. The panel offers Continue for interrupted children.
- Verification: focused integration covered the subagent history BFF route, task-call association, restart recovery, and Runner continuation. Full `bun run test` passed (594 / 0 / 2,343 across 103 files), including type checks, GUI production build, and the source-output guard. `git diff --check` passed.
- Live event streaming is still transient by design; durable snapshots are written at run start/end. Full MeowCode parity and pixel-level GUI audit remain active.

## Iteration status — background child Agent tasks (2026-12-13)

- Added background spawn and bounded wait support to the reusable Loop `SubagentRunner` contract, kernel runner, TaskTool, BFF child history response, and desktop activity panel. The host limits active background children to four, validates that waits come from the owning parent session, detaches background work from parent-turn cancellation, and caps waits at 60 seconds.
- Child run records persist their background flag and terminal result; startup recovery marks unfinished work interrupted. The returned child id is passed back through TaskTool and can be polled with `mode: "wait"`.
- Added integration coverage for immediate background start, independent cancellation, wait ownership, timeout/re-wait completion, persisted status, and TaskTool's wait mode.
- Verification: `bun run build` passed; `bun run test` passed 595 / 0 / 2,355 across 103 files. Build guard confirms there is no compiled output under `src/`. `git diff --check` passed. Existing Vite chunk-size warning remains (~503.59 kB).
- Scope remains partial MeowCode parity: interrupted background tasks are reported after restart but are not auto-resumed; full GUI pixel parity and other Agent features are still active.

## Iteration status — learned context recall (2026-12-13)

- Added `context/Learning/recall.ts` for bounded profile rendering and trigger-based guideline selection. Workspace instruction loading appends user/project learned preferences after workspace rules; ReAct checks user text plus observed tool commands/errors each iteration and records each matched guideline once per turn in its own scope ledger.
- Recall is bounded to three items / 600 characters, excludes retired entries, and filters protected control-plane or verification-bypass content. Malformed learning entries fail closed.
- Added unit and ReAct integration cases for preference precedence, command/error/file triggers, unsafe-content filtering, and guidance becoming available on the model request after the matching tool error.
- Verification: full `bun run test` passed 601 / 0 / 2,373 across 104 files; `bun run build` and source-output guard passed. Existing Vite bundle-size warning remains (~503.59 kB).
- This activates recall only. Model-driven learning, idle consolidation, outcome attribution, and full learning lifecycle remain unfinished; GUI pixel parity and the broader MeowCode Agent port remain active.

## Iteration status — signal-gated model learning (2026-12-13)

- Added `LearningService`/`learner.ts`, registered the plugin in the Agent manifest, and connected ReAct to schedule it after completed turns. The service stays opt-in (`enabled: true` or `VIBEHARNESS_SELF_LEARNING=1`), checks signals before calling the model, sends no tools, caps transcript and output, and stores only safe structured profile/guideline/skill/proposal operations.
- Learning runs in the background with a 90-second timeout, cannot delay final turn completion, and its provider usage is stored under a separate `learning` usage source shown in the desktop inspector. Loop disposal/HMR waits for the operation to settle.
- Added tests for no-signal zero-call behavior, operation safety and persistence, parser rejection, background scheduling, usage attribution and the manifest/runtime build.
- Verification: `bun run build` passed with source-output assertion; `bun run test` passed 605 / 0 / 2,388 across 105 files. Existing Vite chunk warning remains (~503.79 kB).
- Not yet ported: durable learning turn outcomes, helped/hurt attribution, holdout groups, idle consolidation, progress UI/settings, and learned skill discovery/index. Full Agent feature and pixel-level GUI parity remain active.

## Iteration status — durable learning outcome attribution (2026-12-13)

- Added `LearningService.beginTurn/endTurn`: per-session indexes and deterministic holdouts, prior recalled-item correction attribution, durable outcome rows, and scope-correct helped/hurt ledger updates. ReAct filters tentative lessons during holdout turns and records completed/error/aborted outcomes on exit.
- Turn indexes are persisted as hashed per-session watermarks in the project learning state file because the outcome log is capped at 500 records. Learning storage errors remain best-effort and do not fail task execution.
- Tests cover outcome persistence, project/user ledger attribution, session isolation, watermarks, and ReAct turn completion. Full `bun run test` passed 606 / 0 / 2,396 across 105 files; `bun run build` and the source-output guard passed. Vite continues to report the existing ~503.79 kB chunk-size warning.
- Still open: interrupted-turn attribution recovery/expiry, idle consolidation, progress/settings UI, learned-skill discovery/index. Full Agent behavior and pixel-level GUI parity remain incomplete.

## Iteration status — skill discovery and prompt index (2026-12-13)

- Added `context/Skills/skills.ts` and integrated the discovered skill index into workspace instructions. Discovery order is project-authored, project-learned, user-authored, user-learned; duplicate names use first-wins precedence, retired learning skills are excluded, and authored `always: true` bodies are inlined with a 4,000-character cap. The prompt index is capped at 3,000 characters.
- ReAct already exposes the shared `read` tool. It now permits absolute reads only under the user's `.vibeharness/skills` and `.vibeharness/learning/skills` directories, and checks canonical roots plus realpath containment so index entries for global skills are usable without opening arbitrary home-directory files.
- Tests cover indexing order/precedence, learned user and project skills, retirement, always-on truncation, workspace instruction placement, user skill reads, and symlink escape rejection. Full `bun run test` passed 611 / 0 / 2,423 across 106 files; `bun run build` passed and `assertSourceTreeClean` found no output under `src/`.
- Not yet ported: packaged/built-in skill roots, session skill browsing/management UI, and idle learning consolidation. Full Agent behavior and pixel-level GUI parity remain incomplete.

## Iteration status — manual learning consolidation and settings (2026-12-13)

- Implemented MeowCode-like learning lifecycle controls in the Agent service, BFF, and desktop settings: inspect current learned state, consolidate the selected conversation, manage learned skills, toggle learning persistently, and clear both scopes.
- The model pass is explicit idle consolidation: no tools are exposed, transcripts and generated ops remain bounded and guarded, calls share the daily budget, authored skill names win collisions, and usage is stored as `learning` against the source session.
- Verification is pending for this iteration. The existing full parity and pixel-level GUI review remain open.

## Iteration status — staged-change commit message generation (2026-12-13)

- Studied MeowCode `commit-message.ts`/tests. The behavior is a tool-free utility completion over staged-only stat/patch plus recent commit subjects; it applies noise and token bounds, cleans model formatting, retries empty output at a larger budget, and never stages or commits on the user's behalf.
- Added `git/Git/commitMessage.ts`, staged context collection in `git.ts`, `/api/git/commit-message`, and an AI Generate action in the Git view. The BFF binds generation to the selected session model, with the UI model as fallback. Model output only fills the draft field; the user still initiates commit.
- Tests cover patch/stat noise filters, formatting cleanup, model/tool request bounds and retry, staged-only Git context, no-staged rejection, and the successful BFF path with an injected generator proving the result stays a draft. A real-provider GUI round trip remains unverified.
- `bun run build` passed and the source-tree guard found no compiled files under `src/`; focused tests passed 5 / 0 / 23 expectations, and full `bun run test` passed 621 / 0 / 2,478 across 109 files. Pixel-level Git panel parity and the full Agent port remain open.

## Iteration — report latest provider context usage (2026-12-13)

- MeowCode's context inspector uses usage anchored to an actual provider request. VibeHarness already persisted input/cache usage and exposed model context windows, but the session summary and desktop inspector did not connect those values.
- Persistent chat usage now stores the resolved model context window, and the session usage summary returns the latest chat call independently of its 20-entry recent list. The inspector displays prompt tokens against that model window and shows uncached input, cache reads, and cache writes as separate buckets.
- Added persistence, ReAct, and BFF session-route assertions. Usage records anchor to a message count and SHA-256 transcript-prefix hash; the BFF adds estimates for messages after the anchor, and falls back to a transcript-only estimate if the prefix or selected model changed. The UI labels each source and does not claim transcript-only estimates include system prompts or tool definitions.
- Focused tests passed 44 / 0 / 217. The previous full-suite run passed 631 / 0 / 2,493, but predates the durable usage anchor; rerun the full suite before committing this iteration. Vite retains its existing ~513 kB chunk-size warning.
- Still open: current-prompt estimation/breakdown matching MeowCode's anchor lifecycle, invalidation on history/model changes, and warnings/recommendations. Full Agent and pixel-level GUI parity remain incomplete.

## Iteration — anchored context estimate (2026-12-13)

- Confirmed the kernel `Usage` contract has disjoint prompt buckets: uncached input, cache reads, and cache writes. Context-window totals must sum all three; the previous inspector increment displayed only uncached input and understated usage when caching was active. The inspector now shows the separate buckets and uses their sum.
- Added a durable anchor message count and SHA-256 transcript-prefix hash to completed chat usage. ReAct writes it after appending the assistant response. The BFF checks prefix integrity and selected-model identity, then estimates only newer session messages on top of the actual provider prompt usage. On mismatch it falls back to a transcript-only estimate and omits the window meter. The BFF strips anchor counts and hashes from the API summary.
- Added tests for disjoint bucket arithmetic, suffix estimation, history/model invalidation, ReAct anchor persistence, and the recovered-session BFF response.
- Verification: `bun run test` passed 632 / 0 / 2,499 across 110 files. Build, GUI build, and the `src/` compiled-output guard passed. Vite retains its existing ~513.5 kB chunk-size warning.
- Still open: context breakdown by system/tools/messages/skills, invalidation when non-message prompt inputs change, compaction recommendations, and full Agent/GUI parity.

## Iteration — Session read/recovery BFF domain (2026-12-13)

- Moved session list/search/export, child history, checkpoint list/restore, and session-detail recovery handlers out of `server.ts` into `src/server/Sessions/sessionReadRoutes.ts`.
- Kept the existing Agent-owned recovery semantics intact: incomplete turns are reconciled from the journal, partial assistant output is recovered idempotently, queued prompts and compaction history are returned, and usage is anchored against the selected model.
- Extended the HTTP integration coverage for search and Markdown export. `bun run test` passed 654 / 0 / 2,632 across 115 files; GUI build and the `src/` compiled-output guard passed. Vite reports its existing ~519.52 kB chunk warning.
- This is a BFF organization increment, not a claim of MeowCode session parity. Search shadow-index/cache diagnostics and additional trace filtering remain explicitly partial in the source checklist.

## Iteration — Session mutation BFF domain (2026-12-13)

- Moved create, branch, model selection, rename, and delete routes into `src/server/Sessions/sessionMutationRoutes.ts`; the `Sessions` domain now owns read/recovery and mutation route modules.
- Existing HTTP integration coverage exercises creation, rename, model selection validation, branch inheritance, delete cleanup, and replacement-session behavior. Focused tests passed 2 / 0 / 55; build and the `src/` output guard passed. Full suite pending.
- Reference audit confirms MCP is a separate plugin lifecycle (`src/plugins/mcp.ts`, OAuth and lifecycle tests), not covered by provider web search. VibeHarness has no MCP implementation yet. Packaged/built-in skill sources and session skill browsing/management UI are also still open.

## Capability slice — MCP first integration (2026-12-13)

- **Implemented:** `kernel/mcp` owns SDK client transports, config, types, and lifecycle. `kernel/tools/MCPTool` is the generic remote-tool adapter only. Supports stdio and Streamable HTTP; user/workspace JSON configuration merge with workspace override; environment interpolation and missing-variable state; dynamic ToolCatalog registration with external JSON Schema; bounded ToolProgram timeout evolution; text/image result forwarding; registration rollback; restart/disposal; server status/reload routes; desktop connection status and config example.
- **Approval:** MCP task calls go through the existing host approval callback. This is intentionally conservative and currently asks on every call, including remote tools marked read-only.
- **Verification:** `bun run build`; focused MCP tests passed; `bun run test` (659 pass / 0 fail / 2,664 expectations / 118 files). Compiled-output guard passed.
- **Gaps:** MeowCode OAuth lifecycle (`needs_auth`), GUI config CRUD, reconnect event/race coverage, and full HTTP transport/error/output parity are not ported. Skills already have workspace/user/learned indexing; packaged built-ins and browse/manage UI remain open. Full Agent feature and visual parity remain active.
- **Naming:** MeowCode calls its reusable Markdown procedures `Skills`; retain this name unless a source audit gives a concrete reason to rename it. Keep the domain separate from Tools, as with the MCP integration boundary.

## Capability slice — packaged Skills and browser (2026-12-13)

- **Implemented:** optional marketplace/builtin source resolution; built-in entries participate after project-authored, project-learned, user-authored, and user-learned entries; instruction cache invalidates on builtin edits; the shared `read` tool may read only the configured builtin root; `/api/skills` lists metadata and serves a selected bounded detail; desktop Settings has a source-aware read-only browser.
- **Verification:** focused Skills/Instructions/Read/API tests passed 28 / 0 / 110; full `bun run test` passed 663 / 0 / 2,679 across 119 files; `bun run build` and the source-tree output guard passed.
- **Gaps:** MeowCode's chat input `/` selector and its author/install flow are not ported, and VibeHarness does not yet ship builtin marketplace content. MCP gaps remain OAuth, interactive config CRUD, reconnect event/race tests, and remaining transport/output parity. Full feature and pixel-level GUI parity remain active.

## MCP configuration lifecycle status — 2026-12-13

- Implemented user/workspace config CRUD, enable/disable controls, redacted listing, and desktop editor in a follow-up to the initial MCP integration.
- Remaining MCP gaps are OAuth `needs_auth`, reconnection race/event coverage, and transport/error/output parity.

## Plugin marketplace audit — 2026-12-13

- MeowCode's `src/plugins` is the loaded extension runtime (tool/hook/command/RPC/storage/UI registrations); `server/marketplace.ts` is the distinct catalog/install/import/ownership-marker service. The desktop combines catalog items with runtime descriptors and manual entries.
- Its marketplace screen groups by extension type (`plugins`, `skills`, `mcp`) and source (`official`, `community`, `mine`). Plugin install/uninstall triggers runtime reload; toggles manage extension enablement. Community TypeScript extensions receive an execution warning/confirmation.
- Current VibeHarness `Plugins/pluginView.tsx` instead lists internal system plugins from `ReloadManagerToken`. This is not marketplace parity. Keep those diagnostics separate and port the extension runtime + actual catalog lifecycle before relabeling these rows as downloadable plugins.

## Local extension runtime — 2026-12-13

- Added `src/kernel/extensions/{Manifest,Runtime}`: manifest discovery, path and symlink checks, task-tool registration with `ToolProgram`, and an explicit-enable extension host backed by `AgentRuntime` lifecycle. The domain root is lowercase; implementation and `.test.ts` files are grouped beneath responsibility folders.
- Added `/api/extensions`, refresh, and enable/disable routes. The desktop plugin screen lists only discovered user/workspace extensions and requires confirmation before activation. Internal bundle component diagnostics remain under `/api/plugins` and are not shown as marketplace entries.
- Extension integration checks cover discovery precedence, invalid permissions/escaping entries, lazy module evaluation, task tool registration/disposal/re-enable, and API lifecycle/redaction. `bun run test` passed 675 / 0 across 123 files; build and the source-tree output guard passed.
- This is not marketplace parity yet: official/community indexes and cards, extension import/install/uninstall ownership markers, persistent state, HMR for extension sources, and the reference's Skills/MCP marketplace categories/detail interactions remain outstanding.

## Manual extension marketplace lifecycle — 2026-12-13

- Added a native Electron file/folder selection bridge and a BFF-owned manual import store. Import copies to a staging area, excludes dependency/git directories, rejects symlinks and invalid manifests, checks runtime ID conflicts, then renames into the user extension root and writes an ownership marker.
- Added managed plugin removal. The route verifies a marker before changing runtime state, disables the plugin through AgentRuntime lifecycle, and deletes only its managed directory. The UI asks before activation and offers remove only for marked packages.
- Focused extension tests pass (7 / 0 / 43 expectations); `bun run build` and the source-tree output guard pass. Full `bun run test` passes 677 / 0 / 2,744 expectations across 124 files.
- Compatibility boundary: imported folders use VibeHarness manifest API v1 and ToolProgram-backed task tools. MeowCode apiVersion 2 plugins are not directly executable; hooks, commands, RPC, storage, prompt/UI permissions, persistence, and extension-source HMR are open work.

## Marketplace source follow-up — 2026-12-13

- Read `desktop/src/components/marketplace/{MarketplaceNav,MarketplaceBody,MinePage}.tsx`, `desktop/src/api.ts`, `src/server/marketplace.ts`, and the bundled `resources/marketplace/index.json`.
- MeowCode models three item types (`plugin`, `skill`, `mcp`) independently of source channels. Official entries come from a packaged index; community and third-party skill catalogs have distinct services; “mine” is sourced from ownership markers. The screen also merges loaded plugin descriptors and configured MCP servers so local runtime items remain visible even when absent from the catalog.
- Implemented the first catalog slice from that audit: vendored the reference's packaged resource tree, added a typed BFF catalog store and list/detail/install/uninstall routes, installed official Skills and MCP with ownership markers, and connected the three desktop category pages. Marketplace install refuses unmanaged target collisions. Skills detail uses the shared sanitized Markdown renderer; MCP install confirms before changing config and reloading the manager.
- Verification: `bun run test` passed 683 / 0 / 2,773 expectations across 126 files; `bun run build` passed, including GUI typecheck/build and the no-output-under-`src` guard.
- Still open: community/third-party sources, official plugin runtime migration, complete “mine” aggregation, OAuth/secure token entry, and item-specific dialogs/actions. Eight bundled plugins use MeowCode's `PluginFactory` API, so VibeHarness marks them non-installable rather than loading an incompatible module.

## Community market catalog slice — 2026-12-13

- Ported the independent MeowCode GitCode community catalog into `src/server/Marketplace/Community/Catalog`; implementation file is lower camel case and tests use `.test.ts`.
- BFF now serves community list/detail separately from official packaged resources, deduplicates official IDs, and accepts explicit refresh. Plugin, Skills, and MCP views display community catalog entries; search applies to community plugin cards.
- Community Skills install through a sibling staging directory and atomic activation; failed activation restores the prior managed version. Unmanaged collisions are rejected. MCP install uses the existing validated configuration functions, merges unrelated entries, stores a compatible marketplace ownership marker, and triggers the existing live manager reload.
- Community plugins remain non-installable until the VibeHarness permission and runtime compatibility layer can host them safely.
- Full validation passed: `bun run test` completed 690 tests, 0 failures, 2,795 assertions across 127 files; build includes GUI typecheck/build and no compiled output under `src`.
- Next: port “mine” aggregation and third-party SkillHub/ClawHub after rereading their source/tests; continue with community submission/auth and the plugin API migration separately.

## Current iteration — third-party Skill marketplace

- Added native ClawHub and SkillHub catalog providers behind the marketplace BFF, plus the Skills-only third-party channel with server-side search, upstream filters, partial-source health, detail views, and independent cursor paging.
- Added guarded, checksum-verified, transactional Skill installation and ownership-compatible uninstall. Third-party installation cannot replace unmanaged Skill directories.
- Verification: focused catalog and marketplace route tests pass 7 / 0; server typecheck passes. `bun run build` passed, including GUI build and the no-compiled-files-under-`src` guard. Full `bun run test` passed 695 / 0 / 2,817 expectations across 128 files, including the pagination regression test.
- Next: compare catalog UI against reference screenshots/source, then continue the reference audit for plugin install compatibility, third-party update/removal flows, and remaining Skills/MCP “mine” aggregation. Do not report the overall port complete.

## Next source-aligned slice — “mine” ownership aggregation

- Reference behavior audited: `mineList` is manual-marker-led, keeps missing marked entries visible, and joins plugin/MCP runtime state. VibeHarness currently splits plugin imports into Extensions and market-owned Skill/MCP state into the current catalog listing.
- Next implementation should define one VibeHarness-owned aggregation boundary for imported Skills, imported extensions, and configured/manual MCP entries, with explicit status and ownership. Preserve the reference's removal guard: only owned records can be removed; discovered workspace Skills and hand-edited MCP entries must not be treated as marketplace-owned.

## Current iteration — ownership-led “mine” entries

- Skills/MCP `mine` now lists items from VibeHarness marketplace ownership markers across catalog sources and joins actual disk/config state, including missing targets. Skill details are marker- and path-guarded. Existing uninstall remains ownership-checked.
- Focused tests cover marker joins, missing entries, symlink rejection, and the third-party Skill install → mine → detail → uninstall route. `bun run test` passed 697 tests / 0 failures / 2,821 assertions across 129 files; build and `src` output guard passed.
- Remaining against MeowCode MinePage: manual Skill import/ownership, manual MCP records and runtime status in this view, and bringing managed extension descriptors into a unified Marketplace view. User-authored workspace Skills and hand-edited MCP config must remain non-removable unless explicitly imported/owned.

## Follow-up — manual MCP ownership in “mine”

- New MCP servers created through VibeHarness scoped config CRUD receive a distinct ownership marker. Existing hand-edited entries and marketplace-owned MCPs are not retroactively claimed. Scope-matched deletion clears the local marker and config.
- `/api/marketplace?channel=mine` now joins manual MCP ownership, scoped config presence, and live status. Responses contain no credentials. The UI shows connection state and removes the item through the scoped MCP route.
- Verification: full `bun run test` passed 699 / 0 / 2,832 expectations across 130 files; build and `src` artifact guard passed.
- Open reference parity: manual Skill import, “add MCP” directly in Mine, extension/plugin aggregation in the same view, and authorization/reconnect actions.

## Follow-up — manual Skill import in “mine”

- MeowCode reference read: `marketplace.mineList` and `marketplace.manualImport` use explicit marker ownership and import a local Skill directory or `SKILL.md`; the desktop Mine page provides the add action. VibeHarness now provides equivalent desktop selection, staged import, marker creation, mine listing, and owner-guarded uninstall.
- Import rejects symlinked source trees and target collisions, preserves file mode bits, and rolls back the copied directory if the ownership marker cannot be committed.
- Verification: `bun run test` passed 702 tests / 0 failures / 2,844 assertions across 131 files; GUI build and `src` artifact guard passed.
- Next parity slice: audit MeowCode’s installed plugin rows and runtime descriptors, then unify imported extension records into the Plugin “mine” view with lifecycle controls. MCP in-view add/authorization/reconnect remains open.

## Follow-up — MCP actions in “mine”

- Mine now exposes direct stdio/Streamable HTTP creation with user/workspace scope, header/environment entries, runtime refresh, and enable/disable. The create-only endpoint fails with conflict for an existing or marketplace-owned id; Settings retains its separate upsert path.
- Focused MCP route tests plus full suite passed: 702 tests, 0 failures, 2,846 assertions across 131 files; build and `src` artifact guard passed.
- Not ported from MeowCode yet: JSON configuration import and MCP OAuth authorization/revocation. Current kernel MCP configuration has no corresponding auth contract; continue source review before extending it.

## Follow-up — JSON MCP import

- Manual MCP JSON mode now accepts wrapped `mcpServers` maps or a single bare server config with an entered id, validates entries before writing, and uses the create-only endpoint per entry. Partial conflicts report successful ids and refresh the mine listing.
- Typed test-project source list now explicitly includes the colocated desktop parser helper.
- Verification: `bun run test` passed 705 tests / 0 failures / 2,853 assertions across 132 files; GUI build and `src` artifact guard passed.
- OAuth remains a real capability gap. The reference provider includes PKCE, loopback callback, CIMD/DCR/static-client metadata, token persistence/refresh, and reentrant flow handling. Our MCP config and client factory do not yet expose OAuth. Next inspect the full reference module/tests and the MCP routes, then add it as a reusable kernel MCP auth capability rather than UI-only state.

## Follow-up — MCP OAuth authorization

- Implemented a reusable MCP-scoped OAuth provider, OAuth config validation, HTTP 401 `needs_auth` state, manager authorize/revoke lifecycle, BFF routes, and Mine/Settings actions. Startup remains non-interactive; users explicitly start authorization, following MeowCode's UX boundary.
- Tests cover PKCE/DCR, callback state rejection, token persistence and clearing, issuer isolation, browser command construction, manager `needs_auth`, and config rules.
- Verification: `bun run build` and full `bun run test` passed (710 tests, 0 failures, 2,868 assertions across 133 files); no compiled output under `src`.
- Follow-up now includes VibeHarness's own public client metadata JSON, CIMD candidate probing, and DCR-first selection when authorization server metadata advertises registration. Tests inject local candidate URLs and do not rely on public network availability. Provider authorization is single-flight.
- Public raw GitHub metadata JSON was verified after push. The manager merges same-server authorize requests and blocks revoke during an active authorization. The inspected reference factory itself uses saved Bearer headers without `authProvider`, so expired tokens are surfaced as authorization needed and can be force-reauthorized. OAuth is still not marked fully ported.

## Iteration — Plugin loaded rows

- Source audit of MeowCode `MarketplaceBody.tsx` confirmed that Official Plugins shows loaded runtime descriptors separately from catalog cards. VibeHarness now includes built-in extensions in that section and keeps user/workspace extensions under Mine, with lifecycle controls on both.
- Channel filtering/search moved to a small Plugins/Extensions helper and has colocated tests. Full project verification is pending for this iteration.
- Verification: `bun run test` passed 714 tests / 0 failures / 2,877 expectations across 134 files, including GUI build and the no-compiled-output-under-`src` guard.

## Iteration — streaming output and structured meta-tool views (2026-12-14)

- Desktop SSE frame parsing now handles the delimiter ownership correctly; previously the consumer split a frame and then searched the frame for the removed delimiter, dropping text, approval, and server-error events.
- Added reference-aligned admission presentation and VibeHarness-specific Spec/Enhance views. Spec exposes the tool program contract/state/observations; Enhance displays the activated candidate version. Both are data-driven from actual tool results and preserve meta/task surface separation.
- Focused SSE/parser tests and GUI type checks pass. Full `bun run test` after the new Spec/Enhance cards passed 744 tests / 0 failures / 2,958 expectations across 141 files, including GUI build and source-tree output guard.
- Remaining: audit and render all actual tools (`read_video`, browser actions, MCP tools) against the reference where analogous behavior exists; continue the source-by-source desktop/server/kernel port and pixel-level UI verification. Do not infer overall parity from this slice.

## Iteration — read_video tool view and image gallery (2026-12-14)

- Read MeowCode `FileViews.tsx` and `ShotGallery.tsx` and VibeHarness `VideoTool/video.ts`. Added path/mode/timestamp metadata and retained the tool output; storyboard uses one contact-sheet image, exact-frame mode captions successful images with their requested timestamps, and failed frame extractions are skipped during pairing.
- Tool images now open in a modal gallery and close on Escape, matching the reference interaction.
- Verification: `bun run test` passed 745 / 0 / 2,959 expectations across 141 files; GUI types/build and the `src` output guard passed. Vite still reports the existing chunk-size warning.
- Remaining tool-view parity includes richer browser action details and dynamic MCP outputs. Pixel-level comparison of the complete GUI remains incomplete.

## Streaming output parity — current checkpoint

- Text deltas already traverse provider → ReAct → SSE → one growing desktop assistant row. A source audit found the adjacent reasoning-summary path was incomplete: `reasoning_delta` existed in the model contract and DeepSeek adapter but ReAct dropped it; OpenAI Responses summaries were not mapped.
- Added reusable loop/message contracts, provider summary mappings, live desktop reasoning rows, session persistence, and bounded partial-response recovery. OpenAI raw reasoning-text deltas remain non-display progress, matching the reference summary behavior.
- Verified with full suite: 749 tests passed, 0 failed, 2,971 expectations across 141 files; build includes GUI/type checks and the `src` output guard.
- This closes one streaming-path gap only. Remaining parity includes provider reasoning configuration, complete workflow/tool registry parity, UI pages/components, and source-by-source server/kernel behavior.

## Iteration — trace view and context controls (2026-12-14)

- Reused the existing but unmounted `Chat/trajectoryView.tsx` after comparing it to MeowCode `TrajectoryView.tsx` and its styles. The desktop now exposes a `对话 / 轨迹` tab with turn statistics, lane overview, event ledger, filtering/collapse, and a selected-event inspector. Interrupted runs are reconstructed from the turn journal so incomplete tool work is visible.
- The context mini-ring now uses the same category palette as the segmented context bar and represents the composition of categorized tokens; the popover retains the overall used/context-window percentage.
- Added `POST /api/sessions/:id/compact`. It invokes the registered compaction policy, persists through its snapshot and turn-journal path, refuses active/mutating sessions, and surfaces errors. The composer disables the action while running and reloads the session on completion. The previous click handler only changed status text and did no compaction.
- Verification: `bun run gui:check` passed; `tsc -p src/server/tsconfig.json --noEmit` passed. `git diff --check` passed with only the repository's normal LF/CRLF notices. Focused trace-row tests passed 10 / 10 (29 expectations) in the preceding trace iteration. No Electron visual run was made, to avoid another app stall.
- Still open: verify the visual result in the live desktop, add focused route/interaction coverage for manual compaction, confirm behavior against a configured provider, and continue the full feature and pixel-level GUI port. These changes do not complete the overall target.

## Follow-up — context compact feedback and composer completion (2026-12-14)

- Adjusted the compact context meter to a single used/window arc; detailed category colors and counts remain in the popover. This follows MeowCode `ContextMeter.tsx` and the user's latest simplified-thumbnail direction.
- The manual compact route now performs an explicit atomic snapshot write and read-back verification when the provider projection is portable, and returns a durability flag. The popover keeps a visible success/failure message instead of relying on the transient global status; non-portable provider-bound state is labeled as current-runtime-only.
- Removed the visible empty/default reasoning level. Effort options and initial selection now follow `.references/MeowCode/src/agent/reasoning-catalog.ts`, including medium fallback for unrecognized models. Replaced invalid percentage multiplication in the CSS range pseudo-element with a positioned thumb element calculated alongside the slider fill.
- Slash completion now has its own wide grid layout instead of reusing `@` breadcrumb item styles. Plugin and skill rows resolve icon data from the marketplace response, with clear fallback icons and single-line title/description truncation.
- Static verification: `bun run gui:check`, `tsc -b src/kernel`, `tsc -p src/server/tsconfig.json --noEmit`, and `git diff --check` passed. No desktop app was launched and no tests were run. Live visual verification, provider-configured compaction behavior, and broader source parity remain open.

## Follow-up — OAuth compaction boundary and custom effort control (2026-12-14)

- The reported compaction error is a provider authorization denial: `rejected_by_hardened_oauth_boundary` / `hardened_oauth_rule_missing`. It means the ChatGPT OAuth credential is not authorized for this native compact operation; it is not a malformed context meter or an unhandled button click.
- The ChatGPT subscription adapter now classifies only that exact 401 payload as `CompactionUnavailableError`. The session window already catches this type and continues with model-generated summary compaction. Other 401 responses remain authentication failures.
- Added a provider regression case for the exact error payload. Focused provider test passes (4/4); `bun run gui:check` passes. No Electron window was launched.
- Reworked the composer reasoning control to use VibeHarness colors, a segmented rail, and an outlined rotated-square handle instead of the reference's white circular thumb and blue-violet gradient. Unset effort is labeled `自适应`, and the control parks at the model recommendation rather than falsely showing the lowest level. The range input drives the same index as the drawn handle.
- Continue parity work from MeowCode source, but derive VibeHarness visual styling for the controls. Live visual verification remains pending; avoid launching the Electron app until its prior stall is understood.

## Follow-up — workspace sidebar lifecycle and child model inheritance (2026-12-14)

- Fixed the sidebar's conflated activation/collapse behavior. A dedicated chevron toggles a persisted collapse set; the workspace title remains the explicit activation action. Inactive expanded groups explain that selecting the workspace loads its conversations.
- The Add workspace action now uses a separate host IPC operation that validates and registers the selected directory without starting another Agent server or navigating/reloading the renderer. Workspace switching/new-chat actions refuse while a run is active to protect tool calls from being killed with the old backend.
- Added outside-pointer dismissal for composer permission, Agent, context, project/branch and plus menus, plus workspace action menus.
- Forwarded parent-selected model IDs from tool execution into child Agent runs and persisted the selection for child continuation.
- Verification: GUI type check and Electron host/preload syntax checks passed. Focused subagent/task/context tests passed (12 tests / 101 expectations); harness approval, OpenAI compaction and context-window fallback tests passed (22 tests / 134 expectations). No Electron launch or visual run.
- Remaining: multi-workspace session lists are still loaded from the active workspace's Agent backend; inactive groups show a prompt to activate rather than preloading their conversations. This needs a host-owned, read-only session index designed before claiming reference parity. Runtime crashes unrelated to workspace navigation still require trace-backed diagnosis.

## Correction — workspace navigation contract (2026-12-14)

- User requirement: workspace header click is strictly expand/collapse; only a conversation-row click enters a workspace/session. This supersedes the previous partial sidebar design that used title activation and showed an inactive-group activation prompt.
- Current implementation makes the group row a local collapse control (capture-phase default/bubble prevention); inactive conversation summaries are read through a bounded read-only host IPC operation, and navigation is only in the concrete conversation-row handler. Server creation is deduplicated/cached by workspace and warmed in the background. Keep verifying that no title/menu click reaches a navigation path.
- The reported `Unexpected end of script` at `.vibeharness-cache/module-*.js` is addressed by unique process/build-scoped bundle filenames; a concurrent-loader regression test passes. GUI typecheck and Electron main/preload syntax checks pass. No live Electron verification was performed; packaged renderer freshness remains an explicit open item.
- Follow-up: `bun run gui:build` passes (117 modules; output under `build/gui`, not `src`). The current desktop inventory contains no VibeHarness window/process, so source/build evidence does not yet prove live click behavior in the user's installation.

## Workspace sidebar repaint correction (2026-12-14)

- Replaced the global `collapsedWorkspaces` state with one keyed disclosure component per workspace. Toggling the header no longer updates root `App` state or reconciles unrelated chat/composer panes; persisted entries are added/removed by exact workspace path. This addresses the user's report that a sidebar toggle visually refreshed the whole page and that another workspace's disclosure changed with it.
- The workspace title button now owns the toggle click. A concrete conversation button is explicitly `type="button"`; its handler alone selects the session and, for a different backend workspace, performs the existing host/server transition.
- Static evidence: `bun run gui:check` and `bun run gui:build` pass; host/preload syntax and `git diff --check` pass. No desktop process was launched, so runtime confirmation is still pending. Do not claim live UI verification based on build output.
- Follow-up safety: cross-workspace conversation selection now has the same active-run protection as workspace new-chat; clicking the already-selected conversation is a no-op. GUI type check and production build pass after this guard. The actual Electron interaction is still not runtime-verified.
- Tool continuity audit: the server's run SSE handler aborts the runtime on client disconnect; cross-workspace session navigation could therefore cut off tool execution. Added a busy guard before that navigation. `createAgentServer` now includes the last 12 KB of child stdout/stderr in startup failures and post-start exit diagnostics instead of reporting only an exit code. `node --check src/client/desktop/main.cjs`, GUI type check, and `git diff --check` pass.
- Workspace loading performance audit found `listWorkspaceSessions` parsed up to 100 entire transcript files inside the Electron main process. It now performs bounded 64 KiB prefix reads and extracts only list-summary fields, while retaining title sidecars and 120-character previews. `node --check` and GUI typecheck pass; no live Electron timing measurement was performed.

## Approval recovery pass (2026-12-14)

- Added broker pending-request enumeration and `GET /api/approvals/pending` so a renderer reload can reconstruct approvals still waiting in the server. Settled approval events now reach the renderer for user decision, timeout, cancellation, and error cleanup. Approval action failures stay visible on the card and repeated submissions are disabled while in flight.
- Confirmed the run route aborts its controller on SSE response close; cross-workspace conversation switching is therefore blocked while busy. This preserves running tool calls.
- Also replaced Electron-main full transcript parsing for workspace summaries with 64 KiB bounded prefix reads and included recent server child logs in startup/exit diagnostics.
- Verification: GUI TypeScript check, server TypeScript check, Electron main `node --check`, production GUI build (117 modules), and `git diff --check` pass. No desktop runtime was launched. The broad MeowCode parity goal and live UI verification remain open.

## Tool-result recovery defect (2026-12-14)

- Fixed transcript recovery so a prior restart error cannot be reused for a later tool call that has the same provider `callId`. Recovery now pairs each result once within its pending assistant tool batch and drops unmatched results.
- Regression: restart error plus retry using the same ID returns the old error only for the old call and the real successful output for the retry. Focused recovery tests and kernel type build pass. Full session test suite has an unrelated existing search expectation mismatch; live desktop confirmation is still pending.

## Correction — tool-store recovery timing and workspace navigation (2026-12-14)

- The earlier tool-result recovery fix addressed reused provider call IDs, but not the user's all-tools-fail symptom. `JsonSessionStore.append()` called `get()` after saving an assistant tool-call and before saving the result. That `get()` misclassified the live call as interrupted and wrote a synthetic failure alongside the later real result. Live call IDs are now tracked per session and excluded from recovery until their result is durably appended; after restart, the tracker is empty and recovery still repairs truly interrupted calls. Old synthetic-plus-real pairs are reconciled in favor of the real result.
- Cross-workspace session selection previously called `window.location.assign()` to the newly active Agent server, which remounted the entire renderer and reset disclosure state. A stable localhost gateway now proxies renderer/API traffic to the current workspace server. Session-row clicks activate the target backend, refresh session/model/provider data, and select the conversation without navigation; workspace header buttons only toggle that workspace's own disclosure.
- Source review only; focused tests and a rebuilt/live Electron interaction have not been run for this correction. Keep the earlier unique process/build-scoped plugin output naming for the `.vibeharness-cache` collision log, and treat a historical startup error as unresolved until the rebuilt app is exercised.

## Permission, MCP and workspace correction (2026-12-15)

- Keep the distinction between permission modes visible: `read-only` is the default-deny posture, while an attempted mutation can be explicitly approved once through the same approval card. `ask` continues to request approval for every protected operation. The renderer reconciles broker-pending approvals after event-stream reconnect and prevents stale snapshots or duplicate stream events from corrupting approval cards.
- An MCP server's `enabled` config bit does not imply a live connection or registered tools. The reference screenshot's `LUCKIN_MCP_TOKEN` is absent, so the server correctly reports `unconfigured` and exposes zero tools; make the settings status state this accurately and explain that the desktop process must be restarted after configuring the system variable.
- Workspace “delete” is implemented as non-destructive removal from the list, matching MeowCode's project removal behavior; preserve directory/session data and block removing the active path. Commit registry and custom-name changes together, rolling back the registry if the second write fails.
- Do not create a chat while loading an empty workspace. `refreshSessions` now leaves selection empty; only explicit new-chat actions create persisted sessions. Counts shown in the sidebar represent existing on-disk sessions for the selected workspace path, not sessions generated by a list refresh.
- Static GUI/server checks and Electron source syntax checks passed; no tests or live Electron checks were performed for this correction. Confirm actual approval UI behavior and MCP registration after a safe rebuild/reopen; do not infer the user's stored history count from source alone.

## Follow-up — approval and MCP live-path verification (2026-12-15)

- Correction to the previous MCP note: restart-only system environment variables are no longer the only credential path. The settings UI now derives secure inputs from arbitrary `${NAME}` placeholders and can hot-update an already running server. `McpManager` fingerprints resolved secrets, reconnects unchanged JSON when a value changes, and retries non-ready servers on explicit reload. Keep credentials isolated from global process environment and never add a one-MCP-per-feature UI.
- At that point the source-matching `read-only` path deliberately denied writes. The explicit product correction below supersedes it: a read-only write can now continue only after a one-time user approval. The GUI keeps one SSE stream per workspace and routes approvals by their original source session, not the broker's parent-session alias.
- Evidence: approval route test (1/1, 9 assertions), MCP credential-route integration (1/1, 11 assertions), manager tests (8/8, 37 assertions), GUI typecheck, GUI production build, kernel/server TypeScript checks, and `git diff --check` pass. A live remote `tools/list` returned eight Luckin tool names; an isolated VibeHarness Agent server exposed those eight tools in its catalog after a generic secret update. No write/order tools were invoked.
- Manual Electron verification remains unproven. Computer Use located the live VibeHarness Electron window, but automatic review denied the control action. Do not claim visual approval-card operation; backend/SSE/decision API and renderer build are verified separately.

## Follow-up — read-only tool policy (2026-12-15)

- MeowCode's mode contract permits tools that do not require approval while read-only mode blocks mutation, shell, and MCP operations. VibeHarness previously encoded read-only access as a fixed name list in `harness.ts`, so declared read-only tools such as `read_video`, read-only browser operations, and later extension tools could be denied despite their tool contract.
- The host approval plugin now looks up `definition.readOnly` in both task and meta tool catalogs on every request; this includes tools registered after startup. `admit` remains an explicit workflow-only exception. MCP tools remain host-gated even when a remote server supplies a read-only hint, matching the reference's MCP restriction.
- Verification at that point: `bun test src/kernel/harness.test.ts` passed (3 tests / 60 assertions), including `read_video`, a late-registered read-only extension tool, a remote MCP read-only hint that stays host-gated, and mutation policy coverage. Current one-time escalation and Ask-mode approval route coverage is in `src/server/Approvals/approvalRoutes.test.ts`; latest focused run passed both files (8 tests / 40 assertions). `bun run build` passed, including GUI typecheck/build and source-tree artifact guard. Electron click-through remains unverified.

## Workspace switch cold-start and empty path follow-up (2026-12-15)

- The user observed that clicking an inactive workspace session was followed by a delayed additional `VibeHarness server listening` line. Root cause: the host eagerly started every registered workspace server after showing the window; if the click beat that background work, `activateWorkspace` awaited the same cold startup. This produced unnecessary child processes/ports and left the selected click waiting.
- Removed the all-workspace startup sweep. Inactive workspaces now start their server on sidebar row pointer entry/focus, with the existing in-flight Promise deduplication; newly added workspaces still prewarm immediately. A dead cached child is evicted before the prewarm skip check, so a restart is not mistaken for a ready server. Cold-start may still take normal Bun startup time if a user selects before the row has been warmed; the async prewarm starts as the pointer reaches the workspace/session row.
- The separate `list-workspace-sessions` empty-string error is now a no-op (`[]`) at IPC and the renderer helper already avoids forwarding blank paths. This guards stale/startup registry races without creating sessions.
- Verification: `node --check` for Electron main/preload, `bun run gui:check`, and 14 focused workspace/chat timeline tests passed (31 assertions). The actual running Electron process must restart to load IPC/prewarm changes; no desktop click/timing measurement was completed in this pass.

## Steer visibility and recovered tool rows (2026-12-15)

- Re-read MeowCode `completeQueuedPrompt` / `steerQueuedPrompt` and its queue event handling. A recovered prompt now leaves the composer queue only after `/steer` accepts it, appears as a user-style “Steer” timeline row, and is confirmed as delivered only after ReAct has appended it to the session. The server emits a generic `steer_delivered` event with queue id and message; no MCP-specific UI logic is involved.
- Exact completed assistant stream blocks already present in the trailing persisted turn are deduplicated. Unmatched tool starts are rendered failed/interrupted after terminal run completion or session recovery, while active calls retain their running state.
- Regression evidence: tool event tests cover persisted/live assistant dedupe, terminal unmatched calls, and idle recovered unmatched calls; ReAct asserts delivery follows durable append. `bun test src/client/desktop/Chat/toolEvents.test.ts src/kernel/loop/ReAct/react.test.ts` passed (48 tests / 160 assertions). `bun run gui:check` and `bun run build` passed. No live Electron click-through was performed; restart the desktop app to load these renderer/kernel changes.

## Tool status parity between chat and trajectory (2026-12-15)

- The reported Alma session's durable transcript contains successful results for all three `.alma-snapshots` reads; the trajectory is rebuilt from that transcript. Chat additionally merged live events, but reconciliation used only `callId`. A stale live row for the same tool request could therefore survive if the provider/runtime supplied a rewritten call ID.
- Both chat and trajectory now filter live duplicates by exact call ID and, after a turn is saved, by tool name plus stable arguments within the latest persisted turn. The durable result wins for that completed call; distinct calls and failures with different arguments remain visible. Signature reconciliation is disabled while a run is active, so current live state is not hidden by a previous turn.
- Regression coverage: rewritten call IDs with identical tool/arguments prefer the saved success, unrelated failures remain, and active-run events are not reconciled against an older turn. `bun test src/client/desktop/Chat/toolEvents.test.ts src/client/desktop/Chat/trajectoryRows.test.ts` passed (23 tests / 54 assertions); `bun run gui:check` and `bun run build` passed. No Electron click-through was performed; restart the desktop app to load the renderer change.

## Correction — completed chat rows follow the durable transcript (2026-12-15)

- The user's reproduction showed the trajectory marking reads successful while chat still showed stale failed SSE results. Matching call IDs or name/arguments could not remove every unrepresented live tool row. Once a turn is idle, chat tool cards now use only persisted transcript results; live non-tool events remain available, and active turns keep live tool rows.
- Focused tool/trajectory tests passed (25 tests / 57 assertions), `bun run gui:check` passed, and `git diff --check` passed. The Electron renderer must restart before this correction appears in the desktop app; no click-through was performed.

## Provider setup, web search, slash navigation, and compact tool activity (2026-12-15)

- The reference provider form lets users choose protocol, endpoint, credential, and models. VibeHarness profiles now persist an API format and route custom profiles through either OpenAI Responses or Anthropic Messages. Anthropic model discovery uses `/v1/models` with protocol-version and API-key headers. Existing profiles default to Responses. Credentials remain encrypted in the provider store.
- The user-provided HTTP 400 identified the web-search defect. The Responses request used `stream: false` while the endpoint requires streaming. Search now requests SSE, reads `response.completed`, and surfaces `response.failed`. Regression tests assert the streamed request body.
- Main and child slash pickers share one menu, independent ARIA IDs, keyboard navigation, and active-option scroll-into-view. The child picker also supports skill references. Unit tests cover merged command/skill navigation and active selection. Computer Use was interrupted by physical Escape before live key-scroll verification, so live behavior remains unverified.
- OpenAI and DeepSeek selector marks use bundled MeowCode logo assets. Tool timeline spacing is tighter and internal iteration markers are omitted so they do not split adjacent tool batches. Expandable cards and latest-turn visibility are preserved.
- Verification in this iteration: GUI typecheck passed. Focused provider, search, router, slash, and tool tests passed (51 tests / 177 assertions). The production GUI build and source-tree guard passed before the final router metadata validation. Repeat the production build and broader suite after this entry. No live UI verification was completed.

## DuckDuckGo fallback and ordered reasoning cards (2026-12-15)

- If selected-provider web search is missing, errors, or returns no usable sources, run the free DuckDuckGo HTML search path. Sanitize result targets, enforce the existing result cap, label fallback provenance, and omit native-provider billing/usage. Preserve cancellation and surface both native and fallback errors if both fail.
- Reasoning delta coalescing must preserve the first event timestamp and turn index. Render it through the shared compact expandable tool activity row in chat and child timelines. Remove its live copy when the same reasoning is committed to the persisted assistant message, just as for the answer stream.
- Verification: actual DuckDuckGo HTML was probed and contained `result__a`/`result__snippet` anchors; deterministic parser/fallback and chronology/deduplication tests passed (30 tests / 65 assertions), `bun run gui:check` passed, and `bun run build` passed. A subsequent broad test TypeScript check exposed unrelated existing test-project/file-list/type errors plus two non-null test-expectation typings, which were corrected locally; rerun focused type checks. Manual Electron click-through remains unverified.

## Chat event chronology and split-group fix (2026-12-15)

- In `ChatTimeline`, omit persisted tool-result messages before applying activity-group flushes. They are data for reconciliation, not visible transcript rows, and flushing on them split thought/tool sequences.
- Sort a turn with one normalized timeline: infer missing timestamps across neighboring events and then stable-sort. A comparator that sometimes used event order and sometimes timestamps was inconsistent for mixed timestamp availability.
- Keep pre-tool assistant text deferred and place completed reasoning cards before the relevant tool activity, then the final answer. Keep the same compact expandable activity row for reasoning and tools.
- Verification: test TypeScript check passed; focused tests passed (53 tests / 144 assertions); production build and source-tree guard passed; `git diff --check` passed. Build reported the existing >500 kB bundle advisory. Broad suite still contains unrelated stale/environment failures, and no live Electron click-through was performed.

## Interleaved activity group across Steer (2026-12-15)

- Match the requested timeline shape: one expandable `执行工具 X 次 · 思考 Y 次` group containing chronological thought/tool rows, even when a Steer message arrives mid-run. Render that steer inline within the activity group so later reasoning does not become a separate thought-only card.
- Keep the persisted final assistant answer after the group. Regression asserts thought → tool → steer → thought → tool → answer, a single activity group, the correct counts, and one final answer occurrence.
- Verification: `bun tsc -p tsconfig.tests.json` passed; focused approval, panel sizing, workspace, completion, and chronology tests passed (37 tests / 144 assertions); `bun run build` and `git diff --check` passed. A live Electron click-through was not performed.

## Final reply and first-send timeline follow-up (2026-12-15)

- A completed assistant message stores its reasoning as well as streaming reasoning events. Rendering both made the timeline show a detached thought section after the tool group and reply. Persisted-only reasoning now enters the same expandable activity group, while an existing reasoning event suppresses that duplicate. The latest thought-only group is also opened by default.
- Sending from the empty welcome composer previously returned early when there was no selected session. The first non-empty send now creates a session and proceeds with the same message. Concurrent session creation for the same workspace shares the pending creation promise.
- Verification: timeline, turn ordering, and tool-event tests passed (28 tests / 64 assertions); GUI typecheck, production build, source-tree guard, and diff whitespace checks passed. No live Electron interaction was performed.
- Keep the workspace label visually attached to the composer without a separate gray backing panel or wallpaper blur layer.

## Slash plan/goal commands and run event placement (2026-12-15)

- Reference behavior is in MeowCode `Composer.tsx`: `/plan` and `/goal` appear under composer modes. Selecting or typing a bare command toggles the mode and clears the draft. `/plan <task>` and `/goal <task>` switch modes and submit only `<task>`.
- VibeHarness adds these built-ins to both composer slash menus. Plan submissions use read-only permission and plan instructions. Goal submissions use the existing goal-oriented instructions. Child mode state is local to the opened child composer and does not alter the parent composer mode.
- A new session turn cannot be inferred from the live Agent event's `turnIndex`, which is local to each run. Rebase only current-run events to the latest user turn before merging with persisted events, whose turn indices come from the durable transcript. Persisted assistant replies may carry stale timestamps, so defer them until after the turn's chronological activity group. A terminal `done` event immediately clears `busy` so the “Agent 正在处理” indicator cannot linger during transport cleanup.
- Focused evidence: 19 slash/timeline/run-completion tests passed (72 expectations), GUI typecheck and production build passed, and `git diff --check` passed. Live Electron click-through has not yet been completed.

## Native slash modes and workflow run-budget controls (2026-12-16)

- Supersedes the earlier prompt-prefix/read-only-only description for parent `/plan` and `/goal`. The mode is stored in session metadata, transmitted as structured run input, and no longer changes the persisted user message. Bare slash commands toggle the mode. Commands with task text send only the remainder.
- Plan mode uses read-only research tools and puts an ordered Markdown plan in the final assistant reply. The user explicitly chose this VibeHarness behavior even though the current MeowCode prompt writes a `plans/` document; deny all writes and commands, and do not show a document confirmation card.
- Goal mode directs the Agent to declare task shape through `admit`, follow configured workflow gates, and continue until verified completion or a genuine user decision.
- Root Agent architecture settings now control the live ReAct iteration cap plus per-turn token, tool-call, and duration budgets. Existing delegation depth/child limits remain in the same inspector. Iterations are unlimited by default (`0`); any positive safe integer can be configured as an explicit cap.
- The extra unassigned timeline group was caused by ReAct `iteration` bookkeeping reaching the trajectory renderer; filter those events before row construction.
- Verification: production build and source-tree guard passed. Focused approval, session-route, workflow, ReAct, slash, and trajectory suites passed (70 tests / 339 assertions). Existing build advisory: one GUI chunk is above 500 kB. A separate session-search test currently has a stale expected match count (3 expected, 2 returned). No live Electron click-through was performed.
- The source goal mode also maintains a real ordered checklist through `update_plan`. VibeHarness now registers the same four checklist states as a session meta tool, validates at most twelve steps with one active step, includes it in goal instructions, and preserves it through workflow root tool overrides. Focused tool schema/catalog tests passed, including invalid multiple-active-step rejection.
- Mode chips update before session persistence returns, and typed `/plan <task>` / `/goal <task>` submissions persist their mode after the busy-run guard. Provider-native compaction socket errors fall back to model summarization, then to a bounded local transcript excerpt if the provider is still unavailable. Cancellation remains terminal.
- First-send mode persistence targets the session created for that send, so the run mode and saved session mode stay aligned. Inactive workspace session lists load only when a disclosure is open; project-switch hover also prewarms the target server. Verification: `bun run build`, Electron main `node --check`, and `git diff --check` passed. Live Electron and provider-specific compaction checks remain outstanding.
- Plan mode now presents its plan in the final answer, with no plan-file write or follow-up confirmation card. The source reference currently describes document output; the user's latest product instruction takes precedence for VibeHarness. Production build and syntax/diff checks are pending for this update.
- Follow-up regression fix: persist and display slash `plan`/`goal` mode together on the active session, reset session-scoped mode on new/empty chats, and retain the chip while the structured mode is sent. Compaction now has a focused ECONNRESET regression covering failure of both native compaction and model summarization, with local extractive fallback and recent-message preservation. Focused tests and production build pass; manual Electron interaction is still needed to confirm the chip in the running desktop app and provider-specific compaction behavior.
- Workspace activation follow-up: cold workspace clicks no longer wait for Agent server readiness in IPC. The host switches the active path immediately and starts/reuses that server in the background; gateway requests for a registered workspace join startup and return the actual startup error on failure. Default gateway routing follows the active workspace path. Existing concurrent loader test passed, but there is not yet a live cold-start timing/error-pane measurement.
- Added a cross-process Bun regression for the cached-script truncation report: two independent processes build/import the same plugin source simultaneously and must each get a distinct importable output. Both same-process and cross-process loader collision tests pass. The provided `module-9tkxbqae.js` log file is not present in retained local logs, so the exact historic script parse failure is not reproduced.
- User clarified that `/plan` and `/goal` autocomplete itself works; the required result is the persistent mode chip under the composer after choosing the built-in command. Keep this distinction when verifying UI behavior.
- Keep that chip visible if the session metadata save transiently fails; surface the error without reverting the local composer mode, then retry persistence when sending the next message.
- Manual compaction now passes the selected session's workspace to the API. Provider replay-identity lookup errors degrade to a non-durable in-memory result instead of failing the compaction request; provider network failures continue to the bounded local summary fallback.
- Verification: `bun test --parallel=1 --max-concurrency=1 src/packages/system/test src/packages/runtime/test src/packages/sdk/src src/kernel src/server src/client/desktop` passed all 904 tests / 3515 assertions. `bun run check:types` passed; its build includes GUI typecheck, production bundle, and the source-tree artifact guard. Default test concurrency exhausted this Windows host's Bun process memory, so use the passing single-worker command for reliable full-suite verification. Electron click-through with the user's provider account remains pending.

## Manual context compaction disconnect recovery (2026-12-16)

The context modal reported Bun `ECONNRESET` from provider compaction. Keep the kernel fallbacks and add a final boundary fallback in the manual compact route: on recognized transport failures only, build a bounded local extract, preserve the newest half of the transcript (maximum 12 messages), and persist/verify the snapshot. Do not swallow unrelated errors. The composer mode-chip behavior is separate from slash autocomplete; live Electron selection confirmed the `计划模式` and `目标模式` chips appear.

Verification: `bun run check:types` passed (TypeScript, GUI production build, source-tree guard); `git diff --check` passed. No provider-account compaction was submitted.
- Manual compaction API regression now covers transport failure end to end: `sessionMutationRoutes.test.ts` simulates ECONNRESET, verifies a 200 response, reads the durable fallback snapshot, and asserts recent messages survive (1 test / 6 assertions). Serial focused test, `bun run check:types`, source-tree guard, and diff check passed. Live-provider request is still intentionally untested.
- Live Electron fold/unfold was observed on the running workspace list: the disclosure label and session list changed on click and restored on the second click. This confirms that control path but not cold workspace activation timing.
- Spec surface expansion: the read-only `spec` tool now introspects every registered task and meta tool, including its own contract, `enhance`, and `update_plan`; only task tools with evolution interfaces remain eligible for Enhance. Unknown/provider-managed wrappers now return structured unavailable metadata rather than an error. Focused coverage verifies all registered schemas and the `multi_tool_use.parallel` classification.
- Verification together with manual compaction HTTP fallback: 2 focused tests / 170 assertions passed; `bun run check:types` (including GUI build/source guard) and diff check passed.
- Composer mode hydration now uses an intent revision so a late session list/detail response cannot erase a newer `/plan` or `/goal` selection. If a user changes mode while a session is loading, the new mode is retained and persisted onto that session. The empty-workspace response also respects an in-flight user selection. Focused regression assertions cover both load outcomes.
- Final-answer streaming now ends the visible busy state without waiting for a separate session list/detail refresh; that reconciliation runs in the background. `bun run check:types` passed. Existing desktop backends are plain Bun processes and must be restarted before backend source changes such as manual-compaction fallback become active.

## Root Agent iteration control — 2026-12-17

- Following the source loop's open-ended iteration behavior, both the runtime and workflow editor now default to `0` for no iteration-count ceiling. Token/tool/deadline budgets and cancellation remain separately enforceable. The previous editor and schema ceiling of 1,000 is removed.
- Focused verification passed: 75 tests / 288 assertions across slash mode, manual compaction fallback, context window, workflow schema, and ReAct loop. `bun run check:types` passed, including GUI production build and source-tree guard. Live Electron selection confirmed both `/plan` and `/goal` chips are displayed, then restored default without sending a message.

## Manual compact fallback runtime handoff — 2026-12-17

- The live Electron renderer confirmed that choosing `/plan` and `/goal` from slash suggestions displays the matching composer chip in an empty chat. The composer was restored to default without sending a message.
- The screenshot's repeated `ECONNRESET` came from the old Agent child for `E:\workspace\VibeHarness`, started at 01:25 before the current route-level fallback source was saved at 03:19. Restarted only that idle backend child; the workspace gateway launched a fresh process and `/api/workspace` returned `E:\workspace\VibeHarness`.
- Focused slash and fallback tests passed (8 tests / 37 assertions); `bun run check:types` and `git diff --check` passed. A live provider compaction request was not sent; retry it in the app to verify the real provider's disconnect now yields local extractive completion.

## Approval broker close race — 2026-12-17

- A host shutdown could call `resolve(false)` on an approval that was already in asynchronous settlement. Since `resolve` rejects duplicate settlements, the in-flight allow was not marked cancelled and could commit after close. `close()` now marks settling approvals aborted; the existing resolver then rolls back any completed side effect and denies the waiting tool.
- Regression coverage holds remembered-rule persistence open, closes the broker, then releases persistence and confirms rollback, denial, and pending-request cleanup.
- Verification: `bun test --parallel=1 --max-concurrency=1 src/server/Approvals/approvalBroker.test.ts` passed (7 tests / 30 assertions); `git diff --check` passed for the broker files.

## Slash modes and manual compaction transport failures — 2026-12-17

- The built-in slash popup is already functional. Selecting `/plan` or `/goal` toggles the corresponding composer mode, matching MeowCode; selecting the active mode again exits it. Inline `/plan <task>` and `/goal <task>` activate their mode and submit only the task text. The plus-menu also toggles modes.
- Manual compaction now recognizes wrapped Bun fetch transport failures across `cause`, nested `error`, and `AggregateError.errors`, then uses the bounded local transcript fallback and durable snapshot path.
- Verification: `bun test src/client/desktop/Chat/slashCommands.test.ts src/server/Sessions/sessionMutationRoutes.test.ts` passed (8 tests / 37 assertions); `bun run check:types` passed, including GUI production build and source-tree guard. Live provider compaction is not claimed.

## Composer mode visibility and compaction reconnect — 2026-12-17

- The `/plan` and `/goal` indicators now render directly below the main composer text area, so the active mode remains visible independently of footer width. Selecting either command applies the mode before the session metadata request completes; the indicator remains available when that request fails.
- The context compaction client now recognizes an `ECONNRESET` reported inside an HTTP error body and retries boundedly while the loopback service recovers. Ordinary application errors remain non-retryable. The BFF continues to fall back to a bounded local extract when the provider compact call fails and persists/verifies the resulting snapshot.
- Verification: focused client/server tests passed (11 tests / 43 assertions); `bun run gui:check` passed. No provider-backed compact request was sent.

## Manual compaction fallback result visibility — 2026-12-17

- The manual compaction route now returns `usedLocalFallback: true` when a provider transport reset triggers local extractive compaction. The composer context popover reports that local compression completed instead of presenting a generic success or repeating the raw socket failure.
- Verification: focused slash-mode and manual compaction suites passed (8 tests / 37 assertions); `bun run check:types` passed before the response-field assertion update. The active Electron/Bun processes were started before the current backend source edit, so this running window may still need a restart to load the updated server route.

## Plan freshness and final checklist gate — 2026-12-17

- Ported source `plan-freshness.ts` behavior into a reusable ReAct policy module. It reconstructs the latest successful `update_plan` state from paired transcript calls/results, ignores reads and failed writes, counts workspace mutations by observed changed paths, and nudges once to create a plan or after two changes to refresh an open checklist. Plan mode does not get a forced checklist creation reminder.
- The runtime emits a session-scoped `plan_updated` event after the successful paired `update_plan` tool result. The chat timeline folds that state into the same activity card and hides the raw event row. `Session.plan` is now also persisted in the session JSON and restored after restart. Focused ReAct/activity/timeline checks passed 66 tests / 228 assertions; session-plan restart and UpdatePlanTool persistence tests passed, and `bun run check:types` plus the source-tree artifact guard passed.
- The reminder enters context preparation before token budgeting/compaction. If a turn with file changes tries to finish while an existing checklist remains open, the first candidate final response is withheld from the stream and partial-response recovery store; the loop asks for one checklist reconciliation and only then emits the final answer. No extra assistant answer is rendered.
- Focused policy and ReAct integration tests cover reconstruction, nudge thresholds, completed plans, mutation observation, and the withheld-final/reconciliation/final event order. Combined focused slash/compaction/ReAct suites passed 54 tests / 204 assertions; `bun run check:types` passed with the source-tree artifact guard. This increment does not add a persistent plan board in the GUI, and historical `exec` shell edits without structured file-change evidence are not counted as plan mutations.

## Latest user correction — composer mode indicator and compaction reset — 2026-12-17

- The `/plan` and `/goal` suggestion popup was already functional; the user-reported defect concerns the active mode marker in the composer. A compact `PLAN` / `GOAL` chip now renders in the composer controls and can be dismissed. Live Electron interaction verified both labels from an empty chat and restored default mode without sending a prompt.
- Compaction recovery now retries a transient failure on the local-only fallback request without repeating provider compaction. Normal HTTP application failures are surfaced immediately.
- Evidence: live Electron selection showed `PLAN` / `GOAL` after mode-menu selection and `PLAN` after slash completion; default mode was restored without sending a prompt. Focused tests passed 14 tests / 59 assertions; `bun run gui:check` and `bun run check:types` passed. No real provider-backed compact request was sent.
- Follow-up: moved the visible `PLAN` / `GOAL` chip out of the crowded footer into a dedicated row directly beneath the text area. `bun run check:types` passed. Both active workspace Agent servers currently answer `/healthz`; no user conversation was compacted during this check.
- Compaction follow-up: transport resets embedded in HTTP 502/503/504 now select the BFF local-extract path instead of retrying the same provider request. Generic gateway failures remain bounded retries.
- Local fallback hardening: `POST /compact?local=1` no longer reads the saved model or resolves/calls provider replay identity. Errors during provider/model setup on the normal path are caught and replaced with the bounded local extract before durable snapshot verification. The active backend child must be restarted to load this server edit.

## Child runtime policy persistence — 2026-12-17

- Workflow role deadlines now flow from editable role nodes through `WorkflowRuntime.roleOverride()` and TaskTool into each child run; root `agentLimits` no longer contains a duplicate deadline projection.
- Child model, reasoning effort and role budget survive child-context reload and runtime recreation; explicit continuation overrides remain supported.
- Evidence: workflow/subagent recovery tests assert role deadline delivery and persisted parent model/reasoning restoration. The combined focused run passed 33 tests / 204 assertions; `bun run check:types` and the no-generated-files-under-`src/` guard passed.

## Workspace startup recovery for stale generated bundles — 2026-12-17

- The user-provided crash points to a legacy `.vibeharness-cache/module-*.js` artifact and `Unexpected end of script`. Current bundle output names are already process/build-scoped, but one old/truncated cached module could still take down a workspace's first Agent startup.
- The Electron host now recognizes that specific cache parse failure and retries server creation once after a short pause. The new server process rebuilds with its own unique output names. Invalid source, configuration, and ordinary startup failures are returned immediately; retries are bounded to one.
- Regression tests cover the targeted parse failure, recovery on the second attempt, and no retry for unrelated startup failures. Workspace cold-start timing and actual fault injection in the live Electron process remain to be verified.

## Terminal SSE cleanup — 2026-12-17

- The renderer previously cleared the busy indicator on `done` only. Budget exhaustion, Agent errors, and gateway `server_error` could leave a session marked as running after its answer/terminal event, and the stream reducer accepted late activity after completion.
- All terminal outcomes now clear `busy` and tool progress while preserving the transcript. Late tool/reasoning events are dropped; trailing metrics and turn-journal diagnostics remain processable, with journal errors shown in status instead of appended as a phantom chat row.
- Verification: focused chat timeline, SSE state, mode/slash, and compaction suites passed 42 tests / 142 assertions; `bun run gui:check` passed. Live fault injection into the active Electron stream remains unverified.

## Approval freshness and typed mode marker — 2026-12-17

- File mutation approvals now hash their target versions before generating the preview. If a file changes while approval is pending, the BFF refreshes the preview and requests approval again; a second change is denied. Regression coverage exercises the write path and refreshed preview content.
- The user clarified that slash suggestion popup behavior is already correct; the missing item is the persistent PLAN/GOAL indicator beneath the composer. The indicator now also previews when a full `/plan` or `/goal` token is typed, before selection/send; closing it strips the typed mode command so it cannot reactivate on send.
- Verification: focused approval, slash, mode-chip, and compaction tests passed 24 tests / 110 assertions; `bun run gui:check` passed. Compaction server route coverage already simulates a provider `ECONNRESET` and verifies the local snapshot fallback; the user's live packaged/runtime failure still needs retest after restarting onto the current source.
- Live follow-up: `/plan` and `/goal` selection displayed their chips under the composer input; default was restored without sending. Confirmed both affected workspaces had no active turns, restarted their stale Agent workers, and verified recreation via the Electron gateway. The current local compaction fallback is now loaded in Alma; no real conversation was compacted, so credentialed provider recovery remains unverified.

## User clarification — active mode chip and persistent compression resets — 2026-12-17

- The slash popup works. The expected behavior is that selecting/typing `/plan` or `/goal` leaves a clear active mode label in the composer; the label now reads `计划模式` / `目标模式` and retains the existing exit action. Natural-language “make a plan” requests do not activate the mode.
- Manual compression is local-only from the UI (`?local=1`) and the server fallback avoids provider calls. The status text no longer claims a provider connection failed when no provider request was made.
- `bun run gui:check` and `git diff --check` passed. A no-session probe to the running Alma Agent got the expected local-route 404. No actual conversation was compressed; the Electron window is minimized, so the current renderer state could not be visually confirmed.

## Provider-independent manual compaction snapshots — 2026-12-17

- Local compaction now strips provider-native metadata from the retained recent-message projection. Without this, provider-bound metadata made a local extract non-durable, so a reported success could not be replayed after a restart or provider switch.
- Regression coverage gives the source transcript provider-specific response metadata and verifies the saved local snapshot is provider-independent, durable, and projectable under a different provider/model.
- Verification: focused client/server slash and compaction suites passed 18 tests / 76 assertions; `bun run check:types` passed. No real session was compacted.

## Composer mode badge placement follow-up — 2026-12-17

- The missing-mode report was about the visible `/plan` / `/goal` indicator after selection, not the slash popup. Source review of MeowCode `desktop/src/components/Composer.tsx` shows the badge in the composer bottom control row. VibeHarness now places its existing badge next to the permission and Agent controls rather than on a separate row.
- Slash token preview, immediate selection, persistence and dismiss behavior remain intact. Live Electron visual verification is still pending because the window is minimized.

## Plan mode parity correction — 2026-12-17

- The user's latest instruction supersedes the earlier VibeHarness final-answer-only plan deliverable: plan mode should follow MeowCode by researching read-only, writing a Markdown file under workspace `plans/`, and waiting for confirmation.
- Runtime and host approval now independently enforce the plan write boundary for `write`, `edit`, and `multi_edit`; all paths must remain in `plans/`, including after symlink/junction resolution. Shell commands, child agents, and all other mutations remain blocked.
- The active PLAN/GOAL chip now renders in a dedicated composer context row. Slash menu behavior is unchanged.
- Plan-mode UI parity now has the `plan_documented` event, active-session plan path/version state, read-only plan preview tab, and composer confirmation/adjustment card. Keep this feature partial until end-to-end event ordering, persistence across app restart, and confirmation/adjustment execution are behaviorally verified.
- Evidence before this follow-up: focused plan path, approval, mode chip/slash, and compaction suites passed 25 tests / 120 assertions; `bun run check:types` passed. No live user session was compacted and no real provider compact request was made.

## Follow-up — explicit slash mode selection and backend recovery — 2026-12-17

- The user clarified that the slash popup opens normally; the missing state is the persistent composer badge after choosing `/plan` or `/goal`. Choosing a slash suggestion now explicitly activates that mode even if stale session metadata already equals it. The bare typed command and plus-menu still toggle modes.
- Manual compaction remains local-only (`?local=1`) and now retries that route for a bounded recovery window long enough for a workspace Agent backend to restart. It never retries provider work on this path.
- Current workspace Agent processes responded to read-only `/healthz` probes. The screenshot's live reset could not be reproduced without compacting a real conversation; no user session was modified. Focused visual/runtime verification remains pending.

## Follow-up — plan document confirmation flow — 2026-12-17

- MeowCode emits `plan_documented` only after a successful plan writer result, carrying the workspace-relative document path. VibeHarness now emits the same event after `tool_result` for successful plan-mode writes, without adding a detached transcript row.
- The active desktop session opens a read-only plan preview tab and replaces the composer with confirmation, adjustment, and exit actions. Confirmation switches to default mode and sends the plan path for execution; adjustment sends feedback while retaining plan mode and the `plans/` write boundary.
- Verification: `bun run gui:check` and `bun run check:types` passed. No behavioral test or live plan-mode run was performed in this increment; persistence across app restart and event ordering require focused runtime verification.

## ReAct plan event regression — 2026-12-18

- Added a runtime integration test that performs an actual filesystem write under a temporary workspace `plans/` directory in plan mode and asserts the durable document content plus exact event order: `tool_result` immediately followed by `plan_documented` with the relative path.
- Verification: the new focused case passed, then all 43 `src/kernel/loop/ReAct/react.test.ts` cases passed (166 assertions). This covers kernel event behavior; composer click-through and plan mode after a desktop restart are still not verified.
