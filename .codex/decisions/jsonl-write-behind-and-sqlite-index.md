# Kernel Persistence Extension: JSONL Write-Behind & SQLite WAL Index

## Context
VibeHarness previously persisted every session as a single monolithic `<sha256>.json` file, rewriting and renaming the entire file on every `append()` call, while `GET /api/sessions/:id` performed 10+ sequential file reads across session JSON, metadata sidecars, turn journals, compactions, and queued prompts. Under active agent runs, this caused O(N) write amplification and stalled SSE event streaming, making UI updates appear frozen and then burst all at once.

## Decision
Add reusable, modular persistence primitives under `src/kernel/context/Persistence/` while preserving the JSONL transcript model:
1. `AsyncKeyedWriteQueue` (`writeQueue.ts`): per-key serialized async write-behind queue with explicit `flush(key?)` barriers so streaming paths never block on disk I/O while durability is guaranteed at turn boundaries.
2. `JsonlSessionStore` (`sessions.ts`): O(1) append-only `<sha256>.jsonl` transcript storage with in-memory session caching and seamless backward compatibility / lazy migration for legacy `<sha256>.json` files.
3. `SqliteIndexStore` (`sqliteIndex.ts`): reusable `bun:sqlite` (`WAL` + `FTS5`) index store for instant session listing, turn usage aggregation, subagent run lookup, and full-text search.

## Reusability & Consistency
- Both `AsyncKeyedWriteQueue` and `SqliteIndexStore` are generic, zero-dependency (using built-in `bun:sqlite` and standard Promises) kernel primitives usable by sessions, memory, checkpoints, and future stores.
- Existing `SessionStore` and HTTP API contracts remain 100% compatible.
