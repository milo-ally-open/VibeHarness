---
description: Resuming an existing subagent does not satisfy governance gates; gates need fresh spawns in a new session
type: project
created: 2026-12-12
---
Resuming an existing subagent via task({mode: "resume"}) — even when re-run with an explicit agent_type like verifier/implementer — is not registered as a G4/G5/G6 governance gate; the run's latest sub-result is marked invalid (e.g. VERIFIER_COMPLETED_WITHOUT_COMMANDS). Because spawn budget is capped per session (8), gates can only be closed by fresh spawns in a brand-new session. Practical rule: finish code plus local verification (build, full test run, example self-check) in one session, then open a new session whose first message resumes the governed run from the earliest open gate (lane kernel-contracts G6, then runtime-policies and bundle-port G4→G5→G6).
