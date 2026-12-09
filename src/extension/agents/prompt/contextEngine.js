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
export async function gatherStartupContext(
  effectivePrompt, userPrompt, workspace, sessionId,
  isContinuation, config, agentIdentity, images, sendEvent
) {
  // 1. Context manager (project knowledge, open files, memory, etc.)
  var contextResult = null;
  try {
    contextResult = await contextManager.gatherContext(effectivePrompt, workspace, sessionId);
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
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

    if (!isContinuation) {
      goalTracker.initGoals(userPrompt, sessionId);
      memoryManager.clear(sessionId);
      memoryManager.setCurrentGoal(userPrompt, sessionId);
    } else {
      if (!goalTracker.hasGoals(sessionId) && !goalTracker.getActiveTask(sessionId)) {
        goalTracker.initGoals(effectivePrompt, sessionId);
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

// Remove stale startup browser summary so live iteration state owns ACTIVE BROWSER CONTEXT
function stripStaleBrowserContextSection(basePrompt) {
  var text = String(basePrompt || '');
  var marker = '## ACTIVE BROWSER CONTEXT';
  var idx = text.indexOf(marker);
  if (idx === -1) return text;
  var prefixStart = idx >= 2 && text.slice(idx - 2, idx) === '\n\n' ? idx - 2 : idx;
  var nextHeadingIdx = text.indexOf('\n\n## ', idx + marker.length);
  if (nextHeadingIdx === -1) {
    return text.slice(0, prefixStart);
  }
  return text.slice(0, prefixStart) + text.slice(nextHeadingIdx);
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
      var ledgerPrompt = lel.formatLiveExecutionLedger(sessionCtx);
      var basePrompt = stripStaleBrowserContextSection(messages[0].content.split('\n\n## ACTIVE EXECUTION CONTEXT')[0]);
      messages[0].content = basePrompt +
        '\n\n## ACTIVE EXECUTION CONTEXT\n' +
        rolePrompt + '\n\n' +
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
