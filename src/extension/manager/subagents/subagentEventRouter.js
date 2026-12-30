// subagentEventRouter.js
// Builds subagent event forwarder attributing metadata, diffs, checkpoints, and forwarding to parent.
// Pure functions, traditional function declarations only.

import * as ev from '../../agents/state/events.js';
import * as sr from './subagentRegistry.js';

// ==========================================
// SUBAGENT EVENT ROUTING & ATTRIBUTION
// ==========================================

export function createSubagentEventForwarder(identity, parentSessionId, subagentSessionId, getRecord, parentCtx) {
  return function subagentSendEvent(event) {
    if (!event) return;
    var record = getRecord();
    // Let the parent settle an existing hook indicator even after the worker detaches.
    var hookFinished = event.type === 'hook_status' && event.hook?.executionId && !['running', 'queued'].includes(event.hook.status);
    if (record?.detached && !hookFinished && !(record.committed && event.type === 'subagent_stopped' &&
        event.subagentSessionId === subagentSessionId && event.result === record.result)) return;
    if (record && event.type === 'agent_done' && !record.committed) {
      record.pendingDone = event;
      return;
    }
    if (record?.result && (event.type === 'agent_status' || event.type === 'tool_call')) return;
    if (!event.sessionId) event.sessionId = subagentSessionId;
    event.subagentSessionId ||= subagentSessionId;
    event.subagentId = identity.id;
    event.subagentName = identity.name;
    event.subagentRole = identity.role;
    event.agentType = 'subagent';
    event.agentId = identity.agentId;
    event.parentAgentId = identity.parentAgentId;
    event.parentSessionId = parentSessionId;
    event.rootSessionId = identity.rootSessionId || parentSessionId;

    if (event.type === 'trace_updated' && event.trace) {
      event.trace.parentSessionId = parentSessionId;
      event.trace.rootSessionId = event.rootSessionId;
      event.trace.agentType = 'subagent';
      event.trace.agentId = identity.agentId;
      event.trace.role = identity.role;
      event.trace.name = identity.name;
      event.trace.task = identity.task;
      if (record) {
        record.trace = event.trace;
        if (event.trace.completedAt) {
          if (!record.committed) return;
          if (record.finalTraceSent && record.finalTraceSent === event.trace.id) return;
          record.finalTraceSent = event.trace.id;
        }
      }
    }

    if (record && event.type === 'agent_status' && event.status) {
      var isTerminalStatus = Boolean(record.result) || record.status === 'interrupted';
      if (event.status === 'paused' && !isTerminalStatus && record.pauseSignal?.paused && !record.safePaused) {
        record.safePaused = true;
        record.status = 'paused';
        ev.emit('subagent_status', {
          type: 'subagent_status',
          agentId: identity.agentId,
          subagentId: identity.id,
          sessionId: subagentSessionId,
          parentSessionId: parentSessionId,
          status: 'paused'
        });
      } else if ((event.status === 'thinking' || event.status === 'executing_tools') && !isTerminalStatus && record.status !== 'paused') {
        record.status = 'running';
      }
    }

    if (event.type === 'subagent_spawned' || event.type === 'subagent_completed' ||
        event.type === 'subagent_failed' || event.type === 'subagent_paused' ||
        event.type === 'subagent_resumed' || event.type === 'subagent_stopped' ||
        event.type === 'subagent_status') {
      ev.emit(event.type, event);
    }

    if (event.type === 'tool_result' || event.type === 'tool_call') {
      // Streamed call previews and their final result describe a single execution.
      if (record && event.type === 'tool_result' && !record.result) {
        var toolId = event.toolCallId || event.tool_call_id || event.id;
        record.finishedTools ||= new Set();
        if (!toolId || !record.finishedTools.has(toolId)) record.toolsExecuted++;
        if (toolId) record.finishedTools.add(toolId);
      }
      if (event.type === 'tool_call') {
        ev.emit('subagent_status', {
          type: 'subagent_status',
          subagent_id: identity.id,
          agentId: identity.agentId,
          name: identity.name,
          role: identity.role,
          sessionId: subagentSessionId,
          parentSessionId: parentSessionId,
          status: 'running',
          currentTool: event.tool || (event.function && event.function.name) || ''
        });
      }
    }

    if (event.type === 'request_diff' && record) {
      if (!record.diffs) record.diffs = [];
      record.diffs.push(event);
      sr.persistRecord(record);
    }

    if (event.type === 'checkpoints_created' && event.checkpoints && record && Array.isArray(record.diffs)) {
      for (var cpi = 0; cpi < event.checkpoints.length; cpi++) {
        var cpItem = event.checkpoints[cpi];
        for (var rdi = 0; rdi < record.diffs.length; rdi++) {
          var rDiff = record.diffs[rdi];
          if (rDiff && rDiff.file_path && cpItem.filePath && (rDiff.file_path === cpItem.filePath || cpItem.filePath.endsWith(rDiff.file_path))) {
            rDiff.checkpointId = cpItem.id;
          }
        }
      }
      sr.persistRecord(record);
    }

    if (event.type === 'tool_result' && event.checkpoint_id && record && Array.isArray(record.diffs)) {
      var resFile = event.file_path || event.folder_path || '';
      for (var rdi2 = 0; rdi2 < record.diffs.length; rdi2++) {
        var rDiff2 = record.diffs[rdi2];
        if (rDiff2 && rDiff2.file_path && resFile && (rDiff2.file_path === resFile || resFile.endsWith(rDiff2.file_path))) {
          rDiff2.checkpointId = event.checkpoint_id;
        }
      }
      sr.persistRecord(record);
    }

    if (typeof parentCtx.sendEvent === 'function') {
      parentCtx.sendEvent(event);
    }
  };
}
