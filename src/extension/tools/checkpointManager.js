// checkpointManager.js — Checkpoints & Undo Engine
// Before every file write/edit, captures the original content into SQLite.
// Undo restores the original content from the most recent checkpoint.
// Integrates with pathSecurity.js for complete workspace canonicalization.

import * as vu from './checkpoints/verifyUndoContent.js';
import * as ch from 'node:crypto';
import * as vt from './shared/verifyCanonicalTarget.js';
import * as rt from './shared/removeVerifiedTarget.js';
import * as pv from './shared/publishVerifiedFile.js';
import * as of from './shared/openVerifiedFile.js';
import * as dr from './checkpoints/restoreDirectory.js';
import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as path from 'path';
import * as projectKnowledge from '../context/knowledge/projectKnowledge.js';
import * as pathSecurity from './pathSecurity.js';
import * as fileLockManager from './fileLockManager.js';
import * as subagentManager from '../agents/subagents/subagentManager.js';

var MAX_CHECKPOINTS = 100;

// ========================================================
// PUBLIC API
// ========================================================

function normalizePathSlashes(p) {
  return String(p || '').replace(/\\/g, '/');
}

var BINARY_ENCODING = 'base64';
var MAX_BINARY_SNAPSHOT_BYTES = 10 * 1024 * 1024;

function isUtf8RoundTripSafe(buf) {
  if (buf.includes(0)) return false;
  return Buffer.from(buf.toString('utf-8'), 'utf-8').equals(buf);
}

function bytesToSnapshotEntry(buf) {
  if (isUtf8RoundTripSafe(buf)) {
    return buf.toString('utf-8');
  }
  return { encoding: BINARY_ENCODING, data: buf.toString('base64') };
}

function snapshotEntryToWritable(entry) {
  if (entry && typeof entry === 'object' && entry.encoding === BINARY_ENCODING && typeof entry.data === 'string') {
    return Buffer.from(entry.data, 'base64');
  }
  if (typeof entry === 'string') return entry;
  return '';
}

function checkpointToWritable(cp) {
  if (cp && cp.extra_data) {
    try {
      var meta = JSON.parse(cp.extra_data);
      if (meta && meta.encoding === BINARY_ENCODING) {
        return snapshotEntryToWritable(meta);
      }
    } catch (parseErr) {
      console.debug('[CHECKPOINT] extra_data is not binary metadata:', parseErr.message);
    }
  }
  return cp && cp.content ? cp.content : '';
}

function computeRelPath(fullPath, canonicalWs) {
  var canonicalSandbox = pathSecurity.getCanonicalSandboxRoot();
  var normFull = normalizePathSlashes(fullPath);
  var normSandbox = normalizePathSlashes(canonicalSandbox);
  var isWindows = process.platform === 'win32';

  if (isWindows ? normFull.toLowerCase().startsWith(normSandbox.toLowerCase()) : normFull.startsWith(normSandbox)) {
    var rel = path.relative(canonicalSandbox, fullPath);
    return '.coderun/sandbox/' + normalizePathSlashes(rel);
  }
  return normalizePathSlashes(path.relative(canonicalWs, fullPath));
}

// Create a checkpoint before modifying a file.
// Captures the file's current content in SQLite.
export async function createCheckpoint(arg1, arg2, sessionId, labelOrAgentId, maybeAgentId, afterContent) {
  if (!arg1 || !arg2) return null;

  var filePath, workspace, label, agentId;

  // Detect whether arg1 is workspace folder and arg2 is relative file
  var stat1IsWs = false;
  try {
    if (existsSync(arg1)) {
      var stat1 = await fs.stat(arg1);
      if (stat1.isDirectory() && !path.isAbsolute(arg2)) {
        stat1IsWs = true;
      }
    }
  } catch (catchErr) { console.debug('[TOOLS] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }

  if (stat1IsWs) {
    workspace = arg1;
    filePath = path.join(arg1, arg2);
  } else {
    filePath = arg1;
    workspace = arg2;
  }

  if (maybeAgentId) {
    label = labelOrAgentId;
    agentId = maybeAgentId;
  } else if (labelOrAgentId) {
    if (String(labelOrAgentId).startsWith('subagent_') || String(labelOrAgentId).startsWith('agent_')) {
      agentId = labelOrAgentId;
      label = null;
    } else {
      label = labelOrAgentId;
      agentId = null;
    }
  }

  var safeCheck = pathSecurity.resolveSafePath(filePath, workspace);
  if (!safeCheck.safe) {
    console.warn('[CHECKPOINT] Blocked unsafe checkpoint path:', filePath, safeCheck.error);
    return null;
  }

  var fullPath = safeCheck.canonicalPath;
  var canonicalWs = pathSecurity.getCanonicalWorkspace(workspace);
  var relFilePath = computeRelPath(fullPath, canonicalWs);
  var content = '';
  var extraData = '';
  var existed = false;

  // Read current file bytes (may not exist for new files)
  if (existsSync(fullPath)) {
    existed = true;
    try {
      var fileStat = await fs.stat(fullPath);
      if (fileStat.size > MAX_BINARY_SNAPSHOT_BYTES) {
        console.error('[CHECKPOINT] File too large to snapshot safely:', fullPath, fileStat.size + ' bytes');
        return null;
      }
      var rawBytes = await of.readVerifiedFile(fullPath, MAX_BINARY_SNAPSHOT_BYTES, 'checkpoint');
      var entry = bytesToSnapshotEntry(rawBytes);
      if (typeof entry === 'string') {
        content = entry;
      } else {
        extraData = JSON.stringify(entry);
      }
    } catch (readErr) {
      console.error('[CHECKPOINT] Failed to read existing file for checkpoint:', fullPath, readErr.message);
      return null;
    }
  }

  if (afterContent !== undefined) {
    var metadata = JSON.parse(extraData || '{}');
    metadata.afterHash = afterContent === null ? null : ch.createHash('sha256').update(afterContent).digest('hex');
    metadata.afterBytes = afterContent === null ? 0 : Buffer.byteLength(afterContent);
    extraData = JSON.stringify(metadata);
  }
  var id = 'cp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

  projectKnowledge.addCheckpoint({
    id: id,
    file_path: relFilePath,
    content: content,
    extra_data: extraData,
    created_at: Date.now(),
    session_id: sessionId || 'session_unknown',
    label: label || 'Edit: ' + relFilePath,
    existed: existed,
    agent_id: agentId || null
  });

  // Trim old checkpoints for this session
  trimCheckpoints(sessionId);

  var resObj = new String(id);
  resObj.id = id;
  resObj.agentId = agentId || null;
  resObj.file_path = relFilePath;
  resObj.filePath = relFilePath;
  resObj.sessionId = sessionId;
  return resObj;
}

// Guard formatter undo against later edits to the same file.
export async function finishHookCheckpoint(id, file) {
  var checkpoint = projectKnowledge.getCheckpointById(String(id));
  if (!checkpoint) throw new Error('[HOOK] Checkpoint unavailable.');
  var bytes = existsSync(file) ? await of.readVerifiedFile(file, MAX_BINARY_SNAPSHOT_BYTES, 'hook result') : null;
  if (bytes && bytes.equals(Buffer.from(checkpointToWritable(checkpoint)))) {
    deleteCheckpoint(id);
    return false;
  }
  var data = JSON.parse(checkpoint.extra_data || '{}');
  data.afterHash = bytes ? ch.createHash('sha256').update(bytes).digest('hex') : null;
  data.afterBytes = bytes?.length || 0;
  projectKnowledge.addCheckpoint({ ...checkpoint, extra_data: JSON.stringify(data) });
  return true;
}

export function deleteCheckpoint(id) {
  if (id) {
    projectKnowledge.deleteCheckpoint(String(id));
  }
}

async function snapshotDirectoryTree(dirPath, rootDir, identities) {
  var filesMap = Object.create(null);
  async function walk(currentDir) {
    vt.verifyCanonicalTarget(currentDir);
    var entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var entryFull = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Cannot snapshot a linked path: ' + entryFull);
      var identity = vt.verifyCanonicalTarget(entryFull);
      if (identities) identities.set(entryFull, identity);
      if (entry.isDirectory()) {
        filesMap[normalizePathSlashes(path.relative(rootDir, entryFull))] = { directory: true };
        await walk(entryFull);
      } else if (entry.isFile()) {
        var rel = normalizePathSlashes(path.relative(rootDir, entryFull));
        var entryStat = await fs.stat(entryFull);
        if (entryStat.size > MAX_BINARY_SNAPSHOT_BYTES) {
          throw new Error('File too large to snapshot safely: ' + entryFull + ' (' + entryStat.size + ' bytes)');
        }
        var fileBytes = await of.readVerifiedFile(entryFull, MAX_BINARY_SNAPSHOT_BYTES, 'checkpoint');
        var fileEntry = bytesToSnapshotEntry(fileBytes);
        filesMap[rel] = fileEntry;
      } else {
        throw new Error('Unsupported checkpoint member');
      }
      vt.verifyCanonicalTarget(entryFull, identity);
    }
  }
  if (existsSync(dirPath)) {
    await walk(dirPath);
  }
  return filesMap;
}

// Create a checkpoint before creating a folder.
export async function createFolderCheckpoint(folderPath, workspace, sessionId, label, existed, agentId) {
  if (!folderPath || !workspace) return null;

  var safeCheck = pathSecurity.resolveSafePath(folderPath, workspace);
  if (!safeCheck.safe) {
    console.warn('[CHECKPOINT] Blocked unsafe checkpoint path:', folderPath, safeCheck.error);
    return null;
  }

  var fullPath = safeCheck.canonicalPath;
  var canonicalWs = pathSecurity.getCanonicalWorkspace(workspace);
  var relFolderPath = computeRelPath(fullPath, canonicalWs);

  var id = 'cp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

  projectKnowledge.addCheckpoint({
    id: id,
    file_path: relFolderPath,
    content: '',
    created_at: Date.now(),
    session_id: sessionId || 'session_unknown',
    label: label || 'Created: ' + relFolderPath,
    existed: existed ? 1 : 0,
    is_dir: 1,
    extra_data: '',
    agent_id: agentId || null
  });

  trimCheckpoints(sessionId);
  return id;
}

// Create a checkpoint before deleting a folder, capturing all contained files.
export async function createFolderDeleteCheckpoint(folderPath, workspace, sessionId, label, agentId, identities) {
  if (!folderPath || !workspace) return null;

  var safeCheck = pathSecurity.resolveSafePath(folderPath, workspace);
  if (!safeCheck.safe) {
    console.warn('[CHECKPOINT] Blocked unsafe checkpoint path:', folderPath, safeCheck.error);
    return null;
  }

  var fullPath = safeCheck.canonicalPath;
  var canonicalWs = pathSecurity.getCanonicalWorkspace(workspace);
  var relFolderPath = computeRelPath(fullPath, canonicalWs);

  var snapshot = {};
  try {
    snapshot = await snapshotDirectoryTree(fullPath, fullPath, identities);
  } catch (err) {
    console.error('[CHECKPOINT] Failed to snapshot directory before deletion:', fullPath, err.message);
    return null;
  }

  var id = 'cp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

  projectKnowledge.addCheckpoint({
    id: id,
    file_path: relFolderPath,
    content: '',
    created_at: Date.now(),
    session_id: sessionId || 'session_unknown',
    label: label || 'Deleted: ' + relFolderPath,
    existed: 1,
    is_dir: 1,
    extra_data: JSON.stringify(snapshot),
    agent_id: agentId || null
  });

  trimCheckpoints(sessionId);
  return id;
}

// Restore missing files only. A conflicting user edit keeps its checkpoint.
async function restoreDirectorySnapshot(fullPath, cp) {
  if (!Number(cp.existed)) {
    if (existsSync(fullPath)) await rt.removeVerifiedTarget(fullPath, vt.verifyCanonicalTarget(fullPath), false);
    return;
  }
  await dr.restoreDirectory(fullPath, JSON.parse(cp.extra_data || '{}'), snapshotEntryToWritable);
}

// Undo the most recent checkpoint for a specific file or folder.
// Restores the file/folder content from the checkpoint.
export async function undoFile(filePath, workspace, sessionId) {
  if (!filePath || !workspace) {
    return { success: false, message: 'No file path or workspace specified' };
  }

  var safeCheck = pathSecurity.resolveSafePath(filePath, workspace);
  if (!safeCheck.safe) {
    return { success: false, message: 'Security violation in undoFile: ' + safeCheck.error };
  }

  var fullPath = safeCheck.canonicalPath;
  var canonicalWs = pathSecurity.getCanonicalWorkspace(workspace);
  var relFilePath = computeRelPath(fullPath, canonicalWs);

  async function performLockedUndo() {
    var checkpoints = projectKnowledge.getCheckpoints(relFilePath, sessionId);
    if (!checkpoints || !checkpoints.length) {
      return { success: false, message: 'No checkpoints found for: ' + filePath };
    }

    var cp = checkpoints[0];
    var isDir = cp.is_dir !== undefined ? (Number(cp.is_dir) === 1 || cp.is_dir === true) : false;
    var fileExistedBefore = cp.existed !== undefined ? (Number(cp.existed) === 1 || cp.existed === true) : !!cp.content;

    if (isDir) {
      await restoreDirectorySnapshot(fullPath, cp);
    } else {
      var expected = existsSync(fullPath) ? vt.verifyCanonicalTarget(fullPath) : null;
      await vu.verifyUndoContent(fullPath, cp, expected);
      if (fileExistedBefore) {
        await pv.publishVerifiedFile(fullPath, checkpointToWritable(cp), expected);
      } else {
        // File didn't exist before — delete it
        if (expected) {
          await rt.removeVerifiedTarget(fullPath, expected, false);
        }
      }
    }

    // Remove this checkpoint (consumed) only after restore succeeds
    projectKnowledge.deleteCheckpoint(String(cp.id));

    return {
      success: true,
      message: 'Undid: ' + (cp.label || (isDir ? (fileExistedBefore ? 'Deleted: ' : 'Created: ') : 'Edit: ') + relFilePath),
      restoredContent: cp.content,
      filePath: relFilePath
    };
  }

  try {
    return await fileLockManager.withFileLock(fullPath, performLockedUndo);
  } catch (e) {
    return { success: false, message: 'Failed to undo: ' + e.message };
  }
}

// Check strict checkpoint session ownership (exact match, verified parent/root link, or parentSid_subagent prefix)
function isCheckpointOwnedBySession(cp, sessionId) {
  if (!sessionId || !cp || !cp.session_id || cp.session_id === 'session_unknown') return true;
  if (cp.session_id === sessionId) return true;
  if (cp.session_id.indexOf(sessionId + '_') === 0) return true;
  try {
    var subRec = subagentManager.getSubagent(cp.session_id, sessionId);
    if (subRec && (subRec.parentSessionId === sessionId || subRec.rootSessionId === sessionId)) {
      return true;
    }
  } catch (subErr) {
    console.debug('[CHECKPOINT] Subagent ownership lookup warning:', subErr ? subErr.message : subErr);
  }
  return false;
}

// Undo a specific checkpoint by ID directly.
export async function undoCheckpointById(checkpointId, workspace, sessionId) {
  if (!checkpointId || !workspace) {
    return { success: false, message: 'No checkpoint ID or workspace specified' };
  }
  var idStr = String(checkpointId);
  var cpInitial = projectKnowledge.getCheckpointById(idStr);
  if (!cpInitial) {
    return { success: false, message: 'Checkpoint not found: ' + idStr };
  }
  if (!isCheckpointOwnedBySession(cpInitial, sessionId)) {
    return { success: false, message: 'Checkpoint does not belong to session: ' + sessionId };
  }

  var safeCheck = pathSecurity.resolveSafePath(cpInitial.file_path, workspace);
  if (!safeCheck.safe) {
    return { success: false, message: 'Security violation in undoCheckpointById: ' + safeCheck.error };
  }
  var fullPath = safeCheck.canonicalPath;

  async function performLockedUndo() {
    var cp = projectKnowledge.getCheckpointById(idStr);
    if (!cp) {
      return { success: false, message: 'Checkpoint not found or already undone: ' + idStr };
    }
    if (!isCheckpointOwnedBySession(cp, sessionId)) {
      return { success: false, message: 'Checkpoint does not belong to session: ' + sessionId };
    }

    var isDir = cp.is_dir !== undefined ? (Number(cp.is_dir) === 1 || cp.is_dir === true) : false;
    var fileExistedBefore = cp.existed !== undefined ? (Number(cp.existed) === 1 || cp.existed === true) : !!cp.content;

    if (isDir) {
      await restoreDirectorySnapshot(fullPath, cp);
    } else {
      var expected = existsSync(fullPath) ? vt.verifyCanonicalTarget(fullPath) : null;
      await vu.verifyUndoContent(fullPath, cp, expected);
      if (fileExistedBefore) {
        await pv.publishVerifiedFile(fullPath, checkpointToWritable(cp), expected);
      } else {
        if (expected) {
          await rt.removeVerifiedTarget(fullPath, expected, false);
        }
      }
    }

    projectKnowledge.deleteCheckpoint(String(cp.id));

    return {
      success: true,
      message: 'Undid: ' + (cp.label || (isDir ? (fileExistedBefore ? 'Deleted: ' : 'Created: ') : 'Edit: ') + cp.file_path),
      restoredContent: cp.content,
      filePath: cp.file_path
    };
  }

  try {
    return await fileLockManager.withFileLock(fullPath, performLockedUndo);
  } catch (e) {
    return { success: false, message: 'Failed to undo: ' + e.message };
  }
}

// Undo the most recent checkpoint across any file (global undo).
export async function undoLast(workspace, sessionId) {
  var all = projectKnowledge.getRecentCheckpoints(sessionId, 1);
  if (!all || !all.length) {
    return { success: false, message: 'No checkpoints to undo' };
  }

  return await undoFile(all[0].file_path, workspace, sessionId);
}

// Get checkpoint count for a file.
export function getCheckpointCount(filePath, sessionId, workspace) {
  var relFilePath = normalizePathSlashes(filePath);
  if (workspace) {
    var safeCheck = pathSecurity.resolveSafePath(filePath, workspace);
    var canonicalWs = pathSecurity.getCanonicalWorkspace(workspace);
    if (safeCheck.safe && safeCheck.canonicalPath && canonicalWs) {
      relFilePath = computeRelPath(safeCheck.canonicalPath, canonicalWs);
    } else if (canonicalWs && path.isAbsolute(filePath)) {
      relFilePath = normalizePathSlashes(path.relative(canonicalWs, filePath));
    }
  }
  var cps = projectKnowledge.getCheckpoints(relFilePath, sessionId);
  if ((!cps || !cps.length) && relFilePath !== filePath) {
    cps = projectKnowledge.getCheckpoints(filePath, sessionId);
  }
  if (!workspace && (!cps || !cps.length) && path.basename(filePath)) {
    cps = projectKnowledge.getCheckpoints(path.basename(filePath), sessionId);
  }
  return cps ? cps.length : 0;
}

// Get recent checkpoint labels for prompt context.
export function getCheckpointContext(limit, sessionId) {
  limit = limit || 3;
  var all = projectKnowledge.getRecentCheckpoints(sessionId || null, limit);
  if (!all || !all.length) return '';

  var lines = ['## RECENT CHECKPOINTS'];
  for (var i = 0; i < all.length; i++) {
    var cp = all[i];
    var time = new Date(cp.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    lines.push('  [' + time + '] ' + (cp.label || cp.file_path));
  }
  return lines.join('\n');
}

// ========================================================
// INTERNAL
// ========================================================

function trimCheckpoints(sessionId) {
  var all = projectKnowledge.getRecentCheckpoints(sessionId || null, MAX_CHECKPOINTS + 10);
  if (all && all.length > MAX_CHECKPOINTS) {
    // Keep most recent MAX_CHECKPOINTS, delete older ones
    for (var i = MAX_CHECKPOINTS; i < all.length; i++) {
      projectKnowledge.deleteCheckpoint(all[i].id);
    }
  }
}

export function getCheckpointsByAgent(agentId, sessionId) {
  return projectKnowledge.getCheckpointsByAgent(agentId, sessionId);
}

export async function undoAgentChanges(agentId, workspace, sessionId) {
  var checkpoints = getCheckpointsByAgent(agentId, sessionId);
  var failures = [];
  var restored = [];
  for (var i = 0; i < checkpoints.length; i++) {
    var cp = checkpoints[i];
    var res = await undoCheckpointById(cp.id, workspace, sessionId);
    if (res && res.success) {
      restored.push(cp.file_path);
    } else {
      failures.push({ id: cp.id, file: cp.file_path, message: res && res.message });
    }
  }
  return {
    success: failures.length === 0,
    failures: failures,
    agent_id: agentId,
    agentId: agentId,
    restoredCount: restored.length,
    restored_count: restored.length,
    restored_files: restored
  };
}
