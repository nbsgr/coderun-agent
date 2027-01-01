# CodeRun AI Agent v2.1.5 🚀

<p align="center">
  <img src="./icons/logo.png" width="480" alt="CodeRun Logo"/>
</p>

[![Version](https://img.shields.io/badge/version-v2.1.5-blue.svg)](https://github.com/nbsgr/coderun-agent)
[![VS Code Marketplace Version](https://img.shields.io/visual-studio-marketplace/v/Bala-Siva-Ganesh.ai-agent?logo=visual-studio-code&label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=Bala-Siva-Ganesh.ai-agent)
[![VS Code Marketplace Installs](https://img.shields.io/visual-studio-marketplace/i/Bala-Siva-Ganesh.ai-agent?logo=visual-studio-code)](https://marketplace.visualstudio.com/items?itemName=Bala-Siva-Ganesh.ai-agent)
[![Documentation](https://img.shields.io/badge/Documentation-GitHub%20Pages-blue?logo=github&logoColor=white)](https://nbsgr.github.io/coderun-agent/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/nbsgr/coderun-agent/pulls)

**CodeRun AI Agent** (`CODERUN`) is a professional, multi-provider autonomous coding companion for Visual Studio Code. Built upon an advanced agentic loop, CodeRun acts as an intelligent pair programmer capable of reading, writing, and editing files, indexing codebases in a high-speed local SQLite database, running interactive terminal processes, applying precision diffs, and orchestrating multi-step execution plans.

Whether you are running completely offline with local models via **Ollama**, leveraging official API keys (**OpenAI**, **Anthropic Claude**, **Google Gemini**, **Groq**, **OpenRouter**, **xAI Grok**), or routing custom endpoints (**Cloudflare Workers AI**, **vLLM**, **LM Studio**, **Aero Link**), CodeRun delivers a deeply integrated, robust, and secure developer experience.

> 📖 **Official Live Documentation & Architecture Guide:** [https://nbsgr.github.io/coderun-agent/](https://nbsgr.github.io/coderun-agent/) · 🧑‍💻 **Engineering Standards & Full Test Matrix:** [CONTRIBUTING.md](CONTRIBUTING.md)

### ⚡ Install & Quick Start
```bash
code --install-extension Bala-Siva-Ganesh.ai-agent
# Or build/test locally from source:
npm install && npm run test:all
```
Press `F5` in VS Code to launch the Extension Development Host, open CodeRun from the Activity Bar, and configure your provider (local **Ollama** or cloud API keys). Read [CONTRIBUTING.md](CONTRIBUTING.md) for the complete plain-JavaScript style contract (`Controller → Manager → Repository` / UI `Controller → Manager`, no TypeScript/arrows/classes) and the test matrix.

---

## 🌟 Key Highlights & Features

### Execution reports and local budgets

Checklist marks reflect explicit agent updates after execution. The report shows review results, tool failures and verification checks separately. Rerun stale checks after edits. Starting a child does not complete a checklist item.

Set `coderun.requestBudget`, `coderun.tokenBudget` and `coderun.providerConcurrency` in VS Code to limit a task and its children. Zero disables each limit. Usage is estimated before dispatch and reconciled afterward. Output can exceed estimates. Try `coderun.agentProfile` set to `lightweight` for smaller models.

`coderun.resourcePreset` caps active children across the task tree. `economy` allows one, `balanced` allows three, and `performance` keeps your configured limits. `coderun.taskTimeLimitSeconds` stops new model and tool calls after the deadline. Zero disables it. Calls already running can finish. A provider at capacity queues requests until a slot opens.

Automatic profiles remember a bounded error score for each model and endpoint in VS Code global state. The score store saves hashed identifiers and counters. Use **CodeRun: Reset Learned Model Behavior** to clear it.

On explicit continuation, CodeRun checks saved file metadata before reusing matching edits. Earlier passing checks become stale and need a rerun. Use a separate checklist item for each deliverable or check. Free-form instructions can be ambiguous, so review the affected files and test results before relying on a completion report.

### Optional provider fallback

`coderun.providerFallback` defaults to `disabled`. Choose `ask` to review each switch. For `coderun.fallbackTargets`, list objects with the exact saved `provider`, `model`, `baseUrl` and `apiType` in preference order. Never include API keys.

**Automatic mode authorizes sharing conversation and workspace content with listed providers. Charges may apply.** Switching requires an eligible failure before output starts. For active attachments or partial responses, review the conversation and switch manually.

### Application checks

Use `run_terminal` with `background: true` and a local HTTP `readyUrl` such as `http://127.0.0.1:5173/`. Navigate to the app and pass `assertions` to `readPage`, for example `[{"kind":"text","expected":"Dashboard"},{"kind":"noOverflow"}]`. Unsupported observations remain unavailable.

Check external state before retrying an MCP mutation whose response was lost. A connection failure can happen after the action succeeded.

### 🤖 Multi-Provider Model Orchestration
*   **Nine provider options** include Ollama, OpenAI, Anthropic Claude, Google Gemini, [AWS Bedrock](#aws-bedrock), Groq, OpenRouter, xAI (Grok) and compatible endpoints.
*   **Intelligent Media Routing & Persistent Storage:** Automatically classifies image and video models (such as `agnes-image-*`, `dall-e-*`, `flux`, `sdxl`, `agnes-video-*`, `sora`, `kling`, `runway`, `minimax`) using provider metadata inspection and keyword heuristics. Routes media generation requests directly to `/v1/images/generations` and `/v1/videos` instead of chat completions to prevent HTTP 400 errors.
*   **Native Zero-Dependency HTML5 Video Player:** Generated videos render with a built-in interactive HTML5 player:
    *   **Play / Pause Toggle:** Click the player button or click directly on the video screen.
    *   **Skip ±10 Seconds:** Quick rewind (`⏪ -10s`) and forward (`⏩ +10s`) buttons.
    *   **Draggable Progress Scrubber:** Responsive range slider with real-time progress fill bar tracking watched time.
    *   **Timestamps & Display Controls:** Monospace current/duration time indicators (`0:05 / 0:30`), Volume Mute toggle (`🔊`/`🔇`), and Fullscreen toggle (`⛶`).
*   **Storage Isolation & Manual "Save to Project":**
    *   **Zero Workspace Pollution:** Generated media is saved strictly into VS Code's persistent `globalStorageUri/media/` folder for chat history persistence. It is **never** saved directly into your workspace automatically.
    *   **Manual Export On-Demand:** Clicking the **"📥 Save to Project"** button on any media card copies the file into `<workspace>/assets/<fileName>` and displays a VS Code notification with an **"Open File"** action.
*   **Adaptive Self-Healing & Async Task Polling:** Automatically adapts payloads if an endpoint requires `mode: 'text'`, polls asynchronous video generation tasks across standard and custom routes, and automatically retries with exponential backoff on HTTP 503 `video_queue_full` errors.
*   **Differentiated Request Timeouts (Local-First vs Cloud):**
    *   **Local LLMs (Ollama / Localhost / 127.0.0.1 / :11434):** Generous **10-Minute Timeout (600,000 ms)** allowing local models ample time for cold weight loading and extended inference without premature "Request timed out." errors.
    *   **Remote Cloud Providers (OpenAI, Anthropic, Gemini, OpenRouter, Groq, Inception/Custom):** At least a **2-Minute Timeout (`120,000 ms`)** minimum for initial responses. Between-chunk idle waits are configurable up to **5 minutes**. Increase `coderun.requestTimeoutMs` for slower models; provider, proxy, and network limits can still end a request earlier.
    *   **Automatic Detection:** Automatically identifies local runtimes via `isLocalEndpoint(config)`.
*   **Mercury Inline Tool-Call Recovery:** For Mercury responses that stream `<|inc_tool_call_ml|...>` markup as text, CodeRun buffers and parses complete calls, validates the tool name and argument shape against active tool definitions, then routes accepted calls through the usual permission and execution flow. Incomplete, malformed, or unavailable tool calls are rejected instead of executed.
*   **Saved Provider Configurations:** Save credentials (API keys, base URLs, default models) for multiple endpoints. Switch models on the fly in the middle of a chat session without resetting settings.
*   **Unified Model Dropdown:** All models from your active and saved providers are dynamically retrieved and presented in a single, clean dropdown, grouped logically by provider.
*   **API type and attachments:** Choose OpenAI Chat Completions or Responses, Anthropic Compatible, Gemini Native or Gemini Chat Completions to match the endpoint. The model and endpoint must both support each attachment type. When switching models, check any attachment warnings. CodeRun keeps the original chat files and does not run local PDF extraction or OCR.
*   **Cloudflare Workers AI Support:** Dynamically parses Cloudflare base URLs to extract your Account ID and retrieve model lists using Cloudflare's search API.
*   **Google Gemini Protobuf & Schema Sanitization:** Automatic schema normalization recursively strips unsupported JSON Schema keywords (`additionalProperties`, `$schema`, `title`, `$defs`, `definitions`) before submitting to Gemini endpoints, preventing HTTP 400 rejection on complex schemas (such as Puppeteer browser tools). Automatically normalizes model names to prevent HTTP 404 lookup failures.

### 🎙️ Opt-In On-Device Voice Dictation (STT) & OS TTS
On first activation, CodeRun offers local voice input. **Download (Default)** installs [TinyASR](https://github.com/dkaraush/tinyasr) in the extension’s model cache. **Choose Folder & Download** lets you pick another location. **Not Now** leaves voice input off. You can enable it later in Settings. The microphone starts only when you request dictation.

* **TinyASR** is the default. The download includes three language packs, TinyLID, Silero VAD and the WebAssembly runtime (~106 MiB). VS Code displays download progress. CodeRun verifies each file before caching it and reuses valid files on retries.
* **Dictation language** defaults to **English**. Choose **Telugu** or **Hindi** beside the microphone before starting. The chat remembers your choice locally. Stop dictation to switch languages. Audio attachments still use automatic detection.
* **Streaming** keeps the selected language through pauses. Partial text can change as you speak. Short recordings are processed when you stop. Common coding terms are rendered in English. Mixed-language phrases can still be misheard.
* **Startup** loads all three cached packs in a worker when voice input and TinyASR preloading are enabled. Preloading defaults to on. Disable it to save memory until first use. Disabling voice input stops recording and releases the runtime.
* **Nemotron 3.5 ASR** remains available for English dictation via Foundry Local (~600 MB). Select it in Settings and save. It loads only on demand. Existing Nemotron files are preserved.

Use `coderun.dictationEngine` (`tinyasr` or `nemotron`), `coderun.enableStt`, `coderun.preloadDictationModel` and `coderun.dictationModelPath` in VS Code settings. TinyASR uses a `tinyasr` subfolder inside the selected cache. Speech processing stays local.

### 💻 Interactive Terminal Execution & Dual Terminal Architecture
*   **Dual Dedicated Terminal Sessions per Chat:** Every chat maintains two isolated, visible VS Code terminal sessions:
    *   **`CodeRun(main)`**: Dedicated direct/foreground terminal executing standard CLI commands, tests, builds, and interactive REPLs with real-time output streaming.
    *   **`CodeRun(BG)`**: Dedicated background terminal running persistent dev servers (`npm run dev`, `vite`, `python -m http.server`, daemons) with real-time output streaming and automatic localhost URL/port sniffing.
*   **Full Interactive Session Lifecycle:** Launch interactive REPLs (Node, Python, Ruby, MySQL, npm init, etc.) with `run_terminal` (`interactive: true`).
*   **Live Keystroke Delivery (`terminal_input`):** Sends literal text directly into active sessions (preserving Windows paths such as `C:\new\temp\file.txt` intact while trimming only trailing newline markers), supports routing via `background: true` to `CodeRun(BG)`, appends Enter by default unless `add_newline: false`, and blocks accidental execution on idle shells after command timeouts.
*   **Selective Terminal Interrupts (`stop_terminal`):** Send clean interrupt signals (`\u0003` / `Ctrl+C`) to active terminals with granular target selection:
    *   `target: "foreground"` (default): Interrupts hanging foreground commands or tests in `CodeRun(main)` without terminating background dev servers.
    *   `target: "background"`: Gracefully terminates dev servers and daemons in `CodeRun(BG)` without disturbing foreground shell state.
    *   `target: "all"`: Aborts active executions across both terminals simultaneously.
*   **Terminal State Introspection (`check_terminal_state` / `get_terminal_state`):** Inspect the full execution state of `CodeRun(main)` or `CodeRun(BG)` on demand. Retrieves the last executed command, exit code, whether it exited with exit code 0 (`exit_code_zero`), status (`idle`, `active`, `waiting_for_input`, `completed`), stdout/stderr, working directory, duration, shell, and platform. Includes cross-terminal history fallback so output is never lost if a command was run in the sibling terminal.
*   **Model-Driven Interactivity & Background Execution:** The AI model dynamically decides whether a terminal command should run interactively or in the background based on real-time task context, rather than relying strictly on rigid command lists.
*   **Automated Terminal Pager Suppression:** Transparently injects `$env:PAGER='cat'`, `GIT_PAGER=cat`, and `--no-pager` into terminal execution pipelines, completely eliminating infinite terminal hangs caused by command pagers (`git diff`, `git log`, `more`, `less`).
*   **UI Transparency & Distinguishable Badging:** Chat UI terminal cards display real-time output logs and feature clear visual badges:
    *   Emerald badge and header prefix: `[CodeRun(main)]`
    *   Indigo badge and header prefix: `[CodeRun(BG)]`
*   **Smart Prompt & `waiting_for_input` Detection:** Accurately detects interactive question prompts (e.g. `(y/N)`, `Password:`, `>>>`), filters out standard idle shell prompts (`PS ...>`, `user@host:~$`), sets `waiting_for_input: true` in `run_terminal` / `check_terminal_state` results, and guides follow-up `terminal_input` responses.
*   **ANSI Escape Cleaning:** All ANSI escape sequences, OSC markers, and VS Code shell integration codes are stripped before rendering.

### 📋 Real-Time Checklist & Todo Tracking
*   **Cognitive Brain/Body Architecture:** The LLM serves as the cognitive brain creating and updating plans; the runtime faithfully tracks and renders progress.
*   **Live Progress Bar:** The composer displays a live `Todos (X/Y)` bar reflecting in-progress `[/]` and completed `[x]` tasks as each step finishes.
*   **Graceful Auto-Hide on Completion:** When all tasks finish (`Todos (13/13) ✓`), the panel confirms completion and smoothly fades out after 5 seconds to keep the workspace clean.
*   **Collapsible & Inspectable:** Click the Todos header anytime to expand and review all checklist steps.

### 💬 Interactive User Questions (`ask_question`)
*   **Proactive Clarification Prompts:** When encountering ambiguous architectural decisions or missing configuration values, CodeRun pauses and presents interactive question banners directly in the chat.
*   Choose one option or type a reply. The built-in aliases `ask_user` and `ask_user_question` open the same question directly in all four modes. Simultaneous questions from the agent and its subagents appear one at a time. Answering or timing out clears only the matching question.
*   **Non-Blocking & Session-Isolated:** Question lifecycles are strictly session-isolated in `questionManager.js`, with seamless auto-focus and keyboard submission.

### 📋 Message Copy Buttons & Clipboard Fidelity
CodeRun provides dedicated one-click copy buttons across conversation messages, engineered to preserve exact content fidelity without UI noise or formatting loss:

*   **User Query Copy Button (`[Copy]` in User Bubble Footer):**
    *   **What is copied:** The exact prompt text submitted by the user.
    *   **Fidelity & Formatting:** Copies raw unadulterated text — preserving user-provided multi-line formatting, indentation, code snippets, and shell commands. It does **not** copy UI artifacts, image attachment previews, avatars, or timestamps.
    *   **Layout & Alignment:** Anchored on the left of `.cr-user-footer`, accompanied by the message submission timestamp on the right (`[Copy] 11:23 PM`), right-aligned within the user bubble. The pair uses compact gap spacing (`gap: 8px`) rather than wide stretching, ensuring concise queries like `"hi"` maintain clean proportions.
    *   **Visual Confirmation:** Instantly swaps to `✓ Copied!` with emerald highlighting and a checkmark icon, automatically reverting to `Copy` after 1.8 seconds.

*   **Agent Response Copy Button (`[Copy]` at the End of Agent Loop):**
    *   **What is copied:** The complete Markdown response generated by the AI assistant for that conversational turn.
    *   **Fidelity & Formatting:** Copies clean Markdown source text directly (retaining Markdown headers `#`, bulleted/numbered lists, inline backticks, bold/italic markup, and triple-backtick code blocks). It does **not** copy model thinking/reasoning blocks (`<think>`), tool parameter cards, execution trace dropdowns, or system errors. If the response contains multiple content chunks (e.g. text before a tool call and text after a tool call), all assistant text blocks are cleanly concatenated with newlines.
    *   **Ending Timestamp & Layout:** Anchored in the card footer (`.cr-bot-footer`) at the very end of the bot message card, spanning the card with `[Copy]` on the far left and the final completion timestamp (`11:23 PM`) on the far right via `justify-content: space-between`.
    *   **Loop Completion & Historical Support:** Automatically attaches when the agent loop completes (`agent_done` / `done` / `stream_end`), on stream error termination, and whenever restoring previous chat sessions from history.

*   **Fenced Code Block Copy Button (`[Copy]` in Code Block Headers):**
    *   **What is copied:** The isolated source code snippet contained strictly within that code block.
    *   **Fidelity & Formatting:** Copies pure code without language tags (`typescript`, `python`, `json`), line numbers, or surrounding markdown backtick fences.

### 🧠 Advanced Agent Loop & Concurrency
*   **Think → Plan → Act → Verify:** Multi-iteration loop executing tool actions, verifying outputs, and learning repository patterns.
*   **Parallel Concurrency for Read-Only Tools:** Concurrent execution of independent read and search operations (`read_file`, `read_file_lines`, `search_files`, `find_in_files`, `get_file_info`) via `Promise.all` for maximum speed.
*   **Per-File Mutation Serialization:** Atomic file write locking via `fileLockManager.js` ensures sequential safety during concurrent writes.
*   **Repetitive Failure Circuit Breaker:** Automatically detects repeated tool failures on identical arguments, halting loops and prompting reflection.
*   **Zero-Latency Reasoning Stream:** Real-time synchronous token extraction and rendering for reasoning models (DeepSeek-R1, Gemma 4, o3-mini) in collapsible **Thought Process** blocks with live auto-scroll.
*   **OpenAI Responses Stream Recovery:** The `/v1/responses` adapter recovers final text or reasoning from completed output items when a gateway omits delta events, and incorporates tool-call metadata that arrives with the completed item. Persisted chat history retains the provider reasoning key when the stream supplies one.
*   **Unified Assistant Continuations:** After a stream interruption, **Continue** resumes in the existing assistant bubble without adding a user message. Consecutive assistant segments stay visually joined across sliding-window chunks, while user messages keep response groups separate.
*   **Persistent User Dropdown Retention:** User-opened dropdowns stay open across multi-step execution loops until manually collapsed by the user, while reloaded conversations start cleanly collapsed.
*   **Signal Cancellation & Safe Stop:** Abort signals propagate cleanly into active tool invocations, auto-retries, and recovery steps without race conditions.

### 🧩 Native VS Code LSP & Diagnostic Self-Reflection
*   **VS Code Language Server Commands (`src/extension/tools/tools.js`):** Interacts directly with VS Code's internal language provider commands:
    *   `get_definition`: Invokes `vscode.commands.executeCommand('vscode.executeDefinitionProvider', uri, position)`. Returns the definition file path, line, character, and line preview. If the provider returns no results (or runs outside VS Code), falls back to cursor token extraction and local symbol lookup via `symbolParser.js`.
    *   `find_references`: Invokes `vscode.commands.executeCommand('vscode.executeReferenceProvider', uri, position)`. Returns all referenced locations with file paths, lines, characters, and preview snippets, with regex workspace fallback.
    *   `document_symbols`: Invokes `vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri)`. Recursively formats symbols into hierarchical objects with name, SymbolKind string (`Class`, `Method`, `Function`, `Variable`, etc.), and start/end line bounds. Falls back to regex-based symbol parsing if uninitialized.
*   **Compiler & LSP Diagnostic Inspection (`src/extension/execution/reviewEngine.js`):**
    *   In the self-reflection review phase, `checkCompilerDiagnostics()` queries `vscode.languages.getDiagnostics(uri)` for modified files.
    *   Filters specifically for `DiagnosticSeverity.Error` (severity `0`), capturing file path, line number, source name, and error message to fail review audits if code modifications introduce syntax or compiler breaks.
*   **Embedded SQLite Knowledge Base (`src/extension/context/knowledge/projectKnowledge.js`):**
    *   Maintains a lightweight WebAssembly SQLite database (`index.db`, `sql.js`) under per-workspace `context.storageUri` when a workspace folder is open (falling back to `globalStorageUri` when no folder is open), storing **indexed file metadata, parsed symbols, and checkpoint references only (0 raw file chunks in WASM RAM)**. Legacy v<=3 `index.db` files automatically purge chunk rows, spill inline checkpoints to disk, and delete superseded legacy global folders.
    *   **`query_project_db` Tool:** Allows executing read-only `SELECT` SQL queries against file metadata, symbols, and checkpoint metadata (strictly rejects any mutation statements like `INSERT`, `UPDATE`, `DELETE`, `DROP`).

### 🛡️ Clean Error Boundary & Dynamic Auto-Sizing
*   **Dynamic Card Sizing:** Error notification cards automatically adapt their height and width to fit the exact volume of text and diagnostic details without awkward clipping.
*   **Complete Boundary Containment:** Long uninterrupted URLs (e.g. Google API rate limit links, stack traces) and JSON payloads wrap cleanly using `overflow-wrap: anywhere` and `word-break: break-word`, preventing text from spilling outside the red card boundaries.
*   **Top-Aligned Status Icons:** The error icon is neatly pinned to the top-left of multi-line error blocks rather than floating vertically in the center.
*   **Deduplicated Error Pipeline:** Webview error handling unifies internal agent loop events and terminal stream failures, stripping redundant `"Error: "` prefixes and preventing duplicate stacked error cards.

### Plan, Act and project hooks

Open the workflow menu beside permissions and choose **Plan** to investigate a project. Use the arrow keys to switch options, Enter to select and Escape to close. Image and video generation require **Act**. Switching to Plan preserves your draft. CodeRun can inspect files, ask questions, maintain a checklist, delegate research and read public HTTPS URLs. Plan blocks commands, edits, media generation and executable hooks even with Full Access. In idle Act, use **Project Hooks → Plan · MCP research access** to allow a trusted read-only MCP tool until it reconnects.

Review the draft in the composer. Use **Request changes** to send feedback or **Start Act** to run the reviewed revision in this chat. You can switch the model at the top before starting. **Act** is the default and uses your selected permission level. Both selectors lock during the run, including background subagents. The completed plan disappears from the composer after 10 seconds, when you send another message, or when you select ×. Expand the completed plan in the final reply to review it later. If you stop Act, use Resume Act to retry the approved revision. Sending a separate message starts independent work in the same chat.

In Act, try “Format Python files with Ruff after edits and run pytest before completing a task.” Review each proposed executable, argument, trigger and file filter. For example, use `afterFileEdit`, executable `ruff`, separate arguments `format` and `${file}`, and include `**/*.py`. Use `beforeAgentFinish` with `python` and arguments `-m` and `pytest` to check completion.

Open **⚡ Project Hooks** to filter, edit, preview, run once, disable, import, export or inspect results. Definitions live in `.coderun/hooks.json` in the workspace folder. Approvals stay local to VS Code. Imports start disabled. In trusted Act chats, Full Access lets the main agent create, update, enable, disable, delete and test hooks without asking. Other modes show the exact proposal for review. The dashboard uses a VS Code confirmation. Each reply with hooks has one expandable **Hook executions** section in chat history. Runs appear in start order and update in place. Continue adds to the same section. Expand it to see triggers, duration, exit codes and output. External changes to hook definitions invalidate their local approval. Only the main agent in Act can propose changes. Approved hooks run automatically in trusted workspaces, including matching subagent events.

Preview resolves arguments without executing the command. Run once asks for approval of those exact arguments and leaves disabled hooks disabled. If the definition changes during review, start a new preview. Subagents can inspect hooks and logs but cannot create, change or test hooks.

Triggers cover Act, agent and subagent runs, tool calls, file creation, edits and deletion, errors and cancellation. File events follow CodeRun file tools. Terminal and external edits do not trigger a filesystem watcher. Plan events are internal. Use `list_hook_events` for exact names. Failures support `ignore`, `warn`, `block`, `retry` once or `ask`. A failing pre-completion check can return feedback to the agent. A later hook cannot reverse a completed operation. Hooks for one event run in order. Concurrent file hooks wait for earlier hooks on the same file in this Extension Host. The chat dropdown shows queued and running hooks and keeps failures visible after other hooks finish. Stop cancels active and queued work. Approved cancellation hooks share a five-second cleanup window and run without retries or prompts.

Commands run with your local account permissions. Review scripts and their dependencies before approval. File undo covers a checkpointed target only. Other effects of commands can persist. Avoid printing secrets. The local log retains up to 100 results with bounded output.

### Chat permissions and the input box

Select Plan or Act, then choose a permission level from the shield menu before sending a message. The mode stays locked while the agent or a background subagent is running. Once they finish, you can change it for the next message in the same chat.

| Mode | What runs without a prompt | What asks first |
| --- | --- | --- |
| Ask First (default) | Questions, spoken updates, time checks, chat plans, hook event discovery, tool discovery and checking or waiting for existing subagents | Other tools, including file reads |
| Auto Read | Ask First actions plus ordinary workspace reads, hook lists and hook logs | Edits, commands, MCP calls and sensitive paths |
| Auto Edit | Auto Read actions plus ordinary file writes, edits, patches and folder creation | Deletions, commands, MCP calls and sensitive paths |
| Full Access | All tools allowed by the workflow, including terminal commands and MCP calls in Act | Hook changes and one-time runs are automatic. VS Code and operating system prompts can still appear |

For example, Auto Edit can update `src/app.js` without asking. Editing `package.json`, reading `.env`, running tests and starting a subagent still require approval. Checking an existing subagent’s status runs directly.

Answering a question does not grant permission for a follow-up action. Full Access requires a trusted workspace. Explicit denials still apply. Subagents inherit the chat’s mode and restrictions. **Always Allow** remembers the exact tool and arguments for the requesting session only. **Always Deny** blocks that tool for the session and its children. Use **Reset remembered decisions** in the mode menu to clear those choices.

The animated border surrounds the message and its controls while the agent works. Permission buttons wrap on narrow panels. **Allow ↵** approves once when the quick shortcut is active. In the message field, Enter sends and Shift+Enter inserts a line break. On a focused button, Enter activates that button. Holding the key won’t approve a queue of requests.

### 🔍 Diff Management & Approval Pipeline
*   **Permission review:** Check the pending tool and its arguments before deciding. The buttons pause while the extension confirms the decision.
*   **Clean Dropdown Tool Cards:** Embedded tool cards display tool inputs and parameters cleanly with an active "Permission Required" status badge, automatically updating to `✓ Allowed` or `✗ Denied` once resolved without redundant nested buttons.
*   **SHA-256 Optimistic Concurrency:** Stages proposed file changes in memory with baseline SHA-256 hashing to prevent overwriting external disk edits.
*   **Auto-Open Inline Webview Diffs:** Diffs (`<details class="cr-diff-details">`) open by default during permission checks and tool executions so users immediately review file changes before approving/rejecting, automatically collapsing upon resolution.
*   **Side-by-Side Editor:** Inspect additions (green) and deletions (red) directly inside chat cards or launch native side-by-side VS Code diff editors.
*   **Single-Click Batch Operations:** Accept or reject individual diffs or click **Accept All** / **Reject All** in the agent controls bar.

### ↩️ Externalized File Snapshots & Checkpoints
*   **Off-Heap Snapshot Files + Metadata Index:** Pre-mutation file contents are written atomically to external `.snap` files on disk under `<storageDir>/checkpoints/`, while SQLite (`index.db` `checkpoints` table) stores only lightweight metadata and `'__CP_FILE__:<id>.snap'` references — keeping snapshot bodies out of `sql.js` WASM memory. Legacy inline rows spill automatically during startup migration, and deletions/trims unlink associated `.snap` files.
*   **Single-Click Undo:** Real-time **Undo** buttons appear directly under assistant responses for instant rollback.
*   **Command Palette Integration:** Run `CodeRun: Undo Last Edit` at any time.

### 📦 Unified Non-Destructive Context Compaction & Checkpoint Cards
*   **Non-Destructive Compaction & Chat Persistence:** Compaction changes only the outbound model projection; after successful storage writes, the stored transcript retains prompts, tool calls and arguments, tool results, diffs, permission states, and media references. Large tool text is stored in content-addressed blobs, while screenshot/image files live separately under `globalStorageUri/media/`. UI history and model context are different: compaction may replace old details in the model request with summaries or recall pointers, and older tool output can be fetched with `recall_tool_result`. External tool blobs are SHA-256 checked when read, and blob GC stops if it cannot verify chat references; missing or corrupted blobs fail model hydration explicitly rather than silently sending only a preview. Deleted or corrupted media cannot be reconstructed.
*   **External Frontier Storage (`coderun_compaction_checkpoints`):** Compaction checkpoints and monotonic stage frontiers persist separately from conversation messages and render via non-destructive checkpoint banners (`isV2` / legacy compatibility).
*   **Single-Pipeline Projection, Turn-Boundary Auto-Compaction (`>= 80%`) & Emergency Stage 6 Guard (`>= 92%`):** Every request routes through one unified `buildWireMessages` + `sanitizeProviderWireWithMap` pipeline (`promptBuilder.js`). Below `80%` with no active compaction checkpoint, messages stay uncompacted while still enforcing provider wire sanitization (`strict9` tool IDs, user-turn alternation merges, internal-key stripping). Automatic compaction down to `50%` runs on manual **Compact** or idle turn boundaries (`>= 80%`), active running loops use a `92%` emergency guard (preserving active runtime notices via `finally`-scoped tracking across overflow/vision retries), and **Stage 6 Emergency Tail Compaction** can cap oversized tail tool outputs with `recall_tool_result(seq=...)` stubs or raise an actionable `BUDGET_IMPOSSIBLE` UI error if fixed system/goal context alone exceeds `effectiveInputLimit`.
*   **Adaptive Per-Chat Atomic Storage, `jsonl_v1` & External Blobs (`>= 64 KB`):** Local VS Code windows use shared files from the first save. Non-file storage URIs retain the `2.5 MB` default offload threshold. `conversationStorageAdapter.js`, `jsonlChatStore.js`, and `toolBlobStore.js` store each conversation atomically in append-only **`jsonl_v1`** (`.jsonl` + v2 `.idx.json` manifest with 512-entry index pages + `.head.json` + `.meta.json`), externalizing eligible tool text outputs of at least `64 KB` into content-addressed `blobs/<sha256>.txt`. Legacy v1 indexes are streamed into v2 pages; missing or stale indexes are rebuilt page-by-page. Legacy `.json` first-open windows and lazy migrations use streaming reads, with migrations retaining the source until backup and JSONL verification succeed. New threshold-triggered offloads verify the serialized JSONL payload before clearing inline history; blob reads validate stored hashes, and blob GC scans payloads under a write barrier before deletion.
*   **Reels-Style Bidirectional Sliding Window (bounded chat UI caches):** Designed so `512 MB+` and multi-thousand-step conversations open quickly and scroll smoothly without manual "Load more" buttons or full-file V8 string parses. The configured webview cache/window limits bound retained chat data; they are not a hard cap on total extension or VS Code process RAM:
    *   **Direct Load Gate (`<= 4 MB` & `<= 60` messages):** Small chats (`coderun.storage.directLoadMaxBytes`: `4194304`, `coderun.storage.directLoadMaxMessages`: `60`) open directly in one pass.
    *   **Auto-Windowed Trailing Slice:** Chats above `4 MB` or `60` messages open immediately to the trailing **`36` steps** (`<= 4 MB` initial payload) on safe user/assistant step boundaries (handling both multi-turn threads and long single-turn runs cleanly).
    *   **Bidirectional Scroll & Opposite-End Eviction (`<= 8 MB` / `60` Steps Cap):** Scrolling near the top or bottom `340px` edge automatically fetches `18`-step slices from `.idx.json` byte offsets (using exact-position + exact-`seq` anchor matching via `resolveWindowAnchorIndex.js` so interleaved sequences never stall). Whenever mounted DOM chunks exceed **`8 MB` (`8388608` bytes) or `60` steps**, the opposite end is offloaded back to `~5.75 MB` / `42` steps with height-preserving spacers (never evicting while streaming or on uncommitted `seq === 0` entries); clicking scroll-to-bottom or sending a message jumps back to the live tail (`jumpToLatest`).
    *   **Assistant Continuity Across Chunks:** Adjacent assistant rows without a user turn are rendered as one visual response, including when paging or eviction places them in separate DOM chunks. Continue reuses the latest rendered assistant body when it is still mounted.
    *   **Inactive Webview Cache Cap (`<= 2` Chats / `<= 10 MB`):** `enforceInactiveConversationCacheCap` (`coderun.storage.webviewCacheMaxBytes`: `10485760`) reverts older idle threads to lightweight `isSummaryOnly: true` stubs and skips background prefetch for heavy (`> 40`-message) threads. These limits bound configured chat caches, not total extension or VS Code process RAM.
    *   **`O(Active)` LLM Context Hydration & `recall_tool_result`:** `v2CompactionRecord` persists compact `ledgerSnapshot` and `stepFoldSnapshot` summaries (`buildWireMessages.js`), allowing `hydrateHistoryFromStorageAsync` to `.idx.json`-seek past compacted frontiers. After a safe archive frontier, host marathon mirrors are pruned when they exceed `160` messages or an estimated `8 MB`; `recall_tool_result` still reads stored historical `seq` or `tool_call_id` (including `>= 64 KB` `blobs/`) from disk.
*   **MRU Sidebar & Resizable Drawer:** Conversations sort by most-recent activity at the top across reloads and support drag-resizing down to a `230px` minimum width (auto-dismissing when clicking chat content in `<= 520px` overlay mode).

### ⚡ 4-Stage Projection Engine & Selective Retention
*   **Stage 1 – Completed-Turn Reasoning Trim:** Strips `thinking` / `reasoning_content` / `thought` from completed older turns while respecting active-chain reasoning requirements per provider (`providerCapsTable.js`).
*   **Stage 2 – Tool Call Pairing, Fact Stubs & Outcome Fidelity:** Maintains strict 1:1 `tool_call_id` pairing, compacts bulky old `write_file` / `edit_file` / `patch_file` content args to `[omitted N lines]`, converts succeeded re-fetchable reads/searches (`read_file`, `read_file_lines`, `list_directory`, `search_files`, `find_in_files`, `list_symbols`, `document_symbols`, `recall_tool_result`) into count-bearing stubs with a `recall_tool_result(seq=...)` recovery pointer, and preserves explicit outcome badges (`denied`, `failed`, `stopped`, `cancelled`, `timeout`, `unknown`) + UTF-16 head/tail snippets (`<= 3000` chars) for non-reproducible or failed calls.
*   **Stage 3 & Stage 4 – Narration & Bounded Turn Ledger:** Trims verbose inter-tool narration while keeping each turn's concluding summary intact, and folds oldest completed turn groups (or oldest non-tail active exchanges under extreme single-turn growth) into a bounded ledger (`6%` budget cap).
*   **Pinned Goal, Follow-Up Scoping & Section Caps (`USER RULES` Exempt):** `contextEngine.js` pins Turn 1's `ORIGINAL GOAL` verbatim, highlights `ACTIVE INSTRUCTION (LATEST TURN)` + the last `5` follow-ups verbatim, caps older follow-ups to `400` chars (max `15` shown), and preserves changed-file memory across follow-up turns (`history.length > 0`). Optional system sections (`MCP CONTEXT`, `SKILLS`, `MEMORY`, `WORKSPACE INTELLIGENCE`, etc.) are bounded per section with `[truncated, N chars omitted]` markers, while `USER RULES` are exempt from truncation.
*   **Provider Calibration & Ollama Discovery:** Combines unified budget resolution (`resolveUnifiedCompactionBudget`), calibrated token estimation, live Ollama `/api/ps` runtime `context_length` / `coderun.ollama.numCtx` resolution, sent `max_tokens` clamping (`<= 35%`), silent-truncation detection, and cache-immune usage tracking.

### 🪵 Real-Time Visual Execution Traces & Multi-View Navigation
*   **Unified Multi-View Navigation Bar (`[ 💬 Agent Chats ]` / `[ ⚡ Agent Traces ]` / `[ 🤖 Subagents ]` / `[ 🔀 Subagent Traces ]`):** Seamlessly switch between the primary conversational chatspace, real-time parent agent execution traces, autonomous subagents management, and dedicated subagent execution traces.
*   **Detailed Step Diagnostics:** Inspect exact system prompts, LLM decisions, duration in milliseconds, inputs, and outputs per step.
*   **One-Click Export:** Copy individual step data or export the full run JSON to clipboard.

### 📜 Global & Workspace Rules Engine
*   **Hierarchical Rule Precedence:** Define Global Rules (`~/.coderun/rules`) that apply everywhere across all projects, and Workspace Rules (`.coderunrules`) scoped to the active repository.
*   **Integrated Code-Style Editor:** In-app editor with dynamic line number gutters, synchronized scrolling, one-click open in VS Code, and instant `Ctrl + S` saving.

### 🔄 Tool Lifecycle State Sync
*   **Tool status:** Tools that need approval show a pending decision before execution. The card then shows the result, denial or cancellation.
*   **Provider-Compatible Card Linking:** Cards are stored under multiple key aliases (toolCallId, index key, toolName key), ensuring `tool_result` events find the correct card regardless of whether the LLM provider emits tool call IDs or not.
*   **Backwards DOM Fallback:** When lookup keys fail, the DOM search iterates backwards to find the most recently created card — fixing issues where multiple calls of the same tool (e.g., two `update_plan` invocations) would update the wrong card.

### 📊 Monotonic Token Tracking & Context Budgeting
*   **Base** includes agent instructions and tool definitions, including MCP tools, before your message. CodeRun uses provider token counts where available and marks estimates with ~.
*   **Context** shows the share of the current model window in use. Open Session Info to see cumulative token totals across requests.
*   **Cache-hit** updates per request when the provider reports reused input tokens. Some providers send counts only at completion. While waiting, the footer labels the previous percentage as (last). **NONE** means no report. **Last** shows an earlier report from this provider in this chat. A reported zero appears as **0%**.
*   Open the usage bar and select **Compact Conversation** to reduce what goes into future requests. A progress indicator runs during manual and automatic compaction. Expand the result to review the changes. The saved transcript stays intact.
*   **Dynamic Context Limit Discovery & Conservative `32K` Fallback:** Automatically reads `contextLength`, `num_ctx`, `maxInputTokens`, and provider metadata (`context_length`, `context_window`, `input_token_limit`, `max_input_tokens`, plus Ollama live `/api/ps` and `/api/show` lookup) alongside ordered family rules (`8K`–`1M`). Unknown named models without explicit window metadata log a one-time `[CONTEXT]` warning and default to a conservative **`32768`-token (`32K`) window** (override by setting `contextLength` / `num_ctx` in model settings). Pre-flight budgeting drives turn-boundary auto-compaction (`80%` → `50%`) and emergency in-loop protection (`92%`).
*   **Clean Session Info Popover:** Click the token badge anytime to inspect **Total Consumed**, **Input Consumed**, **Output Consumed**, **API Requests**, **Session Duration**, and trigger 1-click **Compact Conversation** (the cumulative Context Window bar/percentage UI section is intentionally hidden via `.cr-usage-context-section` while underlying state & pre-flight budgeting remain active).

### 📦 Transparent User Sandbox Directory & Terminal CWD Synchronization
*   **Dedicated Isolated Workspace:** Transparently provides a dedicated scratch sandbox directory at `~/.coderun/sandbox/` alongside the main workspace.
*   **Automatic Terminal CWD Synchronization:** When running terminal commands targeting sandbox files or test scripts, CodeRun automatically sets the terminal working directory (`cwd`) to `~/.coderun/sandbox/`, allowing relative script and tool execution without dirtying the repository.
*   **Built-in Path Isolation & Security:** All standard file operations (`read_file`, `read_file_lines`, `write_file`, `edit_file`, `patch_file`, `delete_file`) natively accept paths inside the user sandbox directory, with automatic path canonicalization and directory traversal protection.
*   **Dedicated `sandbox` Management Tool:** Inspect sandbox status, list sandbox contents, or clean temporary files on demand (`action: 'status' | 'list' | 'clean'`).

### 🌐 VS Code Integrated Browser & "Sharing with Agent"
*   **Native integrated browser by default:** `coderun.browserBackend` defaults to `vscodeLm`, which routes CodeRun's browser tools to VS Code's built-in browser tools. Actions and results therefore refer to the integrated browser page rather than a separate headless Chromium page. If you previously saved `cdp` in your settings, change it to `vscodeLm`; defaults do not override explicit settings.
*   **Share existing tabs with consent:** For a page you opened yourself, select **Share with Agent** in the browser toolbar and confirm the VS Code prompt. CodeRun can then use that tab and its current sign-in state. VS Code intentionally requires this explicit approval; CodeRun does not silently share tabs or bypass that consent.
*   **Agent-opened pages:** When the agent opens a URL, VS Code may offer to reuse and share a matching tab. Otherwise, it opens an isolated browser session. An agent-opened isolated page does not inherit your other tabs' cookies or storage.
*   **Explicit alternative backend:** Set `coderun.browserBackend` to `cdp` to use CodeRun's separate Chromium automation session. The `coderun.browserHeadless` setting only affects that CDP session; showing its window does not connect it to the integrated browser. A VS Code preview opened for a CDP page is not the page being automated.
*   **MCP permissions** follow the chat mode. Server hints and legacy settings cannot grant approval. Reconnecting a server invalidates remembered grants for its previous tools.
*   **Tool input limits** — Use at most 1 MiB of UTF-8 JSON per ordinary call or 8 MiB for `write_file`, `edit_file` and `patch_file`. The same limits apply to aliases. Whole-file replacement can reopen files up to 8 MiB. In-place edits and patches retain a 5 MiB existing-file limit. Structured streaming allows 16 MiB across a turn, 256 tool calls and 64 nesting levels. Split larger operations into smaller requests.
*   **Local previews** — The webview loads extension UI assets, icons and managed media. The host can preview verified workspace PNG, JPEG, GIF and WebP files up to 5 MiB without exposing workspace folders.
*   **Browser tool setup:** On first activation, CodeRun enables `workbench.browser.enableChatTools` only when unset; it does not change VS Code's global tool-approval policy. `chat.tools.global.autoApprove` is a boolean affecting ordinary tool approvals across all workspaces. Enabling it does not bypass the explicit **Share with Agent** consent for user-owned tabs or organization policy. CodeRun's own dangerous-action permissions continue to apply.
*   **12 Integrated Browser Tools:**
    *   `listBrowserPages` (`list_browser_pages`): List browser pages visible to the agent.
    *   `openBrowserPage` (`open_browser_page`, `open_browser`): Open a URL or tab in the integrated browser with reuse support.
    *   `readPage` (`read_page`, `read_browser`): Read rendered DOM content, visible text, form inputs, button states, and console logs.
    *   `clickElement` (`click_element`, `browser_click`): Click buttons, links, dropdowns, and form targets using numeric element references (`ref`) or CSS selectors.
    *   `typeInPage` (`type_in_page`, `browser_type`): Type strings into input fields or textareas with optional auto-submission (`submit: true`).
    *   `navigatePage` (`navigate_page`, `browser_navigate`): Navigate the browser tab directly to a `url` or move browser history (`type`: `'back'`, `'forward'`, `'reload'`).
    *   `selectOption` (`select_option`): Select an option on a `<select>` dropdown with Playwright fallback and DOM value/text verification.
    *   `screenshotPage` (`screenshot_page`, `browser_screenshot`): Capture visual PNG screenshots of the current integrated browser tab.
    *   `hoverElement` (`hover_element`): Hover over elements to trigger CSS hover effects, tooltips, and flyout submenus.
    *   `dragElement` (`drag_element`): Drag elements from a source coordinate/ref to a target coordinate/ref.
    *   `handleDialog` (`handle_dialog`): Handle JS `alert`/`confirm`/`prompt`/file dialogs (`action` or `acceptModal`, `promptText`, `selectFiles`).
    *   `runPlaywrightCode` (`run_playwright_code`, `playwright_code`): Execute multi-step Playwright automation scripts against the shared tab (`page.goto`, `page.click`, `page.fill`, `page.evaluate`).
*   **Dual-Engine Coexistence:** The Integrated Browser works side-by-side with the built-in **Puppeteer MCP** server. Use the Integrated Browser for interactive, authenticated visual tab sharing and user-in-the-loop workflows, and Puppeteer MCP for background, headless scraping, or autonomous testing.

### 🎭 On-Install Browser Setup & Zero-Config Puppeteer MCP
*   **Local Browser Auto-Detection:** Automatically discovers installed Google Chrome, Microsoft Edge, Brave, and Chromium executables across Windows, macOS, and Linux.
*   **Zero-Friction Fallback Installation:** If no system browser is found, CodeRun automatically installs a lightweight, dedicated Chromium binary into `~/.coderun/browser/` on first run via `@puppeteer/browsers`—completely eliminating runtime browser missing errors.
*   **Dual-Resolution Tool Aliases:** MCP tools resolve seamlessly whether invoked with full namespaced names (`mcp__puppeteer__puppeteer_navigate`) or direct aliases (`puppeteer_navigate`), preventing "Tool not found" execution stalls across different LLM providers.

### 🔌 Model Context Protocol (MCP) & Extensibility
*   **Full MCP Client Integration:** Seamless stdio-based Model Context Protocol client with capability negotiation, automated tool schema extraction, and dynamic registration into the agent loop.
*   **Built-in Server Catalog:** Pre-configured support for Web Fetcher (`web-fetch` via `src/extension/mcp/builtinServers/fetchServer.cjs`), Memory Graph (`memory` via `@modelcontextprotocol/server-memory`), and Puppeteer (`puppeteer` via `@modelcontextprotocol/server-puppeteer`), plus custom stdio/HTTP servers (e.g. GitHub, databases).
*   **Multi-Runtime Execution (Node.js & Python):** First-class support for both Node.js (`npx` / `node`) and Python (`uvx` / `python`) MCP servers. Runtimes are treated as execution environments, enabling servers like GitHub, MySQL, PostgreSQL, or custom tools to run seamlessly in either Node or Python with real-time argument adaptation.
*   **Environment Isolation & Unbuffered Stdio:** Python MCP servers run in an isolated environment with automatic `PYTHONUNBUFFERED=1` and `PYTHONIOENCODING=utf-8` injection, preventing stdio buffer stalls on Windows, macOS, and Linux.
*   **Actionable Missing Module Guidance:** If a Python module is not installed, CodeRun intercepts stderr and surfaces an immediate, actionable tip (e.g. `pip install <package>`, `uvx <package>`, or path to local script) right in the UI.
*   **Zero-Config Browser Automation:** Embedded system browser discovery automatically locates installed Google Chrome, Microsoft Edge, Brave, or Chromium binaries across Windows, macOS, and Linux — no manual browser installation needed.
*   **Custom & Agent-Managed MCP Servers:** Register custom stdio, SSE, or HTTP MCP servers from the MCP UI panel, or let the agent inspect, verify packages (`check_mcp_package`), install missing packages (`install_mcp_package` defaults to isolated in Full Access unless you specify a scope), connect (`add_mcp_server`), list (`list_mcp_servers`), and remove (`remove_mcp_server`) servers dynamically.

### 🤖 Autonomous Subagent Workers & Multi-Agent Delegation
*   **Hierarchical Task Delegation:** Spawn child AI agents with `spawn_subagent` to tackle independent subtasks (architecture planning, code generation, test verification, security review) concurrently or synchronously.
*   **Dual Execution Modes:**
    *   `async` (default), `background`, `parallel` and legacy `sync`: Launches subagents in the background non-blocking, immediately returning confirmation while the child agent works in parallel with the main agent. The main agent can concurrently run terminal commands or perform inspections while the subagent runs.
    *   `wait`: Synchronously blocks until the subagent completes its full loop and delivers verified final results back to the parent session.
*   **Tool Isolation & Anti-Recursion Safety:** Subagents are provisioned with full workspace manipulation tools (`create_folder`, `write_file`, `edit_file`, `read_file`, `read_file_lines`, `run_terminal`, etc.) while subagent delegation tools are filtered out, strictly preventing runaway recursive spawning loops.
* **Per-Action Checkpointing & Instant Undo Rollback (`↩ Undo`):** File creation, writing, editing, and deletion operations generate automatic snapshot checkpoints with single dedicated `↩ Undo` buttons under approved diff cards.
* **Binary-Safe Snapshots:** Checkpoints now preserve binary files exactly by storing invalid UTF-8 or NUL-containing files as base64. Undo restores PNG, ZIP, PDF, image, and other binary files byte-for-byte. Oversized binary snapshots and unreadable folder snapshots abort destructive operations instead of risking incomplete backups.
*   **Bi-Directional Undo Reflection Across All Views:** Undoing a checkpoint (from the main chat diff card or the Subagents tab) immediately transitions the card status to `✓ RESTORED` / `✓ Restored` across open views, subagent execution chat, traces, and backend storage.
*   **Full Subagent Lifecycle Management:** Complete toolset to control running subagents: `subagent_status` (inspect progress, active steps, read/written files), `subagents_list` (session-wide subagent registry), `stop_subagent` (graceful termination), and `wait_for_subagent` (join async subagents).
*   **Dedicated Subagent Settings Panel (`🤖`):** Access dedicated Subagent Settings via the robot emoji (`🤖`) on the navigation rail to configure provider, model, and execution limits independently of the main chat agent.
*   **Saved Providers Selection:** Subagent provider dropdown lists only saved, verified provider configurations (e.g. Ollama, OpenAI-compatible endpoints) rather than unconfigured generic endpoints, with `(Inherit from Main Agent)` as the default.
*   **Model Combobox with Instant Search:** Full-featured searchable model combobox matching the main chatspace with sticky search bar (`🔍 Search models...`), collapsible provider groups, and active checkmark badges (`✓`).
*   **Automatic Model Inheritance:** Selecting `(Inherit from Main Agent)` automatically syncs the subagent model to inherit the main agent's active model in real time.
*   **Distinct Checkpoint & Trace Attribution:** Checkpoints, file modifications, and execution traces are attributed to unique subagent IDs (`agentId`), enabling isolated rollbacks and dedicated Subagent Traces inspection.
*   **Integrated Subagent Dashboard Panel:** The dedicated **Subagents** tab in the top navigation bar displays a live registry of active and completed child workers with two-row title cards, status badges, and isolated execution streams.
*   **Dedicated Subagent Traces Tab:** Inspect hierarchical, step-by-step reasoning, prompts, and tool invocations dedicated exclusively to child subagents under the **Subagent Traces** view.

### 🎨 Intelligent Image & Video Generation & Persistent Media Storage

<p align="center">
  <img src="./icons/media-generation.png" width="520" alt="CodeRun Multimodal Media Generation (Image & Video)"/>
</p>

*   **Dual-Strategy Modality Classification:**
    *   **Strategy 1 (Provider Metadata Inspection):** Automatically inspects model metadata returned by OpenAI, OpenRouter, and OpenAI-compatible providers (examining `type`, `modalities`, `architecture.modality`, and `task`) to determine whether a model is intended for text chat, image generation, video generation, or embeddings.
    *   **Strategy 2 (Keyword Token Heuristics):** Fallback token analysis identifies models from their ID or alias (detecting `video`, `sora`, `kling`, `runway`, `image`, `dall-e`, `imagen`, `flux`, `sdxl`, `embed`, `audio`), ensuring unannotated custom proxies like `agnes-image-2.5-flash` or `agnes-video-2.5` route properly without manual configuration.
*   **Two-Layer Execution Safeguard & Self-Healing:**
    *   **Pre-Flight Direct Media Dispatch:** When a model is known to be an image or video model, the agent bypasses standard chat completion (`/v1/chat/completions`) entirely and dispatches the user's prompt directly to `/v1/images/generations` or `/v1/videos`.
    *   **Runtime Self-Healing Recovery:** If an uncatalogued model is called via chat and the upstream server responds with HTTP 400 (e.g. `"Model X is an image model. Use /v1/images/generations"` or `"Model Y is a video model. Use /v1/videos"`), CodeRun catches the error, parses the target endpoint, re-routes the prompt to the appropriate media pipeline, and presents the generated asset seamlessly.
*   **Persistent Storage in VS Code `globalStorage`:**
    *   **URL Expiration Elimination:** Cloud providers frequently return short-lived signed URLs (SAS tokens expiring within 60 minutes). CodeRun immediately downloads remote media assets and writes them to `<globalStorageUri>/media/`.
    *   **Zero `localStorage` Bloat:** Large base64 data payloads are saved directly as binary files (`.png`, `.jpg`, `.mp4`, `.webm`) on disk instead of congesting browser `localStorage`, preventing the 5MB browser storage quota limit from ever being exceeded.
    *   **Secure Webview URI Resolution:** Local media paths are transformed via `webview.asWebviewUri(vscode.Uri.file(filePath))` for smooth, sandboxed display inside VS Code webviews.
*   **Interactive Chat UI Cards & Built-in HTML5 Player:**
    *   Images and videos render inside `.cr-media-card` components with subtle border styling, responsive aspect ratios, and full playback controls for videos.
    *   **Zero-Dependency HTML5 Video Player:** Includes ▶/⏸ play/pause, ⏪ -10s rewind, ⏩ +10s forward, a draggable range progress scrubber with real-time fill tracking, current/duration timestamps (`0:05 / 0:30`), volume mute, and fullscreen toggle.
    *   **"Save to Project" Button:** Copies the asset from isolated global storage into `<workspace>/assets/<fileName>` on demand with a notification and "Open File" action.
    *   Generate another image or switch back to a chat model in the same conversation. An animated **Creating image** card appears during generation. Click a stored image to open it in VS Code. **Copy Path** copies a local path and **Copy URL** copies a remote URL.
*   **Visual Modality Badges & Adaptive Input:**
    *   The model dropdown visually tags models with modality icons (`🖼️ Image`, `🎬 Video`, `🔍 Embed`).
    *   Selecting an image or video model dynamically adapts the chat composer placeholder (e.g., `"Describe the image you want to generate..."`), guiding user interaction.
*   **Native Agent Media Tools (`generate_image`, `generate_video`):**
    *   Agents can autonomously generate visuals, UI mockups, and video assets during execution loops using the registered `generate_image` and `generate_video` tools.

---

## 🏛️ Architecture and Features

Key architectural design decisions, technical capabilities, and built-in subsystems powering **CodeRun AI Agent**:

| Feature / Capability | Architectural Design | Implementation & Highlights |
| :--- | :--- | :--- |
| **Modular Engine Architecture** | Decomposed coordinator/orchestrator runtime across 7 specialized engines (Context, Delegation, Tool Execution, Media, Decision, ContextBuilder, StateMachine) | ✅ **Failure Containment** isolating loop orchestration (`agentLoop.js`) from provider streaming & tool execution helpers |
| **Multi-Provider Support** | Modular provider adapters in `src/extension/providers/` with unified normalization & streaming | **9 Providers** (Ollama, Gemini, OpenAI, Claude, Groq, OpenRouter, xAI, AWS Bedrock, Custom) |
| **100% Free & Local (Ollama)** | Native Ollama streaming adapter with model context length discovery | ✅ **Native** streaming, vision & context autodiscovery |
| **Transparent User Sandbox** | Dedicated user sandbox directory (`~/.coderun/sandbox/`) with automatic CWD sync | Scratch directory for temporary files. Terminal commands retain ordinary host access under the selected permission mode. |
| **On-Install Browser & Puppeteer MCP** | Embedded browser discovery in `src/extension/mcp/mcpManager.js` + Puppeteer MCP server | ✅ **Auto-detects Chrome/Edge/Brave** or installs Chromium with screenshot capture |
| **Persistent Memory Graph MCP** | Built-in `memory` preset launching `@modelcontextprotocol/server-memory` (`src/extension/mcp/mcpManager.js`) | ✅ **Pre-configured built-in catalog** for cross-session entity & relation tracking |
| **Media Model Routing & Persistence** | Dual-strategy classifier in `src/extension/providers/modelClassifier.js` + `src/extension/media/mediaManager.js` | ✅ **Automatic routing** to `/v1/images/generations` and `/v1/videos` with persistent disk storage in VS Code `globalStorage` |
| **Non-Destructive 4-Stage Compaction** | Pure wire projection engine (`src/extension/context/compaction/`) + external `coderun_compaction_checkpoints` | ✅ Stored history is not compacted in place; outbound model context is selectively summarized at 80% idle / 92% in-loop emergency toward a 50% target |
| **Tool Outcome Fidelity & Recall** | Explicit `outcomeStatus` classifier (`toolOutcomeClassifier.js`) + `recall_tool_result` snapshot lookup | ✅ **Lossless Audit** Denials, stops, cancellations, errors & write diffs preserved verbatim with on-demand recall |
| **Local SQLite & Disk Checkpoints** | Embedded SQL.js metadata + symbol index (`projectKnowledge.js`) under per-workspace `storageUri` + external `.snap` checkpoint files (`checkpointStore.js`) | ✅ **Metadata + Symbols Only (`0` chunks)**; measured repo index (`v1.9.7` benchmark): `index.db` `4.99 MB -> 0.26 MB`, `4,825 -> 0` chunks, `916 ms -> 523 ms` build, `32.65 MB -> 23.70 MB` `heapUsed`; checkpoints spilled to disk `.snap` files |
| **Interactive Terminal REPLs** | VS Code Terminal API bridge with shell integration & `waiting_for_input` prompt detection (`terminalControls.js`) | ✅ **Full lifecycle** (`terminal_input` raw text + `background` routing + post-timeout idle-shell guard, `stop_terminal` Ctrl+C) |
| **Dynamic Card Error Containment** | Dynamic card sizing & auto-wrapping CSS (`overflow-wrap: anywhere`) | ✅ **Auto-wrapping & no boundary overflow** on long uninterrupted URLs and JSON payloads |
| **Monotonic Token Tracking & Budget Guard** | Cumulative session usage tracking (`tokenManager.js`) + calibrated estimator & overflow retry (`contextBudgetGuard.js`) | ✅ **Clean Session Info metrics** (`prompt_tokens + completion_tokens`, Requests, Duration, Compact) with hidden context bar UI, 80% idle / 92% emergency limits & atomic >2.5 MB chat offload |
| **Interactive User Questions** | Session-isolated question lifecycle manager (`src/extension/tools/questionManager.js`) | ✅ **`ask_question` with interactive option chips & custom write-in** |
| **Model-Initiated OS Voice Output (TTS)** | OS built-in sequential speech queue (`src/extension/manager/ttsManager.js`) + `speak` tool | ✅ **Proactive conversational voice updates (`speak`)** mid-iteration & at completion, with **`AGENT SPEAKING`** Mute/Stop banner above chat input |
| **Native VS Code LSP & Diagnostics** | Language Server Protocol integration in `src/extension/tools/tools.js` & `src/extension/execution/reviewEngine.js` | ✅ **Native LSP** (`get_definition`, `find_references`, `document_symbols`) + live compiler diagnostic self-healing |
| **Zero-Latency Reasoning & UI State** | Synchronous thinking stream & persistent user toggles in `src/UI/manager/chats/chatStreamEngine.js` | ✅ **Instant auto-scroll** for reasoning models + dropdown state preservation + non-blocking startup hydration |
| **Non-Blocking Startup & Two-Phase Chat Loading** | Immediate webview mount (`extension.js`), concurrent bootstrap + `SecretStorage` 2.5s timeout & legacy key migration, enriched `.meta.json` sidecars + on-demand single-chat hydration (`conversationStorageAdapter.js`, `chatBootstrapService.js`) | ✅ **Two-phase bootstrap** loads lightweight metadata summaries + active chat + `subagentCounts` together, hydrating other threads on demand with overwrite-safe `isSummaryOnly` guards & deferred `>32 KB` collapsed tool bodies |
| **Opt-In On-Device STT & Responsive Overlay Sidebar** | Consent-gated STT (`sttControlService.js`, `enableStt: false` default, immediate RAM unload) & capture-phase narrow-drawer dismiss (`sidebarThreads.js`) | ✅ **Zero idle RAM & hidden mic** until opted in; `<= 520px` overlay sidebar closes on chat-area click while wide mode stays pinned |
| **Autonomous Subagent Workers** | Hierarchical subagent runner in `src/extension/agents/subagents/subagentManager.js` with dedicated tools | ✅ **Background (`async`) & Synchronous (`wait`) delegation** with checkpoints, undo reflection & dedicated 🤖 settings |
| **Reels-Style Sliding Window & `jsonl_v1` Storage** | Indexed `jsonl_v1` + `blobs/` (`>= 64 KB`), `4 MB` / `60` direct gate, auto `18`-step scroll paging, `8 MB` / `60`-step eviction (steady `~5.75 MB` / `42` steps), `<= 2` / `<= 10 MB` LRU cache, and snapshot-backed `O(Active)` LLM tail hydration | ✅ **Bounded Chat UI Caches & Streaming Readers** Handles large chats cleanly (`read_file_lines` heap delta `+6.37 MB -> -3.28 MB` on 200 MB slice vs legacy full-read); cache thresholds are not a process-wide RAM cap |
| **Adversarial & Integration Tests** | Modular unit & integration test harness (`test/runAllTests.js`, `test/unit/`, `test/integration/`) + `scripts/verifyChatDedupeDryRun.js` with 0 external dependencies | ✅ **22 unit suites** (plus standalone integration specs including the **5-group MCP suite** & live dry-run audit) |


---

## Local agent workflows

- **Follow-ups during a run** — Start typing to switch Stop to Send. Press Enter or click Send to queue a text message. Clear the input to show Stop again. Use `/steer your correction` to redirect the current run at the next safe point. Commands already running may finish. You can edit, move up, remove or run a waiting entry. Automatic dispatch requires a successful run and an active chat with an empty composer. Check pending entries after a stop or reload.
- **`/branch`** copies chat history and independent attachment data through a completed response into a new chat. Both chats use the same working files. Use checkpoints separately to restore files.
- **`/learn`** asks the model to explain decisions and checks in beginner-friendly language for this chat. Choose `changes`, `errors` or `detailed` in `coderun.learningDetail`.
- **Command menu** — Type `/` at the start of a draft to see commands and descriptions above the input. Use the arrow keys and Enter or Tab, click a command, or press Escape. Type `@` for context. Try `@selection`, `@problems`, `@terminal`, `@diff`, `@rules`, `@hardware` or `/doctor`. Press Tab after a token. Slash commands such as `/explain`, `/review` and `/summarize` expand into an editable draft. Review it for private data before sending.
- **Project instructions** come from the trusted workspace's root `AGENTS.md`. A nested `AGENTS.md` can pause an edit for the model to review instructions and retry. Put skills in `.coderun/skills/<name>/SKILL.md` or `.agents/skills/<name>/SKILL.md` and commands in `.coderun/commands/<name>.md`. The same paths work under your home directory. Project names take precedence. Use `$ARGUMENTS`, `$SELECTION` or `$ACTIVE_FILE` in a command. Use `/skills` to manage enabled skills or edit `coderun.disabledSkills`. In a multi-root workspace, use `@workspace` to select a project for the chat. An open root is required for that selection.
- **Select changes** in a pending diff to approve individual sections separated by unchanged lines. Review dependent changes together. Language tools rely on installed VS Code providers. Save affected files before refactoring. All requested approvals precede the writes. A later disk conflict can still leave earlier files changed, with individual checkpoints.
- **Responsive checks** require `coderun.browserBackend` set to `cdp`. By default the check measures the current width and widths around readable CSS media-query boundaries. Explicit viewport sizes override discovery. Set `discoverBreakpoints` to false for the current width alone. Screenshots are optional. The walkthrough in the execution report records checks, stale results and possible layout problems, and can be copied as Markdown. Set `coderun.walkthroughHistory` to choose how many earlier screenshot comparisons to retain per check. This controls report references and preserves existing media files. To use `@element`, set `coderun.browserHeadless` to false and start a new CodeRun browser session. Click a control or press Escape to cancel. When available, the picker uses React, Vue, Angular or Svelte development metadata and checks candidate files under your read permissions.
- **Model roles** are optional. Select a provider and model, then run **CodeRun: Assign Model Role** for planning, vision, review, summarization, completion or prediction. Review and summarization apply to the corresponding expanded commands. Each assigned endpoint can receive project text and may charge for requests. Choose a local model for on-device inference.
- **Inline suggestions** start disabled. Assign the completion role and choose `manual` or `automatic` in `coderun.inlineCompletion`. Use **CodeRun: Suggest Inline Completion** for manual requests. Limit eligible languages with `coderun.inlineLanguages` and exclude workspace globs with `coderun.inlineExcludedFiles`. For a compatible local Ollama model, enable `coderun.inlineOllamaSuffix` to use native fill-in-the-middle generation. **CodeRun: Find Next Related Edit** uses the enclosing symbol, definitions, implementations, references and diagnostics. Preview supported single-text-edit quick fixes locally, or explicitly request a one-line prediction from an assigned model. Changes require approval.
- **Resource scheduling** — `coderun.autoResources` coordinates model requests across chats and editor suggestions in one host. It uses observed local Ollama model sizes and free RAM, avoids overlapping different local models when sizes are unknown, and respects reported provider throttling. Your configured per-run limits still apply.
- **Local diagnostics** report available tools, manifests, project checks and local dependency paths. A missing path may still resolve through a workspace or another linker. The doctor compares keys in `.env.example` and `.env` without displaying values. Ask the agent to run `node --version` with the usual terminal permissions and repeat `inspect_environment` within the turn to compare against package engine requirements. An optional `readyUrl` checks a local HTTP port. Provider configuration is checked without making a paid inference request. Hardware details describe the extension host and, when available, models loaded by a local Ollama server.

Run `npm run test:all` for lint, unit and integration tests. Run `npm run test:live` for the isolated VS Code workflows on Windows and `npm run test:responsive` for the separate Chromium fixture.

## 🧰 Complete Tool Matrix (81 Core, Browser & MCP Tools)

CodeRun exposes **81 registered tools** organized across **11 operational categories** (`query_project_db` is internal/hidden, and `generate_image`/`generate_video` are filtered out for chat-only models). Heavy index operations (such as SQLite indexing) run deterministically in the background.

The last column shows the first mode that skips a prompt for an ordinary request. Higher modes include lower ones. Direct tools run in every mode. Internal entries are hidden from the model. Sensitive paths, workspace trust, tool restrictions and explicit denials still apply. See [Chat permissions](#chat-permissions-and-the-input-box).

| Category | Tool | Description | Automatic from |
| :--- | :--- | :--- | :--- |
| **Project context** | `load_skill`, `inspect_environment` | Load a discovered skill or inspect project prerequisites | Read policy |
| **Language services** | `get_implementations`, `get_type_definition`, `get_hover_info`, `get_call_hierarchy`, `get_diagnostics`, `get_code_actions` | Query VS Code providers at one-based positions | Read policy |
| **Language edits** | `rename_symbol`, `format_document`, `organize_imports`, `apply_code_action` | Apply supported text edits with per-file checkpoints | Edit policy |
| **Browser** | `check_responsive_layout` | Check the current CDP page across viewport sizes | Browser policy |
| **📁 File Operations** | `read_file` | Read files at a relative path or inside sandbox (`256 KB` cap; directs larger files to `read_file_lines`) | Auto Read |
| | `read_file_lines` (`read_lines`, `read_file_range`) | Streaming 1-based inclusive line-range reader (`readline` + early `stream.destroy()`, max 500 lines per call) | Auto Read |
| | `write_file` | Create or overwrite a file with full diff preview | Auto Edit |
| | `edit_file` | Find and replace a single exact string occurrence | Auto Edit |
| | `patch_file` | Apply multiple search-and-replace edit blocks | Auto Edit |
| | `delete_file` | Permanently delete a specified file | Full Access |
| | `create_folder` | Create directory structure including parents | Auto Edit |
| | `delete_folder` | Recursively delete a directory and its contents | Full Access |
| | `list_directory` | List folder contents with recursive depth controls | Auto Read |
| | `get_file_info` | Get file metadata (size, lines, modified date, MIME) | Auto Read |
| **🔍 Search & Navigation** | `search_files` | Find files matching glob patterns (e.g. `*.js`, `src/**`) | Auto Read |
| | `find_in_files` | Search workspace file contents for text queries | Auto Read |
| | `list_symbols` | Parse classes, functions, and symbols with line numbers | Auto Read |
| | `get_definition` | Native VS Code LSP: Jump directly to symbol definition | Auto Read |
| | `find_references` | Native VS Code LSP: Find all references and call sites | Auto Read |
| | `document_symbols` | Native VS Code LSP: Extract complete file symbol hierarchy | Auto Read |
| **💻 Terminal Execution** | `run_terminal` | Execute shell commands in VS Code terminal (`CodeRun(main)` or background `CodeRun(BG)` with auto CWD sync for sandbox) | Full Access |
| | `terminal_input` | Send raw input text to an active interactive session (`background` option for `CodeRun(BG)`, `add_newline`, idle-shell guard after timeout) | Full Access |
| | `stop_terminal` | Send `Ctrl+C` interrupt to abort a running command (`target: 'foreground' \| 'background' \| 'all'`) | Full Access |
| | `check_terminal_state` | Inspect command execution state, exit code (`exit_code_zero`), output, and working directory of main or background terminal | Full Access |
| **🌐 VS Code Integrated Browser** | `listBrowserPages` (`list_browser_pages`) | List shared browser pages and their IDs | Full Access |
| | `openBrowserPage` (`open_browser_page`) | Open a URL in VS Code's integrated browser, or connect to a tab explicitly shared with the agent | Full Access |
| | `readPage` (`read_page`) | Read rendered page text, DOM elements, and console errors/warnings | Full Access |
| | `clickElement` (`click_element`) | Click an element by numeric element ref or CSS selector | Full Access |
| | `typeInPage` (`type_in_page`) | Type text into an input field or textarea with optional `submit` | Full Access |
| | `navigatePage` (`navigate_page`) | Navigate active tab (`type`: `'url' \| 'back' \| 'forward' \| 'reload'`, plus `url` and `pageId`) | Full Access |
| | `selectOption` (`select_option`) | Select an option cleanly on a `<select>` element in the active integrated browser tab with DOM verification | Full Access |
| | `screenshotPage` (`screenshot_page`) | Capture a visual PNG screenshot of the current browser tab | Full Access |
| | `hoverElement` (`hover_element`) | Hover over an element to reveal tooltips or flyout submenus | Full Access |
| | `dragElement` (`drag_element`) | Drag an element from source to target coordinates or refs | Full Access |
| | `handleDialog` (`handle_dialog`) | Handle JS alert/confirm/prompt/file dialogs (`action` or `acceptModal`, `promptText`, `selectFiles`, `pageId`) | Full Access |
| | `runPlaywrightCode` (`run_playwright_code`) | Execute multi-step Playwright automation scripts on the shared tab | Full Access |
| **💬 Interaction** | `ask_question` | Ask user clarification questions with clickable choice chips or custom write-in | Direct |
| | `speak` | Proactively speak a natural conversational update aloud via OS built-in TTS (non-blocking FIFO queue) | Direct |
| **📋 Planning & Progress** | `create_plan` | Initialize a structured task checklist | Direct |
| | `update_plan` | Update task statuses (`[ ]` pending, `[/]` in progress, `[x]` done) | Direct |
| **🤖 Subagents** | `spawn_subagent` | Launch an autonomous child agent in `background` or `wait` mode | Full Access |
| | `subagent_status` | Inspect a child subagent's state, progress, and files read/modified | Direct |
| | `subagents_list` | List all active and completed child subagents in the session | Direct |
| | `stop_subagent` | Terminate a running or paused child subagent cleanly | Full Access |
| | `wait_for_subagent` | Await an async background subagent until terminal completion | Direct |
| | `pause_subagent` | Temporarily suspend a running child subagent at the next iteration boundary | Full Access |
| | `resume_subagent` | Resume execution of a suspended child subagent | Full Access |
| | `subagent_response` | Received subagent execution response and results | Internal |
| **🎨 Media Generation** | `generate_image` | Generate images via `/v1/images/generations` and save to persistent storage | Full Access |
| | `generate_video` | Generate videos via `/v1/videos` and save to persistent storage | Full Access |
| **🌐 Utilities & Web** | `web_request` | Perform HTTP requests (GET, POST, PUT, DELETE) | Full Access |
| | `get_current_datetime` | Retrieve current date and time in ISO format | Direct |
| **📦 Utilities & Sandbox** | `sandbox` | Inspect, list, or clean the transparent user sandbox directory (`~/.coderun/sandbox/`) | Full Access |
| **🔌 MCP Management** | `add_mcp_server` | Add, persist, and connect a stdio, SSE, or HTTP MCP server | Full Access |
| | `list_mcp_servers` | List all configured MCP servers, status, and tools (secrets masked) | Full Access |
| | `check_mcp_package` | Read-only preflight check for local/global/PyPI/npm MCP packages | Full Access |
| | `install_mcp_package` | Install a missing Python or npm MCP package (`global` or `isolated` with user confirmation) | Full Access |
| | `remove_mcp_server` | Stop and remove a custom MCP server configuration | Full Access |
| | `discover_tools` | Search permitted tools by keyword and load matching schemas on the next request. | Direct |
| | `list_attachments` | List saved attachments for this conversation and provider. Main agent only. | Full Access |
| | `recall_attachment` | Retrieve a saved attachment by ID for the next request to the same provider. Main agent only. | Full Access |
| **📜 History Recall** | `recall_tool_result` | Retrieve full uncompacted historical tool output by message `seq` or `tool_call_id` (`startChar`/`endChar` range) | Full Access |
| ⚡ Hooks | `list_hook_events` | Show supported triggers, variables and failure policies | Direct |
| ⚡ Hooks | `list_hooks` | Inspect project hooks and approvals | Auto Read |
| ⚡ Hooks | `get_hook_logs` | Read recent results and diagnostic output | Auto Read |
| ⚡ Hooks | `create_hook` | Propose a project hook | Review |
| ⚡ Hooks | `update_hook` | Revise a hook and review the changes | Review |
| ⚡ Hooks | `delete_hook` | Remove a saved hook | Review |
| ⚡ Hooks | `enable_hook` | Review and enable automation | Review |
| ⚡ Hooks | `disable_hook` | Pause for this task or disable persistently | Review |
| ⚡ Hooks | `test_hook` | Preview arguments or request a one-time run | Review |
| **🗄️ Database** | `query_project_db` | Execute safe read-only SQL queries on indexed file metadata, symbols, and checkpoint metadata | Internal |

### 🔌 Model Context Protocol (MCP) Dynamic Tools
When MCP servers are enabled in Settings, their tools dynamically register into the agent's active schema with namespaced IDs and direct aliases:

| MCP Server | Dynamically Registered Tools | Capabilities |
| :--- | :--- | :--- |
| **🌐 Web Fetcher** (`web-fetch`, built-in) | `mcp__web-fetch__fetch_web_content`, `mcp__web-fetch__http_get` | Headless page fetching, HTML-to-markdown conversion, web extraction |
| **🧠 Memory Graph** (`memory`, built-in) | `mcp__memory__create_entities`, `mcp__memory__create_relations`, `mcp__memory__read_graph`, `mcp__memory__search_nodes`, `mcp__memory__open_nodes` | Persistent knowledge graph storing facts, entities, and observations across sessions |
| **🎭 Puppeteer** (`puppeteer`, built-in) | `mcp__puppeteer__puppeteer_navigate`, `mcp__puppeteer__puppeteer_screenshot`, `mcp__puppeteer__puppeteer_click`, `mcp__puppeteer__puppeteer_fill`, `mcp__puppeteer__puppeteer_select`, `mcp__puppeteer__puppeteer_hover`, `mcp__puppeteer__puppeteer_evaluate` (aliases: `puppeteer_*`) | Full browser automation using local Chrome/Edge/Brave or auto-installed Chromium in `~/.coderun/browser/` with screenshot capture |
| **⚙️ Custom MCP Servers** (e.g. GitHub, SQL) | Custom tool names dynamically imported | Any stdio or HTTP MCP server configured in Settings |

---

## 🛠️ Supported Providers

| Provider | Default Base URL | Keys Required | Vision Support | Common Models |
| :--- | :--- | :--- | :--- | :--- |
| **Ollama** | `http://localhost:11434` | No | ✅ `images` Array | `deepseek-r1`, `qwen2.5-coder`, `llama3.3`, `llava` |
| **OpenAI** | `https://api.openai.com/v1` | Yes | ✅ `image_url` Blocks | `gpt-4o`, `gpt-4o-mini`, `o3-mini` |
| **Anthropic** | `https://api.anthropic.com/v1` | Yes | ✅ `image` Source Blocks | `claude-3-7-sonnet`, `claude-3-5-sonnet` |
| **Google Gemini** | `https://generativelanguage.googleapis.com/v1beta` | Yes | ✅ `inline_data` Parts | `gemini-2.5-flash`, `gemini-1.5-pro` |
| **Groq** | `https://api.groq.com/openai/v1` | Yes | ✅ `image_url` Blocks | `llama-3.3-70b-versatile`, `deepseek-r1-distill-llama-70b` |
| **OpenRouter** | `https://openrouter.ai/api/v1` | Yes | ✅ `image_url` Blocks | 200+ vision & reasoning models |
| **xAI (Grok)** | `https://api.x.ai/v1` | Yes | ✅ `image_url` Blocks | `grok-2`, `grok-2-vision` |
| **[AWS Bedrock](#aws-bedrock)** | AWS Region or Runtime / Mantle URL | Bedrock key or AWS credentials | Model and route dependent | Claude, Ergo, Kimi |
| **Compatible Endpoints** | Custom | Optional | Depends on model and API type | LM Studio, vLLM, LocalAI, Cloudflare |

> [!TIP]
> **Ollama Local Context Requirement (`>= 64K`):** CodeRun includes built-in tool schemas and connected MCP server schemas in every agent request (plus output headroom). If using local **Ollama**, configure Ollama's context window to **at least `64K` (`65536` tokens)** (set *Context Length* in Ollama Desktop Settings or `OLLAMA_CONTEXT_LENGTH=65536` and match `coderun.ollama.numCtx` in VS Code Settings). Smaller default windows like `4K`/`8K`/`16K` can overflow on Turn 1 when MCP tools are enabled.

---

### AWS Bedrock

1. In CodeRun Settings, select **AWS Bedrock**. Choose an **AWS Region** such as `ap-southeast-2` (Sydney), or choose **Enter a region or Bedrock URL...** and paste a Runtime or Mantle endpoint.
2. Under **Authentication**, select **Bedrock API key** and enter the key, or select **AWS credentials** to use `AWS_PROFILE` or the default AWS credential chain available to the extension host. The second option needs no pasted key.
3. Refresh models, choose a model or inference profile and save the settings. CodeRun checks both catalogs where available. Discovery uses metadata requests and sends no inference prompts. Sending a chat request can use credits.

| Sydney endpoint | Example URL |
| --- | --- |
| Runtime | `https://bedrock-runtime.ap-southeast-2.amazonaws.com` |
| Mantle | `https://bedrock-mantle.ap-southeast-2.api.aws/v1` |

**Choosing a route**

Keep the ID shown in the picker. `mantle/` selects Mantle, `runtime/` selects Runtime, and inference profiles such as `global.` use Runtime. Global profiles can process data outside your region. CodeRun chooses Converse, Anthropic Messages, OpenAI Chat Completions or Responses according to the model, endpoint and authentication method. Tool calls and attachments depend on the selected model and route.

For Ergo and Kimi K3.1, choose a Runtime profile such as `global.amazon.ergo-1.0` or `global.moonshotai.kimi-k3.1` when offered. CodeRun uses Responses for these profiles and carries reasoning and tool results through follow-up requests. A bare model ID or Mantle selection will fail for these two models.

**Reading the model picker**

- **Available** models appear by default based on AWS metadata or a successful request. Access can change.
- **Unverified** means CodeRun could not confirm access. Expand the group to see the reason or select a model. A count of zero with unverified entries can mean metadata checks were restricted.
- **Unavailable** entries are disabled. Check the selected region, credentials and account access before refreshing. A catalog listing alone does not guarantee access.

If all models are unverified, check the reported error. Runtime discovery uses `ListFoundationModels`, `ListInferenceProfiles` and `GetInferenceProfile`. CodeRun checks `GetFoundationModelAvailability` when it can identify the foundation model and queries Mantle's `/v1/models` separately. A failed check can leave other results usable. CodeRun remembers request outcomes separately for each credential identity, region and route.

## 🚀 Quick Start

### 1. Installation
Install **"CodeRun AI Agent"** via the Extensions view (`Ctrl+Shift+X`) in VS Code, or install it using the command-line interface:
```bash
code --install-extension Bala-Siva-Ganesh.ai-agent
# Or install from local VSIX:
# From the source checkout, verify the locally packaged archive before installing it.
npm run verify:vsix -- ai-agent-2.1.5.vsix
code --install-extension ai-agent-2.1.5.vsix
```

### 2. Development Setup (From Source)
```bash
# Clone the repository
git clone https://github.com/nbsgr/coderun-agent.git
cd coderun-agent

# Install dependencies
npm install

# Run lint, all unit suites and standalone integration tests
npm run test:all

# Optional storage scale check and dry runs
node scripts/verifyHistoryScale.js
node scripts/verifyChatDedupeDryRun.js
node scripts/compareCompactionEngines.js

# Launch Extension Host in VS Code: Press F5
```

### 3. Basic Configuration
1. Open the CodeRun panel by clicking the robot icon in the Activity Bar.
2. Click the **⚙️ Settings** button.
3. Select your desired **Provider** (e.g. Ollama, Gemini, OpenAI, Anthropic).
4. Enter the base URL and key if required. For [AWS Bedrock](#aws-bedrock), choose a region and authentication method instead.
5. Click **Refresh Models** to fetch your model list.
6. Select a model and click **Save Settings**.

---

## 🧪 Verification, Test Suites & Known Limitations

On Windows with VS Code and Node.js installed, run `npm run test:live` separately. It launches an isolated Extension Host in a temporary workspace, exercises Plan and Act with all four permission modes, and checks the hooks dashboard. A local HTTP fixture supplies model replies. The test checks file writes and live cache percentages across a tool call. It runs temporary Node.js hooks to verify concurrent execution, failure reporting and cancellation. Native approval dialogs and real provider responses still need manual checks.

For offline workflow timings and scoring matched model runs, see the [benchmark protocol](test/benchmarks/README.md).

The [regression runner](test/runAllTests.js) reports completed suites and fails on unmatched filters. Run `npm run test:all` for lint, the 22 unit suites and the integration tests. See [history reliability](docs/history-reliability.md) for storage changes, verification and remaining limits.

```bash
npm run lint
npm test
node test/integration/mcpIntegration.test.js
node test/integration/traceConcurrentSave.test.js
node scripts/verifyChatDedupeDryRun.js
```

### ⚠️ Known Limitations & Verification Scope
* **Mocked Host vs. Live VS Code Extension Host:** Automated Node suites run under mocked VS Code APIs (`test/mocks/vscode.js`). Live VS Code integrated browser workflows, real shell-integration PTY timing (`CodeRun(main)` / `CodeRun(BG)`), live local/cloud provider loops, and `Developer: Open Process Explorer` heap checks should be smoke-tested manually in an Extension Development Host (`F5`).
* **Unknown Model Context Fallback:** Custom/unlisted model IDs fall back to a conservative `32768`-token context limit (logging a one-time `[CONTEXT]` notice) unless `coderun.ollama.numCtx` or provider model metadata specifies a higher limit.
* **UI Cache Thresholds vs. Total Process RAM:** Sliding-window and inactive-chat LRU settings bound retained webview chat caches, not total VS Code or Node V8 heap usage.

---

## 📖 Deep Dive: CodeRun Modular Architecture

CodeRun strictly implements a **3-Tier Backend (`Controller → Manager → Repository`) & 2-Tier Frontend (`Controller → Manager`)** architecture with purpose-based feature directories across `src/extension/` and `src/UI/`:

```plaintext
coderun-ollama/
├── icons/                            ← Brand, logo, and avatar media assets
│   ├── bot-avatar.jpg
│   ├── logo.png
│   ├── media-generation.png
│   └── user-avatar.svg
│
├── CONTRIBUTING.md                   ← Plain-JS style contract & test matrix
├── test/                             ← Modular regression & integration suite (22 unit suites and standalone integration specs)
│   ├── runAllTests.js                ← Unified test orchestrator across 22 unit suites
│   ├── unit/                         ← Domain suites (securityAndPaths, phase2WindowingAndDeltaSync, phase3JsonlAndBlobs, phase4SlidingWindow, phase5LongRunningContext, etc.)
│   ├── integration/                  ← Storage recovery, agent, provider, MCP and checkpoint tests
│   ├── helpers/ & mocks/             ← Isolated test harness helpers & VS Code API mocks
│   └── manual/                       ← Manual provider probing utilities
│
├── src/
│   ├── extension/                    ← 100% Backend Extension Host Logic
│   │   ├── main/                     ← Lifecycle root (extension.js, agentview-manager.js, commands-manager.js, html-manager.js)
│   │   │
│   │   ├── controller/               ← Pure Open/Closed IPC routers (zero business/persistence logic)
│   │   │   ├── UI-controller.js      ← Webview message bridge subscribing to routeRegistry
│   │   │   ├── ipc/                  ← Open/Closed routeRegistry.js & webviewResponder.js
│   │   │   └── <feature>/            ← 19 feature controllers (browser, chats, checkpoints, dictation, diffs, host, mcp, media, models, permissions, questions, rules, settings, shortcuts, subagents, terminal, traces, tts)
│   │   │
│   │   ├── manager/                  ← Pure functional domain services & coordinators
│   │   │   ├── agent/                ← Decomposed agent loop helpers (runAgentLoop, streamTurn, executeToolBatch, contextBudgetGuard, tokenEstimator, etc.)
│   │   │   ├── browser/              ← Dual-backend VS Code LM & CDP browser services (cdpProtocol, cdpLifecycle, cdpPageManager, cdpDomOperations, browserInstaller, etc.)
│   │   │   ├── chats/                ← Chat lifecycle, compaction, bootstrap, dialog & conversation services
│   │   │   ├── checkpoints/          ← Undo & checkpoint restoration service
│   │   │   ├── dictation/            ← ASR streaming session, consent preload coordinator & opt-in sttControlService (RAM unload)
│   │   │   ├── diffs/ & host/        ← Diff acceptance/rejection & VS Code host navigation
│   │   │   ├── knowledge/            ← Workspace indexer, knowledge query service, DB state & checkpoint facade
│   │   │   ├── mcp/                  ← MCP config, connection & tool registry services
│   │   │   ├── media/ & models/      ← Media URI rewriting/access & model health/preference/refresh services
│   │   │   ├── permissions/ & questions/ ← Permission & interactive question coordinators
│   │   │   ├── planning/             ← Plan DAG, phase builder, intent analyzer, checklist parser & lifecycle
│   │   │   ├── rules/ & settings/    ← Rules sync, credentials & provider settings read/save services
│   │   │   ├── subagents/            ← Subagent control, diff tracker, event router, lifecycle & runner
│   │   │   └── terminal/, traces/, tts/ ← Dual terminal runners, trace persistence/exports & OS TTS manager
│   │   │
│   │   ├── repository/               ← Pure persistence layer (disk, SQLite, globalState, SecretStorage)
│   │   │   └── <feature>/            ← 13 stores/repos (chats, checkpoints [.snap + SQLite refs], diffs, knowledge/sqliteDbRepo, mcp, media, models, permissions, rules, settings, shortcuts, subagents, traces)
│   │   │
│   │   ├── agents/                   ← Domain-grouped agent core
│   │   │   ├── config/               ← config.js, constants.js, utils.js
│   │   │   ├── orchestration/        ← agent.js, agentLoop.js, decisionEngine.js, mediaRuntime.js
│   │   │   ├── prompt/               ← contextEngine.js, promptBuilder.js, toolContextBuilder.js
│   │   │   ├── state/                ← agentState.js, events.js, runtime.js, tokenManager.js
│   │   │   └── subagents/            ← delegationEngine.js, subagentLifecycle.js, subagentManager.js, subagentTypes.js
│   │   │
│   │   ├── context/                  ← Context extraction, unified 4-stage compaction, planning & workspace intelligence
│   │   │   ├── compaction/           ← budget/, config/, engine/ (buildWireMessages, stages 1–4, sanitizeProviderWire)
│   │   │   ├── knowledge/            ← projectKnowledge.js (SQL.js), searchManager.js, symbolParser.js
│   │   │   ├── planning/             ← planningEngine.js, planningManager.js
│   │   │   ├── session/              ← compactionManager.js, contextManager.js, goalTracker.js, memoryManager.js
│   │   │   └── workspace/            ← gitIntelligence.js, learningManager.js, rulesLoader.js, workspaceContext.js, workspaceIntelligence.js
│   │   │
│   │   ├── execution/                ← Execution trace, multiAgentRuntime, observation, recovery, review, timeline & verification engines
│   │   ├── mcp/                      ← mcpClient, mcpManager, pythonMcpManager, pythonMcpTemplate & builtinServers/fetchServer.cjs
│   │   ├── media/                    ← mediaManager.js
│   │   ├── providers/                ← 9 provider options, modelClassifier.js & providerUtils.js
│   │   └── tools/                    ← Tool facades, security guards & category modules
│   │       ├── browser/              ← 10 integrated browser tool modules + helpers
│   │       ├── fs/                   ← 10 filesystem tool modules (read, edit, patch, write, delete, folders, info)
│   │       ├── interaction/ & media/ ← askQuestion, speak, generateImage, generateVideo
│   │       ├── planning/ & registry/ ← createPlan, updatePlan & toolCatalog
│   │       ├── search/ & shared/     ← LSP & workspace search tools, fuzzy matching, file locks & shared helpers
│   │       └── subagent/, terminal/, utility/ ← Subagent lifecycle tools, dual terminal tools & utility/sandbox/DB tools
│   │
│   └── UI/                           ← 100% Frontend Webview ES Modules & Modular CSS
│       ├── main.js                   ← Unified ES module webview bootstrap entrypoint
│       ├── controller/               ← Pure Webview message & shortcut dispatchers (zero business logic)
│       │   ├── host-controller.js, vscode-api.js
│       │   ├── ipc/                  ← Open/Closed hostMessageRouter.js & toastNotifier.js
│       │   └── browser/, chats/, dashboard/, shortcuts/ ← Feature host controllers
│       │
│       ├── manager/                  ← Modular Webview state, DOM renderers & postMessage emitters
│       │   ├── chats/                ← chatBubbles, chatContextState, chatHistoryLoader, chatStreamEngine, chatViewManager, markdownRenderer
│       │   ├── dashboard/            ← conversationStore, dashboardState, shellLayout, sidebarThreads
│       │   ├── diffs/ & tools/       ← checkpointRenderer, diffCardRenderer, checkpointResultHandler, diffResultHandler, toolCardRenderer, terminalCardRenderer
│       │   ├── permissions/, planning/, browser/ ← permissionCardRenderer, questionBannerRenderer, todosPanelRenderer, chatBrowserManager
│       │   ├── subagents/ & traces/  ← subagentCards, subagentPanelView, subagentStorage, dashboardSubagentsView, subagentSettingsView, tracesView, subagentTracesView
│       │   ├── mcp/, models/, rules/, settings/ ← Panel & modal managers
│       │   ├── shortcuts/, media/, voiceMedia/, shared/ ← Keycap panel/registry, media cards, dictation/TTS banners & webviewShared utilities
│       │
│       └── styles/                   ← 15 modular feature CSS stylesheets
│           ├── base/                 ← reset.css, theme.css (shared variables & light/dark/HC tokens)
│           └── <feature>/            ← chats/, dashboard/, diffs/, mcp/, permissions/, rules/, settings/, shortcuts/, subagents/, tools/, traces/, voiceMedia/
```

---

## ⌨️ Customizable Keyboard Shortcuts

Open the **Keyboard Shortcuts** panel (`⌨️` icon `#rail-shortcuts` in the left navigation rail, or press `Ctrl + Shift + 6`) to view, search, customize, conflict-check, or reset shortcuts persistently (`extensionContext.globalState`). Toggle single-key bare approvals (`Enter`/`N`/`A`/`D`, `1–9` when not typing in an input) and inline `<kbd>` button badges directly in the panel.

| Shortcut (Chord / Quick) | Action |
| :--- | :--- |
| `Alt + Shift + Y` / `Enter` | Allow active tool permission request (or accept pending diff) |
| `Alt + Shift + D` / `N` | Deny active tool permission request (or reject pending diff) |
| `Alt + Shift + L` / `A` | Allow this tool with identical arguments in this chat only |
| `Alt + Shift + S` / `D` | Always Deny tool for the active session |
| `Alt + Shift + E` / `Shift + Y` | Accept All pending file diffs |
| `Alt + Shift + J` / `Shift + N` | Reject All pending file diffs |
| `Alt + Shift + V` / `O` | Open Full Diff in native VS Code diff editor |
| `Alt + 1–9` / `1–9`, `↑` / `↓`, `Enter` | Select or navigate options in Clarification Question banner (`Alt + Q` / `C` focuses write-in) |
| `Escape` | Close open dropdown/modal, or Stop active generation stream |
| `Enter` / `Shift + Enter` | Send message / insert new line in chat input |
| `Alt + M` / `Alt + I` / `Alt + K` / `Alt + U` / `Alt + C` | Toggle dictation / attach image / compact chat / toggle token info / focus chat input |
| `Ctrl + Alt + N` / `Cmd + Alt + N` | Start a new conversation thread |
| `Alt + B` / `Alt + P` / `Ctrl + Alt + R` / `Alt + [` / `Alt + ]` | Toggle sidebar / open model picker / refresh models / cycle sub-views |
| `Ctrl + Alt + 1..6` / `Cmd + Alt + 1..6` | Switch left-rail panels (Chat, Settings, Rules, MCP, Subagents, Shortcuts) |
| `Ctrl + S` / `Cmd + S` | Save rules when inside the Rules editor |
| `Ctrl + Alt + C` / `Ctrl + Alt + P` / `Ctrl + Alt + Z` | VS Code Global: Open Sidebar / Open Panel / Undo Last Edit (`Cmd` on macOS) |

---

## 📄 License

[MIT](LICENSE)

---

## 🔗 Official Links

- 📖 **Official Documentation:** [https://nbsgr.github.io/coderun-agent/](https://nbsgr.github.io/coderun-agent/)
- 🏪 **VS Code Marketplace:** [Bala-Siva-Ganesh.ai-agent](https://marketplace.visualstudio.com/items?itemName=Bala-Siva-Ganesh.ai-agent)
- 🐙 **GitHub Repository:** [nbsgr/coderun-agent](https://github.com/nbsgr/coderun-agent)
- 🐛 **Issue Tracker:** [GitHub Issues](https://github.com/nbsgr/coderun-agent/issues)


