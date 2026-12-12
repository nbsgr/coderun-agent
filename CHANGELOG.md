# Changelog

All notable changes to **CodeRun AI Agent** are documented in this file.

## [1.9.7] - 2026-12-12

### Storage, Memory & Indexing Performance
- **Metadata & Symbols-Only Workspace Index (`index.db`)**: Removed chunk text storage from SQLite WASM (`0` chunks stored) while keeping indexed file metadata and symbols (`searchSymbols`, `searchByGlob`) plus legacy chunk purge/`VACUUM` migration. Measured index build on `D:\coderun-ollama`: `4.99 MB -> 0.26 MB` on disk, `4,825 -> 0` chunks, `916.04 ms -> 522.95 ms` indexing time, `32.65 MB -> 23.70 MB` `heapUsed`.
- **Bounded File Readers & Streaming Line Slices**: Enforced a `256 KB` cap in `read_file` with `read_file_lines` guidance, rewrote `read_file_lines` using `64 KB` UTF-8 chunk streaming (`+6.37 MB -> -3.28 MB` heap delta in benchmark), and bounded `fs.readFile` helpers and workspace grep (`5000` files / `100` matches / `2500 ms` / `512 KB` file cap).
- **Atomic Persistence & Conditional Trace Eviction**: Added temp-file + retry rename saves for SQLite and trace stores, and restricted trace cache eviction to execute only after confirmed disk writes.

### Context Management, Single-Pipeline Projection & Goal Retention
- **Stage 6 Emergency Compaction & `BUDGET_IMPOSSIBLE` UI Errors**: Added Stage 6 emergency handler to cap oversized tail tool outputs with `recall_tool_result(seq=...)` stubs, shrink oldest tail exchanges, condense plan summaries, fail explicitly when fixed context alone exceeds `effectiveInputLimit`, and surface actionable `BUDGET_IMPOSSIBLE` guidance in the UI. Fixed `tryCompactOnOverflow` limit checks and active-turn wire-ID `recall_tool_result` lookup (`_wireIdToOrigId`).
- **Single-Pipeline Unification**: Routed `promptBuilder.js` uniformly through `buildWireMessages` + `sanitizeProviderWireWithMap` even below `80%` (strict9 IDs, orphan tool-call stripping, user-turn alternation), removed duplicated browser context sections, computed `toolSchemaTokens` before `buildMessages`, and unified budget calculations in `resolveUnifiedCompactionBudget`.
- **Active Runtime Notices & `finally` Lifecycle**: Preserved active runtime notices (`EXECUTION GUARD`, `CODE REVIEW FEEDBACK`, visual observations, subagent notifications) across v2 re-projection and internal overflow/vision retries without mutating `immutableUiMessages`, clearing them in `executeStreamingModelTurn`'s `finally` block.
- **Pinned Goal & Follow-Up Memory Scoping**: Preserved Turn 1's `ORIGINAL GOAL` verbatim, highlighted `ACTIVE INSTRUCTION (LATEST TURN)` + last `5` follow-ups verbatim, capped older follow-ups to `400` chars (up to 15 items shown), preserved `memoryManager` changed-file tracking across follow-up turns (`history.length > 0`), and kept in-memory `goalTracker` support when no workspace is open.
- **System Section Caps & Conservative `32K` Unknown-Model Fallback**: Exempted `USER RULES` from truncation, bounded optional system sections with `[truncated, N chars omitted]` markers and `[CONTEXT]` logs, honored snake_case `context_length`/`context_window`/`max_input_tokens`, and logged a conservative `32768`-token fallback for unknown named models unless overridden via `contextLength`/`num_ctx`.

### Test Reliability & Baseline Fixes
- Fixed `buildLegacyMetaDescriptorFromFile` windowing (`directLoadMaxMessages: 60`, `directLoadMaxBytes: 4194304`) so `.meta.json` backfill retains the user prompt preview (`storageAdapterAndUiParity`).
- Guarded `chatContextState.md` when `window` is undefined and restored `window.renderMarkdown` isolation in `chatDedupeAndHydration`.
- Ensured `executionAndPlanning` registers tools (`ensureToolsRegistered()`) before standalone `partitionToolCallBatch` checks.
