// ==========================================
// BUILD THE FINAL CHILD RESULT AND METRICS
// ==========================================
import * as ci from '../../agents/subagents/childResponseId.js';
import * as mm from '../../context/session/memoryManager.js';

var failureMessages = {
  stopped: 'Subagent stopped before completing its execution.',
  interrupted: 'Subagent execution was interrupted.',
  cancelled: 'Subagent execution was cancelled.',
  max_iterations: 'Subagent reached its iteration limit.',
  failed: 'Subagent execution failed.'
};

// Maintain the same result shape whether the loop returned, threw, or was stopped.
export function buildSubagentResult(record, loop, error) {
  var status = record.status;
  var identity = record.identity;
  var duration = record.completedAt - record.startedAt;
  var files = mm.getFilesModified(record.sessionId);
  var metrics = {
    totalTokens: record.trace?.metrics?.totalTokens || { input: 0, output: 0, total: 0 },
    toolsExecuted: record.toolsExecuted, totalDurationMs: duration, filesTouched: files
  };
  record.metrics = metrics;
  var failure = error?.message || loop?.error?.message || loop?.error || record.stopReason || failureMessages[status];
  var result = {
    sessionId: record.sessionId, responseCallId: ci.childResponseId(record.sessionId),
    success: status === 'completed', subagent_id: identity.id, agentId: record.agentId,
    name: identity.name, role: identity.role, status,
    summary: loop?.summary || loop?.content || (status === 'completed' ? 'Completed successfully' : failure),
    content: loop?.content || '', output: loop?.content || '',
    files_modified: files, files_created: mm.getFilesCreated(record.sessionId),
    tools_executed: record.toolsExecuted, duration_ms: duration, metrics, args: record.args
  };
  if (loop?.completionEvidence) {
    var evidence = loop.completionEvidence;
    result.delivery = { taskStatus: evidence.taskStatus, verified: evidence.verified,
      outstanding: evidence.outstanding, reviewStatus: evidence.reviewStatus,
      checks: evidence.verification?.checks || [], unresolved: evidence.unresolved || [] };
  }
  if (!result.success) {
    result.failure = {
      type: status === 'failed' && error?.name ? error.name : status,
      message: failure, recoverable: status === 'max_iterations' || (status === 'failed' && Boolean(error))
    };
  }
  return result;
}
