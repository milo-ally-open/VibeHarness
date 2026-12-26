# Recover and Sanitize Partial JSON Session Titles

## Context
When title generation responses from a model were truncated mid-JSON (for example `{"title":"用 computer-use` without a closing quote/brace), `JSON.parse` failed in `src/kernel/context/Sessions/titleGenerator.ts` and the fallback treated the raw JSON prefix itself as the session title whenever its width fit within `TITLE_MAX_WIDTH`. Once persisted, `readPersistentSessionTitle` and `listPersistentSessionSummaries` also returned the raw wrapper string to the desktop UI.

## Decision
Add reusable title unwrapping (`sanitizeStoredSessionTitle`) in `src/kernel/context/Sessions/titleGenerator.ts` and wire it into both `parseTitle` and `src/kernel/context/Sessions/sessions.ts` (`readSessionMetadataPath`, `listPersistentSessionSummaries`, `writePersistentSessionTitleIfMissing`). Partial `{"title":"...` outputs now extract only the inner title text, empty JSON fragments (`{"ti`) yield `undefined` instead of raw braces, and already-stored wrapped titles render cleanly on read.

## Reuse & Consistency
- Single shared helper in `src/kernel/context/Sessions/titleGenerator.ts` reused across generation, persistence, and summary listing.
- Preserves ordinary user-edited titles that do not use the `{"title":...}` JSON wrapper.
