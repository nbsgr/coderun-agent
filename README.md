# CodeRun AI Agent 🚀

<p align="center">
  <img src="./icons/logo.png" width="480" alt="CodeRun Logo"/>
</p>

[![Version](https://img.shields.io/badge/version-v1.9.7-blue.svg)](https://github.com/nbsgr/coderun-agent)
[![VS Code Marketplace Version](https://img.shields.io/visual-studio-marketplace/v/Bala-Siva-Ganesh.ai-agent?logo=visual-studio-code&label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=Bala-Siva-Ganesh.ai-agent)
[![VS Code Marketplace Installs](https://img.shields.io/visual-studio-marketplace/i/Bala-Siva-Ganesh.ai-agent?logo=visual-studio-code)](https://marketplace.visualstudio.com/items?itemName=Bala-Siva-Ganesh.ai-agent)
[![Documentation](https://img.shields.io/badge/Documentation-GitHub%20Pages-blue?logo=github&logoColor=white)](https://nbsgr.github.io/coderun-agent/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/nbsgr/coderun-agent/pulls)

**CodeRun AI Agent** (`CODERUN`) is a professional, multi-provider autonomous coding companion for Visual Studio Code. Built upon an advanced agentic loop, CodeRun acts as an intelligent pair programmer capable of reading, writing, and editing files, indexing codebases in a high-speed local SQLite database, running interactive terminal processes, applying precision diffs, and orchestrating multi-step execution plans.

Whether you are running completely offline with local models via **Ollama**, leveraging official API keys (**OpenAI**, **Anthropic Claude**, **Google Gemini**, **Groq**, **OpenRouter**, **xAI Grok**), or routing custom endpoints (**Cloudflare Workers AI**, **vLLM**, **LM Studio**, **Aero Link**), CodeRun delivers a deeply integrated, robust, and secure developer experience.

> 📖 **Official Live Documentation & Architecture Guide:** [https://nbsgr.github.io/coderun-agent/](https://nbsgr.github.io/coderun-agent/)

---

## 🧭 Comprehensive Engineering Standards & Coding Style Contract

The CodeRun AI Agent repository strictly follows a unified, beginner-friendly, modular JavaScript architecture designed for maximum reliability, failure containment, and maintainability. This contract combines core software craftsmanship principles with our production 3-tier extension architecture.

### 📐 1. Core Coding Philosophy & Readability First
Write code to solve the requirement, not to demonstrate language features. Always think in this order:
1. **What is the requirement?**
2. **What is the simplest solution?**
3. **What is the most readable implementation?**
4. **Which language feature naturally fits the solution?**

Never use a language feature simply because it exists. Prioritize:
* **Readability, Simplicity, Maintainability, Debuggability, and Consistency**
* Over shorter syntax, clever one-liners, or modern-looking functional abstractions.
* Write code that another engineer or beginner can easily understand, trace, and debug.

### 📜 2. Language & Environment Constraints
* **Plain ES JavaScript only:** All application, webview, script, and test implementations use `.js` or `.cjs`.
* **Zero TypeScript:** Never use TypeScript (`.ts` / `.tsx`). There is no transpilation or build step.
* **Zero JSX:** No JSX or template compilation layers.
* **Native ES Modules:** Always use `import` / `export` for clean organization, maintainability, and code reuse across runtime, webview, and test modules.
* **CommonJS (`.cjs`):** Reserved strictly for configuration (`.eslintrc.cjs`, `eslint.config.cjs`) or isolated standalone child-process worker scripts (`builtinServers/fetchServer.cjs`).

### ⚙️ 3. Function Declaration Rules

#### ✅ Strict Traditional Named Function Declarations
Always use normal, named function declarations:
```javascript
// PREFERRED:
function saveConversation(conversationId, messages) {
  // clear, readable implementation
}

function calculateDiffStats(originalText, modifiedText) {
  // predictable stack traces in debuggers
}
```

#### 🚫 Disallowed Syntax Patterns
* **No Arrow Functions (`=>`):** Arrow functions are strictly prohibited in runtime code, webview scripts, utilities, and tests.
  ```javascript
  // FORBIDDEN:
  const saveConversation = (conversationId) => {};
  items.map((item) => item.id);

  // PREFERRED:
  function saveConversation(conversationId) {}
  function getItemId(item) { return item.id; }
  items.map(getItemId);
  ```
  *Reason:* Traditional named functions provide readable stack traces in crash dumps and developer tools, have clear hoisting semantics, avoid lexical `this` confusion, and maintain structural consistency with enterprise languages like Java.
* **No Immediately Invoked Function Expressions (IIFEs):** `(function() {})()` is not permitted. Declare a named function and invoke it explicitly.
* **No Function Expressions Assigned to Variables:** Variable-assigned function expressions (`var foo = function() {}` or `const bar = function() {}`) are prohibited; use named function declarations instead.
* **No `.bind()`:** Never use `Function.prototype.bind()`. Pass context or parameters explicitly. *(Intentional SQL.js driver exception: `stmt.bind(params)` in `projectKnowledge.js` is an external database driver parameter binding method, not JavaScript function binding).*
* **No `class` Keyword:** Object factories, prototypes, and plain object literals are used instead of ES classes.
* **No JSDoc `@param` / `@returns` / `@type` tags:** Function contracts use concise plain-text docstrings directly above the matching function declaration (enforced via the `local/no-jsdoc-tags` ESLint rule).
* **SRP & Open/Closed Structure:** Keep one primary function per file by default (at most 2–3 small, tightly coupled private helpers), use uppercase section banners (`// ==========================================`), clean two-letter module alias imports (`import * as xx from '...'`) without shadowing, and data-driven route/tool registries instead of expanding `if / else` chains.

### 🏷️ 4. Variables, Loops, and Comments
* **Descriptive Variables:** Always use meaningful variable names (`conversation`, `selectedModel`, `providerConfig`, `workspaceFolder`) instead of opaque identifiers (`a`, `b`, `tmp`, `obj`).
* **Focused Functions:** Keep functions small and focused on a single responsibility. Prefer multiple small functions over one giant monolithic function.
* **Readable Loops:** Prefer standard `for` loops whenever readability is clearer. Do not replace straightforward procedural loops with convoluted functional chains without reason.
* **Intentional Comments:** Write comments only when they explain **WHY**, not **WHAT**. Avoid stating the obvious.

### 🌐 5. Asynchronous Programming & Browser Standards
* **Promises & Async/Await:** Use Promises and `async`/`await` when asynchronous operations exist to avoid callback hell. Do not mark functions `async` unless asynchronous operations actually occur within them.
* **`Promise.all` Execution:** Use `Promise.all()` exclusively when independent asynchronous operations can safely execute concurrently (such as parallel file reads, loading settings, and discovering models).
* **Standard Browser APIs:** When writing webview code (`src/UI/`), always prefer standard browser JavaScript (`fetch()`, `localStorage`, `sessionStorage`, `requestAnimationFrame()`, `setTimeout()`, Canvas, DOM APIs, `Map`, `Set`) rather than external frameworks or heavy libraries.

### 🛡️ 6. Zero Swallowed Errors Policy
* **No Empty Catch Blocks:** Empty `catch (_) {}` or `catch (err) {}` blocks that silently swallow exceptions are strictly forbidden.
* **Contextual Subsystem Logging:** Every catch block must record diagnostic context using standardized subsystem tags:
  * `[EXTENSION]`: Extension lifecycle, activation, and HTML rendering errors.
  * `[AGENT_LOOP]`: Model streaming, iteration limits, and loop failures.
  * `[TOOL_EXEC]`: Tool parameter parsing, execution, or file system errors.
  * `[TERMINAL]`: Shell process spawns, streams, and interrupt errors.
  * `[MCP]`: JSON-RPC protocol, client transport, and Python venv errors.
  * `[MEDIA]`: Image/video endpoint routing and extraction errors.
  * `[TRACE]`: Trace recording and disk persistence errors.

### 🏗️ 7. 3-Tier Backend & 2-Tier Frontend Modular Architecture
The repository enforces strict physical and logical separation between the Backend Extension Host (`src/extension/`) and Frontend Webview (`src/UI/`):

1. **Strict Separation of Concerns:**
   * `src/UI/`: Frontend Webview ES modules (`main.js`), modular feature stylesheets (`styles/base/` + `styles/<feature>/`), and UI `controller/` → `manager/` layers. Zero VS Code API imports and zero persistence `repository/` layer.
   * `src/extension/`: Backend Extension Host logic (`main/`, `controller/<feature>/`, `manager/<feature>/`, `repository/<feature>/`, `agents/<domain>/`, `context/<domain>/`, `execution/`, `mcp/`, `media/`, `providers/`, `tools/<category>/`). Zero DOM / browser API usage.
2. **Backend 3-Tier Flow (`Controller → Manager → Repository`):**
   * **Controllers (`src/extension/controller/<feature>/` + `UI-controller.js` + `controller/ipc/routeRegistry.js`):** Pure Open/Closed IPC routers that unwrap message payloads and delegate immediately. Strictly zero business logic and zero persistence calls.
   * **Managers (`src/extension/manager/<feature>/`):** Pure functional domain business logic, streaming orchestration, validation, and cross-repository coordination.
   * **Repositories (`src/extension/repository/<feature>/`):** Pure disk, SQLite, JSON config, and `globalState` / `secrets` storage modules.
3. **Frontend 2-Tier Flow (`Controller → Manager`) & Modular CSS:**
   * **Bootstrap (`src/UI/main.js`):** Single ES module entry wiring controllers, panels, shortcuts, and theme state.
   * **Controllers (`src/UI/controller/` + `controller/ipc/hostMessageRouter.js`):** Pure `window.addEventListener("message")` & Open/Closed message/shortcut routers with zero business logic.
   * **Managers (`src/UI/manager/<feature>/`):** Modular UI state, DOM card renderers, media controls, and `postMessage` emitters.
   * **Modular CSS (`src/UI/styles/base/` + `src/UI/styles/<feature>/`):** 15 single-feature stylesheets cleanly isolated from the shared reset and theme variables.
4. **Core Subsystems (`agents/`, `context/`, `tools/`):**
   * `src/extension/agents/{config,orchestration,prompt,state,subagents}/` coordinates the finite state machine, prompt builder, and subagent workers.
   * `src/extension/context/{compaction,knowledge,planning,session,workspace}/` manages unified 4-stage wire compaction (`buildWireMessages.js`), SQLite indexing (`projectKnowledge.js`), planning, session state, and workspace/git intelligence.
   * `src/extension/tools/{browser,fs,interaction,media,planning,registry,search,shared,subagent,terminal,utility}/` organizes tool implementations into single-purpose category modules.
5. **Anti-Collision Namespacing:**
   * Isolate command names (`coderun.*`), view container IDs, terminal session names (`CodeRun(main)` and `CodeRun(BG)`), and storage under `context.globalStorageUri`.

### 🔒 8. Operational Boundaries & Quality Gates
* **Session Ownership:** Agent state, permissions, terminals, diffs, checkpoints, and traces are strictly isolated per conversation/session ID.
* **Quality Gates:** Every commit must pass:
  1. `node --check <file>`: Strict JavaScript syntax verification.
  2. `npm run lint`: ESLint with custom AST rules (`local/no-jsdoc-tags`, no arrows, no anonymous functions, no `class`, no `.bind()`, no empty catches) enforcing **0 errors**.
  3. `npm test`: Full adversarial regression suite with **all 137 test groups passing cleanly across 22 unit suites** (+ **4 standalone integration specs** in `test/integration/`, including the **5-group MCP integration suite**, and zero-loss dedupe dry-run verification via `node scripts/verifyChatDedupeDryRun.js`).

---

## 🌟 Key Highlights & Features

### 🤖 Multi-Provider Model Orchestration
*   **8 Native Providers Supported:** Ollama, OpenAI, Anthropic Claude, Google Gemini, Groq, OpenRouter, xAI (Grok), and custom OpenAI Compatible endpoints.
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
*   **API Type Selection:** Custom compatible providers support setting the underlying **API Type** (**OpenAI Compatible**, **Anthropic Compatible**, or **Google Gemini Compatible**) to correctly format request bodies, endpoint paths, and API headers.
*   **Cloudflare Workers AI Support:** Dynamically parses Cloudflare base URLs to extract your Account ID and retrieve model lists using Cloudflare's search API.
*   **Google Gemini Protobuf & Schema Sanitization:** Automatic schema normalization recursively strips unsupported JSON Schema keywords (`additionalProperties`, `$schema`, `title`, `$defs`, `definitions`) before submitting to Gemini endpoints, preventing HTTP 400 rejection on complex schemas (such as Puppeteer browser tools). Automatically normalizes model names to prevent HTTP 404 lookup failures.

### 🎙️ Opt-In On-Device Voice Dictation (STT) & OS TTS
*   **Disabled by Default on Fresh Installs:** Both `coderun.enableStt` and `coderun.preloadDictationModel` default to `false` so new installs never initialize Foundry Local into RAM, never prompt unexpectedly, and keep the chat microphone button (`.cr-mic-btn`) hidden until enabled.
*   **Explicit Download Consent & Resource Awareness:** Enabling **Enable Voice Input (On-Device STT)** in Settings reveals the microphone button and displays hardware impact (`Nemotron 3.5 ASR 0.6B`, ~600 MB disk download, local RAM and CPU/GPU usage). Downloading the model requires explicit confirmation (**Download (Default)**, **Choose Folder & Download**, or **Not Now**) and never runs silently.
*   **Local Streaming Runtime & Immediate RAM Unload:** When enabled, audio is captured by the extension host and streamed to Foundry Local without cloud transcription APIs. Disabling `enableStt` immediately stops any active session and calls `disposeDictationRuntime()` to free RAM; enabling `coderun.preloadDictationModel` optionally preloads an already-cached model at startup.
*   **Storage Isolation & Pre-Downloaded Assets:** Foundry's model cache is isolated under VS Code `globalStorageUri/dictation-models/`, or you can point `coderun.dictationModelPath` at existing pre-downloaded Nemotron assets. (Requires Node.js 20+ extension host runtime.)

### 💻 Interactive Terminal Execution & Dual Terminal Architecture
*   **Dual Dedicated Terminal Sessions per Chat:** Every chat maintains two isolated, visible VS Code terminal sessions:
    *   **`CodeRun(main)`**: Dedicated direct/foreground terminal executing standard CLI commands, tests, builds, and interactive REPLs with real-time output streaming.
    *   **`CodeRun(BG)`**: Dedicated background terminal running persistent dev servers (`npm run dev`, `vite`, `python -m http.server`, daemons) with real-time output streaming and automatic localhost URL/port sniffing.
*   **Full Interactive Session Lifecycle:** Launch interactive REPLs (Node, Python, Ruby, MySQL, npm init, etc.) with `run_terminal` (`interactive: true`).
*   **Live Keystroke Delivery:** Send commands and inputs dynamically to active sessions using `terminal_input`, with clean multi-line and escape character normalization.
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
*   **Smart Prompt Detection:** Accurately detects interactive question prompts (e.g. `(y/N)`, `Password:`, `>>>`) while filtering out standard idle shell prompts (`PS ...>`, `user@host:~$`).
*   **ANSI Escape Cleaning:** All ANSI escape sequences, OSC markers, and VS Code shell integration codes are stripped before rendering.

### 📋 Real-Time Checklist & Todo Tracking
*   **Cognitive Brain/Body Architecture:** The LLM serves as the cognitive brain creating and updating plans; the runtime faithfully tracks and renders progress.
*   **Live Progress Bar:** The composer displays a live `Todos (X/Y)` bar reflecting in-progress `[/]` and completed `[x]` tasks as each step finishes.
*   **Graceful Auto-Hide on Completion:** When all tasks finish (`Todos (13/13) ✓`), the panel confirms completion and smoothly fades out after 5 seconds to keep the workspace clean.
*   **Collapsible & Inspectable:** Click the Todos header anytime to expand and review all checklist steps.

### 💬 Interactive User Questions (`ask_question`)
*   **Proactive Clarification Prompts:** When encountering ambiguous architectural decisions or missing configuration values, CodeRun pauses and presents interactive question banners directly in the chat.
*   **Clickable Option Chips & Write-In:** Choose from pre-configured single or multi-select chips with real-time visual selection indicators, or type custom freeform answers.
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
    *   Maintains a WebAssembly-based SQLite database (`index.db`) powered by `sql.js` in `globalStorageUri/projects/<Name_Hash>/` tracking indexed files, text chunks, metadata, and parsed symbols.
    *   **`query_project_db` Tool:** Allows executing read-only `SELECT` SQL queries against this local database (strictly rejects any mutation statements like `INSERT`, `UPDATE`, `DELETE`, `DROP`).

### 🛡️ Clean Error Boundary & Dynamic Auto-Sizing
*   **Dynamic Card Sizing:** Error notification cards automatically adapt their height and width to fit the exact volume of text and diagnostic details without awkward clipping.
*   **Complete Boundary Containment:** Long uninterrupted URLs (e.g. Google API rate limit links, stack traces) and JSON payloads wrap cleanly using `overflow-wrap: anywhere` and `word-break: break-word`, preventing text from spilling outside the red card boundaries.
*   **Top-Aligned Status Icons:** The error icon is neatly pinned to the top-left of multi-line error blocks rather than floating vertically in the center.
*   **Deduplicated Error Pipeline:** Webview error handling unifies internal agent loop events and terminal stream failures, stripping redundant `"Error: "` prefixes and preventing duplicate stacked error cards.

### 🔍 Diff Management & Approval Pipeline
*   **Granular Tool Permission Gating:** Sensitive filesystem and execution tools (`read_file`, `read_file_lines`, `create_folder`, `write_file`, `edit_file`, `patch_file`, `delete_file`, `delete_folder`, `run_terminal`, `terminal_input`) require explicit user confirmation before executing.
*   **Centralized Single-Line Confirmation Bar:** Permission actions (`Allow`, `Deny`, `Always Allow`, `Always Deny`) are cleanly anchored in a single, non-wrapping row within the sticky controls panel above the chat input. Designed with a cohesive Blue & Red palette with crisp white typography, matching the active Send button (`#0e639c`) and Stop button (`#d43d36`) aesthetics and hover border-highlights.
*   **Clean Dropdown Tool Cards:** Embedded tool cards display tool inputs and parameters cleanly with an active "Permission Required" status badge, automatically updating to `✓ Allowed` or `✗ Denied` once resolved without redundant nested buttons.
*   **SHA-256 Optimistic Concurrency:** Stages proposed file changes in memory with baseline SHA-256 hashing to prevent overwriting external disk edits.
*   **Auto-Open Inline Webview Diffs:** Diffs (`<details class="cr-diff-details">`) open by default during permission checks and tool executions so users immediately review file changes before approving/rejecting, automatically collapsing upon resolution.
*   **Side-by-Side Editor:** Inspect additions (green) and deletions (red) directly inside chat cards or launch native side-by-side VS Code diff editors.
*   **Single-Click Batch Operations:** Accept or reject individual diffs or click **Accept All** / **Reject All** in the agent controls bar.

### ↩️ Database-Backed Snapshots & Checkpoints
*   **SQLite-Powered Snapshots:** Snapshots files into a local SQLite database (`index.db`) before any mutation.
*   **Single-Click Undo:** Real-time **Undo** buttons appear directly under assistant responses for instant rollback.
*   **Command Palette Integration:** Run `CodeRun: Undo Last Edit` at any time.

### 📦 Unified Non-Destructive Context Compaction & Checkpoint Cards
*   **Non-Destructive Compaction & Chat Persistence:** Compaction changes only the outbound model projection; after successful storage writes, the stored transcript retains prompts, tool calls and arguments, tool results, diffs, permission states, and media references. Large tool text is stored in content-addressed blobs, while screenshot/image files live separately under `globalStorageUri/media/`. UI history and model context are different: compaction may replace old details in the model request with summaries or recall pointers, and older tool output can be fetched with `recall_tool_result`. External tool blobs are SHA-256 checked when read, and blob GC stops if it cannot verify chat references; missing or corrupted blobs fail model hydration explicitly rather than silently sending only a preview. Deleted or corrupted media cannot be reconstructed.
*   **External Frontier Storage (`coderun_compaction_checkpoints`):** Compaction checkpoints and monotonic stage frontiers persist separately from conversation messages and render via non-destructive checkpoint banners (`isV2` / legacy compatibility).
*   **Single-Pipeline Projection, Turn-Boundary Auto-Compaction (`>= 80%`) & Emergency Stage 6 Guard (`>= 92%`):** Every request routes through one unified `buildWireMessages` + `sanitizeProviderWireWithMap` pipeline (`promptBuilder.js`). Below `80%` with no active compaction checkpoint, messages stay uncompacted while still enforcing provider wire sanitization (`strict9` tool IDs, user-turn alternation merges, internal-key stripping). Automatic compaction down to `50%` runs on manual **Compact** or idle turn boundaries (`>= 80%`), active running loops use a `92%` emergency guard (preserving active runtime notices via `finally`-scoped tracking across overflow/vision retries), and **Stage 6 Emergency Tail Compaction** can cap oversized tail tool outputs with `recall_tool_result(seq=...)` stubs or raise an actionable `BUDGET_IMPOSSIBLE` UI error if fixed system/goal context alone exceeds `effectiveInputLimit`.
*   **Adaptive Per-Chat Atomic Storage, `jsonl_v1` & External Blobs (`>= 64 KB`):** Beyond the compact inline threshold (`2.5 MB`), `conversationStorageAdapter.js`, `jsonlChatStore.js`, and `toolBlobStore.js` store each conversation atomically in append-only **`jsonl_v1`** (`.jsonl` + v2 `.idx.json` manifest with 512-entry index pages + `.head.json` + `.meta.json`), externalizing eligible tool text outputs of at least `64 KB` into content-addressed `blobs/<sha256>.txt`. Legacy v1 indexes are streamed into v2 pages; missing or stale indexes are rebuilt page-by-page. Legacy `.json` first-open windows and lazy migrations use streaming reads, with migrations retaining the source until backup and JSONL verification succeed. New threshold-triggered offloads verify the serialized JSONL payload before clearing inline history; blob reads validate stored hashes, and blob GC scans payloads under a write barrier before deletion.
*   **Reels-Style Bidirectional Sliding Window (bounded chat UI caches):** Designed so `512 MB+` and multi-thousand-step conversations open quickly and scroll smoothly without manual "Load more" buttons or full-file V8 string parses. The configured webview cache/window limits bound retained chat data; they are not a hard cap on total extension or VS Code process RAM:
    *   **Direct Load Gate (`<= 4 MB` & `<= 60` messages):** Small chats (`coderun.storage.directLoadMaxBytes`: `4194304`, `coderun.storage.directLoadMaxMessages`: `60`) open directly in one pass.
    *   **Auto-Windowed Trailing Slice:** Chats above `4 MB` or `60` messages open immediately to the trailing **`36` steps** (`<= 4 MB` initial payload) on safe user/assistant step boundaries (handling both multi-turn threads and long single-turn runs cleanly).
    *   **Bidirectional Scroll & Opposite-End Eviction (`<= 8 MB` / `60` Steps Cap):** Scrolling near the top or bottom `340px` edge automatically fetches `18`-step slices from `.idx.json` byte offsets (using exact-position + exact-`seq` anchor matching via `resolveWindowAnchorIndex.js` so interleaved sequences never stall). Whenever mounted DOM chunks exceed **`8 MB` (`8388608` bytes) or `60` steps**, the opposite end is offloaded back to `~5.75 MB` / `42` steps with height-preserving spacers (never evicting while streaming or on uncommitted `seq === 0` entries); clicking scroll-to-bottom or sending a message jumps back to the live tail (`jumpToLatest`).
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
*   **Reliable Lifecycle Transitions:** Every tool follows the exact lifecycle: PENDING → WAITING_FOR_PERMISSION → RUNNING → COMPLETED/FAILED/CANCELLED. No tool card remains stuck in RUNNING.
*   **Provider-Compatible Card Linking:** Cards are stored under multiple key aliases (toolCallId, index key, toolName key), ensuring `tool_result` events find the correct card regardless of whether the LLM provider emits tool call IDs or not.
*   **Backwards DOM Fallback:** When lookup keys fail, the DOM search iterates backwards to find the most recently created card — fixing issues where multiple calls of the same tool (e.g., two `update_plan` invocations) would update the wrong card.

### 📊 Monotonic Token Tracking & Context Budgeting
*   **Monotonic Cumulative Token Accumulation:** Token counts strictly accumulate across all conversational turns and tool iterations. Total Consumed never decrements or resets when continuing conversations.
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
*   **Browser tool setup:** On first activation, CodeRun enables `workbench.browser.enableChatTools` only when unset; it does not change VS Code's global tool-approval policy. `chat.tools.global.autoApprove` is a boolean affecting ordinary tool approvals across all workspaces. Enabling it does not bypass the explicit **Share with Agent** consent for user-owned tabs or organization policy. CodeRun's own dangerous-action permissions continue to apply.
*   **10 Integrated Browser Tools:**
    *   `openBrowserPage` (`open_browser_page`, `open_browser`): Open a URL or tab in the integrated browser with reuse support.
    *   `readPage` (`read_page`, `read_browser`): Read rendered DOM content, visible text, form inputs, button states, and console logs.
    *   `clickElement` (`click_element`, `browser_click`): Click buttons, links, dropdowns, and form targets using numeric element references (`ref`) or CSS selectors.
    *   `typeInPage` (`type_in_page`, `browser_type`): Type strings into input fields or textareas with optional auto-submission (`submit: true`).
    *   `navigatePage` (`navigate_page`, `browser_navigate`): Navigate the browser tab directly to new URLs or routes within an active session.
    *   `screenshotPage` (`screenshot_page`, `browser_screenshot`): Capture visual PNG screenshots of the current integrated browser tab.
    *   `hoverElement` (`hover_element`): Hover over elements to trigger CSS hover effects, tooltips, and flyout submenus.
    *   `dragElement` (`drag_element`): Drag elements from a source coordinate/ref to a target coordinate/ref.
    *   `handleDialog` (`handle_dialog`): Accept or dismiss native alert, confirm, or prompt JavaScript popups.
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
*   **Custom & Agent-Managed MCP Servers:** Register custom stdio, SSE, or HTTP MCP servers from the MCP UI panel, or let the agent inspect, verify packages (`check_mcp_package`), ask scope & permission (`install_mcp_package` global vs isolated), connect (`add_mcp_server`), list (`list_mcp_servers`), and remove (`remove_mcp_server`) servers dynamically.

### 🤖 Autonomous Subagent Workers & Multi-Agent Delegation
*   **Hierarchical Task Delegation:** Spawn child AI agents with `spawn_subagent` to tackle independent subtasks (architecture planning, code generation, test verification, security review) concurrently or synchronously.
*   **Dual Execution Modes:**
    *   `sync` / `parallel` / `async`: Launches subagents in the background non-blocking, immediately returning confirmation while the child agent works in parallel with the main agent. The main agent can concurrently run terminal commands or perform inspections while the subagent runs.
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
    *   **"Copy URL" Button:** Copies the resource URI or path directly to your clipboard for quick sharing.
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
| **Modular Engine Architecture** | Decomposed runtime across 7 specialized engines (Context, Delegation, Tool Execution, Media, Decision, ContextBuilder, StateMachine) | ✅ **Failure Containment** reducing agentLoop by 50% to a pure coordinator |
| **Multi-Provider Support** | Modular provider adapters in `src/extension/providers/` with unified normalization & streaming | **8 Providers** (Ollama, Gemini, OpenAI, Claude, Groq, OpenRouter, xAI, Custom) |
| **100% Free & Local (Ollama)** | Native Ollama streaming adapter with model context length discovery | ✅ **Native** streaming, vision & context autodiscovery |
| **Transparent User Sandbox** | Dedicated user sandbox directory (`~/.coderun/sandbox/`) with automatic CWD sync | ✅ **Native** isolated execution without polluting workspace git repo |
| **On-Install Browser & Puppeteer MCP** | Embedded browser discovery in `src/extension/mcp/mcpManager.js` + Puppeteer MCP server | ✅ **Auto-detects Chrome/Edge/Brave** or installs Chromium with screenshot capture |
| **Persistent Memory Graph MCP** | Built-in `memory` preset launching `@modelcontextprotocol/server-memory` (`src/extension/mcp/mcpManager.js`) | ✅ **Pre-configured built-in catalog** for cross-session entity & relation tracking |
| **Media Model Routing & Persistence** | Dual-strategy classifier in `src/extension/providers/modelClassifier.js` + `src/extension/media/mediaManager.js` | ✅ **Automatic routing** to `/v1/images/generations` and `/v1/videos` with persistent disk storage in VS Code `globalStorage` |
| **Non-Destructive 4-Stage Compaction** | Pure wire projection engine (`src/extension/context/compaction/`) + external `coderun_compaction_checkpoints` | ✅ Stored history is not compacted in place; outbound model context is selectively summarized at 80% idle / 92% in-loop emergency toward a 50% target |
| **Tool Outcome Fidelity & Recall** | Explicit `outcomeStatus` classifier (`toolOutcomeClassifier.js`) + `recall_tool_result` snapshot lookup | ✅ **Lossless Audit** Denials, stops, cancellations, errors & write diffs preserved verbatim with on-demand recall |
| **Local SQLite Codebase Index** | Embedded SQL.js database (`src/extension/context/knowledge/projectKnowledge.js`) with serialized disk persistence | ✅ **Embedded SQL.js** for fast local symbol & file indexing with zero cloud upload |
| **Interactive Terminal REPLs** | VS Code Terminal API bridge with shell integration & prompt detection (`src/extension/tools/terminalManager.js`) | ✅ **Full lifecycle** (`terminal_input`, prompt detection, `stop_terminal` Ctrl+C) |
| **Dynamic Card Error Containment** | Dynamic card sizing & auto-wrapping CSS (`overflow-wrap: anywhere`) | ✅ **Auto-wrapping & no boundary overflow** on long uninterrupted URLs and JSON payloads |
| **Monotonic Token Tracking & Budget Guard** | Cumulative session usage tracking (`tokenManager.js`) + calibrated estimator & overflow retry (`contextBudgetGuard.js`) | ✅ **Clean Session Info metrics** (`prompt_tokens + completion_tokens`, Requests, Duration, Compact) with hidden context bar UI, 80% idle / 92% emergency limits & atomic >2.5 MB chat offload |
| **Interactive User Questions** | Session-isolated question lifecycle manager (`src/extension/tools/questionManager.js`) | ✅ **`ask_question` with interactive option chips & custom write-in** |
| **Model-Initiated OS Voice Output (TTS)** | OS built-in sequential speech queue (`src/extension/manager/ttsManager.js`) + `speak` tool | ✅ **Proactive conversational voice updates (`speak`)** mid-iteration & at completion, with **`AGENT SPEAKING`** Mute/Stop banner above chat input |
| **Native VS Code LSP & Diagnostics** | Language Server Protocol integration in `src/extension/tools/tools.js` & `src/extension/execution/reviewEngine.js` | ✅ **Native LSP** (`get_definition`, `find_references`, `document_symbols`) + live compiler diagnostic self-healing |
| **Zero-Latency Reasoning & UI State** | Synchronous thinking stream & persistent user toggles in `src/UI/manager/chats/chatStreamEngine.js` | ✅ **Instant auto-scroll** for reasoning models + dropdown state preservation + non-blocking startup hydration |
| **Non-Blocking Startup & Two-Phase Chat Loading** | Immediate webview mount (`extension.js`), concurrent bootstrap + `SecretStorage` 2.5s timeout & legacy key migration, enriched `.meta.json` sidecars + on-demand single-chat hydration (`conversationStorageAdapter.js`, `chatBootstrapService.js`) | ✅ **~98% smaller initial IPC** loading summaries + active chat + `subagentCounts` together with overwrite-safe `isSummaryOnly` guards & deferred >32 KB collapsed tool bodies |
| **Opt-In On-Device STT & Responsive Overlay Sidebar** | Consent-gated STT (`sttControlService.js`, `enableStt: false` default, immediate RAM unload) & capture-phase narrow-drawer dismiss (`sidebarThreads.js`) | ✅ **Zero idle RAM & hidden mic** until opted in; `<= 520px` overlay sidebar closes on chat-area click while wide mode stays pinned |
| **Autonomous Subagent Workers** | Hierarchical subagent runner in `src/extension/agents/subagents/subagentManager.js` with dedicated tools | ✅ **Background (`sync`) & Synchronous (`wait`) delegation** with checkpoints, undo reflection & dedicated 🤖 settings |
| **Reels-Style Sliding Window & `jsonl_v1` Storage** | Indexed `jsonl_v1` + `blobs/` (`>= 64 KB`), `4 MB` / `60` direct gate, auto `18`-step scroll paging, `8 MB` / `60`-step eviction (steady `~5.75 MB` / `42` steps), `<= 2` / `<= 10 MB` LRU cache, and snapshot-backed `O(Active)` LLM tail hydration | ✅ **Bounded Chat UI Caches** Handles large chats with exact-anchor scroll recovery & `recall_tool_result`; limits are not a process-wide RAM cap |
| **Adversarial & Integration Tests** | Modular unit & integration test harness (`test/runAllTests.js`, `test/unit/`, `test/integration/`) + `scripts/verifyChatDedupeDryRun.js` with 0 external dependencies | ✅ **137 Test Groups across 22 unit suites** (+4 standalone integration specs including the **5-group MCP suite** & live dry-run audit) |


---

## 🧰 Complete Tool Matrix (55 Core, Browser & MCP Tools)

CodeRun exposes **55 registered tools** organized across **10 operational categories** (`query_project_db` is internal/hidden, and `generate_image`/`generate_video` are filtered out for chat-only models). Heavy index operations (such as SQLite indexing) run deterministically in the background.

| Category | Tool | Description | Dangerous / Permissions |
| :--- | :--- | :--- | :--- |
| **📁 File Operations** | `read_file` | Read complete file contents at a relative path or inside sandbox | ⚠️ Yes |
| | `read_file_lines` (`read_lines`, `read_file_range`) | Read a 1-based inclusive line range from a file (defaults to 200 lines; max 500 lines per call) | ⚠️ Yes |
| | `write_file` | Create or overwrite a file with full diff preview | ⚠️ Yes |
| | `edit_file` | Find and replace a single exact string occurrence | ⚠️ Yes |
| | `patch_file` | Apply multiple search-and-replace edit blocks | ⚠️ Yes |
| | `delete_file` | Permanently delete a specified file | ⚠️ Yes |
| | `create_folder` | Create directory structure including parents | ⚠️ Yes |
| | `delete_folder` | Recursively delete a directory and its contents | ⚠️ Yes |
| | `list_directory` | List folder contents with recursive depth controls | No |
| | `get_file_info` | Get file metadata (size, lines, modified date, MIME) | No |
| **🔍 Search & Navigation** | `search_files` | Find files matching glob patterns (e.g. `*.js`, `src/**`) | No |
| | `find_in_files` | Search workspace file contents for text queries | No |
| | `list_symbols` | Parse classes, functions, and symbols with line numbers | No |
| | `get_definition` | Native VS Code LSP: Jump directly to symbol definition | No |
| | `find_references` | Native VS Code LSP: Find all references and call sites | No |
| | `document_symbols` | Native VS Code LSP: Extract complete file symbol hierarchy | No |
| **💻 Terminal Execution** | `run_terminal` | Execute shell commands in VS Code terminal (`CodeRun(main)` or background `CodeRun(BG)` with auto CWD sync for sandbox) | ⚠️ Yes |
| | `terminal_input` | Send input to an active interactive terminal session / REPL | ⚠️ Yes |
| | `stop_terminal` | Send `Ctrl+C` interrupt to abort a running command (`target: 'foreground' \| 'background' \| 'all'`) | No |
| | `check_terminal_state` | Inspect command execution state, exit code (`exit_code_zero`), output, and working directory of main or background terminal | No |
| **🌐 VS Code Integrated Browser** | `openBrowserPage` (`open_browser_page`) | Open a URL in VS Code's integrated browser, or connect to a tab explicitly shared with the agent | No |
| | `readPage` (`read_page`) | Read rendered page text, DOM elements, and console errors/warnings | No |
| | `clickElement` (`click_element`) | Click an element by numeric element ref or CSS selector | ⚠️ Yes |
| | `typeInPage` (`type_in_page`) | Type text into an input field or textarea with optional `submit` | ⚠️ Yes |
| | `navigatePage` (`navigate_page`) | Navigate active integrated browser tab directly to a new URL | ⚠️ Yes |
| | `selectOption` (`select_option`) | Select an option cleanly on a `<select>` element in the active integrated browser tab with DOM verification | ⚠️ Yes |
| | `screenshotPage` (`screenshot_page`) | Capture a visual PNG screenshot of the current browser tab | No |
| | `hoverElement` (`hover_element`) | Hover over an element to reveal tooltips or flyout submenus | No |
| | `dragElement` (`drag_element`) | Drag an element from source to target coordinates or refs | ⚠️ Yes |
| | `handleDialog` (`handle_dialog`) | Accept or dismiss JavaScript alert/confirm/prompt dialogs | ⚠️ Yes |
| | `runPlaywrightCode` (`run_playwright_code`) | Execute multi-step Playwright automation scripts on the shared tab | ⚠️ Yes |
| **💬 Interaction** | `ask_question` | Ask user clarification questions with clickable choice chips or custom write-in | No |
| | `speak` | Proactively speak a natural conversational update aloud via OS built-in TTS (non-blocking FIFO queue) | No |
| **📋 Planning & Progress** | `create_plan` | Initialize a structured task checklist | No |
| | `update_plan` | Update task statuses (`[ ]` pending, `[/]` in progress, `[x]` done) | No |
| **🤖 Subagents** | `spawn_subagent` | Launch an autonomous child agent in `sync` (background) or `wait` mode | ⚠️ Yes |
| | `subagent_status` | Inspect a child subagent's state, progress, and files read/modified | No |
| | `subagents_list` | List all active and completed child subagents in the session | No |
| | `stop_subagent` | Terminate a running or paused child subagent cleanly | ⚠️ Yes |
| | `wait_for_subagent` | Await an async background subagent until terminal completion | No |
| | `pause_subagent` | Temporarily suspend a running child subagent at the next iteration boundary | No |
| | `resume_subagent` | Resume execution of a suspended child subagent | No |
| | `subagent_response` | Received subagent execution response and results | No |
| **🎨 Media Generation** | `generate_image` | Generate images via `/v1/images/generations` and save to persistent storage | No |
| | `generate_video` | Generate videos via `/v1/videos` and save to persistent storage | No |
| **🌐 Utilities & Web** | `web_request` | Perform HTTP requests (GET, POST, PUT, DELETE) | No |
| | `get_current_datetime` | Retrieve current date and time in ISO format | No |
| **📦 Utilities & Sandbox** | `sandbox` | Inspect, list, or clean the transparent user sandbox directory (`~/.coderun/sandbox/`) | No |
| **🔌 MCP Management** | `add_mcp_server` | Add, persist, and connect a stdio, SSE, or HTTP MCP server | ⚠️ Yes |
| | `list_mcp_servers` | List all configured MCP servers, status, and tools (secrets masked) | No |
| | `check_mcp_package` | Read-only preflight check for local/global/PyPI/npm MCP packages | No |
| | `install_mcp_package` | Install a missing Python or npm MCP package (`global` or `isolated` with user confirmation) | ⚠️ Yes |
| | `remove_mcp_server` | Stop and remove a custom MCP server configuration | ⚠️ Yes |
| **📜 History Recall** | `recall_tool_result` | Retrieve full uncompacted historical tool output by message `seq` or `tool_call_id` (`startChar`/`endChar` range) | No |
| **🗄️ Database** | `query_project_db` | Execute safe read-only SQL queries on the project knowledge database | No |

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
| **OpenAI Compatible** | Custom | Optional | ✅ `image_url` Blocks | LM Studio, vLLM, LocalAI, Cloudflare |

> [!TIP]
> **Ollama Local Context Requirement (`>= 64K`):** CodeRun includes built-in tool schemas and connected MCP server schemas in every agent request (plus output headroom). If using local **Ollama**, configure Ollama's context window to **at least `64K` (`65536` tokens)** (set *Context Length* in Ollama Desktop Settings or `OLLAMA_CONTEXT_LENGTH=65536` and match `coderun.ollama.numCtx` in VS Code Settings). Smaller default windows like `4K`/`8K`/`16K` can overflow on Turn 1 when MCP tools are enabled.

---

## 🚀 Quick Start

### 1. Installation
Install **"CodeRun AI Agent"** via the Extensions view (`Ctrl+Shift+X`) in VS Code, or install it using the command-line interface:
```bash
code --install-extension Bala-Siva-Ganesh.ai-agent
# Or install from local VSIX:
code --install-extension ai-agent-1.9.7.vsix
```

### 2. Development Setup (From Source)
```bash
# Clone the repository
git clone https://github.com/nbsgr/coderun-agent.git
cd coderun-agent

# Install dependencies
npm install

# Run lint, complete adversarial suite (137 groups across 22 suites), MCP integration suite, and dry-run audit
npm run lint
npm test
node test/integration/mcpIntegration.test.js
node scripts/verifyChatDedupeDryRun.js
node scripts/compareCompactionEngines.js

# Launch Extension Host in VS Code: Press F5
```

### 3. Basic Configuration
1. Open the CodeRun panel by clicking the robot icon in the Activity Bar.
2. Click the **⚙️ Settings** button.
3. Select your desired **Provider** (e.g. Ollama, Gemini, OpenAI, Anthropic).
4. Enter the **Base URL** (or use defaults) and paste your **API Key**.
5. Click **Refresh Models** to fetch your model list.
6. Select a model and click **Save Settings**.

---

## 🧪 Adversarial & Integration Test Suites

CodeRun features a comprehensive modular test harness (`test/runAllTests.js` orchestrating **22 unit suites** in `test/unit/` covering **137 adversarial test groups**, plus **4 standalone integration specs** in `test/integration/`, including the **5-group MCP integration test suite**, and `scripts/verifyChatDedupeDryRun.js`) with **0 external dependencies**:
* Session isolation across terminal instances and permission choices.
* Concurrency protection via SHA-256 optimistic locking and hierarchical file locks.
* SSRF protection blocking all private and loopback subnets.
* Token and secret redaction (JWTs, API keys, database URLs, AWS credentials).
* Checkpoint restoration, directory tree preservation, and cross-session diff safety.
* Signal cancellation and max iterations lifecycle.
* Interactive command & REPL prompt detection across shells.
* Terminal tool execution approval, safe command policies, and interactive terminal lifecycle.
* MCP protocol handshake, dynamic tool discovery, permission authorization, and runtime tool execution.
* Historical tool result optimization, failure retention, mutation diff preservation, and active iteration raw output fidelity.
* Deterministic conversation compaction checkpoint resolution, tool argument mapping, complete response retention, and clean text boundaries.
* Interactive user questions (`ask_question`) lifecycle, option selection, write-in support, and session-isolated resolution.
* Subagent identity hierarchy, tool filtering, and recursive spawn prevention.
* Subagent state machine lifecycle transitions (running, paused, resumed, stopped, completed, failed).
* Checkpoint and diff attribution per agent ID, and targeted rollbacks.
* Unified subagent execution, permission prompting, and live diff lifecycle.
* Subagent diff permission prompts in ChatSpace & bi-directional approval synchronization.
* Subagent diff status persistence across storage and multi-view approval synchronization.
* Subagent checkpointing, diff undo actions (`↩ Undo`), and cross-session rollbacks.
* Bi-directional undone checkpoint status reflection (`✓ Restored`) across Agent Chat, Subagents view, and Subagent Traces.
* Fuzzy line matching for `edit_file` and `patch_file` resilient to indentation and line-ending variations.
* Compiler and LSP diagnostics integration.
* Background dev server port sniffing and daemon process lifecycle management.
* High-speed SQLite codebase search abstraction.
* Differentiated request timeouts for 10m local LLMs vs minimum 2m (`120,000 ms`) cloud endpoints (Vector 78).
* Dual dedicated terminal sessions (`CodeRun(main)` & `CodeRun(BG)`), distinct naming, lifecycle isolation, and selective stopping (Vector 79).
* Pure JavaScript Python MCP Manager, environment isolation, unbuffered stdio, and template assets (Vector 80).
* Calling model API animation & unified reasoning tokens contract (Vector 81).
* Universal provider reasoning deduplication, tool fallback & chronological DOM contract (Vector 82).
* Terminal execution integrity, stream tool buffering & redundant thought prevention (Vector 83).
* Model-driven interactivity & background decision contract (Vector 84).
* Terminal pager hang prevention, git pager suppression & model selection sync (Vector 85).
* check_terminal_state tool contract, main vs background introspection & exit code zero verification (Vector 86).
* Agent loop active input box animation (Copilot blue border flow) contract & state synchronization (Vector 87).
* Prompt builder orphan tool call sanitization, executionTrace path binding & message sequence integrity (Vector 88).
* VS Code integrated browser tools contract, schemas, alias execution & Puppeteer coexistence (Vector 89).
* Question timeout lifecycle, abort cleanup, diff timer cleanup & `msgList` tool-call safety (Vector 90).
* Single-layer browser permissions, CDP backend routing & first-install settings setup (Vector 91).
* `read_file_lines` line slicing, bounds & window caps, permission parity, compaction & UI card formatting (Vector 92).
* Customizable keyboard shortcuts manager, conflict detection, DOM action dispatch, `#rail-shortcuts` panel & persistence (Vector 93).
* On-device speech recognition permission & custom folder prompt when uncached, background RAM preload until VS Code closes, concurrent mic STT & shutdown offload (Vector 94).
* Health-check TTL caching, in-flight coalescing, active status-bar isolation, config-change filtering & dropdown refresh restraint (Vector 95).
* Selective OS built-in TTS (`speak` tool), sequential queue, `enableTts` prompt/tool filtering & top-of-input `AGENT SPEAKING` Mute/Stop UI (Vector 96).
* Atomic serialized `saveTraceToDisk` concurrency queue, Windows rename lock fallback, disk history preservation & `.corrupt-<timestamp>` backup (Vector 97).
* Top-level array `/models` endpoint support (`providerCompatible.js`) & saved compatible provider dashboard activation and dropdown reflection (Vector 98).
* VS Code browser resilience (omitting empty `pageId`, aria-ref propagation, locator error surfacing, snapshot budget capping) & accurate context-window limits, token estimation, pre-flight trimming, and real API request tracking (Vectors 91 & 99).
* End-to-end security boundaries (SSRF, canonical paths, media/web security), provider streaming unification, tool/diff/MCP hardening, agent/compaction/verification lifecycle, extension IPC, webview XSS/state isolation & clash-free shortcuts validation (Vectors 100–104).
* GlobalStorage schema v3 migration with atomic file backups, UI reload parity for tool outputs, diffs, permission cards, and relative media references, cold-reload orphan status reconciliation, MCP HTTP/SSE handshake & crash reconnect, sequential stateful-tool serialization, verified `selectOption` + `liveExecutionLedger` server counts, and extendable MRU sidebar layout (Vectors 106–114).
* Structured outcome classification (`outcomeStatus` + MCP `isError` + UTF-16 head/tail formatter), host-stamped monotonic `seq` + unique `<= 40`-char `tool_call_id` normalization, unified `providerCapsTable` + scaled reserves/clamped `max_tokens` + Ollama `/api/ps`, pure 4-stage frontier projection (`buildWireMessages` + `recall_tool_result`), and atomic per-chat `globalStorageUri/chats/` offload storage (PR A – PR C suites).
* Non-blocking activation & webview hydration, legacy `apiKey` migration to `SecretStorage` with timeout resilience, two-phase lazy chat loading with `isSummaryOnly` overwrite guards and bundled `subagentCounts`, opt-in STT (`enableStt: false` default, explicit consent, immediate RAM unload & hidden mic), and narrow-overlay sidebar click-outside dismiss vs wide-mode persistence (Vectors 115–117).
* **Chat Deduplication, Turn Windowing, `jsonl_v1` & External Blobs (Vector 118, Phase 2 & Phase 3):** Shared tool readers (`toolOutputReader.js`), Step-A strict-equality dedupe (`~43–75%` size reduction with preserved diffs), SHA-256 digest snapshot cache, host-authoritative delta sync & `truncateFromSeq` rewind protection, turn-boundary windowing (`compactedUpToSeq` immunity), `O(delta)` `.jsonl` + `.idx.json` append with crash index rebuild, `>= 64 KB` content-addressed `blobs/` with ref-counted GC, and `5,100`-message benchmark (`< 30ms` open/delta).
* **Reels-Style Bidirectional Sliding Window & Bounded Chat UI Caches (Phase 4):** `<= 4 MB` / `<= 60` direct-load gate vs single-turn (`94+` steps) & byte-cap auto-windowing, bidirectional `extractOlderJsonlWindow` / `extractNewerJsonlWindow` + `jumpToLatest`, non-monotonic/interleaved `seq` anchor resolution (`resolveWindowAnchorIndex.js`), DOM chunk partitioning & `> 8 MB` / `> 60`-step eviction down to `~5.75 MB` / `42` steps (streaming/uncommitted guards), and `<= 2` / `<= 10 MB` inactive Webview LRU cache eviction. These are chat-cache limits, not a process-wide RAM guarantee.
* **Long-Running Agentic Context & `O(Active)` Host Hydration (Phase 5):** Full-vs-tail `ledgerSnapshot` wire byte parity, giant single-turn `stepFoldSnapshot` incremental merging without marker duplication, `.idx.json` `readJsonlTailFromSeq` with opening-turn `includeSeqs` & pre-frontier blob skipping, `O(1)` disk `recall_tool_result` via `.idx.json` + `blobs/`, and safe marathon `immutableUiMessages` mirror pruning.
* **Chat Recovery & Provider Tool-Call Parsing:** Stream errors preserve partial assistant output and expose **Continue** / **Quit** controls. Continue resumes without adding a user bubble; windowed and offloaded chats hydrate authoritative history. Mercury inline tool markup is parsed across stream chunks and validated before the normal tool permission flow.
* **Standalone Integration Specs (`test/integration/`):**
  * `mcpIntegration.test.js` (**5 test groups**): Windows `DEP0190`-free stdio spawn specs, direct JSON-RPC MCP handshake & tool execution, dynamic MCP server lifecycle & permission gating, built-in tool toggles/schema suppression, and agent `add_mcp_server` / `list_mcp_servers` / `install_mcp_package` / `remove_mcp_server` workflows.
  * `binaryCheckpoint.test.js`, `qwenCleanup.test.js`, and `traceConcurrentSave.test.js`: Oversized binary checkpoint limits, targeted Qwen profile cleanup, and atomic concurrent trace persistence with `.corrupt-<ts>` backups.

Run all verification gates anytime:
```bash
npm run lint
node test/runAllTests.js
node test/integration/mcpIntegration.test.js
node scripts/verifyChatDedupeDryRun.js
```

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
├── test/                             ← Modular regression & integration suite (137 adversarial groups across 22 unit suites + 4 integration specs)
│   ├── runAllTests.js                ← Unified test orchestrator across 22 unit suites
│   ├── unit/                         ← Domain suites (securityAndPaths, phase2WindowingAndDeltaSync, phase3JsonlAndBlobs, phase4SlidingWindow, phase5LongRunningContext, etc.)
│   ├── integration/                  ← 4 standalone specs (mcpIntegration [5 groups], binaryCheckpoint, qwenCleanup, traceConcurrentSave)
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
│   │   │   └── <feature>/            ← 13 stores/repos (chats, checkpoints, diffs, knowledge/sqliteDbRepo, mcp, media, models, permissions, rules, settings, shortcuts, subagents, traces)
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
│   │   ├── providers/                ← 8 native LLM providers, modelClassifier.js & providerUtils.js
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

Open the **Keyboard Shortcuts** panel (`⌨️` icon `#rail-shortcuts` in the left navigation rail, or press `Ctrl + Alt + 6` / `Cmd + Alt + 6`) to view, search, customize, conflict-check, or reset shortcuts persistently (`extensionContext.globalState`). Toggle single-key bare approvals (`Y`/`N`/`A`/`D`, `1–9` when not typing in an input) and inline `<kbd>` button badges directly in the panel.

| Shortcut (Chord / Quick) | Action |
| :--- | :--- |
| `Alt + Y` / `Y` | Allow active tool permission request (or accept pending diff) |
| `Alt + N` / `N` | Deny active tool permission request (or reject pending diff) |
| `Alt + Shift + Y` / `A` | Always Allow tool for the active session |
| `Alt + Shift + N` / `D` | Always Deny tool for the active session |
| `Alt + A` / `Shift + Y` | Accept All pending file diffs |
| `Alt + Shift + X` / `Shift + N` | Reject All pending file diffs |
| `Alt + O` / `O` | Open Full Diff in native VS Code diff editor |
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


