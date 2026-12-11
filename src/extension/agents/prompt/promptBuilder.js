// promptBuilder.js — Assembles the final prompt from all context pieces
// No concatenation inside agent.js — everything happens here.

import { SYSTEM_PROMPT, SUBAGENT_SYSTEM_PROMPT, TTS_SYSTEM_GUIDANCE } from '../config/constants.js';
import { loadRules } from '../../context/workspace/rulesLoader.js';
import * as pathSecurity from '../../tools/pathSecurity.js';
import * as bw from '../../context/compaction/engine/buildWireMessages.js';
import * as pct from '../../providers/capabilities/providerCapsTable.js';
import * as rmb from '../../context/compaction/budget/resolveModelBudget.js';
import * as te from '../../manager/agent/tokenEstimator.js';

function formatMemoryItem(m) {
  return '- ' + m;
}

function resolveToolMessageOutputContent(msg) {
  if (!msg) return '';
  if (typeof msg.content === 'string' && msg.content.length > 0) {
    return msg.content;
  }
  if (msg.content !== undefined && msg.content !== null && msg.content !== '') {
    return msg.content;
  }
  if (msg.result && typeof msg.result === 'object') {
    var r = msg.result;
    if (typeof r.content === 'string' && r.content.length > 0) return r.content;
    if (typeof r.output === 'string' && r.output.length > 0) return r.output;
    if (typeof r.stdout === 'string' && r.stdout.length > 0) return r.stdout;
    if (typeof r.message === 'string' && r.message.length > 0) return r.message;
    try {
      return JSON.stringify(r);
    } catch (_) {
      return String(r);
    }
  }
  return '';
}

function optimizeHistoricalToolMessage(msg) {
  return msg;
}

function sanitizeMessageSequence(messages) {
  if (!messages || !messages.length) return messages;

  var answeredToolCallIds = {};
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    if (m && m.role === 'tool' && m.tool_call_id) {
      answeredToolCallIds[m.tool_call_id] = true;
    }
  }

  var sanitized = [];
  for (var j = 0; j < messages.length; j++) {
    var msg = messages[j];
    if (!msg) continue;

    if (msg.role === 'assistant') {
      var cleanedMsg = Object.assign({}, msg);
      if (cleanedMsg.tool_calls && Array.isArray(cleanedMsg.tool_calls)) {
        var validToolCalls = [];
        for (var tci = 0; tci < cleanedMsg.tool_calls.length; tci++) {
          var tc = cleanedMsg.tool_calls[tci];
          if (tc && tc.id && answeredToolCallIds[tc.id]) {
            validToolCalls.push(tc);
          }
        }
        if (validToolCalls.length > 0) {
          cleanedMsg.tool_calls = validToolCalls;
        } else {
          delete cleanedMsg.tool_calls;
          if (!cleanedMsg.content || !String(cleanedMsg.content).trim()) {
            cleanedMsg.content = '(Request stopped before tool execution)';
          }
        }
      } else if (!cleanedMsg.content || !String(cleanedMsg.content).trim()) {
        cleanedMsg.content = '(No response)';
      }
      sanitized.push(cleanedMsg);
      continue;
    }

    if (msg.role === 'tool') {
      if (!msg.content || !String(msg.content).trim()) {
        var fixedTool = Object.assign({}, msg);
        fixedTool.content = '(empty tool output)';
        sanitized.push(fixedTool);
      } else {
        sanitized.push(msg);
      }
      continue;
    }

    if (msg.role === 'user') {
      if (!msg.content && (!msg.images || !msg.images.length)) {
        var fixedUser = Object.assign({}, msg);
        fixedUser.content = '(empty message)';
        sanitized.push(fixedUser);
      } else {
        sanitized.push(msg);
      }
      continue;
    }

    sanitized.push(msg);
  }

  return sanitized;
}

function isTrailingErrorOnlyAssistantStub(msg) {
  if (!msg || typeof msg !== 'object' || msg.role !== 'assistant') return false;
  if (!msg.error) return false;
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) return false;
  var txt = typeof msg.content === 'string' ? msg.content.trim() : '';
  return txt.length === 0;
}

function normalizeHistoryForContinuation(history, isContinuation) {
  var list = Array.isArray(history) ? history.slice() : [];
  while (list.length > 0 && isTrailingErrorOnlyAssistantStub(list[list.length - 1])) {
    list.pop();
  }
  return list;
}

export async function buildMessages(userPrompt, options) {
  options = options || {};
  var isContinuationReq = Boolean(options.isContinuation);
  var history = normalizeHistoryForContinuation(options.history || [], isContinuationReq);
  var workspace = options.workspace || '';
  var toolResults = options.toolResults || [];
  var skills = options.skills || [];
  var memory = options.memory || [];
  var mcpContext = options.mcpContext || '';
  var knowledge = options.knowledge || {};  // projectKnowledge context

  var messages = [];

  // 1. System prompt
  var idObj = options && options.agentIdentity;
  var hasSubagentIdentity = Boolean(
    idObj &&
    idObj.agentType !== 'root' &&
    (
      idObj.agentType === 'subagent' ||
      Boolean(idObj.parentAgentId) ||
      (idObj.role && idObj.role !== 'Root Agent')
    )
  );
  var isSubagent = Boolean(hasSubagentIdentity || (options && options.agentType === 'subagent'));
  var systemContent = isSubagent ? SUBAGENT_SYSTEM_PROMPT : SYSTEM_PROMPT;
  if (!isSubagent && options.enableTts !== false) {
    systemContent += '\n\n' + TTS_SYSTEM_GUIDANCE;
  }
  if (workspace) {
    systemContent += '\n\n## CURRENT WORKSPACE\nThe active workspace directory is: ' + workspace;
    systemContent += '\nYou are running inside this folder. Use relative paths (e.g., \'src/main.py\' or \'.\').';
  }
  var canonicalSandbox = pathSecurity.getCanonicalSandboxRoot();
  if (canonicalSandbox) {
    systemContent += '\n\n## USER SANDBOX DIRECTORY\nThe dedicated user sandbox directory is: ' + canonicalSandbox;
    systemContent += '\nYou can safely use this folder for scratch work, experimentation, temporary files, or isolated scripts.';
    systemContent += '\n- To read, write, edit, or delete sandbox files, use relative alias `~/.coderun/sandbox/<file>` or `.coderun/sandbox/<file>`.';
    systemContent += '\n- In `run_terminal`, you can set cwd: \'~/.coderun/sandbox\' or run commands referencing sandbox files. The terminal automatically switches to the sandbox when running sandbox commands, and automatically switches back to the workspace root for workspace commands.';
  }
  // Shell/platform awareness for terminal command syntax
  var shellName = options.shellName || '';
  var platformName = options.platformName || '';
  if (shellName) {
    systemContent += '\nDetected Shell: ' + shellName;
    if (shellName.toLowerCase().includes('powershell') || shellName.toLowerCase().includes('pwsh')) {
      systemContent += '\nPOWERSHELL RULES:\n- DO NOT use `&&` to chain commands (it is invalid in Windows PowerShell and will fail with a ParserError).\n- To chain commands, use `;` (semicolon) instead, e.g. `cd folder; npm run dev`.\n- Make sure commands are compatible with PowerShell syntax.';
    } else if (shellName.toLowerCase().includes('cmd')) {
      systemContent += '\nCMD RULES: Use `cd dir && command` for sequential commands.';
    } else {
      systemContent += '\nUse `cd dir && command` for sequential commands.';
    }
  }
  if (platformName) {
    systemContent += '\nPlatform: ' + platformName;
  }

  // Load and inject user rules
  var rulesContent = await loadRules(workspace);
  if (rulesContent) {
    systemContent += '\n\n## USER RULES\n' +
      'The following rules MUST be followed without exception. ' +
      'These are user-defined project conventions:\n\n' +
      rulesContent;
  }

  systemContent += '\n\n## TERMINAL & DEV SERVER RULES:\n' +
    '- The user sees the live terminal execution output directly in a dedicated console box.\n' +
    '- DO NOT duplicate, repeat, or list the full command output in your text response. Summarize or explain the outcome briefly if needed.\n' +
    '- For long-running servers, dev watchers, or persistent daemons (e.g. `npm run dev`, `vite`, `python -m http.server`, `flask run`), ALWAYS pass `background: true` in `run_terminal`. The system routes background commands to a dedicated visible terminal (`CodeRun Background`) in VS Code, detects the listening port/URL, and allows you to proceed immediately without hanging.';

  systemContent += '\n\n## CLARIFICATION AND USER QUESTIONS:\n' +
    'When a user request is underspecified, ambiguous, or involves architectural/framework decisions (e.g. "build a website", "setup auth", "choose a database"), DO NOT guess or hallucinate.\n' +
    'Call the `ask_question` tool with a concise question and 2-4 concrete options.\n' +
    'Each option should ideally have a `label` (title) and a brief `description` (details/context) explaining the option, e.g.:\n' +
    'options: [\n' +
    '  { "label": "Vanilla HTML/CSS/JS", "description": "No framework dependencies, runs directly in browser" },\n' +
    '  { "label": "React + Tailwind", "description": "Component-based architecture with utility CSS" }\n' +
    ']\n' +
    'The user will be presented with a modern card with selectable choices and descriptions in the UI, and their choice will be returned to you so you can execute accurately.';

  systemContent += '\n\n## PLANNING AND PROGRESS TRACKING\n' +
    'You may use `create_plan` and `update_plan` when the user request genuinely benefits from structured tracking. ' +
    'Decide yourself whether planning is useful; do not create plans for simple answers or short single-step tasks.\n' +
    '\n' +
    '### Creating a plan:\n' +
    'Call `create_plan` with a `plan` string containing a bulleted checklist. Each task MUST start with ' +
    '\'- [ ]\' followed by a unique sequential numeric ID and description.\n' +
    'Example:\n' +
    '```\n' +
    '- [ ] 1 Analyze the project structure\n' +
    '- [ ] 2 Create the component files\n' +
    '- [ ] 3 Write unit tests\n' +
    '- [ ] 4 Update documentation\n' +
    '```\n' +
    '\n' +
    '### Updating a plan:\n' +
    'Call `update_plan` with the complete updated `plan` string. Change status boxes as you progress:\n' +
    '- `[ ]` = pending (not started)\n' +
    '- `[/]` = in progress (currently working on)\n' +
    '- `[x]` = completed (done)\n' +
    'You MUST include ALL tasks in the updated plan (not just the changed ones).\n' +
    'Example after completing task 1 and starting task 2:\n' +
    '```\n' +
    '- [x] 1 Analyze the project structure\n' +
    '- [/] 2 Create the component files\n' +
    '- [ ] 3 Write unit tests\n' +
    '- [ ] 4 Update documentation\n' +
    '```\n' +
    '\n' +
    '### STRICT PLAN UPDATE RULES:\n' +
    '1. NEVER skip calling `update_plan` during a multi-step task.\n' +
    '2. When you start working on a task, call `update_plan` marking it as `[/]` (in progress).\n' +
    '3. As soon as you complete the action(s) for a task, call `update_plan` immediately to mark it `[x]` (completed) and mark the next task `[/]` before proceeding.\n' +
    '4. DO NOT batch all actions together and only update the plan at the end. The user monitors the live Todos checklist in real time as each step executes.';
  if (skills.length) {
    systemContent += '\n\n## SKILLS\n' + skills.join('\n');
  }
  if (memory.length) {
    systemContent += '\n\n## MEMORY\n' + memory.map(formatMemoryItem).join('\n');
  }
  if (mcpContext) {
    systemContent += '\n\n## MCP CONTEXT\n' + mcpContext;
  }

  // Inject current local date (day-granular for KV-cache stability) and project knowledge context
  systemContent += buildCurrentDateSection();
  if (knowledge.projectMetadata) {
    systemContent += '\n\n## PROJECT METADATA\n';
    systemContent += '- Project: ' + (knowledge.projectMetadata.name || 'unknown') + '\n';
    systemContent += '- Files: ' + (knowledge.projectMetadata.fileCount || 0) + '\n';
  }
  if (knowledge.projectMemory) {
    systemContent += '\n\n' + knowledge.projectMemory;
  }
  if (knowledge.dependencyGraph) {
    systemContent += '\n\n' + knowledge.dependencyGraph;
  }
  if (knowledge.timeline) {
    systemContent += '\n\n' + knowledge.timeline;
  }
  if (knowledge.fileContext) {
    systemContent += '\n\n## INDEXED FILE CONTEXT\nUse searchFiles(query) to find relevant files. The index contains ' +
      (knowledge.fileCount || 0) + ' files.';
  }

  // Editor context (from ContextManager)
  if (knowledge.editorContext) {
    systemContent += '\n\n' + knowledge.editorContext;
  }

  // Active browser context (VS Code Integrated Browser vs Puppeteer MCP)
  if (knowledge.browserContext) {
    systemContent += '\n\n' + knowledge.browserContext;
  }

  // Existing plans (from Planning Engine)
  if (knowledge.activePlans) {
    systemContent += '\n\n' + knowledge.activePlans;
  }

  // Project learning (from Learning Engine)
  if (knowledge.learningContext) {
    systemContent += '\n\n' + knowledge.learningContext;
  }

  // Workspace Intelligence (from Workspace Intelligence Engine)
  if (knowledge.workspaceIntelligence) {
    systemContent += '\n\n' + knowledge.workspaceIntelligence;
  }

  // Checkpoint / undo context (from Checkpoint Engine)
  if (knowledge.checkpointContext) {
    systemContent += '\n\n' + knowledge.checkpointContext;
  }

  // Intent context (from ContextManager)
  if (knowledge.intentContext) {
    systemContent += '\n\n' + knowledge.intentContext;
  }

  // Suggested tools (from ContextManager)
  if (knowledge.suggestedTools) {
    systemContent += '\n\n' + knowledge.suggestedTools;
  }

  // Relevant files (from ContextManager)
  if (knowledge.relevantFiles && knowledge.relevantFiles.length) {
    systemContent += '\n\n## RELEVANT FILES\n';
    for (var rf = 0; rf < knowledge.relevantFiles.length; rf++) {
      systemContent += '- ' + knowledge.relevantFiles[rf] + '\n';
    }
    systemContent += '\nThese files may be relevant to the user\'s request. Read them if needed.';
  }

  // 2. Check unified external compaction checkpoint projection (never mutates stored history)
  var v2Record = options.v2CompactionRecord || null;
  var useUnifiedProjection = !options.legacyTestMode && (!options.compactCheckpoint || Boolean(v2Record));
  if (useUnifiedProjection) {
    var immutableSource = history.slice();
    var nextSeqCounter = immutableSource.length + 1;
    if (immutableSource.length > 0 && typeof immutableSource[immutableSource.length - 1].seq === 'number') {
      nextSeqCounter = Math.max(nextSeqCounter, immutableSource[immutableSource.length - 1].seq + 1);
    }
    for (var utrIdx = 0; utrIdx < toolResults.length; utrIdx++) {
      var uTr = toolResults[utrIdx];
      if (!uTr) continue;
      var uTrName = uTr.tool_name || uTr.name || '';
      var uTrMsg = {
        role: 'tool',
        kind: 'tool',
        seq: nextSeqCounter++,
        tool_call_id: uTr.tool_call_id,
        content: uTr.formattedResult
      };
      if (uTrName) {
        uTrMsg.tool_name = uTrName;
        uTrMsg.name = uTrName;
      }
      immutableSource.push(uTrMsg);
    }
    var lastHMsg = immutableSource.length > 0 ? immutableSource[immutableSource.length - 1] : null;
    var skipDupPrompt = isSubagent && lastHMsg && lastHMsg.role === 'user';
    if (userPrompt && !skipDupPrompt) {
      immutableSource.push({
        role: 'user',
        kind: 'user',
        seq: nextSeqCounter++,
        content: userPrompt,
        model: options.model || '',
        provider: options.provider || '',
        images: (options.images && options.images.length) ? options.images : undefined
      });
    } else if (isContinuationReq && !userPrompt && lastHMsg && lastHMsg.role === 'assistant') {
      immutableSource.push({
        role: 'user',
        kind: 'user',
        seq: nextSeqCounter++,
        content: 'Continue from where you stopped without repeating completed work.',
        model: options.model || '',
        provider: options.provider || ''
      });
    }
    var hasProvContext = Boolean(options.provider || options.model || (options.providerConfig && options.providerConfig.provider));
    var provCaps = options.providerCaps || (hasProvContext
      ? pct.resolveProviderCapabilities(options.provider, options.model, options.providerConfig)
      : { requiresActiveChainReasoning: false, usageIncludesCachedTokens: false, toolCallIdPattern: 'alnum40', requiresAlternation: false });
    var v2Budget = options.v2Budget || rmb.resolveModelBudget({
      window: te.getExtensionModelInputLimit(options.model, options.providerConfig),
      modelName: options.model || '',
      workingCeiling: options.workingCeiling,
      tokenSaver: options.tokenSaver
    });
    var fixedSysTokens = Math.ceil((systemContent.length + 12) / 2.6) + (options.toolSchemaTokens || 0);
    var v2Projection = bw.buildWireMessages(
      immutableSource,
      v2Record,
      v2Budget,
      { systemPromptText: systemContent, fixedTaxTokens: fixedSysTokens },
      { currentPageState: knowledge.browserContext || '', planSummary: options.planSummary || '' },
      provCaps
    );
    if (typeof options.onV2Projection === 'function') {
      options.onV2Projection(v2Projection);
    }
    if (v2Projection.status !== 'below_trigger') {
      return v2Projection.wire;
    }
  }

  messages.push({ role: 'system', content: systemContent });

  // Legacy path ignores v2 CompactionRecord cleanly and reads legacy checkpoint only when active (R5)
  var compactCheckpoint = options.compactCheckpoint || null;
  var historyStartIndex = 0;

  if (compactCheckpoint && compactCheckpoint.content && (compactCheckpoint.compactedUpTo >= 0 || compactCheckpoint.compactedUpToSeq > 0)) {
    messages.push({ role: 'user', content: compactCheckpoint.content });
    historyStartIndex = resolveSafeHistoryStartIndex(history, compactCheckpoint);
  }

  // 3. History (skip system messages, start after checkpoint boundary, preserve actual tool outputs)
  for (var i = historyStartIndex; i < history.length; i++) {
    var msg = history[i];
    if (msg.role === 'system') continue;

    var targetMsg = msg;
    if (msg.role === 'tool') {
      targetMsg = optimizeHistoricalToolMessage(msg);
    }

    var msgContent = targetMsg.role === 'tool'
      ? resolveToolMessageOutputContent(targetMsg)
      : (targetMsg.content !== undefined && targetMsg.content !== null ? targetMsg.content : '');

    var historyMsg = {
      role: targetMsg.role,
      content: msgContent,
      model: targetMsg.model || '',
      provider: targetMsg.provider || ''
    };
    if (targetMsg.thinking) historyMsg.thinking = targetMsg.thinking;
    if (targetMsg.thinkingKey) historyMsg.thinkingKey = targetMsg.thinkingKey;
    if (targetMsg.reasoning_content) historyMsg.reasoning_content = targetMsg.reasoning_content;
    if (targetMsg.reasoning) historyMsg.reasoning = targetMsg.reasoning;
    if (targetMsg.thought) historyMsg.thought = targetMsg.thought;
    if (targetMsg.error) historyMsg.error = targetMsg.error;
    if (targetMsg.tool_calls) historyMsg.tool_calls = targetMsg.tool_calls;
    if (targetMsg.tool_call_id) historyMsg.tool_call_id = targetMsg.tool_call_id;
    if (targetMsg.tool_name) historyMsg.tool_name = targetMsg.tool_name;
    if (targetMsg.name) historyMsg.name = targetMsg.name;
    if (targetMsg.role === 'tool' && !historyMsg.name && historyMsg.tool_name) {
      historyMsg.name = historyMsg.tool_name;
    }
    if (targetMsg.images) historyMsg.images = targetMsg.images;
    if (targetMsg.image && !historyMsg.images) historyMsg.images = [targetMsg.image];
    messages.push(historyMsg);
  }

  // 4. Tool results (if any from previous iteration)
  for (var j = 0; j < toolResults.length; j++) {
    var tr = toolResults[j];
    var activeToolName = tr.tool_name || tr.name || '';
    var activeToolMsg = {
      role: 'tool',
      tool_call_id: tr.tool_call_id,
      content: tr.formattedResult
    };
    if (activeToolName) {
      activeToolMsg.tool_name = activeToolName;
      activeToolMsg.name = activeToolName;
    }
    messages.push(activeToolMsg);
  }

  // 5. Current user prompt (skip if subagent history was already seeded cleanly with trailing user task prompt)
  var lastHistoryMsg = history.length > 0 ? history[history.length - 1] : null;
  var skipSubagentDuplicatePrompt = isSubagent && lastHistoryMsg && lastHistoryMsg.role === 'user';
  if (userPrompt && !skipSubagentDuplicatePrompt) {
    var userMsg = { 
      role: 'user', 
      content: userPrompt,
      model: options.model || '',
      provider: options.provider || ''
    };
    var currentImages = options.images || [];
    if (currentImages && currentImages.length) {
      userMsg.images = currentImages;
    }
    messages.push(userMsg);
  } else if (isContinuationReq && !userPrompt && lastHistoryMsg && lastHistoryMsg.role === 'assistant') {
    messages.push({
      role: 'user',
      content: 'Continue from where you stopped without repeating completed work.',
      model: options.model || '',
      provider: options.provider || ''
    });
  }

  return sanitizeMessageSequence(messages);
}

function buildCurrentDateSection(nowInput) {
  var now = nowInput instanceof Date ? nowInput : new Date();
  var yr = String(now.getFullYear());
  var mo = String(now.getMonth() + 1).padStart(2, '0');
  var dy = String(now.getDate()).padStart(2, '0');
  var isoDate = yr + '-' + mo + '-' + dy;
  var humanDate = '';
  try {
    humanDate = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  } catch (locErr) {
    console.debug('[PROMPT] Date locale fallback:', locErr ? locErr.message : locErr);
    humanDate = isoDate;
  }
  return '\n\n## CURRENT DATE\n- Today\'s local date: ' + isoDate + ' (' + humanDate + '). Never cite stale dates from memory when reporting current dates or timelines.';
}

export async function buildSystemPromptOnly(workspace, skills, memory, mcpContext) {
  var content = SYSTEM_PROMPT;
  if (workspace) {
    content += '\n\n## CURRENT WORKSPACE\nThe active workspace directory is: ' + workspace;
    content += '\nYou are running inside this folder. Use relative paths (e.g., \'src/main.py\' or \'.\').';
  }
  content += buildCurrentDateSection();
  var rulesContent = await loadRules(workspace);
  if (rulesContent) {
    content += '\n\n## USER RULES\n' +
      'The following rules MUST be followed without exception. ' +
      'These are user-defined project conventions:\n\n' +
      rulesContent;
  }
  if (skills && skills.length) {
    content += '\n\n## SKILLS\n' + skills.join('\n');
  }
  if (memory && memory.length) {
    content += '\n\n## MEMORY\n' + memory.map(formatMemoryItem).join('\n');
  }
  if (mcpContext) {
    content += '\n\n## MCP CONTEXT\n' + mcpContext;
  }
  return { role: 'system', content: content };
}

function getSubagentSystemPrompt() {
  return SUBAGENT_SYSTEM_PROMPT;
}

export async function buildSubagentMessages(task, subContext, workspace, agentIdentity) {
  var ident = agentIdentity || {};
  var content = getSubagentSystemPrompt();

  var wsStr = typeof workspace === 'string' ? workspace : (workspace && (workspace.fsPath || workspace.workspace || workspace.path || '')) || '';
  if (wsStr) {
    content += '\n\n## CURRENT WORKSPACE\nThe active workspace directory is: ' + wsStr;
    content += '\nYou are running inside this folder. Use relative paths (e.g., \'src/main.py\' or \'.\').';
  }

  var sandboxDir = (typeof pathSecurity.getCanonicalSandboxRoot === 'function') ? pathSecurity.getCanonicalSandboxRoot() : '';
  if (sandboxDir) {
    content += '\n\n## USER SANDBOX DIRECTORY\nThe dedicated user sandbox directory is: ' + sandboxDir;
  }
  content += buildCurrentDateSection();

  var rulesContent = await loadRules(wsStr);
  if (rulesContent) {
    content += '\n\n## USER RULES\nThe following rules MUST be followed without exception:\n\n' + rulesContent;
  }

  content += '\n\n## SUBAGENT EXECUTION IDENTITY\n' +
    'You are a specialized subagent running as: ' + (ident.name || ident.role || 'Subagent') + ' (ID: ' + (ident.id || '') + ').\n' +
    'You were created and delegated this objective by the main agent.\n' +
    'Focus strictly and thoroughly on your assigned task. Once your objective is achieved, provide a comprehensive final response summarizing your findings and any modifications made.\n' +
    'You do not have access to subagent tools and cannot spawn or control other subagents. You have direct access to reading, writing, editing, searching, and terminal tools to complete your work.';

  var userContent = '## ASSIGNED TASK\n' + (task || '');
  if (subContext) {
    userContent += '\n\n## ADDITIONAL CONTEXT FROM MAIN AGENT\n' + subContext;
  }

  return [
    { role: 'system', content: content },
    { role: 'user', content: userContent }
  ];
}

function resolveSafeHistoryStartIndex(history, rawCompactedUpTo) {
  if (!Array.isArray(history)) {
    return 0;
  }
  var startIdx = 0;
  var resolvedBySeq = false;
  if (rawCompactedUpTo && typeof rawCompactedUpTo === 'object') {
    var cpSeq = Number(rawCompactedUpTo.compactedUpToSeq);
    if (Number.isFinite(cpSeq) && cpSeq > 0) {
      var anySeqPresent = false;
      var firstGreaterIdx = history.length;
      for (var si = 0; si < history.length; si++) {
        var hSeq = history[si] && history[si].seq;
        if (typeof hSeq === 'number' && Number.isFinite(hSeq) && hSeq > 0) {
          anySeqPresent = true;
          if (hSeq > cpSeq) {
            firstGreaterIdx = si;
            break;
          }
        }
      }
      if (anySeqPresent) {
        startIdx = firstGreaterIdx;
        resolvedBySeq = true;
      }
    }
    if (!resolvedBySeq) {
      var cpIdx = rawCompactedUpTo.compactedUpTo;
      if (typeof cpIdx !== 'number' || cpIdx < 0) {
        return 0;
      }
      startIdx = cpIdx + 1;
    }
  } else {
    if (typeof rawCompactedUpTo !== 'number' || rawCompactedUpTo < 0) {
      return 0;
    }
    startIdx = rawCompactedUpTo + 1;
  }
  if (startIdx >= history.length) {
    return history.length;
  }
  // Never start post-checkpoint history in the middle of tool responses whose assistant(tool_calls) was before the boundary
  while (startIdx < history.length && history[startIdx] && history[startIdx].role === 'tool') {
    startIdx++;
  }
  return startIdx;
}

export { optimizeHistoricalToolMessage, sanitizeMessageSequence, resolveSafeHistoryStartIndex, buildCurrentDateSection };

