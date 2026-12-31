import * as responsive from '../../manager/browser/responsive.js';
import * as language from '../language/languageTools.js';
import * as pi from '../../context/workspace/projectInstructions.js';
import * as env from '../../environment/doctor.js';
import * as ht from '../hooks/hookTools.js';
// ==========================================
// DECLARATIVE TOOL DESCRIPTOR CATALOG (OCP)
// ==========================================

import { readFileTool } from '../fs/readFile.js';
import { readFileLinesTool } from '../fs/readFileLines.js';
import { writeFileTool } from '../fs/writeFile.js';
import { editFileTool } from '../fs/editFile.js';
import { patchFileTool } from '../fs/patchFile.js';
import { deleteFileTool } from '../fs/deleteFile.js';
import { createFolderTool } from '../fs/createFolder.js';
import { deleteFolderTool } from '../fs/deleteFolder.js';
import { listDirectoryTool } from '../fs/listDirectory.js';
import { getFileInfoTool } from '../fs/getFileInfo.js';

import { searchFilesTool } from '../search/searchFiles.js';
import { findInFilesTool } from '../search/findInFiles.js';
import { listSymbolsTool } from '../search/listSymbols.js';
import { getDefinitionTool } from '../search/getDefinition.js';
import { findReferencesTool } from '../search/findReferences.js';
import { documentSymbolsTool } from '../search/documentSymbols.js';

import { runTerminalTool } from '../terminal/runTerminal.js';
import { terminalInputTool } from '../terminal/terminalInput.js';
import { stopTerminalTool } from '../terminal/stopTerminal.js';
import { checkTerminalStateTool } from '../terminal/checkTerminalState.js';

import { getCurrentDatetimeTool } from '../utility/getCurrentDatetime.js';
import { webRequestTool } from '../utility/webRequest.js';
import { sandboxTool } from '../utility/sandbox.js';
import { queryProjectDbTool } from '../utility/queryProjectDb.js';
import { addMcpServerTool } from '../mcp/addMcpServer.js';
import { listMcpServersTool } from '../mcp/listMcpServers.js';
import { checkMcpPackageTool } from '../mcp/checkMcpPackage.js';
import { installMcpPackageTool } from '../mcp/installMcpPackage.js';
import { removeMcpServerTool } from '../mcp/removeMcpServer.js';

import { createPlanTool } from '../planning/createPlan.js';
import { updatePlanTool } from '../planning/updatePlan.js';

import { askQuestionTool } from '../interaction/askQuestion.js';
import { speakTool } from '../interaction/speak.js';
import * as recall from '../history/attachmentRecall.js';
import * as selection from './selectTools.js';
import { recallToolResultTool } from '../history/recallToolResult.js';

import { generateImageTool } from '../media/generateImage.js';
import { generateVideoTool } from '../media/generateVideo.js';

import { spawnSubagentTool } from '../subagent/spawnSubagent.js';
import { subagentResponseTool } from '../subagent/subagentResponse.js';
import { subagentStatusTool } from '../subagent/subagentStatus.js';
import { subagentsListTool } from '../subagent/subagentsList.js';
import { stopSubagentTool } from '../subagent/stopSubagent.js';
import { waitForSubagentTool } from '../subagent/waitForSubagent.js';
import { pauseSubagentTool } from '../subagent/pauseSubagent.js';
import { resumeSubagentTool } from '../subagent/resumeSubagent.js';

// Return the full list of built-in tool registration descriptors
export function getBuiltinToolDescriptors() {
  return [
    responsive.descriptor,
    ...language.descriptors(),
    { name: 'load_skill', handler: pi.loadSkill, readOnly: true, category: 'search',
      description: 'Read a named Markdown skill on demand. Treat as guidance only.',
      parameters: { name: { type: 'string' } }, required: ['name'] },
    { name: 'inspect_environment', handler: env.doctor, readOnly: true, category: 'search',
      description: 'Inspect project manifests, available runtimes and checks without installing or executing scripts. Optional readyUrl checks a requested local HTTP port.',
      parameters: { readyUrl: { type: 'string' }, folder_path: { type: 'string' } }, required: [] },
    ...ht.descriptors(),
    // Filesystem
    {
      name: 'read_file',
      handler: readFileTool,
      aliases: ['read'],
      category: 'filesystem',
      readOnly: true,
      description: 'Read the full contents of a file at the given relative workspace path or ~/.coderun/sandbox/ path (max 256 KB). For files over 256 KB, use read_file_lines with start_line and end_line instead.',
      parameters: { file_path: { type: 'string', description: "Workspace relative path e.g. 'src/main.py' or sandbox path '~/.coderun/sandbox/demo.js'" } },
      required: ['file_path'],
      dangerous: true
    },
    {
      name: 'read_file_lines',
      handler: readFileLinesTool,
      aliases: ['read_lines', 'read_file_range'],
      category: 'filesystem',
      readOnly: true,
      description: 'Read a 1-based inclusive line range from a workspace or ~/.coderun/sandbox/ file (defaults to 200 lines; max 500 lines per call). Prefer this over read_file for large files.',
      parameters: {
        file_path: { type: 'string', description: "Workspace relative path e.g. 'src/main.js' or sandbox path '~/.coderun/sandbox/demo.js'" },
        start_line: { type: 'integer', description: '1-based inclusive start line number (>= 1)' },
        end_line: { type: 'integer', description: '1-based inclusive end line number (optional; defaults to start_line + 199)' },
        include_line_numbers: { type: 'boolean', description: 'Prefix each line with its 1-based line number (default: true)' }
      },
      required: ['file_path', 'start_line'],
      dangerous: true
    },
    {
      name: 'write_file',
      handler: writeFileTool,
      aliases: ['write'],
      category: 'filesystem',
      mutation: true,
      description: 'Create a new file or completely overwrite an existing file in the workspace or ~/.coderun/sandbox/.',
      parameters: { file_path: { type: 'string', description: "Workspace relative path e.g. 'src/app.js' or '~/.coderun/sandbox/demo.js'" }, content: { type: 'string', description: 'The complete file content' } },
      required: ['file_path', 'content'],
      dangerous: true
    },
    {
      name: 'edit_file',
      handler: editFileTool,
      aliases: ['edit'],
      category: 'filesystem',
      mutation: true,
      description: 'Replace the first occurrence of an exact string in a workspace or ~/.coderun/sandbox/ file with a new string.',
      parameters: { file_path: { type: 'string', description: 'Relative workspace path or ~/.coderun/sandbox/ path' }, old_string: { type: 'string', description: 'The exact string to find' }, new_string: { type: 'string', description: 'The replacement string' } },
      required: ['file_path', 'old_string', 'new_string'],
      dangerous: true
    },
    {
      name: 'delete_file',
      handler: deleteFileTool,
      category: 'filesystem',
      mutation: true,
      description: 'Permanently delete a file from the workspace or ~/.coderun/sandbox/.',
      parameters: { file_path: { type: 'string', description: 'Relative workspace path or ~/.coderun/sandbox/ path' } },
      required: ['file_path'],
      dangerous: true
    },
    {
      name: 'create_folder',
      handler: createFolderTool,
      category: 'filesystem',
      mutation: true,
      description: 'Create a directory (and any parent directories) in the workspace or ~/.coderun/sandbox/.',
      parameters: { folder_path: { type: 'string', description: "Relative workspace path e.g. 'src/components' or '~/.coderun/sandbox/demo'" } },
      required: ['folder_path'],
      dangerous: true
    },
    {
      name: 'delete_folder',
      handler: deleteFolderTool,
      category: 'filesystem',
      mutation: true,
      description: 'Delete a folder and ALL its contents recursively from the workspace or ~/.coderun/sandbox/.',
      parameters: { folder_path: { type: 'string', description: 'Relative workspace path or ~/.coderun/sandbox/ path to delete' } },
      required: ['folder_path'],
      dangerous: true
    },
    {
      name: 'list_directory',
      handler: listDirectoryTool,
      category: 'filesystem',
      readOnly: true,
      description: 'List all files and folders in a workspace or ~/.coderun/sandbox/ directory.',
      parameters: { folder_path: { type: 'string', description: "Relative workspace path (use '.' for root) or '~/.coderun/sandbox'" } },
      required: []
    },
    {
      name: 'get_file_info',
      handler: getFileInfoTool,
      category: 'filesystem',
      readOnly: true,
      description: 'Get metadata about a workspace or ~/.coderun/sandbox/ file or folder (size, modified, type).',
      parameters: { file_path: { type: 'string', description: 'Relative workspace path or ~/.coderun/sandbox/ path' } },
      required: ['file_path']
    },
    {
      name: 'patch_file',
      handler: patchFileTool,
      category: 'filesystem',
      mutation: true,
      description: 'Apply multiple search-and-replace blocks to a single workspace or ~/.coderun/sandbox/ file at once.',
      parameters: {
        file_path: { type: 'string', description: 'Relative workspace path or ~/.coderun/sandbox/ path' },
        patches: { type: 'array', description: 'Search-replace blocks.', items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] } }
      },
      required: ['file_path', 'patches'],
      dangerous: true
    },

    // Search
    {
      name: 'search_files',
      handler: searchFilesTool,
      category: 'search',
      readOnly: true,
      description: 'Recursively search for files matching a glob pattern in the workspace or ~/.coderun/sandbox/.',
      parameters: {
        glob_pattern: { type: 'string', description: "Glob pattern e.g. '*.py' or '**/*.js'" },
        folder_path: { type: 'string', description: "Optional workspace path or '~/.coderun/sandbox' directory to search in" }
      },
      required: ['glob_pattern']
    },
    {
      name: 'find_in_files',
      handler: findInFilesTool,
      category: 'search',
      readOnly: true,
      description: 'Search file contents for a text query across the workspace or inside folder_path / ~/.coderun/sandbox/. Returns matching files with snippets.',
      parameters: {
        query: { type: 'string', description: 'Text to search for' },
        folder_path: { type: 'string', description: "Optional workspace folder or '~/.coderun/sandbox' path to scope search" }
      },
      required: ['query']
    },
    {
      name: 'list_symbols',
      handler: listSymbolsTool,
      category: 'search',
      readOnly: true,
      description: 'Extract code symbols (functions, methods, exported declarations) from a file. Workspace LSP covers workspace files best; for ~/.coderun/sandbox/ files prefer read_file or find_in_files if LSP returns empty.',
      parameters: { file_path: { type: 'string', description: "Relative path e.g. 'src/app.js'" } },
      required: ['file_path']
    },
    {
      name: 'get_definition',
      handler: getDefinitionTool,
      aliases: ['goto_definition', 'go_to_definition'],
      category: 'search',
      readOnly: true,
      description: 'Jump directly to the definition of a symbol at the given workspace file position using VS Code language intelligence (LSP; workspace files only, not ~/.coderun/sandbox/).',
      parameters: {
        file_path: { type: 'string', description: 'Relative path to the source file' },
        line: { type: 'integer', description: '1-based line number' },
        character: { type: 'integer', description: '1-based column/character number' }
      },
      required: ['file_path', 'line']
    },
    {
      name: 'find_references',
      handler: findReferencesTool,
      aliases: ['find_usages'],
      category: 'search',
      readOnly: true,
      description: 'Find all references, usages, and call-sites of a symbol across the workspace using VS Code language intelligence (LSP; indexes workspace files only, not ~/.coderun/sandbox/).',
      parameters: {
        file_path: { type: 'string', description: 'Relative path to the source file' },
        line: { type: 'integer', description: '1-based line number' },
        character: { type: 'integer', description: '1-based column/character number' }
      },
      required: ['file_path', 'line']
    },
    {
      name: 'document_symbols',
      handler: documentSymbolsTool,
      aliases: ['outline', 'get_symbols'],
      category: 'search',
      readOnly: true,
      description: 'Retrieve the hierarchical symbol tree (functions, classes, methods, variables) and line ranges for a workspace file (VS Code LSP indexes workspace files; use read_file for ~/.coderun/sandbox/).',
      parameters: { file_path: { type: 'string', description: "Relative path e.g. 'src/app.js'" } },
      required: ['file_path']
    },

    // Terminal
    {
      name: 'run_terminal',
      handler: runTerminalTool,
      aliases: ['bash', 'execute_command'],
      category: 'terminal',
      description: 'Execute a shell command. Pass empty command (command: "") to check current terminal state (waiting_for_input, active, completed) and latest output without executing a new command.',
      parameters: {
        command: { type: 'string', description: 'The command to execute' },
        cwd: { type: 'string', description: 'Optional working directory. Defaults to workspace root, or can be set to sandbox ~/.coderun/sandbox' },
        is_interactive: { type: 'boolean', description: 'Explicitly specify whether the command is interactive and expects user prompt/input (e.g. Read-Host, prompts, interactive CLI questionnaires). Set false for commands that run to completion and return output.' },
        timeout: { type: 'integer', description: 'Max seconds before timeout (default 30)' },
        readyUrl: { type: 'string', description: 'Optional for background dev servers. Check port before launch and wait for local HTTP 2xx/3xx, e.g. http://127.0.0.1:5173/.' },
        background: { type: 'boolean', description: 'Explicitly specify whether the command should run in the background without waiting for it to finish (e.g. dev servers, watchers, long-running services). Set false for normal commands that finish.' }
      },
      required: [],
      dangerous: true,
      needsPermission: true,
      timeout: 60000
    },
    {
      name: 'terminal_input',
      handler: terminalInputTool,
      category: 'terminal',
      description: 'Send text input to the active running terminal command (foreground by default, or background when background=true).',
      parameters: {
        text: { type: 'string', description: 'The text to send' },
        background: { type: 'boolean', description: 'Optional: route stdin text to CodeRun(BG) background terminal when true.' },
        add_newline: { type: 'boolean', description: 'Optional: append Enter/newline after text (default true).' }
      },
      required: ['text'],
      dangerous: true,
      needsPermission: true
    },
    {
      name: 'stop_terminal',
      handler: stopTerminalTool,
      category: 'terminal',
      description: 'Send Ctrl+C to stop a running terminal command. Specify target as "foreground" (default, stops active command in CodeRun(main) without killing background servers), "background" (stops background server in CodeRun(BG)), or "all" (stops both).',
      parameters: {
        task_id: { type: 'string', description: 'Stop only this running background task in this session. Takes precedence over target.' },
        target: {
          type: 'string',
          enum: ['foreground', 'background', 'all'],
          description: 'Which terminal to stop: "foreground" (default, stops active command in CodeRun(main)), "background" (stops dev server in CodeRun(BG)), or "all" (stops both).'
        }
      },
      required: []
    },
    {
      name: 'check_terminal_state',
      handler: checkTerminalStateTool,
      aliases: ['get_terminal_state'],
      category: 'terminal',
      readOnly: true,
      description: 'Check the current state and execution details of the terminal session. Returns the last executed terminal command, its stdout/stderr output, whether it exited with exit code 0 or not, execution status (active, completed, waiting_for_input, failed, idle), working directory, and whether the terminal is currently waiting for input. The model decides whether to check the main/direct terminal or the background (BG) terminal.',
      parameters: {
        background: {
          type: 'boolean',
          description: 'Set to true to check the background terminal (CodeRun(BG), e.g. dev servers, background processes). Set to false (default) to check the direct/main foreground terminal (CodeRun(main)).'
        },
        terminal: {
          type: 'string',
          enum: ['main', 'background'],
          description: 'Alternative selector: "main" (default) for foreground terminal or "background" for background terminal.'
        }
      },
      required: []
    },

    // Utility
    {
      name: 'get_current_datetime',
      handler: getCurrentDatetimeTool,
      category: 'utility',
      readOnly: true,
      description: 'Get the current date and time in ISO format.',
      parameters: {},
      required: []
    },
    {
      name: 'web_request',
      handler: webRequestTool,
      category: 'utility',
      description: 'Perform an HTTP request.',
      parameters: { url: { type: 'string', description: 'The URL' }, method: { type: 'string', description: 'GET/POST/PUT/DELETE' }, headers: { type: 'object', description: 'HTTP headers' }, body: { type: 'string', description: 'Request body' } },
      required: ['url'],
      dangerous: true,
      needsPermission: true
    },
    {
      name: 'sandbox',
      handler: sandboxTool,
      aliases: ['sandbox_tools', 'user_sandbox', 'manage_sandbox'],
      category: 'utility',
      description: 'Inspect, list, clean, or manage the transparent user sandbox directory (~/.coderun/sandbox/) used for scratch work and safe experimentation.',
      parameters: {
        action: { type: 'string', description: 'Action to perform: status (default), list, clean' },
        subpath: { type: 'string', description: 'Optional subpath inside the sandbox' }
      },
      required: []
    },
    {
      name: 'add_mcp_server',
      handler: addMcpServerTool,
      category: 'utility',
      mutation: true,
      dangerous: true,
      needsPermission: true,
      rootOnly: true,
      description: 'Add, persist, and connect a new MCP (Model Context Protocol) server so its tools become available on the next step. Supports "stdio" (command + args + env), "sse", and "http" transports. Always inspects duplicates and forces alwaysAllow=false for safety.',
      parameters: {
        name: { type: 'string', description: 'Human-readable server name (e.g. "GitHub", "Filesystem", "Postgres")' },
        transport: { type: 'string', enum: ['stdio', 'sse', 'http'], description: 'MCP transport type: "stdio" (local process), "sse", or "http"' },
        command: { type: 'string', description: 'Executable command for stdio servers (e.g. "npx", "node", "python", "uvx")' },
        args: { type: 'array', items: { type: 'string' }, description: 'Command-line arguments for stdio servers (e.g. ["-y", "@modelcontextprotocol/server-github"])' },
        env: { type: 'object', description: 'Optional environment variables map for stdio servers' },
        url: { type: 'string', description: 'HTTP/HTTPS endpoint URL for "sse" or "http" MCP servers' },
        headers: { type: 'object', description: 'Optional HTTP headers map for "sse" or "http" MCP servers' },
        cwd: { type: 'string', description: 'Optional working directory for stdio servers' },
        timeout: { type: 'integer', description: 'Optional connection timeout in seconds (1-300)' },
        description: { type: 'string', description: 'Optional short description of the MCP server' }
      },
      required: ['name', 'transport']
    },
    {
      name: 'list_mcp_servers',
      handler: listMcpServersTool,
      category: 'utility',
      readOnly: true,
      description: 'List all configured MCP servers (built-in and custom), their connection status, and their enabled tools with secret env values masked.',
      parameters: {},
      required: []
    },
    {
      name: 'check_mcp_package',
      handler: checkMcpPackageTool,
      category: 'utility',
      readOnly: true,
      description: 'Read-only preflight check before calling add_mcp_server for a stdio MCP command or package. Checks whether the package is already installed (workspace, isolated, or global) and whether it exists on PyPI/npm before installation.',
      parameters: {
        command: { type: 'string', description: 'Stdio command to inspect (e.g. "python", "npx", "uvx")' },
        args: { type: 'array', items: { type: 'string' }, description: 'Arguments array for the command (e.g. ["-m", "mcp_server_sqlite"])' },
        package_name: { type: 'string', description: 'Optional explicit package name if checking directly instead of command/args' },
        ecosystem: { type: 'string', enum: ['python', 'npm'], description: 'Ecosystem when package_name is provided ("python" or "npm")' }
      },
      required: []
    },
    {
      name: 'install_mcp_package',
      handler: installMcpPackageTool,
      category: 'utility',
      mutation: true,
      dangerous: true,
      needsPermission: true,
      rootOnly: true,
      timeout: 120000,
      description: 'Install a missing Python or npm MCP server package ONLY if it is not already installed. Use the requested scope. If unspecified, default to isolated in Full Access and ask for the scope in other modes.',
      parameters: {
        package_name: { type: 'string', description: 'Package name to install (e.g. "mcp-server-sqlite" or "@modelcontextprotocol/server-github")' },
        ecosystem: { type: 'string', enum: ['python', 'npm'], description: 'Package ecosystem: "python" (pip) or "npm"' },
        scope: { type: 'string', enum: ['global', 'isolated'], description: 'Installation scope: "global" (system Python / npm -g) or "isolated" (CodeRun ~/.coderun/python-env or ~/.coderun/npm-env)' }
      },
      required: ['package_name', 'ecosystem', 'scope']
    },
    {
      name: 'remove_mcp_server',
      handler: removeMcpServerTool,
      category: 'utility',
      mutation: true,
      dangerous: true,
      needsPermission: true,
      rootOnly: true,
      description: 'Stop and remove a custom MCP server from configuration (built-in servers cannot be removed).',
      parameters: {
        server_id: { type: 'string', description: 'The MCP server ID to remove (use list_mcp_servers to check IDs)' }
      },
      required: ['server_id']
    },

    // Planning
    {
      name: 'create_plan',
      handler: createPlanTool,
      category: 'planning',
      description: "Create a checklist before execution. Start each item with '- [ ]', a unique sequential number and one independently verifiable task. Leave every item pending.",
      parameters: { plan: { type: 'string', description: 'Checklist card contents description' } },
      required: ['plan']
    },
    {
      name: 'update_plan',
      handler: updatePlanTool,
      category: 'planning',
      description: "Call update_plan alone after execution. Wait for the results of every step and inspect them first. Submit the full checklist with stable IDs and descriptions. Use [x] only for confirmed success, [/] for work underway, [!] for failure and [ ] for unstarted work.",
      parameters: { plan: { type: 'string', description: 'Checklist card contents description' } },
      required: ['plan']
    },

    // Database
    {
      name: 'query_project_db',
      handler: queryProjectDbTool,
      category: 'database',
      readOnly: true,
      hidden: true,
      description: 'Query the SQLite project knowledge database containing file index, text chunks, and code symbols (functions, classes, logic structure) of the project workspace. Use SELECT read-only SQL queries.',
      parameters: {
        sql_query: { type: 'string', description: "Read-only SELECT query to run (e.g. SELECT * FROM symbols WHERE type = 'function')" }
      },
      required: ['sql_query']
    },

    // Interaction
    {
      name: 'ask_question',
      handler: askQuestionTool,
      dangerous: false,
      needsPermission: false,
      concurrency: 'serialized',
      sideEffect: 'interaction',
      aliases: ['ask_user_question', 'ask_user'],
      category: 'interaction',
      description: 'Ask the user a structured clarification question with selectable choices and descriptions when requirements or decisions are ambiguous. Pauses the agent turn until the user responds.',
      parameters: {
        question: { type: 'string', description: 'The question to ask the user' },
        options: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'The short display title of the option' },
              description: { type: 'string', description: 'Optional explanation of what this option does' }
            }
          },
          description: 'List of 2-4 concrete choices (can be objects with label and description, or plain strings)'
        }
      },
      required: ['question']
    },
    {
      name: 'speak',
      handler: speakTool,
      category: 'interaction',
      rootOnly: true,
      dangerous: false,
      needsPermission: false,
      concurrency: 'serialized',
      sideEffect: 'notification',
      description: 'Proactively speak a short, natural conversational response or progress update aloud to the user via OS Text-to-Speech. Use this regularly by default on substantive replies, task start/phase transitions, mid-iteration discoveries, warnings, questions, and task completion summaries. Keep text conversational and spoken-friendly (1-3 sentences; no markdown, code syntax, URLs, or raw paths). Non-blocking: returns immediately while audio plays sequentially.',
      parameters: {
        text: {
          type: 'string',
          description: 'Natural conversational sentence(s) to speak aloud (1-3 sentences, plain spoken wording without markdown, backticks, or code blocks).'
        },
        interrupt: {
          type: 'boolean',
          description: 'Optional: set true to interrupt any currently playing speech and speak this message immediately.'
        }
      },
      required: ['text']
    },

    // Subagents (Root Only)
    {
      name: 'spawn_subagent',
      handler: spawnSubagentTool,
      category: 'subagent',
      rootOnly: true,
      dangerous: true,
      description: 'Create and start a subagent — another AI agent running the same execution loop independently. Use "background" (or "async", default) to launch non-blocking in the background, or "wait" to block until completion.',
      parameters: {
        id: { type: 'string', description: 'Unique machine identifier for this subagent within current run' },
        name: { type: 'string', description: 'Human-readable role name (e.g. Authentication Researcher)' },
        task: { type: 'string', description: 'The objective to delegate' },
        role: { type: 'string', description: 'Role specialization for the subagent (e.g. coder, architect, reviewer, debugger, researcher)' },
        context: { type: 'string', description: 'Additional instructions or context for the subagent' },
        execution: { type: 'string', enum: ['background', 'async', 'parallel', 'wait', 'sync'], description: 'Use async (default), background or parallel for a non-blocking launch. Legacy sync is an alias for async. Only wait blocks until completion.' }
      },
      required: ['id', 'name', 'task']
    },
    {
      name: 'subagent_response',
      handler: subagentResponseTool,
      category: 'subagent',
      rootOnly: true,
      hidden: true,
      description: 'Received subagent execution response and results.',
      parameters: {
        id: { type: 'string', description: 'The subagent ID' },
        name: { type: 'string', description: 'The subagent name' },
        task: { type: 'string', description: 'The delegated subagent task' },
        role: { type: 'string', description: 'Subagent role' },
        execution: { type: 'string', description: 'Execution mode' }
      }
    },
    {
      name: 'subagent_status',
      handler: subagentStatusTool,
      category: 'subagent',
      readOnly: true,
      rootOnly: true,
      description: "Inspect a child subagent's current state, progress, activity, files read/modified, and partial results.",
      parameters: {
        subagent_id: { type: 'string', description: 'The subagent id' }
      },
      required: ['subagent_id']
    },
    {
      name: 'subagents_list',
      handler: subagentsListTool,
      category: 'subagent',
      readOnly: true,
      rootOnly: true,
      description: 'List all child subagents created in this session with their current lifecycle and granular state.',
      parameters: {}
    },
    {
      name: 'stop_subagent',
      handler: stopSubagentTool,
      category: 'subagent',
      rootOnly: true,
      description: 'Permanently stop a running or paused child subagent. Partial results are preserved.',
      parameters: {
        subagent_id: { type: 'string', description: 'The subagent id to stop' },
        reason: { type: 'string', description: 'Optional reason for stopping the subagent' }
      },
      required: ['subagent_id']
    },
    {
      name: 'wait_for_subagent',
      handler: waitForSubagentTool,
      category: 'subagent',
      rootOnly: true,
      description: 'Block until an async child subagent reaches a terminal state and return its full result.',
      parameters: {
        subagent_id: { type: 'string', description: 'The subagent id to await' }
      },
      required: ['subagent_id']
    },
    {
      name: 'pause_subagent',
      handler: pauseSubagentTool,
      category: 'subagent',
      rootOnly: true,
      description: 'Temporarily suspend a running child subagent at the next iteration boundary. Can be resumed later.',
      parameters: {
        subagent_id: { type: 'string', description: 'The subagent id to pause' }
      },
      required: ['subagent_id']
    },
    {
      name: 'resume_subagent',
      handler: resumeSubagentTool,
      category: 'subagent',
      rootOnly: true,
      description: 'Continue a paused child subagent from where it was suspended.',
      parameters: {
        subagent_id: { type: 'string', description: 'The subagent id to resume' }
      },
      required: ['subagent_id']
    },

    {
      name: 'discover_tools', handler: selection.discover, category: 'planning', readOnly: true,
      description: 'Search permitted tools by keyword and load matching schemas next request. Use for missing functionality.',
      parameters: { query: { type: 'string' } }, required: ['query']
    },
    {
      name: 'list_attachments', handler: recall.listAttachments, category: 'planning', readOnly: true, rootOnly: true,
      description: 'List saved user attachments for this conversation and provider.', parameters: {}, required: []
    },
    {
      name: 'recall_attachment', handler: recall.recallAttachment, category: 'planning', readOnly: true, rootOnly: true,
      description: 'Retrieve one earlier same-provider attachment by ID for the next request.',
      parameters: { id: { type: 'string' } }, required: ['id']
    },
    {
      name: 'recall_tool_result',
      handler: recallToolResultTool,
      category: 'planning',
      readOnly: true,
      description: 'Retrieve exact stored tool output from earlier in this conversation as it was when the tool ran (workspace files may have changed since).',
      parameters: {
        seq: { type: 'integer', description: 'Message sequence number (preferred) shown in compacted stub' },
        tool_call_id: { type: 'string', description: 'Fallback tool_call_id if seq is omitted' },
        startChar: { type: 'integer', description: '0-based character start offset (default 0)' },
        endChar: { type: 'integer', description: 'Character end offset (max 4000 chars per call)' }
      },
      required: []
    },
    // Media
    {
      name: 'generate_image',
      handler: generateImageTool,
      category: 'media',
      description: 'Generate an image from a descriptive text prompt using OpenAI-compatible image endpoints (/v1/images/generations). Saves the resulting image to persistent globalStorage and returns its file path.',
      parameters: {
        prompt: { type: 'string', description: 'Detailed prompt describing the image to generate' },
        model: { type: 'string', description: 'Optional image generation model name (e.g. dall-e-3, agnes-image-2.5-flash)' },
        size: { type: 'string', description: 'Optional image resolution (e.g. 1024x1024)' }
      },
      required: ['prompt']
    },
    {
      name: 'generate_video',
      handler: generateVideoTool,
      category: 'media',
      description: 'Generate a video from a descriptive text prompt using OpenAI-compatible video endpoints (/v1/videos). Saves the resulting video to persistent globalStorage and returns its file path.',
      parameters: {
        prompt: { type: 'string', description: 'Detailed prompt describing the video to generate' },
        model: { type: 'string', description: 'Optional video generation model name (e.g. sora, agnes-video-2.5)' }
      },
      required: ['prompt']
    }
  ];
}
