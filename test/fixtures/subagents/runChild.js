// ==========================================
// CONTROLLED CHILD RUNNER AND LIFECYCLE OBSERVERS
// ==========================================
import * as sm from '../../../src/extension/agents/subagents/subagentManager.js';

// Use public spawn and wait paths with a deterministic provider replacement.
export function runChild(parent, runner, timeoutMs) {
  var events = [];
  var journal = [];
  function sendEvent(event) {
    events.push(event);
  }
  function record(type, data) {
    journal.push({ type, data });
  }
  async function flush() {
    return true;
  }
  var child = sm.spawnSubagent({
    id: 'worker', task: 'Check lifecycle', parentSessionId: parent, limits: { timeoutMs }
  }, { agentRunner: runner, sendEvent, journal: { record, flush } });
  return { child, events, journal };
}
