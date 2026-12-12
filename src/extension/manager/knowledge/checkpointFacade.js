// checkpointFacade.js
// Delegates SQLite checkpoint CRUD and trimming through checkpointStore using knowledgeDbState.
// Pure functions, traditional function declarations only.

import * as pa from 'node:path';
import * as cs from '../../repository/checkpoints/checkpointStore.js';
import * as kd from './knowledgeDbState.js';

// ==========================================
// CHECKPOINT SQLITE REPOSITORY FACADE
// ==========================================

function resolveCheckpointStorageDir(st) {
  if (!st) return null;
  if (st.projectDir) return st.projectDir;
  if (st.projectDbPath) return pa.dirname(st.projectDbPath);
  return null;
}

export function addCheckpoint(cp) {
  var st = kd.getKnowledgeState();
  cs.insertCheckpointRecord(st.projectDb, st.ready, cp, kd.saveProjectDb, resolveCheckpointStorageDir(st));
}

export function getCheckpointsByAgent(agentId, sessionId) {
  var st = kd.getKnowledgeState();
  return cs.findCheckpointsByAgent(st.projectDb, st.ready, agentId, sessionId, resolveCheckpointStorageDir(st));
}

export function getCheckpoints(filePath, sessionId) {
  var st = kd.getKnowledgeState();
  return cs.findCheckpointsByPath(st.projectDb, st.ready, filePath, sessionId, resolveCheckpointStorageDir(st));
}

export function getCheckpointById(id) {
  var st = kd.getKnowledgeState();
  return cs.findCheckpointById(st.projectDb, st.ready, id, resolveCheckpointStorageDir(st));
}

export function getRecentCheckpoints(sessionId, limit) {
  var st = kd.getKnowledgeState();
  return cs.findRecentCheckpoints(st.projectDb, st.ready, limit || 10, sessionId, resolveCheckpointStorageDir(st));
}

export function deleteCheckpoint(id) {
  var st = kd.getKnowledgeState();
  cs.deleteCheckpointRecord(st.projectDb, st.ready, id, kd.saveProjectDb, resolveCheckpointStorageDir(st));
}

export function deleteCheckpointsBySession(sessionId) {
  var st = kd.getKnowledgeState();
  cs.deleteCheckpointRecordsBySession(st.projectDb, st.ready, sessionId, kd.saveProjectDb, resolveCheckpointStorageDir(st));
}

export function getCheckpointStats() {
  var st = kd.getKnowledgeState();
  return cs.readCheckpointStats(st.projectDb, st.ready);
}

export function trimOldestCheckpoints(count) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready || !count) return;
  var storageDir = resolveCheckpointStorageDir(st);
  try {
    var stmt = st.projectDb.prepare('SELECT id, content FROM checkpoints ORDER BY created_at ASC LIMIT ?');
    stmt.bind([count]);
    try {
      while (stmt.step()) {
        var r = stmt.getAsObject();
        cs.deleteCheckpointSnapshotFile(storageDir, r.id, r.content);
      }
    } finally {
      stmt.free();
    }
    st.projectDb.run('DELETE FROM checkpoints WHERE id IN (SELECT id FROM checkpoints ORDER BY created_at ASC LIMIT ?)', [count]);
    kd.saveProjectDb();
  } catch (trimErr) {
    console.debug('[PK] trimOldestCheckpoints skipped:', trimErr ? trimErr.message : trimErr);
  }
}
