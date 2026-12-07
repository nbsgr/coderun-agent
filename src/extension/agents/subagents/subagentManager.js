// subagentManager.js (compatibility barrel - re-exports from manager/subagents/)
export {
  initializePersistence,
  setAgentRunner,
  getAgentRunner,
  configureLimits,
  getLimits,
  configureSubagentDefaults,
  getSubagentDefaults,
  getSubagent,
  listSubagents,
  getSubagentCountsByParent,
  getKnownSubagentSessionIds,
  getSubagentResult,
  reconcileOnStartup
} from '../../manager/subagents/subagentRegistry.js';

export {
  updateSubagentDiffStatus,
  markSubagentDiffUndone
} from '../../manager/subagents/subagentDiffTracker.js';

export {
  spawnSubagent,
  waitForSubagent
} from '../../manager/subagents/subagentRunner.js';

export {
  pauseSubagent,
  resumeSubagent,
  stopSubagent,
  stopSubagents,
  stopAllSubagents,
  disposeSubagents
} from '../../manager/subagents/subagentLifecycleControl.js';
