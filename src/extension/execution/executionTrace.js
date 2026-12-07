// executionTrace.js (compatibility barrel - re-exports from manager/traces/)
export {
  setDefaultStoragePath,
  setStoragePath,
  getDefaultStoragePath,
  getActiveTrace,
  getTraces,
  getSubagentTraces,
  clearTraces
} from '../manager/traces/traceStore.js';

export { generateAsciiTree } from '../manager/traces/traceRedactor.js';

export {
  startRun,
  startTrace,
  recordTransition,
  recordEvent,
  recordDecision,
  recordObservation,
  recordLLMCall,
  recordToolCall,
  recordFinalResponse,
  finishRun
} from '../manager/traces/traceRecorder.js';

export {
  loadSubagentTracesFromDisk,
  saveTraceToDisk,
  loadTracesFromDisk,
  saveTrace
} from '../manager/traces/tracePersistence.js';
