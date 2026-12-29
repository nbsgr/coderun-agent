import * as crypto from 'node:crypto';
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
var queues = new WeakMap();

function endpointId(config) {
  return crypto.createHash('sha256').update(String(config.baseUrl || '').replace(/\/+$/, '')).digest('hex');
}

export function matchesProfile(record, config) {
  if (!record?.profile) return true;
  var profile = record.profile;
  return (!profile.endpoint || profile.endpoint === endpointId(config)) && profile.model === config.model && profile.provider === config.provider && profile.apiType === config.apiType;
}

export function scoped(record, config) {
  return { ...record, profile: { endpoint: endpointId(config), model: config.model, provider: config.provider, apiType: config.apiType } };
}

export async function saveCompactionCheckpoint(context, conversationId, record) {
  if (!context?.globalState) return false;
  var store = context.globalState;
  function commit() {
    return writeCheckpoint(context, conversationId, record);
  }
  var next = (queues.get(store) || Promise.resolve()).then(commit, commit);
  queues.set(store, next);
  try {
    return await next;
  } finally {
    if (queues.get(store) === next) queues.delete(store);
  }
}

async function writeCheckpoint(context, conversationId, record) {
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
  return saveCompactionCheckpoint(context, conversationId, null);
}
