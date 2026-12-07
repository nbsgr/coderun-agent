// subagentControlService.js
// Queries subagents with merged traces and controls pause/resume/stop lifecycle actions.
// Pure functions, traditional function declarations only.

import * as sb from '../../agents/subagents/subagentManager.js';
import * as et from '../../execution/executionTrace.js';

// ==========================================
// SUBAGENT QUERY & LIFECYCLE CONTROL
// ==========================================

export async function listSubagentsWithTraces(sessionId, extensionContext) {
  var subs = sb.listSubagents(sessionId);
  var subTracesList = et.getSubagentTraces(sessionId);
  var knownSubSessionIds = typeof sb.getKnownSubagentSessionIds === 'function'
    ? sb.getKnownSubagentSessionIds(sessionId)
    : null;
  if (extensionContext && extensionContext.globalStorageUri) {
    var diskSubTraces = await et.loadSubagentTracesFromDisk(extensionContext.globalStorageUri.fsPath, sessionId, knownSubSessionIds);
    for (var dti = 0; dti < diskSubTraces.length; dti++) {
      var diskTrace = diskSubTraces[dti];
      var alreadyLoaded = false;
      for (var sti = 0; sti < subTracesList.length; sti++) {
        if (subTracesList[sti].id === diskTrace.id) {
          subTracesList[sti] = diskTrace;
          alreadyLoaded = true;
          break;
        }
      }
      if (!alreadyLoaded) subTracesList.push(diskTrace);
    }
  }

  for (var sIdx = 0; sIdx < subs.length; sIdx++) {
    var subItem = subs[sIdx];
    if (!subItem.trace || !subItem.trace.steps || !subItem.trace.steps.length) {
      for (var trIdx = 0; trIdx < subTracesList.length; trIdx++) {
        var candidateTr = subTracesList[trIdx];
        if ((subItem.agentId && candidateTr.agentId === subItem.agentId) ||
            (subItem.sessionId && !candidateTr.agentId && candidateTr.sessionId === subItem.sessionId)) {
          subItem.trace = candidateTr;
          break;
        }
      }
    }
  }
  return subs;
}

export async function pauseSubagentById(agentId, sessionId) {
  await sb.pauseSubagent(agentId, sessionId);
}

export async function resumeSubagentById(agentId, sessionId) {
  await sb.resumeSubagent(agentId, sessionId);
}

export async function stopSubagentById(agentId, sessionId, reason) {
  await sb.stopSubagent(agentId, sessionId, reason);
}
