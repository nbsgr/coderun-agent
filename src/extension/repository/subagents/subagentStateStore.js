// ==========================================
// SUBAGENT REGISTRY STATE REPOSITORY
// ==========================================

var SUBAGENT_STORAGE_KEY = 'coderun_subagent_registry';

// Read persisted subagent records map from VS Code globalState
export function readPersistedSubagents(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return {};
  }
  try {
    var raw = context.globalState.get(SUBAGENT_STORAGE_KEY, {});
    if (typeof raw === 'string') {
      return JSON.parse(raw) || {};
    }
    return raw || {};
  } catch (err) {
    console.warn('[REPO:SUBAGENT] Failed reading persisted subagents:', err ? err.message : err);
    return {};
  }
}

// Persist subagent records map to VS Code globalState
export function writePersistedSubagents(context, recordsMap) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function') {
    return false;
  }
  try {
    var write = Promise.resolve(context.globalState.update(SUBAGENT_STORAGE_KEY, recordsMap || {}));
    write.catch(reportWriteError);
    return write;
  } catch (err) {
    reportWriteError(err);
    return false;
  }
}

// Surface asynchronous globalState failures to both logs and the completion barrier.
function reportWriteError(error) {
  console.error('[REPO:SUBAGENT] Registry write failed:', error.message);
}
