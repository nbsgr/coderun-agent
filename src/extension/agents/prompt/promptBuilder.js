// promptBuilder.js — Assembles the final prompt from all context pieces
// No concatenation inside agent.js — everything happens here.

import * as attachmentPolicy from '../../providers/attachmentPolicy.js';
import { SYSTEM_PROMPT, SUBAGENT_SYSTEM_PROMPT, TTS_SYSTEM_GUIDANCE } from '../config/constants.js';
import { loadRules } from '../../context/workspace/rulesLoader.js';
import * as pathSecurity from '../../tools/pathSecurity.js';
import * as ap from './adaptivePrompt.js';
import * as bw from '../../context/compaction/engine/buildWireMessages.js';
import * as pct from '../../providers/capabilities/providerCapsTable.js';
import * as te from '../../manager/agent/tokenEstimator.js';

var SYSTEM_SECTION_CAPS = {
  skills: 6000,
  memory: 4000,
  mcpContext: 8000,
  projectMemory: 5000,
  dependencyGraph: 5000,
  timeline: 4000,
  editorContext: 4000,
  browserContext: 4000,
  activePlans: 6000,
  learningContext: 4000,
  workspaceIntelligence: 6000,
  checkpointContext: 3000,
  intentContext: 2000,
  suggestedTools: 2000,
  relevantFilesMaxItems: 25
};

function capSystemSectionText(rawText, maxChars, label) {
  var text = rawText === undefined || rawText === null ? '' : String(rawText);
  if (!maxChars || text.length <= maxChars) return text;
  var omitted = text.length - maxChars;
  console.warn('[CONTEXT] Truncated ' + (label || 'section') + ' section ([truncated, ' + omitted + ' chars omitted], limit=' + maxChars + ').');
  return text.slice(0, maxChars) + '\n[truncated, ' + omitted + ' chars omitted from ' + (label || 'section') + ']';
}

function formatMemoryItem(m) {
  return '- ' + m;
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
  var systemContent = ap.build(isSubagent ? SUBAGENT_SYSTEM_PROMPT : SYSTEM_PROMPT, userPrompt, options);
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
      'Respect applicable guidance within its scope. Current user instructions and tool permissions take precedence. ' +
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
    'Example after inspecting the project structure and before starting task 2:\n' +
    '```\n' +
    '- [x] 1 Analyze the project structure\n' +
    '- [ ] 2 Create the component files\n' +
    '- [ ] 3 Write unit tests\n' +
    '- [ ] 4 Update documentation\n' +
    '```\n' +
    '\n' +
    '### STRICT PLAN UPDATE RULES:\n' +
    '1. Split independently verifiable actions into separate items. Create the plan with every item pending. Execute the first item before calling `update_plan`.\n' +
    '2. Wait for tool results and inspect them. Only mark [x] when every part succeeded. Listing tools or checking sandbox status does not create assets. A launch is not a finished job.\n' +
    '3. Call `update_plan` alone in a later response after execution. Never batch it with the work. Leave unstarted items pending and use [/] only for work already underway.\n' +
    '4. Keep IDs and descriptions stable. Choose tools appropriate to the task. Report blockers and unfinished work honestly. Include a requested summary in your visible response before marking its item complete.';
  if (skills.length) {
    systemContent += '\n\n## SKILLS\n' + capSystemSectionText(skills.join('\n'), SYSTEM_SECTION_CAPS.skills, 'skills');
  }
  if (memory.length) {
    systemContent += '\n\n## MEMORY\n' + capSystemSectionText(memory.map(formatMemoryItem).join('\n'), SYSTEM_SECTION_CAPS.memory, 'memory');
  }
  if (mcpContext) {
    systemContent += '\n\n## MCP CONTEXT\n' + capSystemSectionText(mcpContext, SYSTEM_SECTION_CAPS.mcpContext, 'MCP context');
  }

  // Inject current local date (day-granular for KV-cache stability) and project knowledge context
  systemContent += buildCurrentDateSection();
  if (knowledge.projectMetadata) {
    systemContent += '\n\n## PROJECT METADATA\n';
    systemContent += '- Project: ' + (knowledge.projectMetadata.name || 'unknown') + '\n';
    systemContent += '- Files: ' + (knowledge.projectMetadata.fileCount || 0) + '\n';
  }
  if (knowledge.projectMemory) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.projectMemory, SYSTEM_SECTION_CAPS.projectMemory, 'project memory');
  }
  if (knowledge.dependencyGraph) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.dependencyGraph, SYSTEM_SECTION_CAPS.dependencyGraph, 'dependency graph');
  }
  if (knowledge.timeline) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.timeline, SYSTEM_SECTION_CAPS.timeline, 'timeline');
  }
  if (knowledge.fileContext) {
    systemContent += '\n\n## INDEXED FILE CONTEXT\nUse searchFiles(query) to find relevant files. The index contains ' +
      (knowledge.fileCount || 0) + ' files.';
  }

  // Editor context (from ContextManager)
  if (knowledge.editorContext) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.editorContext, SYSTEM_SECTION_CAPS.editorContext, 'editor context');
  }

  // Active browser context (VS Code Integrated Browser vs Puppeteer MCP)
  if (knowledge.browserContext) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.browserContext, SYSTEM_SECTION_CAPS.browserContext, 'browser context');
  }

  // Existing plans (from Planning Engine)
  if (knowledge.activePlans) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.activePlans, SYSTEM_SECTION_CAPS.activePlans, 'active plans');
  }

  // Project learning (from Learning Engine)
  if (knowledge.learningContext) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.learningContext, SYSTEM_SECTION_CAPS.learningContext, 'learning context');
  }

  // Workspace Intelligence (from Workspace Intelligence Engine)
  if (knowledge.workspaceIntelligence) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.workspaceIntelligence, SYSTEM_SECTION_CAPS.workspaceIntelligence, 'workspace intelligence');
  }

  // Checkpoint / undo context (from Checkpoint Engine)
  if (knowledge.checkpointContext) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.checkpointContext, SYSTEM_SECTION_CAPS.checkpointContext, 'checkpoint context');
  }

  // Intent context (from ContextManager)
  if (knowledge.intentContext) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.intentContext, SYSTEM_SECTION_CAPS.intentContext, 'intent context');
  }

  // Suggested tools (from ContextManager)
  if (knowledge.suggestedTools) {
    systemContent += '\n\n' + capSystemSectionText(knowledge.suggestedTools, SYSTEM_SECTION_CAPS.suggestedTools, 'suggested tools');
  }

  // Relevant files (from ContextManager)
  if (knowledge.relevantFiles && knowledge.relevantFiles.length) {
    systemContent += '\n\n## RELEVANT FILES\n';
    var maxRelCount = Math.min(knowledge.relevantFiles.length, SYSTEM_SECTION_CAPS.relevantFilesMaxItems);
    for (var rf = 0; rf < maxRelCount; rf++) {
      systemContent += '- ' + knowledge.relevantFiles[rf] + '\n';
    }
    if (knowledge.relevantFiles.length > maxRelCount) {
      systemContent += '- ... (' + (knowledge.relevantFiles.length - maxRelCount) + ' additional files omitted; use searchFiles to discover more)\n';
    }
    systemContent += '\nThese files may be relevant to the user\'s request. Read them if needed.';
  }

  // 2. Single unified wire projection pipeline (sanitize + compact via buildWireMessages across all thresholds)
  var v2Record = options.v2CompactionRecord || null;
  if (options.previewBaseOnly) return [{ role: 'system', content: systemContent }];
  // Transcript-only details are not model input.
  function modelMessage(message) {
    if (!message?.completedPlan && !message?.hookRuns && !message?.completionEvidence) return message;
    var copy = { ...message };
    delete copy.completedPlan;
    delete copy.completionEvidence;
    delete copy.hookRuns;
    return copy;
  }
  var immutableSource = history.map(modelMessage);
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
  var skipDupPrompt = isDuplicateTrailingUserPrompt(lastHMsg, userPrompt, options.images, isSubagent, options.attachments);
  if (skipDupPrompt && isSubagent && lastHMsg?.role === 'user' && (options.images?.length || options.attachments?.length)) {
    immutableSource[immutableSource.length - 1] = Object.assign({}, lastHMsg, {
      images: options.images, attachments: options.attachments
    });
  }
  if (userPrompt && !skipDupPrompt) {
    immutableSource.push({
      role: 'user',
      kind: 'user',
      seq: nextSeqCounter++,
      content: userPrompt,
      model: options.model || '',
      provider: options.provider || '',
      attachments: options.attachments?.length ? options.attachments : undefined,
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
  attachmentPolicy.filterHistory(immutableSource, options.providerConfig || options);
  var hasProvContext = Boolean(options.provider || options.model || (options.providerConfig && options.providerConfig.provider));
  var provCaps = options.providerCaps || (hasProvContext
    ? pct.resolveProviderCapabilities(options.provider, options.model, options.providerConfig)
    : { requiresActiveChainReasoning: false, usageIncludesCachedTokens: false, toolCallIdPattern: 'alnum40', requiresAlternation: false });
  var budgetCfg = options.providerConfig || { model: options.model, provider: options.provider };
  var v2Budget = options.v2Budget || te.resolveUnifiedCompactionBudget(budgetCfg, {
    workingCeiling: options.workingCeiling,
    tokenSaver: options.tokenSaver,
    suppressWarning: true
  }).budget;
  var fixedSysTokens = Math.ceil((systemContent.length + 12) / 2.6) + (options.toolSchemaTokens || 0);
  // Avoid duplicating browserContext (already embedded in systemContent above) via liveState.currentPageState
  var v2Projection = bw.buildWireMessages(
    immutableSource,
    v2Record,
    v2Budget,
    { systemPromptText: systemContent, progress: options.compactionProgress, toolCount: options.toolCount, fixedTaxTokens: fixedSysTokens },
    { currentPageState: '', planSummary: options.planSummary || '' },
    provCaps
  );
  if (typeof options.onV2Projection === 'function') {
    options.onV2Projection(v2Projection);
  }
  return v2Projection.wire;
}

// Detect when hydrated history already ends with the current userPrompt so wire alternation never doubles it
function isDuplicateTrailingUserPrompt(lastMsg, nextPrompt, images, isSubagent, attachments) {
  if (!lastMsg || lastMsg.role !== 'user' || !nextPrompt) {
    return false;
  }
  if (isSubagent) {
    return true;
  }
  var prevRaw = typeof lastMsg._originalUserContent === 'string'
    ? lastMsg._originalUserContent
    : (typeof lastMsg.content === 'string' ? lastMsg.content : '');
  if (prevRaw.trim() !== String(nextPrompt).trim()) {
    return false;
  }
  if (Array.isArray(images) && images.length > 0) {
    var prior = lastMsg.images || (lastMsg.image ? [lastMsg.image] : []);
    if (prior.length !== images.length) return false;
    for (var i = 0; i < images.length; i++) {
      if (prior[i] !== images[i]) return false;
    }
  }
  if (attachments?.length && JSON.stringify(lastMsg.attachments) !== JSON.stringify(attachments)) return false;
  return true;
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
      'Respect applicable guidance within its scope. Current user instructions and tool permissions take precedence. ' +
      'These are user-defined project conventions:\n\n' +
      rulesContent;
  }
  if (skills && skills.length) {
    content += '\n\n## SKILLS\n' + capSystemSectionText(skills.join('\n'), SYSTEM_SECTION_CAPS.skills, 'skills');
  }
  if (memory && memory.length) {
    content += '\n\n## MEMORY\n' + capSystemSectionText(memory.map(formatMemoryItem).join('\n'), SYSTEM_SECTION_CAPS.memory, 'memory');
  }
  if (mcpContext) {
    content += '\n\n## MCP CONTEXT\n' + capSystemSectionText(mcpContext, SYSTEM_SECTION_CAPS.mcpContext, 'MCP context');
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
    content += '\n\n## USER RULES\nRespect applicable guidance within its scope. Current user instructions and tool permissions take precedence:\n\n' + rulesContent;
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

