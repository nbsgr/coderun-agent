import * as doctor from '../../environment/doctor.js';
import * as limits from '../../tools/shared/toolArgumentLimits.js';
import * as mp from '../../agents/prompt/modelProfile.js';
// executeToolBatch.js
// Executes planned tool call batches (parallel read-only or sequential), tracks verification, and checks loop hygiene.
// Pure functions, traditional function declarations only.

import { EVENT_TYPES } from '../../agents/config/constants.js';
import * as events from '../../agents/state/events.js';
import * as agentState from '../../agents/state/agentState.js';
import * as executionTrace from '../../execution/executionTrace.js';
import * as delegationEngine from '../../agents/subagents/delegationEngine.js';
import * as shu from '../../agents/subagents/subagentHistoryUpdater.js';
import { executeSingleToolCall } from './guardedToolCall.js';
import * as tc from '../../agents/prompt/toolContextBuilder.js';
import * as pb from './partitionToolBatch.js';
import * as pp from './planProgressSync.js';
import * as tua from './toolUsageAudit.js';
import * as sel from './sideEffectLedger.js';
import * as voh from './visualObservationHelper.js';
import * as co from '../../tools/shared/classifyToolOutcome.js';
import * as nc from '../../tools/shared/normalizeConversationToolCallId.js';
import * as csv from '../chats/conversationsService.js';
import * as cd from '../chats/conversationDeduplicator.js';
import * as cb from './contextBudgetGuard.js';

// ==========================================
// TOOL BATCH EXECUTION & HYGIENE GUARDS
// ==========================================

// Build a deterministic cancelled result payload when execution stops before an unstarted call runs
function buildCancelledBatchResult(tc, sendEvent) {
  var toolName = (tc && tc.function && tc.function.name) || 'unknown';
  var rawArgs = (tc && tc.function && tc.function.arguments) || {};
  var parsedArgs = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      parsedArgs = JSON.parse(limits.validateArguments(rawArgs, toolName));
    } catch (parseErr) {
      console.debug('[AGENT LOOP] Cancelled tool args parse skipped:', parseErr ? parseErr.message : parseErr);
      parsedArgs = { raw: rawArgs };
    }
  }
  var tcId = (tc && tc.id) || '';
  var cancelMsg = 'Cancelled because user stopped execution before this tool started.';
  var cancelResultObj = {
    success: false,
    cancelled: true,
    status: 'cancelled',
    outcomeStatus: 'cancelled',
    args: parsedArgs,
    message: cancelMsg,
    error: cancelMsg
  };
  if (typeof sendEvent === 'function') {
    sendEvent({
      type: EVENT_TYPES.TOOL_RESULT,
      tool: toolName,
      tool_name: toolName,
      args: parsedArgs,
      success: false,
      cancelled: true,
      status: 'cancelled',
      outcomeStatus: 'cancelled',
      message: cancelMsg,
      toolCallId: tcId
    });
  }
  return {
    tool_name: toolName,
    tool_call_id: tcId,
    formattedResult: cancelMsg,
    checkpoints: [],
    result: cancelResultObj
  };
}

// Collect used tool_call_ids and highest seq across existing messages/mirror and normalize batch call IDs in one place
function normalizeBatchToolCallIds(completedToolCalls, messages, sessionCtx, fallbackSeqBase) {
  if (!Array.isArray(completedToolCalls) || completedToolCalls.length === 0) return;
  var usedIds = {};
  var maxSeq = Math.max(0, Number(fallbackSeqBase) || 0);
  var sources = [messages];
  if (sessionCtx && Array.isArray(sessionCtx.immutableUiMessages)) {
    sources.push(sessionCtx.immutableUiMessages);
  }
  for (var si = 0; si < sources.length; si++) {
    var srcList = sources[si];
    if (!Array.isArray(srcList)) continue;
    for (var mi = 0; mi < srcList.length; mi++) {
      var m = srcList[mi];
      if (!m) continue;
      if (typeof m.seq === 'number' && m.seq > maxSeq) maxSeq = m.seq;
      if (m.role === 'tool' && m.tool_call_id) usedIds[m.tool_call_id] = true;
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        for (var ci = 0; ci < m.tool_calls.length; ci++) {
          var existingId = m.tool_calls[ci] && m.tool_calls[ci].id;
          if (existingId) usedIds[existingId] = true;
        }
      }
    }
  }
  var nextSeq = maxSeq + 1;
  for (var i = 0; i < completedToolCalls.length; i++) {
    var call = completedToolCalls[i];
    if (!call) continue;
    var rawId = call.id || ('call_' + (fallbackSeqBase || 0) + '_' + i);
    call.id = nc.normalizeConversationToolCallId(rawId, nextSeq++, usedIds);
  }
}

export async function runToolCallBatch(batchCtx) {
  var completedToolCalls = batchCtx.completedToolCalls;
  var workspace = batchCtx.workspace;
  var sessionId = batchCtx.sessionId;
  var traceStepIndex = batchCtx.traceStepIndex;
  var sendEvent = batchCtx.sendEvent;
  var askPermission = batchCtx.askPermission;
  var promptText = batchCtx.promptText;
  var history = batchCtx.history;
  var sessionCtx = batchCtx.sessionCtx;
  var signal = batchCtx.signal;
  var pendingSyncSubagents = batchCtx.pendingSyncSubagents;
  var messages = batchCtx.messages;
  var iterationContent = batchCtx.iterationContent;
  var iterationThinking = batchCtx.iterationThinking;
  var iterationThinkingKey = batchCtx.iterationThinkingKey;
  var sendHistoryUpdate = batchCtx.sendHistoryUpdate;

  // Normalize tool_call_ids once at creation so assistant.tool_calls and tool results always match
  normalizeBatchToolCallIds(completedToolCalls, messages, sessionCtx, traceStepIndex);

  agentState.transitionWithTrace('executing', sessionId, executionTrace);
  events.emit('state_changed', { state: 'executing', sessionId: sessionId });
  sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'executing_tools', count: completedToolCalls.length });

  var toolPartitions = pb.partitionToolCallBatch(completedToolCalls, sessionCtx?.config?.resolvedProfile === 'lightweight');

  // Persist initial pending assistant(tool_calls) + placeholder tool entries for ALL tool batches
  var pendingStartIndex = -1;
  var pendingInsertedCount = 0;
  var pendingToolPlaceholders = [];
  if (Array.isArray(messages) && completedToolCalls.length > 0) {
    var pendingToolCalls = [];
    for (var pi = 0; pi < completedToolCalls.length; pi++) {
      var pCall = completedToolCalls[pi];
      var pArgs = (pCall.function && pCall.function.arguments) || {};
      var pArgsStr = typeof pArgs === 'string' ? pArgs : JSON.stringify(pArgs);
      var pName = (pCall.function && pCall.function.name) || '';
      var pId = pCall.id || ('call_' + traceStepIndex + '_' + pi);
      pendingToolCalls.push({
        ...pCall,
        id: pId,
        type: pCall.type || 'function',
        function: { name: pName, arguments: pArgsStr }
      });
      pendingToolPlaceholders.push({
        role: 'tool',
        tool_call_id: pId,
        content: 'Pending execution...',
        tool_name: pName,
        result: {
          status: 'pending',
          tool: pName,
          args: typeof pArgs === 'object' ? pArgs : undefined,
          message: 'Pending execution...'
        }
      });
    }
    pendingStartIndex = messages.length;
    messages.push({
      role: 'assistant',
      content: iterationContent || null,
      thinking: iterationThinking || undefined,
      iteration: sessionCtx?.iteration,
      thinkingKey: iterationThinkingKey || undefined,
      signatures: sessionCtx && sessionCtx.signatures || undefined,
      tool_calls: pendingToolCalls
    });
    for (var pj = 0; pj < pendingToolPlaceholders.length; pj++) {
      messages.push(pendingToolPlaceholders[pj]);
    }
    pendingInsertedCount = 1 + pendingToolPlaceholders.length;
    sendHistoryUpdate();
    if (sessionCtx && sessionCtx.journal) {
      sessionCtx.journal.record('tool_calls', { sessionId, iteration: sessionCtx.iteration, calls: pendingToolCalls });
      await sessionCtx.journal.flush();
    }
  }

  var results = new Array(completedToolCalls.length);
  try {
    // Execute ordered contiguous partitions: concurrent read-only waves separated by sequential barriers
    for (var partIdx = 0; partIdx < toolPartitions.length; partIdx++) {
      var part = toolPartitions[partIdx];
      if (part.parallel && part.items.length > 1) {
        if (signal && (signal.stopped || signal.aborted)) {
          for (var pcIdx = 0; pcIdx < part.items.length; pcIdx++) {
            var pCancelEntry = part.items[pcIdx];
            var pCancelRes = buildCancelledBatchResult(pCancelEntry.call, sendEvent);
            results[pCancelEntry.index] = pCancelRes;
            if (pendingToolPlaceholders[pCancelEntry.index]) {
              pendingToolPlaceholders[pCancelEntry.index].content = pCancelRes.formattedResult;
              pendingToolPlaceholders[pCancelEntry.index].result = pCancelRes.result;
            }
          }
          sendHistoryUpdate();
          continue;
        }
        var parallelExecPromises = [];
        for (var pIdx = 0; pIdx < part.items.length; pIdx++) {
          var pEntry = part.items[pIdx];
          parallelExecPromises.push(
            executeSingleToolCall(
              workspace, sessionId, traceStepIndex, sendEvent, askPermission,
              promptText, history, sessionCtx, pEntry.call, pEntry.index, signal, completedToolCalls.length
            )
          );
        }
        // Do not close the turn journal while sibling read calls are still recording results.
        var settled = await Promise.allSettled(parallelExecPromises);
        var parallelResults = [];
        for (var outcome of settled) {
          if (outcome.status === 'rejected') throw outcome.reason;
          parallelResults.push(outcome.value);
        }
        for (var prIdx = 0; prIdx < part.items.length; prIdx++) {
          var origIdx = part.items[prIdx].index;
          var parRes = parallelResults[prIdx];
          results[origIdx] = parRes;
          if (pendingToolPlaceholders[origIdx] && parRes) {
            pendingToolPlaceholders[origIdx].content = parRes.formattedResult;
            pendingToolPlaceholders[origIdx].result = parRes.result;
          }
        }
        sendHistoryUpdate();
      } else {
        for (var sIdx = 0; sIdx < part.items.length; sIdx++) {
          var sEntry = part.items[sIdx];
          if (signal && (signal.stopped || signal.aborted)) {
            var sCancelRes = buildCancelledBatchResult(sEntry.call, sendEvent);
            results[sEntry.index] = sCancelRes;
            if (pendingToolPlaceholders[sEntry.index]) {
              pendingToolPlaceholders[sEntry.index].content = sCancelRes.formattedResult;
              pendingToolPlaceholders[sEntry.index].result = sCancelRes.result;
              sendHistoryUpdate();
            }
            continue;
          }
          var singleResult = await executeSingleToolCall(
            workspace, sessionId, traceStepIndex, sendEvent, askPermission,
            promptText, history, sessionCtx, sEntry.call, sEntry.index, signal, completedToolCalls.length
          );
          results[sEntry.index] = singleResult;
          // Persist completed tool result incrementally so subsequent stop/abort never loses it
          if (pendingToolPlaceholders[sEntry.index] && singleResult) {
            pendingToolPlaceholders[sEntry.index].content = singleResult.formattedResult;
            pendingToolPlaceholders[sEntry.index].result = singleResult.result;
            sendHistoryUpdate();
          }
        }
      }
    }
  } finally {
    if (pendingStartIndex !== -1 && pendingInsertedCount > 0 && Array.isArray(messages)) {
      messages.splice(pendingStartIndex, pendingInsertedCount);
    }
  }

  var toolResults = [];
  var allCheckpoints = [];
  for (var ri = 0; ri < results.length; ri++) {
    toolResults.push({
      tool_name: results[ri].tool_name,
      tool_call_id: results[ri].tool_call_id,
      formattedResult: results[ri].formattedResult,
      result: results[ri].result
    });
    if (results[ri].checkpoints && results[ri].checkpoints.length) {
      allCheckpoints = allCheckpoints.concat(results[ri].checkpoints);
    }
  }
  if (allCheckpoints.length) {
    sendEvent({ type: 'checkpoints_created', checkpoints: allCheckpoints });
  }

  var batchEvidence = results.length > 1 ? {} : null;
  for (var vrIdx = 0; vrIdx < results.length; vrIdx++) {
    var rItem = results[vrIdx];
    var tcItem = completedToolCalls[vrIdx];
    var parsedArgs = (tcItem && tcItem.function && tcItem.function.arguments) || {};
    var itemOutcome = co.classifyToolOutcome(rItem.tool_name, rItem.formattedResult, rItem.result);
    var itemSucceeded = itemOutcome === 'succeeded';
    if (rItem.tool_name === 'run_terminal' && itemSucceeded) doctor.observe(sessionCtx, rItem.result);
    mp.observe(sessionCtx?.config, itemSucceeded, rItem.formattedResult, rItem.tool_name, rItem.result, batchEvidence);
    tua.recordToolInvocation(sessionCtx, rItem.tool_name, itemSucceeded, itemOutcome);
    sel.recordSideEffectMutation(sessionCtx, rItem.tool_name, parsedArgs, rItem.result);
  }
  mp.finishBatch(sessionCtx?.config, batchEvidence);
  pp.recordPlanUpdates(sessionCtx, results);

  var assistantToolCalls = [];
  for (var atIndex = 0; atIndex < completedToolCalls.length; atIndex++) {
    var tObj = completedToolCalls[atIndex];
    var toolArgs = (tObj.function && tObj.function.arguments) || {};
    var argsString = typeof toolArgs === 'string' ? toolArgs : JSON.stringify(toolArgs);
    assistantToolCalls.push({
      ...tObj,
      id: tObj.id,
      type: tObj.type || 'function',
      function: {
        name: tObj.function && tObj.function.name,
        arguments: argsString
      }
    });
  }

  delegationEngine.trackSpawnedSubagents(completedToolCalls, pendingSyncSubagents, results, sessionId);
  var finishedSubagents = delegationEngine.collectFinishedSubagents(pendingSyncSubagents, sessionId, sendEvent);
  for (var faIdx = 0; faIdx < finishedSubagents.additionalToolCalls.length; faIdx++) {
    assistantToolCalls.push(finishedSubagents.additionalToolCalls[faIdx]);
    var finResMsg = finishedSubagents.additionalToolResults[faIdx];
    toolResults.push(finResMsg);
  }

  var assistantMsg = { role: 'assistant', content: iterationContent || (assistantToolCalls.length ? null : '') };
  if (sessionCtx?.iteration) assistantMsg.iteration = sessionCtx.iteration;
  if (sessionCtx && sessionCtx.signatures) assistantMsg.signatures = sessionCtx.signatures;
  if (iterationThinking) assistantMsg.thinking = iterationThinking;
  if (iterationThinkingKey) assistantMsg.thinkingKey = iterationThinkingKey;
  if (assistantToolCalls.length) assistantMsg.tool_calls = assistantToolCalls;
  // Publish synthetic child responses together with their calls, before any asynchronous observation.
  messages.push(assistantMsg);

  for (var j = 0; j < toolResults.length; j++) {
    messages.push(cd.deduplicateToolMessage({
      role: 'tool',
      tool_call_id: toolResults[j].tool_call_id,
      content: toolResults[j].formattedResult,
      tool_name: toolResults[j].tool_name,
      result: toolResults[j].result
    }));
  }

  // Include launches from this batch when a fast child already finished.
  for (var response of toolResults) {
    if (response.tool_name === 'subagent_response' ||
        (response.tool_name === 'wait_for_subagent' && response.result?.subagentSessionId)) {
      shu.markSubagentLaunchMessageSettled(messages, response.result?.subagent_id, response.result);
    }
  }
  sendHistoryUpdate();
  var visualObsMsg = await voh.buildScreenshotObservationMessage(toolResults);
  if (visualObsMsg) {
    messages.push(visualObsMsg);
    cb.recordActiveRuntimeNotice(sessionCtx, visualObsMsg);
  }

  var repeatWarning = null;
  for (var chkIdx = 0; chkIdx < results.length; chkIdx++) {
    var resObj = results[chkIdx];
    var chkItem = completedToolCalls[chkIdx];
    var chkArgs = chkItem && chkItem.function ? chkItem.function.arguments : {};
    var hygieneMsg = tc.checkLoopHygiene(sessionCtx, resObj.tool_name, chkArgs, resObj.result, resObj.formattedResult);
    if (hygieneMsg) {
      repeatWarning = hygieneMsg;
      break;
    }
    var failWarnMsg = tc.checkToolFailureRepetition(sessionCtx, resObj.tool_name, chkArgs, resObj.result);
    if (failWarnMsg) {
      repeatWarning = failWarnMsg;
      break;
    }
  }

  if (repeatWarning) {
    var hygieneNotice = {
      role: 'user',
      kind: 'notice',
      source: 'runtime_feedback',
      feedbackType: 'loop_hygiene',
      isSystemFeedback: true,
      content: '[SYSTEM RUNTIME NOTICE: EXECUTION GUARD]\n' + repeatWarning
    };
    messages.push(hygieneNotice);
    cb.recordActiveRuntimeNotice(sessionCtx, hygieneNotice);
  }

  sendHistoryUpdate();
  // Checkpoint completed tool batches before requesting another child response.
  if (sessionCtx?.agentIdentity?.agentType === 'subagent' && sessionCtx.journal?.finish) {
    await executionTrace.saveTraceToDisk(null, sessionId);
  }
  csv.markConversationDirty(sessionId);
  csv.flushDirtyConversations(sessionCtx ? sessionCtx.extensionContext : null).catch(function onBatchFlushErr(err) {
    console.debug('[AGENT LOOP] Tool batch end flush skipped:', err ? err.message : err);
  });
}
