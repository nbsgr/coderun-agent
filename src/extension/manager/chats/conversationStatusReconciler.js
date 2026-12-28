// ==========================================
// CONVERSATION TOOL STATUS RECONCILER
// ==========================================

import * as shu from '../../agents/subagents/subagentHistoryUpdater.js';
import * as co from '../../tools/shared/classifyToolOutcome.js';

var ASYNC_LAUNCH_TOOLS = {
  spawn_subagent: true,
  resume_subagent: true,
  run_terminal: true
};

var TRANSIENT_LAUNCH_STATUS_SET = {
  pending: true,
  running: true,
  waiting: true,
  waiting_for_input: true,
  submitted_to_terminal: true
};

// Collect deterministic settlements from later subagent_response and stop_terminal entries
function collectConversationSettlements(messages) {
  var stopIndices = [];
  var subagentOutcomes = Object.create(null);

  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (!msg || msg.role !== 'tool') continue;

    if (msg.tool_name === 'subagent_response' || (msg.tool_name === 'wait_for_subagent' && msg.result?.subagentSessionId)) {
      var res = msg.result && typeof msg.result === 'object' ? msg.result : null;
      var args = msg.args && typeof msg.args === 'object' ? msg.args : null;
      var subId = (res && (res.subagent_id || res.agentId || res.id)) ||
        (args && (args.subagent_id || args.agentId || args.id)) || '';
      if (subId) {
        var rawSr = String((res && res.status) || '').toLowerCase();
        var settledSr = (rawSr === 'stopped' || rawSr === 'cancelled')
          ? 'stopped'
          : (rawSr === 'failed' || rawSr === 'error' || (res && res.success === false))
            ? 'failed'
            : 'completed';
        var childSession = res?.subagentSessionId || res?.args?.subagentSessionId;
        subagentOutcomes[childSession || subId] = {
          subagent_id: subId,
          subagentSessionId: childSession,
          status: ['interrupted', 'max_iterations', 'cancelled'].includes(rawSr) ? rawSr : settledSr,
          output: (res && (res.summary || res.output)) || '',
          success: settledSr === 'completed'
        };
      }
    } else if (msg.tool_name === 'stop_terminal') {
      var stopArgs = msg.args && typeof msg.args === 'object' ? msg.args : (msg.result && msg.result.args) || {};
      var target = String((stopArgs && stopArgs.target) || (msg.result && msg.result.target) || 'foreground').toLowerCase();
      stopIndices.push({ index: i, target: target });
    }
  }

  return { stopIndices: stopIndices, subagentOutcomes: subagentOutcomes };
}

// Reconcile a single stale tool message against in-chat settlements and live runtime hooks
function reconcileSingleToolMessage(msg, msgIndex, convId, settlements, liveStateHooks) {
  if (!msg || msg.role !== 'tool' || !msg.result || typeof msg.result !== 'object') {
    return msg;
  }
  var res = msg.result;
  var statusKey = String(res.status || '').toLowerCase();
  var settledOutcome = String(res.outcomeStatus || '').toLowerCase();

  // Preserve explicitly settled terminal outcomes immediately without reclassifying as interrupted
  if (settledOutcome === 'denied' || settledOutcome === 'cancelled' || settledOutcome === 'stopped' || settledOutcome === 'timeout' || settledOutcome === 'failed' || settledOutcome === 'succeeded') {
    var canonicalStatus = settledOutcome === 'succeeded' ? 'completed' : settledOutcome;
    if (statusKey === canonicalStatus && res.outcomeStatus === settledOutcome) {
      return msg;
    }
    return Object.assign({}, msg, {
      result: Object.assign({}, res, {
        status: canonicalStatus,
        outcomeStatus: settledOutcome,
        success: settledOutcome === 'succeeded'
      })
    });
  }

  // Heal create_plan / update_plan records previously misclassified as interrupted despite having a valid plan
  if ((msg.tool_name === 'create_plan' || msg.tool_name === 'update_plan') && statusKey === 'interrupted' && res.plan && !res.error) {
    return Object.assign({}, msg, {
      result: Object.assign({}, res, {
        status: (res.plan && res.plan.status) || 'completed',
        success: true
      })
    });
  }

  var isPendingPlaceholder = statusKey === 'pending' && (res.message === 'Pending execution...' || msg.content === 'Pending execution...');
  if (!isPendingPlaceholder && (!ASYNC_LAUNCH_TOOLS[msg.tool_name] || !TRANSIENT_LAUNCH_STATUS_SET[statusKey])) {
    return msg;
  }

  if (msg.tool_name === 'spawn_subagent' || msg.tool_name === 'resume_subagent') {
    var launchArgs = msg.args && typeof msg.args === 'object' ? msg.args : {};
    var launchSubId = res.subagent_id || res.agentId || res.id || launchArgs.subagent_id || launchArgs.agentId || launchArgs.id || '';
    var matchedOutcome = settlements.subagentOutcomes[res.subagentSessionId || launchSubId];
    if (launchSubId && matchedOutcome && matchedOutcome.subagent_id === launchSubId) {
      return Object.assign({}, msg, {
        result: Object.assign({}, res, {
          status: matchedOutcome.status,
          success: matchedOutcome.success
        })
      });
    }
    var subLive = launchSubId && liveStateHooks && typeof liveStateHooks.isSubagentLive === 'function'
      ? liveStateHooks.isSubagentLive(launchSubId, convId)
      : false;
    if (subLive) {
      return msg;
    }
    var launchFinal = res.success === false ? 'failed' : (res.subagentSessionId ? 'interrupted' : 'completed');
    return Object.assign({}, msg, {
      result: Object.assign({}, res, {
        status: launchFinal,
        success: launchFinal === 'completed'
      })
    });
  }

  if (msg.tool_name === 'run_terminal') {
    var hasCommand = Boolean(res.command || (msg.args && (msg.args.command || msg.args.cmd || msg.args.commandLine)) || res.background === true);
    if (!hasCommand && !isPendingPlaceholder) {
      return Object.assign({}, msg, {
        result: Object.assign({}, res, {
          status: res.success === false ? 'failed' : 'completed',
          success: res.success !== false
        })
      });
    }

    var taskId = res.task_id || res.taskId || '';
    var isBg = res.background === true;
    for (var si = 0; si < settlements.stopIndices.length; si++) {
      var st = settlements.stopIndices[si];
      if (st.index <= msgIndex) continue;
      if (st.target === 'all' || (isBg && (st.target === 'background' || st.target === 'bg')) || (!isBg && (st.target === 'foreground' || st.target === 'main'))) {
        return Object.assign({}, msg, {
          result: Object.assign({}, res, {
            status: 'stopped',
            stopped: true,
            success: false
          })
        });
      }
    }

    var termLive = liveStateHooks && typeof liveStateHooks.isTerminalTaskLive === 'function'
      ? liveStateHooks.isTerminalTaskLive(convId, taskId, isBg)
      : false;
    if (termLive) {
      return msg;
    }
    if (isBg || statusKey === 'running' || statusKey === 'submitted_to_terminal' || statusKey === 'waiting_for_input' || statusKey === 'waiting') {
      var termFinal = res.exit_code === 0 ? 'completed' : 'stopped';
      return Object.assign({}, msg, {
        result: Object.assign({}, res, {
          status: termFinal,
          stopped: termFinal === 'stopped',
          success: termFinal === 'completed'
        })
      });
    }
  }

  var convLive = liveStateHooks && typeof liveStateHooks.isConversationActive === 'function'
    ? liveStateHooks.isConversationActive(convId)
    : false;
  if (convLive) {
    return msg;
  }

  var interruptedMsg = (res.message === 'Pending execution...' || !res.message)
    ? 'Execution interrupted before completion.'
    : res.message;
  var interruptedOutcome = co.classifyToolOutcome(msg.tool_name, msg.content, res);
  if (interruptedOutcome === 'unknown' || interruptedOutcome === 'succeeded') {
    interruptedOutcome = 'interrupted';
  }
  return Object.assign({}, msg, {
    content: msg.content === 'Pending execution...' ? interruptedMsg : msg.content,
    result: Object.assign({}, res, {
      status: interruptedOutcome,
      outcomeStatus: interruptedOutcome,
      success: false,
      message: interruptedMsg
    })
  });
}

// Reconcile orphaned pending/running tool statuses across serialized or parsed conversations
export function reconcileOrphanedToolStatuses(rawOrList, liveStateHooks) {
  var wasString = typeof rawOrList === 'string';
  var parsed = rawOrList;
  if (wasString) {
    try {
      parsed = JSON.parse(rawOrList || '[]');
    } catch (parseErr) {
      console.warn('[CHAT RECONCILER] Failed parsing conversations for status reconciliation:', parseErr ? parseErr.message : parseErr);
      return rawOrList;
    }
  }
  if (!Array.isArray(parsed)) return rawOrList;

  var hooks = liveStateHooks || {};
  var nextList = [];
  for (var ci = 0; ci < parsed.length; ci++) {
    var conv = parsed[ci];
    if (!conv || typeof conv !== 'object' || !Array.isArray(conv.messages)) {
      nextList.push(conv);
      continue;
    }
    var settlements = collectConversationSettlements(conv.messages);
    var hasSubagentSettlements = false;
    for (var chkKey in settlements.subagentOutcomes) {
      if (Object.prototype.hasOwnProperty.call(settlements.subagentOutcomes, chkKey)) {
        hasSubagentSettlements = true;
        break;
      }
    }
    var copyMsgs = hasSubagentSettlements ? conv.messages.slice() : null;
    if (hasSubagentSettlements) {
      for (var sKey in settlements.subagentOutcomes) {
        if (Object.prototype.hasOwnProperty.call(settlements.subagentOutcomes, sKey)) {
          var outcome = settlements.subagentOutcomes[sKey];
          shu.markSubagentLaunchMessageSettled(copyMsgs, outcome.subagent_id, outcome);
        }
      }
    }
    var sourceMsgs = copyMsgs || conv.messages;
    for (var mi = 0; mi < sourceMsgs.length; mi++) {
      var origMsg = sourceMsgs[mi];
      var nextMsg = reconcileSingleToolMessage(origMsg, mi, conv.id || '', settlements, hooks);
      if (nextMsg !== origMsg) {
        if (!copyMsgs) {
          copyMsgs = conv.messages.slice();
          sourceMsgs = copyMsgs;
        }
        copyMsgs[mi] = nextMsg;
      }
    }
    nextList.push(copyMsgs ? Object.assign({}, conv, { messages: copyMsgs }) : conv);
  }

  return wasString ? JSON.stringify(nextList) : nextList;
}
