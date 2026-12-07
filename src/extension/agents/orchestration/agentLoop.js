// agentLoop.js (compatibility barrel - re-exports from manager/agent/)
export { resolveDiff, runAgentLoop } from '../../manager/agent/runAgentLoop.js';
export {
  checkLoopHygiene,
  normalizeToolOutput,
  cleanToolArgs
} from '../prompt/toolContextBuilder.js';
export {
  estimatePromptTokens,
  calibratePromptEstimate,
  parseContextLimitErrorTokens,
  getExtensionModelInputLimit,
  getEffectiveSessionUsage
} from '../../manager/agent/tokenEstimator.js';
export {
  tryAutoCompactInLoop,
  evictOldestTurnOrToolGroup,
  autoTrimMessagesForContextLimit
} from '../../manager/agent/contextBudgetGuard.js';
export { extractCleanUiMessagesForSync } from '../../manager/agent/historySync.js';
export { formatAgentApiError } from '../../manager/agent/apiErrorFormatter.js';
