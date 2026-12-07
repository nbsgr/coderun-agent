// planningEngine.js (compatibility barrel - re-exports from manager/planning/)
export { analyzeRequest } from '../../manager/planning/intentAnalyzer.js';
export {
  buildPlan,
  getPlan,
  updatePlanStatus,
  updateTaskStatus,
  addObservation,
  replanFromObservation
} from '../../manager/planning/planLifecycleService.js';
export {
  getExecutionGraph,
  getReadyTasks,
  getBlockedTasks
} from '../../manager/planning/planDag.js';
export {
  formatPlanContext,
  formatAllActivePlans,
  migrateLegacyPlan,
  parseChecklistPlan,
  buildPlanFromChecklist
} from '../../manager/planning/checklistParser.js';
export { setStorage } from '../../manager/planning/planStorage.js';
