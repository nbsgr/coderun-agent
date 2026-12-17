# CodeRun chat storage and recovery

## What a save means

The host records the original prompt and waits for a journal flush before dispatching the model. Each provider chunk reaches the journal before the webview receives it. Calls, decisions and raw results have flush barriers around execution. The host checks for an assistant record, represented provider iterations, completed tool pairs and host sequence assignments before marking a successful run committed. A failed check leaves the run eligible for replay.

A provider may withhold reasoning. Only emitted fields can be captured. The journal stores sensitive prompts, arguments, output, reasoning and child events locally. Completed files use the .events suffix. Successful replay retains the original as .recovered. Explicit chat deletion also removes associated inactive journals. No automatic journal expiry is enabled.

## Storage and mutation rules

- Inline conversations use VS Code global state. Larger histories use globalStorageUri/chats with JSONL records, headers and 512-entry index pages.
- Window reads restore structured fields from SHA-256 sidecars. Ordinary large text tool outputs keep their lazy preview and blob reference. Saving an unavailable tool output fails rather than storing its diagnostic text.
- UI delta submissions carry a mutation ID and base revision. The host keeps the last 32 mutation IDs. Independent new prompts may rebase without stale metadata. Conflicting changes require a reload. An explicit content replacement needs a matching editMessageId and current revision and retains the prior content.
- Host runs and replay use stable message IDs. An empty snapshot cannot clear an existing transcript. Rewinds use truncateFromSeq and rewrite retained records. External checkpoints are invalidated only after a successful rewind.
- Windows named pipes and Linux abstract sockets coordinate participating JSONL operations across processes. Inline global state, migration, separate files and external tools do not share a single database transaction.
- Existing conversations need no bulk conversion. Legacy migration backs up the original, allocates unique identities and verifies the streamed snapshot and message count. Missing revisions start at zero.

## Interrupted runs

Replay validates sequence numbers, conversation identity, run identity and checksums. It reconstructs incomplete responses and tool placeholders, attaches permission records and child event histories, and never re-executes a tool. Child data is stored under childTurns on the parent record. This does not resume a background worker.

If a journal ends in corrupt data, recovery stops at the first invalid event and saves the verified prefix where possible. The original file is retained as .damaged after successful salvage. Other pending files still run. If storage fails, the original remains pending. Preserve the entire chat directory before any manual repair. A malformed JSONL line is skipped during index reconstruction. A new append starts at a valid line boundary.

## Review and verification

| Area | Main check |
| --- | --- |
| Merge and explicit edits | losslessMessageMerge and phase3JsonlAndBlobs |
| Concurrent changes and duplicate mutation IDs | conversationRevisions and jsonlTailRecovery |
| Provider output, arguments, raw tool result and UI delivery | hostTurn |
| Damaged journal plus independent valid journal | journalCorruption and turnJournal |
| Nested outputs and initial window hydration | messageFields |
| Acknowledgements, rewind, permissions and folder conflicts | bugfixParity and sessionIsolation |
| Multi-tab metadata | mcpAndBrowser |
| Scale and SHA-256 | node scripts/verifyHistoryScale.js |
| Compaction | node scripts/compareCompactionEngines.js |

Run npm.cmd run test:all using an isolated test profile. The optional real host smoke launcher is outside this suite. In a manually opened development host, check the save indicator, model validation failure after a completed run, expanded tool cards, scroll position and subagent labels at 240, 300, 360, 480 and 720 pixels under dark, light and high-contrast themes.

## Bounds

Per-chunk sync can increase latency on slow disks. Data that never reached a successful write barrier cannot be guaranteed after a power failure. Keep the journal and sidecars together when backing up. The scale fixture verifies storage correctness and reports timing. It does not measure interactive frame latency. The comparison script constructs a legacy four-message tail for reference. The live runner selects the unified engine.
