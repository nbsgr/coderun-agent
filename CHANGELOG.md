# Changelog

All notable changes to **CodeRun AI Agent** are documented in this file.

## [2.1.5] - 2026-12-31

### Plan tracking and context compaction
- Send each distinct checklist once and reference it from the original creation and latest successful update. Keep both receipts through compaction and explicit Continue.
- Distinguish current status from the status at creation. Stop requesting updates when the checklist is complete and consolidate planning guidance.
- Keep generated history summaries separate from user messages during compaction and recovery.

## [2.1.4] - 2026-12-31

### Agent requests and plan tracking
- Keep the original create_plan input and output, current checklist and update_plan guidance available during the run and on explicit Continue.
- Keep old drafts and requests out of active instructions. Remove duplicate subagent notices and prompts that encouraged extra tool calls.

### File review
- Open file changes and approval controls inside the matching Tool Calls entry, including child reviews.
- Restore approval decisions, partial selections and multi-file diffs when reopening tool details.

## [2.1.3] - 2026-12-31

### Voice input and chat
- Offer TinyASR as the default local speech engine with download progress, startup preloading and voice activity detection. Nemotron remains available on demand.
- Start microphone dictation in English and remember the selected language. Choose Telugu or Hindi beside the microphone.
- Keep the Act and Plan icons visible in the composer. Show a spinner while preparing execution reports and animate the dropdown.

## [2.1.2] - 2026-12-30

### Plan progress and verification
- Keep explicit checklist updates independent of tool choice. Reject duplicate IDs and stale revisions. Show retry controls once after chat recovery.
- Distinguish browser inventory, rendered page assertions and Puppeteer actions. Show failed, stale and unavailable checks in the execution report.
- Preserve short tool results during compaction and recheck saved file metadata on continuation.

### Terminal and agent reliability
- Show foreground and background fallback output in VS Code. Keep running commands visible across agent steps and isolate each active server's output.
- Respect stop and reset requests during shell startup. Avoid repeating a command after a shell tracking error.
- Share task budgets across child agents, remember local model behavior and support opt-in provider continuation before output begins.

## [2.1.1] - 2026-12-30

### Live cache usage and project hooks
- Keep hook runs in chronological order in one expandable section per chat reply, including continuations and results from subagents.
- Queue concurrent hooks targeting the same file, show failures alongside other runs, and stop pending work without replaying completed tools.
- Resume stopped approvals explicitly, keep new tasks separate, and save plan revisions with the corresponding reply.
- Review project hooks once in chat and see running commands, triggers and results in the owning conversation.
- Keep completed plans in chat history. Clear the composer notice after 10 seconds, on the next send, or with the dismiss button.
- Keep session totals in Session Info and show the latest provider cache percentage in the composer. Label the last report while waiting for the next request.
- Read streaming usage from Responses events and compatible providers. Preserve small nonzero hits, explicit zero and absent reports.
- Run one-time hooks with the exact arguments reviewed and cancel execution if the definition changes before launch.
- Add a Windows VS Code Extension Host check for Plan, Act, all four permission modes, child agents, file hooks, the dashboard and live usage.

## [2.1.0] - 2026-12-29

### Plan, Act and project hooks
- Review and revise a plan before starting Act in the same chat. Keep subagent research within the parent workflow and permission level.
- Manage project automation through nine chat tools and the Project Hooks dashboard. Review commands locally, preview arguments and inspect execution results.

### AWS Bedrock
- Add Bedrock Runtime and Mantle model discovery, routing and account availability checks.
- Support Responses API reasoning and tool continuations for Ergo and Kimi.

### Provider settings and reliability
- Keep subagent defaults and limits when saving unrelated settings. Clear the previous model when changing providers without a model selection.
- Keep API keys separate by provider. If you used an old unassigned key, save it under the intended provider. The legacy secret stays in storage.
- Ignore stale model discovery after credentials are cleared. Respect the streaming preference for Bedrock Converse and avoid resending empty streams.

### Chat and subagent permissions
- Show clarification questions directly in all four modes, including questions sent through aliases.
- Queue simultaneous questions and keep late results from dismissing another agent's question.
- Skip redundant approval prompts for plan updates, tool discovery, the clock and subagent status checks.

## [2.0.9] - 2026-12-29

### Chat permissions and shortcuts
- Add Ask First, Auto Read, Auto Edit and Full Access. Lock the selected mode while the chat or its subagents are running.
- Scope remembered grants to the requesting session and arguments. Invalidate MCP grants after reconnects and reject stale approvals.
- Use Enter for Allow by default. Keep custom bindings and protect focused controls, text composition and repeated keystrokes.
- Wrap permission buttons on narrow panels and move the generation animation around the whole composer.

### Context and provider support
- Show base tokens, context usage, session totals and provider-reported cache hits. Distinguish missing reports from zero reuse.
- Show progress during manual and automatic compaction and preserve the original chat history.
- Support Gemini native and Chat Completions routes and handle incompatible attachments when switching models.

## [2.0.8] - 2026-12-29

### Image generation
- Preserve context across repeated image requests and switches between chat and image models.
- Fix Cloudflare Workers AI image requests and open generated images inside VS Code.
- Show an animated placeholder while an image is being generated.

### Subagents
- Preserve execution modes across restarts and accept the legacy `sync` alias for non-blocking launches.
- Match results to individual child sessions and prevent duplicate responses after an explicit wait.
- Keep cancellation scoped to the parent chat and report interrupted or failed runs accurately.

## [2.0.7] - 2026-12-18

### Model selection and chat recovery
- Label decision and embedding models in the dropdown and block chat requests to them.
- Show an inline warning with a model picker and keep the draft intact when switching models.
- Preserve provider errors when chat history reloads and show retry controls only for retryable failures.

## [2.0.6] - 2026-12-18

### Security and reliability
- Pass Git arguments directly and treat workspace paths literally.
- Require approval for MCP tools even when a server marks them as read-only.
- Restrict webview resource access and validate workspace image previews.
- Limit tool argument size and nesting while supporting file writes up to 8 MiB of serialized arguments.
- Trim terminal output before combining chunks to bound memory use.

## [2.0.5] - 2026-12-18

### Chat history
- Keep unsaved messages in memory while saves are pending or after a save fails.
- Ignore outdated history replies and allow retries after a failed or timed-out request.
- Wait for the latest history before sending a prompt or continuing a conversation.

### Provider settings
- Preserve legacy API keys for retry when VS Code SecretStorage is unavailable.

## [2.0.4] - 2026-12-18

### Chat history and recovery
- Prevent stale subagent and terminal updates from marking completed chats as interrupted.
- Recover missing response text, reasoning and tool arguments from provider completion events.
- Restore interrupted chat deletions and merge execution traces across VS Code windows.

### Permissions and file safety
- Match permission decisions to individual requests and wait for host confirmation.
- Protect later manual edits when undoing file changes recorded by this release.

## [2.0.3] - 2026-12-17

### Chat and subagent recovery
- Preserve completed tool output and nested execution details during partial updates.
- Match child responses by session and recover longer streamed answers and reasoning when saved text is incomplete.
- Wait for all chat writers during shutdown and flush pending conversations even if a child save fails.

### Providers, MCP and terminal
- Keep model context limits and modalities separate for each provider and ignore stale credential lookups.
- Prevent delayed reconnects from restarting stopped MCP servers and report the CodeRun version in the bundled Web Fetch handshake.
- Match terminal exits to their execution IDs and show unknown exit codes explicitly.

## [2.0.2] - 2026-12-16

### VS Code Integrated Browser Discovery & Recovery
- **`listBrowserPages` Discovery Tool:** Added read-only `listBrowserPages` (`list_browser_pages`, `list_browser`, `list_open_pages`) across VS Code Integrated Browser and CDP backends (`listBrowserPages.js`, `vscodeBrowserToolsDefinitions.js`, `registerBrowserTools.js`, `cdpPageManager.js`) so the agent can inspect all open/shared tabs and acquire live `pageId`s directly.
- **Automatic Stale `pageId` Invalidation & Retry:** Extracted `parseSharedBrowserListEntries`, `isPageNotFoundError`, `isUnsharedPromptDeclinedText`, `listSharedBrowserPages`, `clearActivePageIfStale`, and `invokeWithLivePageId` (`browserSnapshotParser.js`, `nativeLmClient.js`), and wired automatic single-retry recovery + cached tab verification across `browserNavigationService.js` (`openPage`, `navigate`, `readPageContent`) and `browserInteractionService.js` (`click`, `typeText`, `hover`, `drag`, `handleDialogAction`, `evaluateCode`, `captureScreenshot`).

## [2.0.1] - 2026-12-16

### History Recovery, Provider & Reliability Fixes
- **Startup Crash Recovery & UI Delta Parity:** Wired `recoverTurnJournals` into `initializeWebviewState` (`chatBootstrapService.js`), upgraded `applyHostTurnDeltaToStore` / `applyTurnDelta` (`conversationStore.js`, `applyTurnDelta.js`, `dashboardHostController.js`) to persist Webview state, update sidebar threads, render `recoveredTurn` messages in the active transcript, and style + sync `.cr-commit-state` on host `conversationDeltaAck`.
- **JSONL, Rewinds, Checkpoints & Delete Serialization:** Fixed 512-entry index page boundary corruption, snapshot rewrite on `truncateFromSeq`, selective compaction checkpoint preservation below rewind cutoffs, delete/clear-all race ordering (`conversationsService.js`), and extra post-checkpoint file cleanup in `restoreDirectorySnapshot` (`checkpointManager.js`).
- **Providers, Agent Runner & MCP Streaming:** Preserved signed Anthropic thinking blocks on outbound multi-turn requests (`providerAnthropic.js`), validated model/API key before opening turn journals (`chatAgentRunner.js`), guarded cross-session permissions & stream routing (`sessionIsolation.test.js`), added bounded HTTP/SSE buffer limits (`mcpClient.js`, `readRpcEvents.js`), extracted `writeJournalBlock.js`, and added [history reliability docs](docs/history-reliability.md) plus integration parity tests (`bugfixParity.test.js`).

## [2.0.0] - 2026-12-16

### Storage & Concurrency Reliability
- **Per-Conversation JSONL Lock Serialization & `.idxp.` Retry:** Serialized all JSONL readers and head-fingerprint helpers (`jsonlChatStore.js`) plus offloaded chat file deletion (`conversationStorageAdapter.js`) per conversation ID via `enqueueJsonlOperation` with `.idxp.` `ENOENT` single-retry protection so concurrent background schema migrations cannot race against reads.
- **Re-Entrant Read Lock Deadlock Fix:** Removed redundant nested `enqueueJsonlOperation` wrappers in `loadSingleOffloadedConversation` and `loadSingleOffloadedMessageBySeqOrCallId` (`conversationStorageAdapter.js`), and added a 6-round concurrent transform/read stress test (`storageAdapterAndUiParity.test.js`).

## [1.9.9] - 2026-12-12

### Chat Streaming & Reliability
- **Assistant Continuations:** Continue resumes in the existing assistant bubble; adjacent assistant segments remain visually joined across sliding-window chunks.
- **Responses Stream Recovery:** Recover completed output text and reasoning when gateways omit delta events, merge completed tool-call metadata, and preserve provider reasoning keys in chat history.
- **Test Stability:** Use an available ephemeral port for the background server test and always stop the process after the test.

## [1.9.8] - 2026-12-12

### Terminal, Provider & Browser Fixes
- **OpenAI `/v1/responses` Adapter & Reasoning Effort Control**: Added a modular `/v1/responses` streaming + tool-calling provider adapter (`providerResponses.js` & `src/extension/providers/responses/`), automatic HTTP 400 fallback across `providerOpenAI.js` and `providerCompatible.js` with a bounded 64-entry endpoint mode cache, explicit `apiType: 'openai-responses'` and `reasoningEffort` (`Auto`, `none`, `low`, `medium`, `high`, `xhigh`, `max`) controls across VS Code settings, saved provider profiles, and the Settings panel, plus actionable HTTP 400 hints (**Vector 121**).
- **Literal Path Preservation in `terminal_input`**: Removed global `\n` / `\t` escape expansion in `sendTerminalInput` (`terminalControls.js`) and trimmed only trailing newline markers, preventing corruption of Windows paths such as `C:\new\temp\file.txt` (**Vector 119**).

### Storage, Compaction & Memory Improvements
- **1M Token Working Ceiling & Image Token Calibration**: Raised `coderun.compaction.workingCeiling` / `WORKING_CEILING_DEFAULT` from `200,000` to `1,000,000` tokens across extension host, schema, and `gpt-6` (`1047576`) UI/backend limit tables. Aligned `estimateMessageRawTokens` (`compactionGroupHelpers.js`) with `stripContentImagesForEstimate` so base64 image attachments count ~`1,500` tokens rather than raw base64 byte length, extended Stage 6 to trim oversized tail `tool_calls` arguments + strip tail images before `budget_impossible`, reconciled against assembled wire totals to prevent incremental drift, and added Windows `EPERM`/`EBUSY`/`EACCES` `copyFile` fallback to atomic chat file saves.
- **Externalized File Checkpoint Snapshots**: Moved pre-mutation file snapshot bodies out of `sql.js` WASM memory (`index.db`) into atomic `.snap` files under `<storageDir>/checkpoints/`, storing compact `'__CP_FILE__:<id>.snap'` references in SQLite (`checkpointStore.js`, `checkpointFacade.js`). Bumped `INDEX_DB_VERSION` to `4` in `knowledgeDbState.js` to spill legacy inline checkpoints during startup migration and unlink `.snap` files on delete or trim (**Vectors 105B, 120**).

### Documentation & Repository Hygiene
- Extracted coding style rules and the full vector-by-vector test matrix into `CONTRIBUTING.md`, synced `README.md` and `docs/index.html` (`142` adversarial unit test groups across `22` suites, terminal/browser parameters, externalized checkpoints, and `Known Limitations & Verification Scope`), and added `.gitignore` for `node_modules/`, `*.vsix`, `scratch/`, and temp/log artifacts.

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
