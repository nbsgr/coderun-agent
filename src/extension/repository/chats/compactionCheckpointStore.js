// ==========================================
// EXTERNAL COMPACTION CHECKPOINTS REPOSITORY
// ==========================================

var COMPACTION_CHECKPOINTS_KEY = 'coderun_compaction_checkpoints';

// Read entire compaction checkpoints map stored separately from coderun_conversations
export function loadAllCompactionCheckpoints(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return {};
  }
  var raw = context.globalState.get(COMPACTION_CHECKPOINTS_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return Object.assign({}, raw);
}

// Read external compaction checkpoint record for a single conversation (returns null when absent)
export function loadCompactionCheckpoint(context, conversationId) {
  if (!conversationId) return null;
  var map = loadAllCompactionCheckpoints(context);
  var record = map[conversationId];
  return (record && typeof record === 'object') ? record : null;
}

// Persist external compaction checkpoint record into dedicated VS Code globalState key without touching conversations
export async function saveCompactionCheckpoint(context, conversationId, record) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !conversationId) {
    return false;
  }
  var map = loadAllCompactionCheckpoints(context);
  if (record && typeof record === 'object') {
    map[conversationId] = Object.assign({}, record, { updatedAt: Date.now() });
  } else {
    delete map[conversationId];
  }
  await context.globalState.update(COMPACTION_CHECKPOINTS_KEY, map);
  return true;
}

// Remove compaction checkpoint entry when resetting or deleting a conversation
export async function deleteCompactionCheckpoint(context, conversationId) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !conversationId) {
    return false;
  }
  var map = loadAllCompactionCheckpoints(context);
  if (!Object.prototype.hasOwnProperty.call(map, conversationId)) {
    return false;
  }
  delete map[conversationId];
  await context.globalState.update(COMPACTION_CHECKPOINTS_KEY, map);
  return true;
}
