// contextEngine.js — Startup and per-iteration context assembly for the agent loop
// Extracted from agentLoop.js. Responsible for gathering knowledge, initialising traces,
// setting up goals, and refreshing the system prompt on each iteration.
// agentLoop calls these functions and uses the returned values — no logic leaks back.

import * as contextManager from '../../context/session/contextManager.js';
import * as projectKnowledge from '../../context/knowledge/projectKnowledge.js';
import * as planningManager from '../../context/planning/planningManager.js';
import * as goalTracker from '../../context/session/goalTracker.js';
import * as memoryManager from '../../context/session/memoryManager.js';
import * as timelineManager from '../../execution/timelineManager.js';
import * as executionTrace from '../../execution/executionTrace.js';
import * as mcpManager from '../../mcp/mcpManager.js';
import * as multiAgentRuntime from '../../execution/multiAgentRuntime.js';
import * as gitIntelligence from '../../context/workspace/gitIntelligence.js';
import * as runtime from '../state/runtime.js';
import * as events from '../state/events.js';
import * as bc from '../../context/workspace/browserContextProvider.js';
import * as lel from '../../manager/agent/liveExecutionLedger.js';

/**
 * Gather everything needed at agent startup: knowledge base, project metadata,
 * active plans, MCP context, trace initialisation, goals, and memory.
 *
 * Returns an object with:
 *   { knowledge, currentPlan, mcpCtx, activeTrace }
 *
 * All internal failures are swallowed — partial context is better than none.
 */
// Extract verbatim chronological non-notice user prompts from a conversation array
function extractUserPromptsFromMessages(msgs) {
  var prompts = [];
  if (!Array.isArray(msgs)) return prompts;
  for (var i = 0; i < msgs.length; i++) {
    var m = msgs[i];
    if (!m || m.role !== 'user') continue;
    if (m.kind === 'notice' || m.kind === 'checkpoint' || m.isSystemFeedback || m._isPreFlightNotice) continue;
    var rawText = typeof m._originalUserContent === 'string' ? m._originalUserContent : (typeof m.content === 'string' ? m.content : '');
    var trimmed = rawText.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('[SYSTEM RUNTIME NOTICE:') || trimmed.startsWith('[SUBAGENT NOTIFICATION:')) continue;
    if (trimmed === 'Continue' || trimmed === 'Continue from where you stopped without repeating completed work.') continue;
    if (prompts.indexOf(trimmed) === -1) {
      prompts.push(trimmed);
    }
  }
  return prompts;
}

// Extract unique changed file paths recorded in immutable tool calls or memoryManager
function collectSessionChangedFiles(sessionCtx, sessionId) {
  var combined = [];
  var memFiles = memoryManager.getAllChangedFiles(sessionId);
  for (var i = 0; i < memFiles.length; i++) {
    if (memFiles[i] && combined.indexOf(memFiles[i]) === -1) {
      combined.push(memFiles[i]);
    }
  }
  var uiMsgs = (sessionCtx && Array.isArray(sessionCtx.immutableUiMessages)) ? sessionCtx.immutableUiMessages : [];
  for (var mi = 0; mi < uiMsgs.length; mi++) {
    var msg = uiMsgs[mi];
    if (!msg || msg.role !== 'assistant' || !Array.isArray(msg.tool_calls)) continue;
    for (var ti = 0; ti < msg.tool_calls.length; ti++) {
      var tc = msg.tool_calls[ti];
      var fnName = tc && tc.function ? tc.function.name : '';
      if (fnName !== 'write_file' && fnName !== 'edit_file' && fnName !== 'patch_file' && fnName !== 'delete_file' && fnName !== 'multi_edit') {
        continue;
      }
      var rawArgs = tc.function ? tc.function.arguments : '';
      var parsedArgs = rawArgs;
      if (typeof rawArgs === 'string') {
        try { parsedArgs = JSON.parse(rawArgs); } catch (argErr) { console.debug('[CONTEXT ENGINE] Skipped unparseable tool args:', argErr ? argErr.message : argErr); parsedArgs = null; }
      }
      var fPath = parsedArgs && (parsedArgs.file_path || parsedArgs.path || parsedArgs.target_file);
      if (fPath && combined.indexOf(String(fPath)) === -1) {
        combined.push(String(fPath));
      }
    }
  }
  return combined;
}

var RECENT_VERBATIM_FOLLOWUPS = 5;
var OLDER_FOLLOWUP_CAP_CHARS = 400;
var MAX_OLDER_FOLLOWUPS_SHOWN = 10;

// Cap older follow-up instructions beyond the recent verbatim window while leaving latest items verbatim
function formatFollowUpInstructionText(rawText, indexFromStart, totalCount) {
  var text = String(rawText || '');
  var isRecent = (totalCount - 1 - indexFromStart) < RECENT_VERBATIM_FOLLOWUPS;
  if (isRecent || text.length <= OLDER_FOLLOWUP_CAP_CHARS) {
    return text;
  }
  var omitted = text.length - OLDER_FOLLOWUP_CAP_CHARS;
  return text.slice(0, OLDER_FOLLOWUP_CAP_CHARS) + '... [truncated, ' + omitted + ' chars omitted]';
}

// Build verbatim pinned goal + bounded follow-up instructions + changed files block
export function formatPinnedGoalBlock(sessionCtx, sessionId) {
  var prompts = extractUserPromptsFromMessages(sessionCtx && sessionCtx.immutableUiMessages);
  var origGoal = (prompts.length > 0 ? prompts[0] : '') ||
    (sessionCtx && sessionCtx.originalGoal ? String(sessionCtx.originalGoal).trim() : '') ||
    String(memoryManager.getCurrentGoal(sessionId) || '').trim();
  var followUps = prompts.length > 1 ? prompts.slice(1) : [];
  var curPrompt = sessionCtx && typeof sessionCtx.currentUserPrompt === 'string'
    ? sessionCtx.currentUserPrompt.trim()
    : '';
  if (
    curPrompt &&
    curPrompt !== origGoal &&
    curPrompt !== 'Continue' &&
    curPrompt !== 'Continue from where you stopped without repeating completed work.' &&
    followUps.indexOf(curPrompt) === -1
  ) {
    followUps.push(curPrompt);
  }
  var changedFiles = collectSessionChangedFiles(sessionCtx, sessionId);
  if (!origGoal && followUps.length === 0 && changedFiles.length === 0) {
    return '';
  }
  var lines = ['## PINNED GOAL & USER INSTRUCTIONS (VERBATIM)'];
  if (origGoal) {
    lines.push('ORIGINAL GOAL: ' + origGoal);
  }
  if (followUps.length > 0) {
    lines.push('ACTIVE INSTRUCTION (LATEST TURN): ' + followUps[followUps.length - 1]);
    var maxTotalShown = RECENT_VERBATIM_FOLLOWUPS + MAX_OLDER_FOLLOWUPS_SHOWN;
    var startIdx = Math.max(0, followUps.length - maxTotalShown);
    lines.push('USER INSTRUCTIONS:');
    if (startIdx > 0) {
      lines.push('- [... ' + startIdx + ' earlier follow-up instruction(s) omitted; preserved in full chat history]');
    }
    for (var fi = startIdx; fi < followUps.length; fi++) {
      lines.push((fi + 1) + '. ' + formatFollowUpInstructionText(followUps[fi], fi, followUps.length));
    }
  }
  if (changedFiles.length > 0) {
    lines.push('FILES CHANGED SO FAR: ' + changedFiles.join(', '));
  }
  return lines.join('\n');
}

export async function gatherStartupContext(
  effectivePrompt, userPrompt, workspace, sessionId,
  isContinuation, config, agentIdentity, images, sendEvent, extraOpts
) {
  // 1. Context manager (project knowledge, open files, memory, etc.)
  var contextResult = null;
  try {
    contextResult = await contextManager.gatherContext(effectivePrompt, workspace, sessionId);
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
  // A child stopped during context gathering must not start a new trace.
  if (extraOpts?.signal?.stopped || extraOpts?.signal?.aborted) return null;
  var knowledge = contextResult ? contextResult.knowledge : {};

  // 2. Ensure projectMetadata minimum structure
  if (!knowledge.projectMetadata) {
    try {
      if (projectKnowledge.getStats().ready) {
        knowledge.projectMetadata = projectKnowledge.getProjectMetadata();
        var stats = projectKnowledge.getStats();
        knowledge.fileCount = stats.tables && stats.tables.files ? stats.tables.files : 0;
        knowledge.fileContext = true;
      }
    } catch (_) {
      // Intentionally ignored to allow safe execution fallback
    }
    if (!knowledge.projectMemory) knowledge.projectMemory = '';
    if (!knowledge.dependencyGraph) knowledge.dependencyGraph = '';
    if (!knowledge.timeline) knowledge.timeline = '';
  }

  // 3. Timeline — session start marker
  try {
    var sessionLabel = String(effectivePrompt || '').substring(0, 60);
    timelineManager.addEvent('session:start', sessionLabel, sessionId);
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  // 4. Execution trace + goals + memory init
  var activeTrace = null;
  try {
    events.emit('TaskStarted', { goal: effectivePrompt, sessionId: sessionId });
    var runContext = {
      images: images || [],
      workspaceFolder: workspace || '',
      openFiles: (knowledge && knowledge.openFiles) || [],
      agentId: agentIdentity ? agentIdentity.agentId : 'root',
      parentAgentId: agentIdentity ? agentIdentity.parentAgentId : null,
      parentSessionId: agentIdentity ? agentIdentity.parentSessionId : null,
      depth: agentIdentity ? agentIdentity.depth : 0,
      role: agentIdentity ? agentIdentity.role : 'coder',
      agentType: agentIdentity ? agentIdentity.agentType : 'root'
    };
    activeTrace = executionTrace.startRun(
      sessionId, null, userPrompt || effectivePrompt,
      runContext, config.model, config.provider,
      isContinuation, agentIdentity
    );
    sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: activeTrace });

    var priorHistory = (extraOpts && Array.isArray(extraOpts.history)) ? extraOpts.history : [];
    var hasPriorHistory = priorHistory.length > 0;
    var historyPrompts = extractUserPromptsFromMessages(priorHistory);
    var firstGoal = (historyPrompts.length > 0 ? historyPrompts[0] : '') || userPrompt || effectivePrompt;

    if (!isContinuation && !hasPriorHistory) {
      goalTracker.initGoals(userPrompt || effectivePrompt, sessionId);
      memoryManager.clear(sessionId);
      memoryManager.setCurrentGoal(userPrompt || effectivePrompt, sessionId);
    } else {
      if (!goalTracker.hasGoals(sessionId) && !goalTracker.getActiveTask(sessionId)) {
        goalTracker.initGoals(firstGoal, sessionId);
      }
      if (!memoryManager.getCurrentGoal(sessionId) && firstGoal) {
        memoryManager.setCurrentGoal(firstGoal, sessionId);
      }
    }
  } catch (e) {
    console.error('[CONTEXT ENGINE] Failed to initialize trace/goals:', e);
  }

  // 5. Active plan retrieval
  var currentPlan = null;
  try {
    var sessionPlans = planningManager.getSessionPlans(sessionId);
    if (sessionPlans && sessionPlans.length) {
      currentPlan = sessionPlans[sessionPlans.length - 1];
      if (currentPlan) runtime.setCurrentPlan(currentPlan, sessionId);
      if (currentPlan && !knowledge.activePlans) {
        try {
          knowledge.activePlans = planningManager.getActivePlansContext(sessionId);
        } catch (_) {
          // Intentionally ignored to allow safe execution fallback
        }
      }
    }
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  // 6. MCP context string for system prompt
  var mcpCtx = '';
  try {
    mcpCtx = mcpManager.getMcpPromptContext();
  } catch (catchErr) { console.debug('[CONTEXT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }

  return { knowledge: knowledge, currentPlan: currentPlan, mcpCtx: mcpCtx, activeTrace: activeTrace };
}

// Remove stale startup browser sections so live iteration state owns ACTIVE BROWSER CONTEXT
function stripStaleSectionByHeading(basePrompt, marker) {
  var text = String(basePrompt || '');
  var idx = text.indexOf(marker);
  if (idx === -1) return text;
  var prefixStart = idx >= 2 && text.slice(idx - 2, idx) === '\n\n' ? idx - 2 : idx;
  var nextHeadingIdx = text.indexOf('\n\n## ', idx + marker.length);
  if (nextHeadingIdx === -1) {
    return text.slice(0, prefixStart);
  }
  return text.slice(0, prefixStart) + text.slice(nextHeadingIdx);
}

function stripStaleBrowserContextSection(basePrompt) {
  var stripped = stripStaleSectionByHeading(basePrompt, '## ACTIVE BROWSER CONTEXT');
  return stripStaleSectionByHeading(stripped, '## CURRENT BROWSER PAGE STATE');
}

/**
 * Refresh the system prompt (messages[0].content) at the start of each iteration.
 * Injects current role, plan, goal status, git state, live browser state, memory, and ledger.
 *
 * Mutates messages[0].content in-place — same behaviour as the inline code it replaces.
 * All failures are swallowed individually so one bad module cannot break the iteration.
 */
export async function refreshIterationContext(messages, targetState, sessionCtx, sessionId, workspace) {
  try {
    var roleName = multiAgentRuntime.mapStateToRole(
      targetState,
      sessionCtx.plan ? sessionCtx.plan.activeTaskAction : ''
    );
    var rolePrompt = multiAgentRuntime.getRolePrompt(roleName);
    var gitPrompt = await gitIntelligence.getGitPromptFragment(workspace);
    var memPrompt = memoryManager.getPromptFragment(sessionId);
    var goalPrompt = goalTracker.getStatusReport(sessionId);
    var activePlanCtx = planningManager.getActivePlansContext(sessionId);
    var browserPrompt = bc.getBrowserContextSummary();

    if (messages && messages.length > 0 && messages[0].role === 'system') {
      var pinnedGoalPrompt = formatPinnedGoalBlock(sessionCtx, sessionId);
      var ledgerPrompt = lel.formatLiveExecutionLedger(sessionCtx);
      var basePrompt = stripStaleBrowserContextSection(messages[0].content.split('\n\n## ACTIVE EXECUTION CONTEXT')[0]);
      messages[0].content = basePrompt +
        '\n\n## ACTIVE EXECUTION CONTEXT\n' +
        rolePrompt + '\n\n' +
        (pinnedGoalPrompt ? pinnedGoalPrompt + '\n\n' : '') +
        (activePlanCtx ? activePlanCtx + '\n\n' : '') +
        (browserPrompt ? browserPrompt + '\n\n' : '') +
        goalPrompt + '\n\n' +
        gitPrompt + '\n\n' +
        memPrompt +
        (ledgerPrompt ? ('\n\n' + ledgerPrompt) : '');
    }
  } catch (e) {
    console.error('[CONTEXT ENGINE] Failed to refresh iteration context:', e);
  }
}
