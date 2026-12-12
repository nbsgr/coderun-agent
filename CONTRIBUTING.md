# Contributing to CodeRun AI Agent

Thank you for contributing to **CodeRun AI Agent**! This guide documents our engineering standards, strict plain-JavaScript coding contract, modular architecture, and complete adversarial test coverage.

---

## 🧭 Comprehensive Engineering Standards & Coding Style Contract

The CodeRun AI Agent repository follows a unified, readable, modular JavaScript architecture designed for predictable stack traces, failure containment, and zero build overhead.

### 📐 1. Core Coding Philosophy & Readability First
Write code to solve the requirement, not to demonstrate language features. Always think in this order:
1. **What is the requirement?**
2. **What is the simplest solution?**
3. **What is the most readable implementation?**
4. **Which language feature naturally fits the solution?**

Prioritize **readability, simplicity, maintainability, debuggability, and consistency** over shorter syntax or clever abstractions.

### 📜 2. Language & Environment Constraints
* **Plain ES JavaScript only:** All application, webview, script, and test implementations use `.js` or `.cjs`.
* **Zero TypeScript:** Never use TypeScript (`.ts` / `.tsx`). There is no transpilation or build step.
* **Zero JSX:** No JSX or template compilation layers.
* **Native ES Modules:** Always use `import` / `export` across extension host, webview, and test modules.
* **CommonJS (`.cjs`):** Reserved strictly for configuration (`eslint.config.cjs`) or isolated standalone worker scripts (`builtinServers/fetchServer.cjs`).

### ⚙️ 3. Function Declaration Rules

#### ✅ Strict Traditional Named Function Declarations
Always use named traditional function declarations:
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
* **No Immediately Invoked Function Expressions (IIFEs):** `(function() {})()` is not permitted. Declare a named function and invoke it explicitly.
* **No Function Expressions Assigned to Variables:** Variable-assigned function expressions (`var foo = function() {}` or `const bar = function() {}`) are prohibited; use named function declarations instead.
* **No `.bind()`:** Never use `Function.prototype.bind()`. Pass context or parameters explicitly. *(Intentional SQL.js driver exception: `stmt.bind(params)` using `var stmt` inside SQLite repositories).*
* **No `class` Keyword:** Pure module functions, factory functions, and plain state objects are used instead of ES classes.
* **No JSDoc `@param` / `@returns` / `@type` tags:** Write concise plain-text comments directly above matching function declarations (enforced by `local/no-jsdoc-tags` in ESLint).
* **SRP & Open/Closed Structure:** Keep one primary function per file by default (at most 2–3 tightly coupled private helpers), use uppercase section banners (`// ==========================================`), clean two-letter module alias imports (`import * as xx from '...'`) without shadowing, and data-driven route/tool registries instead of expanding `if / else` chains.

### 🏷️ 4. Variables, Loops, and Comments
* **Descriptive Variables:** Always use meaningful variable names (`conversation`, `selectedModel`, `providerConfig`, `workspaceFolder`).
* **Focused Functions:** Keep functions small and single-purpose. Prefer multiple small helpers over one large monolithic function.
* **Readable Loops:** Prefer standard `for` loops when clearer than functional chains.
* **Intentional Comments:** Comment **why**, not obvious **what**.

### 🌐 5. Asynchronous Programming & Browser Standards
* **Promises & Async/Await:** Use Promises and `async`/`await` only when asynchronous work actually occurs.
* **`Promise.all` Execution:** Use `Promise.all()` strictly for independent concurrent operations (parallel file reads, loading settings, discovering models).
* **Standard Browser APIs:** In `src/UI/`, use standard DOM / browser APIs without external UI frameworks.

### 🛡️ 6. Zero Swallowed Errors Policy
* **No Empty Catch Blocks:** Empty `catch (_) {}` or `catch (err) {}` blocks are strictly forbidden.
* **Contextual Subsystem Logging:** Every catch block logs diagnostic context with standardized subsystem tags (`[EXTENSION]`, `[AGENT_LOOP]`, `[TOOL_EXEC]`, `[TERMINAL]`, `[MCP]`, `[MEDIA]`, `[TRACE]`, `[STORAGE]`, `[PK]`, `[REPO:CHECKPOINT]`, `[CONTEXT]`).

### 🏗️ 7. 3-Tier Backend & 2-Tier Frontend Modular Architecture
The repository enforces strict separation between Backend Extension Host (`src/extension/`) and Frontend Webview (`src/UI/`):
* **Backend 3-Tier Flow (`Controller → Manager → Repository`):**
  * `controller/<feature>/` + `UI-controller.js` + `controller/ipc/routeRegistry.js`: Pure Open/Closed IPC routers with zero business logic or persistence calls.
  * `manager/<feature>/`: Functional domain logic, streaming orchestration, validation, and cross-repository coordination.
  * `repository/<feature>/`: Pure disk, SQLite, JSON config, `.snap` checkpoint storage, `globalState`, and `SecretStorage` modules.
* **Frontend 2-Tier Flow (`Controller → Manager`) & Modular CSS (`src/UI/`):**
  * `src/UI/main.js`, `controller/` (pure message & shortcut dispatchers), `manager/<feature>/` (UI state & DOM renderers), `styles/base/` + `styles/<feature>/`.
* **Anti-Collision Namespacing:** Isolate command IDs (`coderun.*`), view containers, terminal sessions (`CodeRun(main)`, `CodeRun(BG)`), per-workspace `storageUri` SQLite/checkpoint paths, and global storage under `context.globalStorageUri`.

### 🔒 8. Operational Boundaries & Quality Gates
Every change must pass:
1. `node --check <file>`: Syntax check on edited files.
2. `npm run lint`: ESLint AST checks (**0 errors**, 0 warnings target).
3. `npm test`: Full **143 adversarial test groups across 22 unit suites** (`test/runAllTests.js`).
4. Standalone integration & verification scripts:
   ```bash
   node test/integration/mcpIntegration.test.js
   node test/integration/traceConcurrentSave.test.js
   node test/integration/binaryCheckpoint.test.js
   node test/integration/qwenCleanup.test.js
   node scripts/verifyChatDedupeDryRun.js
   ```

---

## 🧪 Complete Adversarial & Integration Test Matrix (143 Unit Groups + 4 Integration Specs)

CodeRun's dependency-free test harness (`test/runAllTests.js`) orchestrates **22 unit suites** covering **143 test groups**, plus **4 integration specs** in `test/integration/`:

* **Core Security, Locks & Tool Integrity (Vectors 1–50):**
  * Session isolation across terminal instances and permission choices.
  * Concurrency protection via SHA-256 optimistic locking and hierarchical file/directory locks.
  * SSRF protection blocking private and loopback subnets, plus secret/token redaction (JWTs, API keys, DB URLs, AWS keys).
  * Checkpoint restoration, empty-file preservation, directory creation/deletion subtree undo, and externalized snapshot cleanup.
  * Signal cancellation, max-iteration lifecycle, interactive REPL prompt detection (`waiting_for_input`), and safe terminal command policies.
  * Parallel concatenated JSON tool-call recovery, MCP handshake/dynamic discovery, historical tool optimization, complete final response preservation, and interactive user questions (`ask_question`).
* **Subagent Hierarchy, Trace & Undo Reflection (Vectors 51–72):**
  * Subagent identity hierarchy, tool filtering, recursion blocking, state machine transitions, checkpoint attribution by `agentId`, trace isolation, `sync`/`wait` execution, concurrent staged diff isolation, abort propagation, and synchronized `✓ Restored` reflection across Chat, Subagents, and Subagent Traces.
* **Media Routing, Providers, Terminals, Browser & Voice (Vectors 73–98):**
  * Media modality classification, HTML5 video scrubber, `/v1/images/generations` & `/v1/videos` routing, `Save to Project` export, and storage URI rewriting.
  * Differentiated 10m local vs >= 2m cloud timeouts (`Vector 78`), dual dedicated terminals (`CodeRun(main)` & `CodeRun(BG)` — `Vector 79`), Python MCP isolated venvs (`Vector 80`), unified reasoning tokens (`Vectors 81–82`), stream tool buffering (`Vector 83`), model-driven interactivity (`Vector 84`), pager suppression (`Vector 85`), `check_terminal_state` (`Vector 86`), active input animation (`Vector 87`), orphan tool sanitization (`Vector 88`), integrated browser contracts (`Vectors 89–91`), `read_file_lines` slicing & streaming parity + `read_file` 256 KB cap (`Vectors 92, 92B`), customizable keyboard shortcuts (`Vector 93`), opt-in STT with explicit consent & RAM unload (`Vectors 94, 116`), health-check TTL caching (`Vector 95`), OS TTS `speak` queue (`Vector 96`), atomic `saveTraceToDisk` with `.corrupt-<ts>` backups (`Vector 97`), and `/models` array support (`Vector 98`).
* **Context Management, Compaction v2, Storage & Resilience (Vectors 99–120 & Phases 2–5):**
  * Token estimation, `budget_impossible` / `Stage 6` emergency tail capping, single-pipeline `buildWireMessages` + `sanitizeProviderWireWithMap`, pinned original goal + capped follow-up retention across compaction, `finally`-scoped active runtime notices, unknown-model 32K fallback logging, and generous `USER RULES` section caps (`Vectors 99, 105`).
  * Metadata-only `index.db` (`0` chunk rows), legacy chunk purge/migration (`v2/v3 -> v4`), bounded `searchManager` lookup/grep (`Vector 105B`), and externalized `.snap` checkpoint storage + legacy inline spill + disk unlink on delete/trim (`Vector 120`).
  * Live interactive terminal input (`terminal_input` with Windows backslash preservation, `background` routing, post-timeout idle-shell guard, `waiting_for_input`, and `stop_terminal` isolation — `Vector 119`).
  * OpenAI `/v1/responses` streaming & tool-calling adapter (`providerResponses.js`), bounded 64-entry endpoint mode cache, HTTP 400 auto-recovery, and `reasoningEffort` / `openai-responses` settings persistence + error hints (`Vector 121`).
  * GlobalStorage migration, UI reload parity (`storageAdapterAndUiParity`, `chatDedupeAndHydration`), sequential stateful tool serialization, `selectOption` DOM verification, two-phase bootstrap, overlay sidebar dismiss, Step-A dedupe (`Vector 118`), `jsonl_v1` append + ref-counted `blobs/` (`Phase 3`), Reels-style bidirectional scroll sliding window (`Phase 4`), and `O(Active)` tail hydration + disk `recall_tool_result` (`Phase 5`).
* **Standalone Integration Specs (`test/integration/`):**
  * `mcpIntegration.test.js` (**5 test groups**): Windows `DEP0190`-free stdio spawn specs, direct JSON-RPC MCP handshake & execution, dynamic MCP server lifecycle & permission gating, built-in tool toggles, and `add_mcp_server` / `list_mcp_servers` / `install_mcp_package` / `remove_mcp_server`.
  * `binaryCheckpoint.test.js`, `qwenCleanup.test.js`, and `traceConcurrentSave.test.js`.
