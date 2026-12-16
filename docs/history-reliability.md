# CodeRun History Reliability Architecture

CodeRun separates **durable conversation storage**, **crash-safe turn journaling**, **UI windowing**, and **outbound LLM context compaction** so history edits, restarts, or crashes never overwrite stored records.

## Storage & Indexing (`jsonl_v1`)
- Conversations persist under `<globalStorageUri>/chats/` as append-only JSONL records (`<id>.jsonl`) paired with a compact header (`<id>.head.json`) and paginated 512-entry index files (`<id>.idx.json` + `<id>.idxp.<gen>.<page>.json`).
- Index page descriptors include SHA-256 digests and sequence/ID membership bounds (`pageMembership.js`) so delta updates scan only relevant pages and validate full non-final pages.
- Oversized (>64 KB) tool outputs and large fields (`messageFields.js`) externalize into content-addressed SHA-256 blobs under `chats/blobs/` and rehydrate lazily on inspect or edit.
- Rewinds (`truncateFromSeq`) rewrite surviving entries into a clean snapshot (`writeJsonlConversationStreamUnlocked`) so retired messages never return on index rebuild, while preserving prior compaction checkpoints whose boundary remains strictly below the truncation point.

## Turn Journals & Crash Recovery
- Each agent turn opens an exclusive pending journal (`chats/journal/*.pending`) validated only after model and API-key prechecks pass.
- Prompts, streamed chunks, delta history updates, permission decisions, and tool results append with per-line SHA-256 framing and fsync barriers.
- On clean completion (`committed`), the journal retires to `.events`. On crash or interruption, startup bootstrap (`chatBootstrapService.js` -> `recoverTurnJournals.js`) and replacement runs commit recovered turns idempotently back into `jsonl_v1` and sync active UI transcripts.

## Verification & Known Bounds
- Automated verification: run `npm run test:all` (ESLint + `22` unit suites + integration specs in `test/integration/`).
- Live VS Code behavior such as `.cr-commit-state` header indicators and interactive Extension Development Host reloads should still be smoke-checked under `F5`.
