// ==========================================
// SUBAGENT COMPLETION RESPONSE FORMATTER
// ==========================================

import * as ci from '../../agents/subagents/childResponseId.js';
import * as tor from './toolOutputReader.js';

// Extract summary text, emit synthetic subagent_response event, and return formatted outcome
export function formatAndEmitSubagentCompletion(opts) {
  var id = opts.id;
  var name = opts.name;
  var role = opts.role;
  var task = opts.task;
  var result = opts.result;
  var sendEvent = opts.sendEvent;

  var subSummary = (result && (result.summary || (result.result && result.result.summary))) || tor.extractToolResultText(result, '');
  if (!subSummary && result && result.finalResponse) {
    subSummary = typeof result.finalResponse === 'string' ? result.finalResponse : (result.finalResponse.text || '');
  }
  var wsStatus = (result && result.status) || (result && result.success !== false ? 'completed' : 'failed');
  var finalOutputText = subSummary || (result && result.success !== false
    ? "Subagent '" + name + "' completed task."
    : "Subagent '" + name + "' ended with status " + wsStatus + ".");

  var wsFormatted = (wsStatus === 'completed' ? '✓' : '✗') + ' Subagent [' + String(role).toUpperCase() + '] ' +
    name + ' finished (' + wsStatus + ').\n\n' + finalOutputText;

  var wsCallId = result?.responseCallId || ci.childResponseId(result?.sessionId);
  var wsRespArgs = {
    subagentSessionId: result?.sessionId,
    id: id,
    name: name,
    role: role,
    task: task,
    execution: opts.execution || 'wait'
  };

  if (typeof sendEvent === 'function') {
    sendEvent({ type: 'tool_call', tool: 'subagent_response', id: wsCallId, args: wsRespArgs });
    sendEvent({
      type: 'tool_result',
      tool: 'subagent_response',
      tool_name: 'subagent_response',
      tool_call_id: wsCallId,
      args: wsRespArgs,
      status: wsStatus === 'completed' ? 'success' : 'error',
      output: finalOutputText,
      summary: subSummary,
      formattedResult: wsFormatted,
      result: Object.assign({
        agentId: id,
        subagent_id: id,
        name: name,
        role: role,
        status: wsStatus,
        success: wsStatus === 'completed',
        subagentSessionId: result?.sessionId,
        output: finalOutputText,
        result: result,
        args: wsRespArgs
      }, (subSummary && subSummary !== finalOutputText) ? { summary: subSummary } : {})
    });
  }

  return {
    subSummary: subSummary,
    wsStatus: wsStatus,
    finalOutputText: finalOutputText
  };
}
