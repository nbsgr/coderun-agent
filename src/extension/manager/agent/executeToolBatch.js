// executeToolBatch.js
// Executes planned tool call batches (parallel read-only or sequential), tracks verification, and checks loop hygiene.
// Pure functions, traditional function declarations only.

import { EVENT_TYPES } from '../../agents/config/constants.js';
import * as events from '../../agents/state/events.js';
import * as agentState from '../../agents/state/agentState.js';
import * as executionTrace from '../../execution/executionTrace.js';
import * as delegationEngine from '../../agents/subagents/delegationEngine.js';
import * as shu from '../../agents/subagents/subagentHistoryUpdater.js';
import { executeSingleToolCall } from '../../tools/toolExecutor.js';
import * as tc from '../../agents/prompt/toolContextBuilder.js';
import * as pb from './partitionToolBatch.js';
import * as pp from './planProgressSync.js';
import * as tua from './toolUsageAudit.js';
import * as sel from './sideEffectLedger.js';
import * as voh from './visualObservationHelper.js';

// ==========================================
// TOOL BATCH EXECUTION & HYGIENE GUARDS
// ==========================================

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

  agentState.transitionWithTrace('executing', sessionId, executionTrace);
  events.emit('state_changed', { state: 'executing', sessionId: sessionId });
  sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'executing_tools', count: completedToolCalls.length });

  var toolPartitions = pb.partitionToolCallBatch(completedToolCalls);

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
      tool_calls: pendingToolCalls
    });
    for (var pj = 0; pj < pendingToolPlaceholders.length; pj++) {
      messages.push(pendingToolPlaceholders[pj]);
    }
    pendingInsertedCount = 1 + pendingToolPlaceholders.length;
    sendHistoryUpdate();
  }

  var results = new Array(completedToolCalls.length);
  try {
    // Execute ordered contiguous partitions: concurrent read-only waves separated by sequential barriers
    for (var partIdx = 0; partIdx < toolPartitions.length; partIdx++) {
      var part = toolPartitions[partIdx];
      if (part.parallel && part.items.length > 1) {
        var parallelExecPromises = [];
        for (var pIdx = 0; pIdx < part.items.length; pIdx++) {
          var pEntry = part.items[pIdx];
          parallelExecPromises.push(
            executeSingleToolCall(
              workspace, sessionId, traceStepIndex, sendEvent, askPermission,
              promptText, history, sessionCtx, pEntry.call, pEntry.index, signal
            )
          );
        }
        var parallelResults = await Promise.all(parallelExecPromises);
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
          var singleResult = await executeSingleToolCall(
            workspace, sessionId, traceStepIndex, sendEvent, askPermission,
            promptText, history, sessionCtx, sEntry.call, sEntry.index, signal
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

  for (var vrIdx = 0; vrIdx < results.length; vrIdx++) {
    var rItem = results[vrIdx];
    var tcItem = completedToolCalls[vrIdx];
    var parsedArgs = (tcItem && tcItem.function && tcItem.function.arguments) || {};
    var itemSucceeded = !(rItem.result && rItem.result.success === false);
    tua.recordToolInvocation(sessionCtx, rItem.tool_name, itemSucceeded);
    sel.recordSideEffectMutation(sessionCtx, rItem.tool_name, parsedArgs, rItem.result);
    if (pp.isVerificationToolOrCommand(rItem.tool_name, parsedArgs)) {
      sessionCtx.verificationRan = true;
      sessionCtx.verificationPassed = Boolean(rItem.result && rItem.result.success !== false && (rItem.result.exit_code === undefined || rItem.result.exit_code === 0));
    }
  }

  try {
    pp.autoUpdatePlanOnToolSuccess(sessionCtx, sessionId, results, sendEvent);
  } catch (planErr) {
    console.debug('[AGENT LOOP] Plan auto-update skipped:', planErr ? planErr.message : planErr);
  }

  var assistantToolCalls = [];
  for (var atIndex = 0; atIndex < completedToolCalls.length; atIndex++) {
    var tObj = completedToolCalls[atIndex];
    var toolArgs = (tObj.function && tObj.function.arguments) || {};
    var argsString = typeof toolArgs === 'string' ? toolArgs : JSON.stringify(toolArgs);
    assistantToolCalls.push({
      id: tObj.id,
      type: tObj.type || 'function',
      function: {
        name: tObj.function && tObj.function.name,
        arguments: argsString
      }
    });
  }

  delegationEngine.trackSpawnedSubagents(completedToolCalls, pendingSyncSubagents, results);
  var finishedSubagents = delegationEngine.collectFinishedSubagents(pendingSyncSubagents, sessionId, sendEvent);
  for (var faIdx = 0; faIdx < finishedSubagents.additionalToolCalls.length; faIdx++) {
    assistantToolCalls.push(finishedSubagents.additionalToolCalls[faIdx]);
    var finResMsg = finishedSubagents.additionalToolResults[faIdx];
    toolResults.push(finResMsg);
    var finSubId = (finResMsg && finResMsg.result && (finResMsg.result.subagent_id || finResMsg.result.agentId)) || '';
    if (finSubId) {
      shu.markSubagentLaunchMessageSettled(messages, finSubId, {
        status: finResMsg.result.status,
        output: finResMsg.result.output,
        success: finResMsg.result.status === 'completed'
      });
    }
  }

  if (!iterationContent) {
    var autoReason = delegationEngine.getDelegationReason(completedToolCalls);
    if (autoReason) {
      iterationContent = autoReason;
      sendEvent({ message: { role: 'assistant', content: autoReason } });
    }
  }

  var assistantMsg = { role: 'assistant', content: iterationContent || (assistantToolCalls.length ? null : '') };
  if (iterationThinking) assistantMsg.thinking = iterationThinking;
  if (iterationThinkingKey) assistantMsg.thinkingKey = iterationThinkingKey;
  if (assistantToolCalls.length) assistantMsg.tool_calls = assistantToolCalls;
  messages.push(assistantMsg);
  sendHistoryUpdate();

  for (var j = 0; j < toolResults.length; j++) {
    messages.push({
      role: 'tool',
      tool_call_id: toolResults[j].tool_call_id,
      content: toolResults[j].formattedResult,
      tool_name: toolResults[j].tool_name,
      result: toolResults[j].result
    });
  }

  var visualObsMsg = await voh.buildScreenshotObservationMessage(toolResults);
  if (visualObsMsg) {
    messages.push(visualObsMsg);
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
    messages.push({
      role: 'user',
      source: 'runtime_feedback',
      feedbackType: 'loop_hygiene',
      isSystemFeedback: true,
      content: '[SYSTEM RUNTIME NOTICE: EXECUTION GUARD]\n' + repeatWarning
    });
  }

  sendHistoryUpdate();
}
