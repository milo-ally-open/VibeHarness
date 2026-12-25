# Fast Single-Pass Session Journal Reads

## Context
Clicking a session in the desktop sidebar previously triggered `GET /api/sessions/:id` which sequentially parsed `.turn.jsonl` three times (`recoverInterruptedTurns`, `readCompactionHistory`, `readQueuedPrompts`) and acquired an async repair lock even when all turns and compactions had already finished cleanly.

## Decision
Add a reusable `readSessionJournalSnapshot(directory, sessionId, options?)` helper in `src/kernel/context/Turns/turnJournal.ts` (exported via `@vibeharness/agent`) that parses `.turn.jsonl` once to project `turns`, `compactions`, and `queuedPrompts`, acquiring the repair lock only when `recoverInterrupted` is enabled and an incomplete tail or open turn/compaction actually exists.

## Reuse & Consistency
- Follows existing `turnJournal.ts` projection helpers (`projectTurns`, `projectCompactions`, `projectQueuedPrompts`).
- Reused cleanly by `src/server/Sessions/sessionReadRoutes.ts` alongside `Promise.all` parallel reads.
