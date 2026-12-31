import * as limits from './shared/toolArgumentLimits.js';
import * as ml from '../manager/agent/mutationLedger.js';
import * as vl from '../manager/agent/verificationLedger.js';
import * as we from '../manager/agent/workspaceEvidence.js';
// toolExecutor.js — Tool execution engine and result formatting
// Responsible for argument parsing, permission verification, generator-based execution,
// step verification, recovery actions, and trace recording.

import { EVENT_TYPES } from '../agents/config/constants.js';
import * as toolRegistry from './toolRegistry.js';
import { formatResult as formatToolResult } from './toolRegistry.js';
import { buildToolContext, isMutationTool } from '../agents/prompt/toolContextBuilder.js';
import * as inbox from '../manager/chats/inbox.js';
import * as instructions from '../context/workspace/projectInstructions.js';
import * as sc from './permissionScope.js';
import * as modes from './permissionModes.js';
import * as memoryManager from '../context/session/memoryManager.js';
import * as learningManager from '../context/workspace/learningManager.js';
import * as timelineManager from '../execution/timelineManager.js';
import * as verificationManager from '../execution/verificationManager.js';
import * as recoveryEngine from '../execution/recoveryEngine.js';
import * as observationEngine from '../execution/observationEngine.js';
import * as executionTrace from '../execution/executionTrace.js';
import * as diffManager from './diffManager.js';
import * as checkpointManager from './checkpointManager.js';
import * as pr from './shared/permissionRecordHelper.js';
import * as al from './shared/toolActionLogHelper.js';
import * as co from './shared/classifyToolOutcome.js';
import * as agentState from '../agents/state/agentState.js';
import * as events from '../agents/state/events.js';

export { formatResult as formatToolResult, formatToolCallsForHistory } from './toolRegistry.js';

var DEBUG = false;
function dbg() {
  if (DEBUG) {
    console.log.apply(console, arguments);
  }
}

/**
 * Format an execution report into a readable string for the LLM.
 */
export function formatExecutionReport(report) {
  if (!report) return 'No execution report.';

  var lines = ['## EXECUTION REPORT'];
  lines.push('Plan: ' + (report.planId || 'unknown'));
  lines.push('Status: ' + report.status);
  lines.push('Total duration: ' + report.totalDuration + 'ms');

  if (report.error) {
    lines.push('Error: ' + report.error);
  }

  if (report.steps && report.steps.length) {
    lines.push('');
    lines.push('Steps:');
    for (var i = 0; i < report.steps.length; i++) {
      var s = report.steps[i];
      var icon = s.status === 'completed' ? '✓' : s.status === 'error' ? '✗' : '→';
      lines.push('  ' + icon + ' Step ' + s.order + ' (' + s.action + '): ' + s.status + ' [' + s.duration + 'ms]');
      if (s.error) lines.push('    Error: ' + s.error);
    }
  }

  return lines.join('\n');
}

/**
 * Robust JSON arguments parsing with markdown fence stripping and concatenated JSON object recovery.
 */
export function robustParseToolArguments(rawArgs, toolName) {
  if (!rawArgs) return { argsList: [{}] };
  try {
    limits.validateArguments(rawArgs, toolName);
  } catch (error) {
    return { argsList: [{ _jsonParseError: error.message }] };
  }
  if (typeof rawArgs === 'object') return { argsList: [rawArgs] };

  var str = String(rawArgs).trim();
  if (!str) return { argsList: [{}] };

  // 1. Strip markdown code fences if present (e.g. ```json ... ```)
  if (str.startsWith('```json')) {
    str = str.replace(/^```json\s*/i, '').replace(/\s*```$/, '').trim();
  } else if (str.startsWith('```')) {
    str = str.replace(/^```\s*/i, '').replace(/\s*```$/, '').trim();
  }

  // 2. Try direct standard JSON.parse
  try {
    var parsed = JSON.parse(str);
    if (parsed && typeof parsed === 'object') {
      return { argsList: [parsed] };
    }
    return { argsList: [{}] };
  } catch (err) {
    // 3. Scan and recover concatenated or trailing JSON objects
    var extractedList = [];
    var remaining = str;

    while (remaining.length > 0) {
      remaining = remaining.trim();
      if (!remaining.startsWith('{')) {
        var nextBrace = remaining.indexOf('{');
        if (nextBrace === -1) break;
        remaining = remaining.substring(nextBrace);
      }

      var parsedObj = null;
      var lastSuccessIdx = -1;
      var depth = 0;
      var inString = false;
      var escape = false;

      for (var i = 0; i < remaining.length; i++) {
        var ch = remaining[i];
        if (escape) {
          escape = false;
          continue;
        }
        if (ch === '\\') {
          escape = true;
          continue;
        }
        if (ch === '"') {
          inString = !inString;
          continue;
        }
        if (!inString) {
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              var candidate = remaining.substring(0, i + 1);
              try {
                parsedObj = JSON.parse(candidate);
                lastSuccessIdx = i + 1;
                break;
              } catch (catchErr) { console.debug('[TOOLS] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
            }
          }
        }
      }

      if (parsedObj && typeof parsedObj === 'object') {
        if (extractedList.length >= limits.maxCalls) return { argsList: [{ _jsonParseError: 'Too many concatenated tool calls' }] };
        extractedList.push(parsedObj);
        remaining = remaining.substring(lastSuccessIdx);
      } else {
        break;
      }
    }

    if (extractedList.length > 0) {
      return { argsList: extractedList };
    }

    // 4. Return parse error if no JSON object could be extracted
    return { argsList: [{ _jsonParseError: err.message, _rawArgs: str }] };
  }
}

/**
 * Consume an async tool generator safely, normalizing events, tracking patches/checkpoints, and streaming to UI.
 */
async function consumeToolGenerator(generator, opts) {
  var toolName = opts.toolName;
  var tcId = opts.tcId;
  var sessionId = opts.sessionId;
  var args = opts.args;
  var toolContext = opts.toolContext;
  var sendEvent = opts.sendEvent;
  var signal = opts.signal;
  var checkpointsCreated = opts.checkpointsCreated;
  var createdDiffIds = opts.createdDiffIds;
  var trackDiffs = opts.trackDiffs !== false;
  var trackCheckpoints = opts.trackCheckpoints !== false;
  var lastResult = null;
  var eventCount = 0;
  var actionCollector = al.createToolActionCollector();

  try {
    for await (var event of generator) {
      if (signal && (signal.stopped || signal.aborted)) {
        break;
      }
      eventCount++;
      dbg('[AGENT LOOP] Generator event #' + eventCount + ' for', toolName, 'type:', event.type, 'success:', event.success);
      if (event.type === 'action') {
        actionCollector.record(event);
      }
      event.toolCallId = tcId;
      if (!event.sessionId) {
        event.sessionId = sessionId;
      }
      if (!event.tool) {
        event.tool = toolName;
      }
      if (!event.tool_name) {
        event.tool_name = toolName;
      }
      if (!event.args && args) {
        event.args = args;
      }

      if (event.type === 'result') {
        event.type = 'tool_result';
        event.success = true;
        if (!event.outcomeStatus) {
          event.outcomeStatus = 'succeeded';
        }
        if (typeof event.result === 'string') {
          if (event.content === undefined) {
            event.content = event.result || 'Completed';
          }
          if (event.message === event.result) {
            delete event.message;
          }
          delete event.result;
        } else if (event.content === undefined && event.message === undefined) {
          event.content = event.result ? event.result : 'Completed';
        }
      } else if (event.type === 'error') {
        event.type = 'tool_result';
        event.success = false;
        if (!event.outcomeStatus) {
          event.outcomeStatus = (event.timedOut || event.timeout) ? 'timeout' : 'failed';
        }
        event.message = event.error || 'Failed';
      }

  var mediaEvents = (Array.isArray(event.mediaList) && event.mediaList.length > 0)
        ? event.mediaList
        : (event.media ? [event.media] : []);
      for (var mi = 0; mi < mediaEvents.length; mi++) {
        var mediaItem = mediaEvents[mi];
        if (!mediaItem) continue;
        sendEvent({
          type: 'media_generated',
          mediaType: mediaItem.type || 'image',
          filePath: mediaItem.filePath,
          filename: mediaItem.filename,
          model: mediaItem.model,
          toolCallId: tcId,
          sessionId: sessionId
        });
      }

      if (trackDiffs && event.type === 'request_diff' && event.id) {
        event.sessionId = sessionId;
        if (!event.agentId && toolContext && toolContext.agentId) {
          event.agentId = toolContext.agentId;
        }
        if (!event.parentAgentId && toolContext && toolContext.parentAgentId) {
          event.parentAgentId = toolContext.parentAgentId;
        }
        if (!event.parentSessionId && toolContext && toolContext.parentSessionId) {
          event.parentSessionId = toolContext.parentSessionId;
        }
        if (!event.rootSessionId && toolContext && toolContext.rootSessionId) {
          event.rootSessionId = toolContext.rootSessionId;
        }
        if (!event.subagentName && toolContext && toolContext.agentName && toolContext.agentType === 'subagent') {
          event.subagentName = toolContext.agentName;
        }
        diffManager.storePatch(event, toolContext?.workspace);
        if (createdDiffIds) createdDiffIds.push(event.id);
      }

      if ((event.type === 'ask_question' || event.type === 'question_resolved') && event.id) {
        event.sessionId = sessionId;
        if (!event.parentSessionId && toolContext && toolContext.parentSessionId) {
          event.parentSessionId = toolContext.parentSessionId;
        }
        if (!event.rootSessionId && toolContext && toolContext.rootSessionId) {
          event.rootSessionId = toolContext.rootSessionId;
        }
        if (!event.subagentName && toolContext && toolContext.agentName && toolContext.agentType === 'subagent') {
          event.subagentName = toolContext.agentName;
        }
      }

      if (trackCheckpoints && event.type === 'tool_result' && Array.isArray(event.applied) && checkpointsCreated && isMutationTool(toolName)) {
        for (var change of event.applied) {
          if (!change?.checkpoint || !change.file) continue;
          var checkpoint = { id: change.checkpoint, filePath: change.file, toolCallId: tcId, label: 'Refactor ' + change.file,
            agentId: toolContext?.agentId || 'root', parentAgentId: toolContext?.parentAgentId || null,
            parentSessionId: toolContext?.parentSessionId || null, isDir: false };
          checkpointsCreated.push(checkpoint);
          sendEvent({ type: 'checkpoints_created', checkpoints: [checkpoint] });
        }
      }

      if (trackCheckpoints && event.type === 'tool_result' && event.checkpoint_id && checkpointsCreated) {
        var targetPath = event.file_path || event.folder_path || (args && (args.file_path || args.folder_path)) || '';
        var actionLabel = '';
        if (toolName === 'create_folder') {
          actionLabel = 'Created: ' + targetPath;
        } else if (toolName === 'delete_folder') {
          actionLabel = 'Deleted: ' + targetPath;
        } else if (toolName === 'delete_file') {
          actionLabel = 'Deleted: ' + targetPath;
        } else if (toolName === 'write_file') {
          actionLabel = (event.is_new_file || !event.existed) ? ('Created: ' + targetPath) : ('Write: ' + targetPath);
        } else if (toolName === 'edit_file') {
          actionLabel = 'Edit: ' + targetPath;
        } else if (toolName === 'patch_file') {
          actionLabel = 'Patches: ' + targetPath;
        } else {
          actionLabel = 'Edit: ' + targetPath;
        }

        var agentIdentity = toolContext ? { agentId: toolContext.agentId, parentAgentId: toolContext.parentAgentId, parentSessionId: toolContext.parentSessionId } : {};
        var cpObj = {
          id: event.checkpoint_id,
          filePath: targetPath,
          toolCallId: tcId,
          agentId: agentIdentity.agentId || 'root',
          parentAgentId: agentIdentity.parentAgentId || null,
          parentSessionId: agentIdentity.parentSessionId || null,
          isDir: event.is_directory || toolName === 'create_folder' || toolName === 'delete_folder',
          label: actionLabel
        };
        checkpointsCreated.push(cpObj);
        sendEvent({ type: 'checkpoints_created', checkpoints: [cpObj] });
      }

      sendEvent(event);
      if (event.type === 'tool_result') {
        lastResult = event;
      }
    }
    // Ensure a running tool interrupted by user stop receives explicit 'stopped' outcomeStatus
    if (signal && (signal.stopped || signal.aborted)) {
      if (!lastResult || (lastResult.outcomeStatus !== 'denied' && lastResult.outcomeStatus !== 'cancelled' && lastResult.outcomeStatus !== 'stopped')) {
        lastResult = Object.assign({
          type: EVENT_TYPES.TOOL_RESULT,
          tool: toolName,
          tool_name: toolName,
          args: args,
          toolCallId: tcId,
          success: false,
          stopped: true,
          status: 'stopped',
          outcomeStatus: 'stopped',
          message: 'Stopped by user.'
        }, lastResult || {}, {
          stopped: true,
          status: 'stopped',
          outcomeStatus: 'stopped',
          success: false
        });
        sendEvent(lastResult);
      }
    }
  } finally {
    if (lastResult && typeof lastResult === 'object') {
      actionCollector.attachTo(lastResult);
      if (!lastResult.outcomeStatus) {
        lastResult.outcomeStatus = co.classifyToolOutcome(toolName, lastResult, lastResult);
      }
    }
    dbg('[AGENT LOOP] consumeToolGenerator finally for', toolName, 'eventCount:', eventCount, 'lastResult:', lastResult ? (lastResult.success !== false ? 'success' : 'fail') : 'null');
  }
  return lastResult;
}

/**
 * Executes a single tool call with permission gating, event streaming, verification, recovery, and tracing.
 */
export async function executeSingleToolCall(workspace, sessionId, iteration, dispatch, askPermission, userPrompt, history, sessionCtx, tc, index, signal) {
  var decisionResult = {};
  function sendEvent(event) {
    if (event.type === EVENT_TYPES.TOOL_RESULT && event.toolCallId === tcId && decisionResult.permissionRecord) {
      event.permissionRecord = decisionResult.permissionRecord;
    }
    return dispatch(event);
  }
  var toolName = tc.function && tc.function.name;
  var rawArgs = tc.function ? tc.function.arguments : {};
  var args = rawArgs;
  if (rawArgs) {
    var parsedArgsWrap = robustParseToolArguments(rawArgs, toolName);
    args = (parsedArgsWrap && parsedArgsWrap.argsList && parsedArgsWrap.argsList[0]) || {};
  }
  var tcId = tc.id || 'call_' + iteration + '_' + index;
  var initialRevision = vl.currentRevision(sessionCtx || {});

  args = (args && typeof args === 'object') ? args : {};

  if (args._jsonParseError) {
    var jsonErrText = 'Error: Malformed JSON arguments for tool "' + toolName + '": ' + args._jsonParseError + '. Please provide valid JSON parameters.';
    var malformed = { success: false, outcomeStatus: 'failed', error: jsonErrText, message: jsonErrText };
    ml.observe(sessionCtx, toolName, args, malformed, tcId, isMutationTool(toolName), false, initialRevision);
    if (sessionCtx?.journal) {
      if (sessionCtx.agentIdentity?.agentType === 'subagent') {
        executionTrace.recordToolCall(sessionId, iteration, {
          id: tcId, toolName, input: args, output: malformed.message, rawResult: malformed, success: false, outcomeStatus: malformed.outcomeStatus
        });
      }
      sessionCtx.journal.record('tool_result', { sessionId, iteration, tcId, toolName, args, result: malformed });
      await sessionCtx.journal.flush();
    }
    sendEvent({ type: EVENT_TYPES.TOOL_RESULT, tool: toolName, success: false, outcomeStatus: 'failed', message: jsonErrText, toolCallId: tcId });
    return {
      tool_name: toolName,
      tool_call_id: tcId,
      formattedResult: jsonErrText,
      result: malformed,
      checkpoints: []
    };
  }

  sendEvent({
    type: EVENT_TYPES.TOOL_CALL,
    tool: toolName,
    args: args,
    id: tcId,
    index: index
  });

  // Permission check
  function policy(name, input) {
    return modes.toolPolicy(sessionId, name, input, workspace, sessionCtx?.config);
  }
  function stopped() {
    return signal?.stopped || signal?.aborted || signal?.signal?.aborted;
  }
  async function requestApproval(name, input, callId) {
    if (stopped() || typeof askPermission !== 'function') return false;
    var binding = toolRegistry.get(name);
    var scope = sc.permissionScope(input);
    var approved = await askPermission(name, input, callId, sendEvent, sessionId);
    return approved === true && !stopped() && binding === toolRegistry.get(name)
      && scope === sc.permissionScope(input) && policy(name, input) !== 'deny';
  }
  var originalTool = toolRegistry.get(toolName);
  var decision = policy(toolName, args);
  var approved = decision === 'allow';
  // Review the normalized hook once, after resolving the stored definition and arguments.
  var reviewHook = originalTool?.metadata?.category === 'hooks' && originalTool.metadata.rootOnly &&
    !(toolName === 'test_hook' && args.dryRun !== false) && decision !== 'deny';
  async function promptUser(input) {
    try {
      if (agentState.getState(sessionId) !== 'waiting') {
        agentState.transitionWithTrace('waiting', sessionId, executionTrace);
        events.emit('state_changed', { state: 'waiting', sessionId: sessionId });
      }
    } catch (waitStateErr) {
      console.debug('[TOOLS] State transition waiting fallback:', waitStateErr ? waitStateErr.message : waitStateErr);
    }

    approved = await requestApproval(toolName, input, tcId);
    pr.attachPermissionRecord(decisionResult, { sessionId, toolCallId: tcId, toolName, args, approved });
    if (sessionCtx?.journal) {
      sessionCtx.journal.record('permission', { sessionId, tcId, toolName, approved });
      await sessionCtx.journal.flush();
    }
    memoryManager.recordUserDecision(toolName, args.command || args.file_path || args.folder_path || '', approved, sessionId);
    executionTrace.recordDecision(sessionId, toolName, approved ? 'allow' : 'deny', 'User prompted approval');

    try {
      agentState.transitionWithTrace('executing', sessionId, executionTrace);
      events.emit('state_changed', { state: 'executing', sessionId: sessionId });
    } catch (execStateErr) {
      console.debug('[TOOLS] State transition executing fallback:', execStateErr ? execStateErr.message : execStateErr);
    }
    return approved;
  }
  async function reviewAutomation(proposal) {
    // Full Access authorizes the normalized proposal without a second permission prompt.
    var automatic = decision === 'allow' && modes.getPermissionMode(sessionId) === 'fullAccess';
    var accepted = automatic || await promptUser(proposal);
    return accepted && !stopped() && originalTool === toolRegistry.get(toolName) && policy(toolName, args) === decision;
  }
  if (reviewHook) approved = true;
  else if (decision === 'ask') await promptUser(args);
  if (approved && (stopped() || originalTool !== toolRegistry.get(toolName) || policy(toolName, args) !== decision)) approved = false;
  if (!approved) {
    var denial = decision === 'deny' ? 'Blocked by chat permissions.' : 'Permission denied or approval expired.';
    if (stopped()) denial = 'Tool call cancelled before execution.';
    var deniedResult = {
      success: false,
      denied: true,
      status: 'denied',
      outcomeStatus: 'denied',
      message: denial,
      error: denial
    };
    if (decisionResult.permissionRecord) deniedResult.permissionRecord = decisionResult.permissionRecord;
    else pr.attachPermissionRecord(deniedResult, {
      sessionId: sessionId,
      toolCallId: tcId,
      toolName: toolName,
      args: args,
      approved: false
    });
    ml.observe(sessionCtx, toolName, args, deniedResult, tcId, isMutationTool(toolName), false, initialRevision);
    if (sessionCtx?.journal) {
      if (sessionCtx.agentIdentity?.agentType === 'subagent') {
        executionTrace.recordToolCall(sessionId, iteration, {
          id: tcId, toolName, input: args, output: deniedResult.message, rawResult: deniedResult, success: false, outcomeStatus: deniedResult.outcomeStatus
        });
      }
      sessionCtx.journal.record('tool_result', { sessionId, iteration, tcId, toolName, args, result: deniedResult });
      await sessionCtx.journal.flush();
    }
    sendEvent({
      type: EVENT_TYPES.TOOL_RESULT,
      tool: toolName,
      success: false,
      denied: true,
      status: 'denied',
      outcomeStatus: 'denied',
      message: denial,
      toolCallId: tcId,
      permissionRecord: deniedResult.permissionRecord
    });
    return {
      tool_name: toolName,
      tool_call_id: tcId,
      formattedResult: denial,
      result: deniedResult,
      checkpoints: []
    };
  }

  // Execute tool
  console.log('[AGENT LOOP] Running tool: ' + toolName);
  var lastResult = null;
  var startTime = Date.now();
  var checkpointsCreated = [];

  // Track which diff IDs are created during this tool call
  var _createdDiffIds = [];
  try {
    dbg('[AGENT LOOP] Calling toolRegistry.execute for', toolName);
    var toolContext = buildToolContext(workspace, sessionId, signal, sessionCtx, sendEvent, askPermission);
    if (reviewHook) toolContext.reviewHook = reviewAutomation;
    var guidance = toolRegistry.isMutation(toolName) && args.file_path ? await instructions.beforeChange(workspace, args.file_path, sessionCtx) : '';
    if (guidance) throw new Error(guidance);
    if (inbox.pending(sessionCtx?.instructionOwner || sessionId, sessionCtx?.childInstructions)) throw new Error('Action superseded by a user correction.');
    toolContext.instructionSession = sessionCtx;
    var generator = toolRegistry.execute(toolName, args, toolContext);
    dbg('[AGENT LOOP] toolRegistry.execute returned generator');
    lastResult = await consumeToolGenerator(generator, {
      toolName: toolName,
      tcId: tcId,
      sessionId: sessionId,
      args: args,
      toolContext: toolContext,
      sendEvent: sendEvent,
      signal: signal,
      checkpointsCreated: checkpointsCreated,
      createdDiffIds: _createdDiffIds
    });
  } catch (err) {
    console.log('[AGENT LOOP] Generator threw for', toolName, ':', err.message);
    var errOutcome = (signal && (signal.stopped || signal.aborted)) ? 'stopped' : 'failed';
    sendEvent({ type: EVENT_TYPES.TOOL_RESULT, tool: toolName, tool_name: toolName, args: args, success: false, outcomeStatus: errOutcome, message: err.message, toolCallId: tcId });
    lastResult = { success: false, outcomeStatus: errOutcome, message: err.message };
    if (guidance || inbox.pending(sessionCtx?.instructionOwner || sessionId, sessionCtx?.childInstructions)) lastResult.rejected = true;
  } finally {
    dbg('[AGENT LOOP] Generator finally block for', toolName, 'lastResult:', lastResult ? (lastResult.success !== false ? 'success' : 'fail') : 'null');
    // Clean up diffs only if the operation was explicitly aborted/stopped
    if (signal && (signal.stopped || signal.aborted)) {
      for (var di = 0; di < _createdDiffIds.length; di++) {
        var diffId = _createdDiffIds[di];
        diffManager.rejectPatch(diffId, sessionId);
      }
    }
  }

  // Record tool usage for learning engine
  try {
    learningManager.recordToolUsage(toolName, args.command || args.file_path || args.folder_path || args.pattern || args.name || args.package_name || args.server_id || '');
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  // Record timeline event
  try {
    var tlSuccess = lastResult ? lastResult.success : undefined;
    var tlMsg = lastResult ? (lastResult.message || lastResult.error || '') : '';
    timelineManager.addToolEvent(toolName, args, tlSuccess, tlMsg, sessionId);
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  if (lastResult) {
    // Verify tool result
    if (toolName === 'create_plan' && lastResult.plan) {
      try {
        if (sessionCtx) sessionCtx.plan = lastResult.plan;
        sendEvent({ type: 'plan_created', plan: lastResult.plan });
      } catch (planCreateErr) {
        console.debug('[TOOLS] Plan created event fallback:', planCreateErr ? planCreateErr.message : planCreateErr);
      }
    } else if (toolName === 'update_plan' && lastResult.plan) {
      try {
        if (sessionCtx) sessionCtx.plan = lastResult.plan;
        sendEvent({ type: 'plan_updated', plan: lastResult.plan });
      } catch (planUpdErr) {
        console.debug('[TOOLS] Plan updated event fallback:', planUpdErr ? planUpdErr.message : planUpdErr);
      }
    } else if ((toolName === 'add_mcp_server' || toolName === 'remove_mcp_server') && lastResult.mcpUpdated) {
      try {
        sendEvent({ type: 'mcp_servers_updated', serverId: lastResult.serverId || '' });
      } catch (mcpUpdErr) {
        console.debug('[TOOLS] MCP updated event fallback:', mcpUpdErr ? mcpUpdErr.message : mcpUpdErr);
      }
    }

    try {
      var stepArgs = { action: toolName, target: args.file_path || args.folder_path || args.command || args.pattern || args.query || args.url || args.name || args.package_name || args.server_id || '', description: '' };
      var initialOutcome = co.classifyToolOutcome(toolName, lastResult, lastResult);
      var stepResult = {
        exitCode: lastResult.exit_code ?? lastResult.exitCode,
        order: iteration,
        action: toolName,
        status: initialOutcome === 'succeeded' ? 'completed' : initialOutcome,
        duration: Date.now() - startTime,
        output: lastResult.content || lastResult.message || (lastResult.results ? JSON.stringify(lastResult.results) : '') || '',
        error: initialOutcome !== 'succeeded' ? (lastResult.message || lastResult.error || initialOutcome) : null
      };

      var verification = await verificationManager.verifyStep(stepResult, stepArgs, workspace);

      // Structured observation engine processing
      var obs = observationEngine.generateObservation(toolName, args, lastResult, Date.now() - startTime, sessionId);
      executionTrace.recordObservation(sessionId, obs);

      if (!verification.verified && !reviewHook && !lastResult?.isMcpTool && !lastResult?.unknownOutcome && !lastResult?.browserAssertion && !lastResult?.applied &&
          !lastResult?.serverReadiness && !lastResult?.hookBlocked && !lastResult?.rejected && !stopped()) {
        var actualErrorMsg = (lastResult && lastResult.success === false && (lastResult.error || lastResult.message))
          || (verification.issues && verification.issues.length ? verification.issues.join('; ') : '')
          || verification.summary
          || 'Verification failed';
        var recovery = await recoveryEngine.diagnoseAndRecover(toolName, actualErrorMsg, {
          workspace: workspace,
          command: args.command || '',
          file_path: args.file_path || '',
          sessionId: sessionId,
          activeTaskId: (sessionCtx && sessionCtx.plan) ? sessionCtx.plan.activeTaskId : ''
        });

        events.emit('ToolFailed', { tool: toolName, error: actualErrorMsg, recovery: recovery.action });

        if (recovery.action === 'llm_resolve_dependency') {
          console.log('[AGENT LOOP] Recovery delegating dependency resolution to LLM:', recovery.detectedModule);
          var envNote = recovery.environmentInfo ? ' (Environment: ' + recovery.environmentInfo.type + ')' : '';
          lastResult.message = (lastResult.message || '') +
            '\n\n[RECOVERY ENGINE: DEPENDENCY REQUIRED]' +
            '\nDiagnosis: Missing ' + recovery.ecosystem + ' dependency detected: "' + (recovery.detectedModule || 'unknown') + '"' + envNote + '.' +
            '\nAction Required by Model: Please inspect project configuration files (e.g. package.json, requirements.txt, pyproject.toml) to determine the exact package name and execute the appropriate run_terminal command to install it.';
        } else if (recovery.action === 'retry') {
          console.log('[AGENT LOOP] Recovery executing deterministic single retry for ' + toolName);
          try {
            if (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'patch_file' || toolName === 'delete_file') {
              var retryCpFile = args.file_path || '';
              if (retryCpFile) {
                var retryCpLabel = 'Retry ' + (toolName === 'delete_file' ? 'Deleted' : (toolName === 'write_file' ? 'Created' : 'Edited')) + ': ' + retryCpFile;
                try {
                  var retryCpId = await checkpointManager.createCheckpoint(retryCpFile, workspace, sessionId, retryCpLabel);
                  if (retryCpId) {
                    checkpointsCreated.push({ id: retryCpId, filePath: retryCpFile, label: retryCpLabel });
                  }
                } catch (catchErr) { console.debug('[TOOLS] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
              }
            }

            var retryCallId = tcId + '_retry';
            sendEvent({
              type: EVENT_TYPES.TOOL_CALL,
              tool: toolName,
              args: args,
              id: retryCallId,
              index: index
            });

            var retryPolicy = policy(toolName, args);
            var retryApproved = retryPolicy === 'allow';
            if (retryPolicy === 'ask') {
              try {
                if (agentState.getState(sessionId) !== 'waiting') {
                  agentState.transitionWithTrace('waiting', sessionId, executionTrace);
                  events.emit('state_changed', { state: 'waiting', sessionId: sessionId });
                }
              } catch (catchErr) { console.debug('[TOOLS] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }

              retryApproved = await requestApproval(toolName, args, retryCallId);
              memoryManager.recordUserDecision(toolName, args.command || args.file_path || args.folder_path || '', retryApproved, sessionId);
              executionTrace.recordDecision(sessionId, toolName, retryApproved ? 'allow' : 'deny', 'User prompted approval on retry');

              try {
                agentState.transitionWithTrace('executing', sessionId, executionTrace);
                events.emit('state_changed', { state: 'executing', sessionId: sessionId });
              } catch (catchErr) { console.debug('[TOOLS] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
            }

            if (!retryApproved || originalTool !== toolRegistry.get(toolName) || policy(toolName, args) !== retryPolicy) {
              sendEvent({
                type: EVENT_TYPES.TOOL_RESULT,
                tool: toolName,
                success: false,
                denied: true,
                outcomeStatus: 'denied',
                message: 'Permission denied by user on retry.',
                toolCallId: retryCallId
              });
              lastResult = { success: false, denied: true, outcomeStatus: 'denied', message: '[RECOVERY ENGINE] Auto-retry permission denied by user.' };
            } else if (stopped()) {
              lastResult = { success: false, stopped: true, outcomeStatus: 'stopped', message: '[RECOVERY ENGINE] Auto-retry stopped by user.' };
            } else {
              var retryContext = buildToolContext(workspace, sessionId, signal, sessionCtx, sendEvent, askPermission);
              var retryGen = toolRegistry.execute(toolName, args, retryContext);
              var retryRes = await consumeToolGenerator(retryGen, {
                toolName: toolName,
                tcId: retryCallId,
                sessionId: sessionId,
                args: args,
                toolContext: retryContext,
                sendEvent: sendEvent,
                signal: signal,
                checkpointsCreated: checkpointsCreated,
                createdDiffIds: _createdDiffIds
              });
              if (retryRes) lastResult = retryRes;
              if (lastResult && lastResult.success !== false) {
                lastResult.message = (lastResult.message || '') + '\n[RECOVERY ENGINE] Auto-retry succeeded.';
              } else if (lastResult) {
                lastResult.message = (lastResult.message || '') + '\n[RECOVERY ENGINE] Auto-retry failed: ' + ((lastResult && (lastResult.error || lastResult.message)) || '');
              } else {
                lastResult = { success: false, message: '[RECOVERY ENGINE] Auto-retry returned no result.' };
              }
            }

            // Rerun step verification and observation on retry result
            var retryStepResult = {
              exitCode: lastResult?.exit_code ?? lastResult?.exitCode,
              order: iteration,
              action: toolName,
              status: lastResult && lastResult.success !== false ? 'completed' : 'failed',
              duration: Date.now() - startTime,
              output: lastResult ? (lastResult.content || lastResult.message || '') : '',
              error: lastResult && lastResult.success === false ? (lastResult.message || lastResult.error || 'failed') : null
            };
            verification = await verificationManager.verifyStep(retryStepResult, stepArgs, workspace);
            var retryObs = observationEngine.generateObservation(toolName, args, lastResult, Date.now() - startTime, sessionId);
            executionTrace.recordObservation(sessionId, retryObs);
          } catch (retryErr) {
            lastResult = { success: false, message: '[RECOVERY ENGINE] Auto-retry error: ' + retryErr.message };
          }
        } else if ((recovery.action === 'execute_tool' || recovery.action === 'fallback') && (recovery.tool || recovery.command)) {
          var recTool = recovery.tool || 'run_terminal';
          var recArgs = recovery.args || { command: recovery.command };
          console.log('[AGENT LOOP] Recovery proposed tool action: ' + recTool, recArgs);

          var recCallId = 'rec_' + Date.now();

          // 1. Emit TOOL_CALL first so the tool dropdown / terminal card is displayed in the UI
          sendEvent({
            type: EVENT_TYPES.TOOL_CALL,
            tool: recTool,
            args: recArgs,
            id: recCallId,
            index: index
          });

          // 2. Check permission if the tool requires approval
          var recoveryPolicy = policy(recTool, recArgs);
          var recoveryApproved = recoveryPolicy === 'allow';
          if (recoveryPolicy === 'ask') {
            try {
              if (agentState.getState(sessionId) !== 'waiting') {
                agentState.transitionWithTrace('waiting', sessionId, executionTrace);
                events.emit('state_changed', { state: 'waiting', sessionId: sessionId });
              }
            } catch (catchErr) { console.debug('[TOOLS] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }

            recoveryApproved = await requestApproval(recTool, recArgs, recCallId);
            memoryManager.recordUserDecision(recTool, recArgs.command || recArgs.file_path || recArgs.folder_path || '', recoveryApproved, sessionId);
            executionTrace.recordDecision(sessionId, recTool, recoveryApproved ? 'allow' : 'deny', 'User prompted approval on recovery action');

            try {
              agentState.transitionWithTrace('executing', sessionId, executionTrace);
              events.emit('state_changed', { state: 'executing', sessionId: sessionId });
            } catch (catchErr) { console.debug('[TOOLS] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
          }

          if (recoveryApproved && policy(recTool, recArgs) === recoveryPolicy) {
            if (stopped()) {
              lastResult.message = (lastResult.message || '') + '\n[RECOVERY ENGINE] Recovery cancelled by user.';
            } else {
              try {
                var recContext = buildToolContext(workspace, sessionId, signal, sessionCtx, sendEvent, askPermission);
                var recGen = toolRegistry.execute(recTool, recArgs, recContext);
                var recRes = await consumeToolGenerator(recGen, {
                  toolName: recTool,
                  tcId: recCallId,
                  sessionId: sessionId,
                  args: recArgs,
                  toolContext: recContext,
                  sendEvent: sendEvent,
                  signal: signal,
                  checkpointsCreated: checkpointsCreated,
                  createdDiffIds: _createdDiffIds
                });
                lastResult.message = (lastResult.message || '') + '\n[RECOVERY ENGINE] Executed ' + recTool + ' - ' + (recRes && recRes.success !== false ? 'success' : 'failed');
              } catch (e) {
                lastResult.message = (lastResult.message || '') + '\n[RECOVERY ENGINE] Recovery tool execution failed: ' + e.message;
              }
            }
          } else {
            sendEvent({
              type: EVENT_TYPES.TOOL_RESULT,
              tool: recTool,
              success: false,
              denied: true,
              outcomeStatus: 'denied',
              message: 'Permission denied by user for recovery action.',
              toolCallId: recCallId
            });
            lastResult.denied = true;
            lastResult.outcomeStatus = 'denied';
            lastResult.message = (lastResult.message || '') + '\n[RECOVERY ENGINE] Proposed recovery action (' + (recArgs.command || recTool) + ') was denied by user.';
          }
        }
      } else {
        events.emit('ToolCompleted', { tool: toolName, result: lastResult });
        memoryManager.recordTaskExecution(toolName, args, obs.summary, sessionId);
        if (toolName === 'write_file') {
          memoryManager.recordFileCreated(args.file_path, sessionId);
        } else if (toolName === 'edit_file' || toolName === 'patch_file') {
          memoryManager.recordFileModified(args.file_path, sessionId);
        }
      }
    } catch (_) {
      // Intentionally ignored to allow safe execution fallback
    }
  }

  if (!lastResult || typeof lastResult !== 'object') {
    lastResult = {
      success: false,
      outcomeStatus: (signal && (signal.stopped || signal.aborted)) ? 'stopped' : 'unknown',
      message: 'Tool finished without structured payload.'
    };
  }
  if (!lastResult.outcomeStatus) {
    lastResult.outcomeStatus = co.classifyToolOutcome(toolName, lastResult, lastResult);
  }

  try {
    var toolDuration = Date.now() - startTime;
    var finalOutcome = lastResult.outcomeStatus;
    var isToolSuccess = finalOutcome === 'succeeded';
    var toolResText = lastResult ? (lastResult.message || lastResult.content || (isToolSuccess ? 'Success' : 'Failed')) : 'Completed';
    var updatedToolTrace = executionTrace.recordToolCall(sessionId, iteration, {
      id: tcId,
      toolName: toolName,
      command: args.command || args.file_path || args.folder_path || args.pattern || '',
      input: args,
      output: lastResult?.content ?? lastResult?.output ?? toolResText,
      rawResult: lastResult,
      success: isToolSuccess,
      outcomeStatus: finalOutcome,
      durationMs: toolDuration,
      checkpointId: lastResult && (lastResult.checkpoint_id || lastResult.checkpointId),
      filePath: args.file_path || args.folder_path || ''
    });
    if (updatedToolTrace) {
      sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: updatedToolTrace });
    }
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  // Save the observed version in the journal before a crash can separate it from the result.
  var canonical = toolRegistry.resolveAlias(toolName) || toolName;
  if (sessionCtx?.executionBudget?.fileStamps && lastResult.success === true && !signal?.stopped && !signal?.aborted &&
      /^(write_file|edit_file|patch_file|delete_file|create_folder|delete_folder|rename_file|move_file)$/.test(canonical)) {
    var observed = args.file_path || args.folder_path || args.path;
    await we.capture(sessionCtx, workspace, observed, canonical);
    lastResult.workspaceStamp = sessionCtx.executionBudget.fileStamps.get(observed);
  }
  if (Array.isArray(lastResult.applied) && isMutationTool(toolName)) {
    for (var applied of lastResult.applied) await we.capture(sessionCtx, workspace, applied.file);
  }
  ml.observe(sessionCtx, toolName, args, lastResult, tcId, isMutationTool(toolName), verification?.verified, initialRevision);

  if (lastResult && typeof lastResult === 'object' && !lastResult.args && args && typeof args === 'object') {
    lastResult.args = args;
  }
  if (decisionResult.permissionRecord) lastResult.permissionRecord = decisionResult.permissionRecord;

  if (sessionCtx?.journal) {
    sessionCtx.journal.record('tool_result', { sessionId, iteration, tcId, toolName, args, result: lastResult });
    await sessionCtx.journal.flush();
  }
  return {
    tool_name: toolName,
    tool_call_id: tcId,
    formattedResult: formatToolResult(toolName, lastResult),
    checkpoints: checkpointsCreated,
    result: lastResult
  };
}
