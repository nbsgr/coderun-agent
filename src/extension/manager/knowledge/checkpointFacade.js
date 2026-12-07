// checkpointFacade.js
// Delegates SQLite checkpoint CRUD and trimming through checkpointStore using knowledgeDbState.
// Pure functions, traditional function declarations only.

import * as cs from '../../repository/checkpoints/checkpointStore.js';
import * as kd from './knowledgeDbState.js';

// ==========================================
// CHECKPOINT SQLITE REPOSITORY FACADE
// ==========================================

export function addCheckpoint(cp) {
  var st = kd.getKnowledgeState();
  cs.insertCheckpointRecord(st.projectDb, st.ready, cp, kd.saveProjectDb);
}

export function getCheckpointsByAgent(agentId, sessionId) {
  var st = kd.getKnowledgeState();
  return cs.findCheckpointsByAgent(st.projectDb, st.ready, agentId, sessionId);
}

export function getCheckpoints(filePath, sessionId) {
  var st = kd.getKnowledgeState();
  return cs.findCheckpointsByPath(st.projectDb, st.ready, filePath, sessionId);
}

export function getCheckpointById(id) {
  var st = kd.getKnowledgeState();
  return cs.findCheckpointById(st.projectDb, st.ready, id);
}

export function getRecentCheckpoints(sessionId, limit) {
  var st = kd.getKnowledgeState();
  return cs.findRecentCheckpoints(st.projectDb, st.ready, limit || 10, sessionId);
}

export function deleteCheckpoint(id) {
  var st = kd.getKnowledgeState();
  cs.deleteCheckpointRecord(st.projectDb, st.ready, id, kd.saveProjectDb);
}

export function deleteCheckpointsBySession(sessionId) {
  var st = kd.getKnowledgeState();
  cs.deleteCheckpointRecordsBySession(st.projectDb, st.ready, sessionId, kd.saveProjectDb);
}

export function getCheckpointStats() {
  var st = kd.getKnowledgeState();
  return cs.readCheckpointStats(st.projectDb, st.ready);
}

export function trimOldestCheckpoints(count) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready || !count) return;
  try {
    st.projectDb.run('DELETE FROM checkpoints WHERE id IN (SELECT id FROM checkpoints ORDER BY created_at ASC LIMIT ?)', [count]);
    kd.saveProjectDb();
  } catch (trimErr) {
    console.debug('[PK] trimOldestCheckpoints skipped:', trimErr ? trimErr.message : trimErr);
  }
}
