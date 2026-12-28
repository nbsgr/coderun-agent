// ==========================================
// RESOLVE THE TERMINAL STATE OF ONE CHILD SESSION
// ==========================================
import * as as from '../../agents/state/agentState.js';

// Honor the terminal state published by the loop, including completion during a late stop.
export function resolveSubagentStatus(record, result, error) {
  if (record.status === 'interrupted') return 'interrupted';
  if (as.isTerminal(record.sessionId)) return as.getState(record.sessionId);
  if (record.abortController.stopped || record.abortController.signal.aborted ||
      result?.stopped || result?.status === 'stopped' || error?.name === 'AbortError') return 'stopped';
  if (result?.status === 'interrupted') return 'interrupted';
  if (result?.cancelled || result?.status === 'cancelled') return 'cancelled';
  if (result?.maxReached || result?.status === 'max_iterations') return 'max_iterations';
  if (error || !result || result.error || result.status === 'failed' || result.status === 'error' || result.success === false ||
      result.done === false || (result.toolFailures?.length && result.verified === false)) return 'failed';
  return 'completed';
}
