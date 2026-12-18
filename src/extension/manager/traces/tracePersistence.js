// tracePersistence.js
// Serializes, snapshots, merges, and persists execution traces and subagent traces safely on disk.
// Pure functions, traditional function declarations only.

import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import * as wl from '../../repository/chats/locking/withConversationLock.js';
import * as mt from '../subagents/mergeChildTrace.js';
import * as ro from '../../repository/subagents/readTraceForParent.js';
import * as rf from '../../repository/traces/traceFileRepo.js';
import * as ts from './traceStore.js';
import * as tr from './traceRedactor.js';

// ==========================================
// TRACE DISK PERSISTENCE & MERGE
// ==========================================

var fileWriteQueues = {};

function getSafeTraceFilename(sessionId) {
  var str = String(sessionId || 'default').trim();
  var clean = str.replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 48);
  var hash = crypto.createHash('sha256').update(str, 'utf8').digest('hex').substring(0, 16);
  return 'trace_' + (clean ? clean + '_' : '') + hash + '.json';
}

function enqueueTraceFileWrite(filePath, taskFn) {
  var queueKey = path.resolve(filePath);
  var prev = fileWriteQueues[queueKey] || Promise.resolve();
  function runTask() {
    return taskFn();
  }
  var next = prev.then(runTask, runTask);
  function cleanupQueue() {
    if (fileWriteQueues[queueKey] === next) delete fileWriteQueues[queueKey];
  }
  fileWriteQueues[queueKey] = next;
  next.then(cleanupQueue, cleanupQueue);
  return next;
}

function mergeDiskAndMemoryTraces(diskParsed, memTraces) {
  var merged = diskParsed.slice();
  for (var ti = 0; ti < memTraces.length; ti++) {
    var currT = memTraces[ti];
    var foundIdx = -1;
    for (var mi = 0; mi < merged.length; mi++) {
      if (merged[mi] && currT && merged[mi].id === currT.id) {
        foundIdx = mi;
        break;
      }
    }
    if (foundIdx >= 0) {
      var existingDisk = merged[foundIdx];
      if (!(Boolean(existingDisk && existingDisk.completedAt) && !Boolean(currT && currT.completedAt))) {
        // Retain evidence from another process even for a shared run ID.
        if (Array.isArray(existingDisk.steps) && Array.isArray(currT.steps)) {
          merged[foundIdx] = mt.mergeChildTrace(currT, existingDisk);
        } else {
          merged[foundIdx] = Object.assign({}, existingDisk, currT);
        }
      }
    } else if (currT) {
      merged.push(currT);
    }
  }
  return merged;
}

function buildTraceSnapshot(traces) {
  var sanitizedList = [];
  var memIds = {};
  var memCompletedIds = {};
  for (var i = 0; i < traces.length; i++) {
    var item = traces[i];
    if (!item) continue;
    if (item.id) {
      memIds[item.id] = true;
      if (item.completedAt) memCompletedIds[item.id] = true;
    }
    // Redaction creates a detached snapshot. Share it across destinations of this save only.
    sanitizedList.push(tr.redactSensitiveData(item));
  }
  return { sanitizedList: sanitizedList, memIds: memIds, memCompletedIds: memCompletedIds, serializedJson: null };
}

function needsDiskMerge(diskParsed, sharedSnapshot) {
  for (var i = 0; i < diskParsed.length; i++) {
    var entry = diskParsed[i];
    if (!entry || !entry.id) return true;
    if (!sharedSnapshot.memIds[entry.id]) return true;
    if (entry.completedAt && !sharedSnapshot.memCompletedIds[entry.id]) return true;
    if (entry.steps?.length) return true;
  }
  return false;
}

function getSharedSerializedJson(sharedSnapshot) {
  if (sharedSnapshot.serializedJson === null) {
    sharedSnapshot.serializedJson = JSON.stringify(sharedSnapshot.sanitizedList, null, 2);
  }
  return sharedSnapshot.serializedJson;
}

async function writeTraceDirectorySafe(targetDir, filename, sharedSnapshot) {
  var filePath = path.join(targetDir, filename);

  async function performSerializedWrite() {
    if (!existsSync(targetDir)) await fs.mkdir(targetDir, { recursive: true });
    var jsonStr = '';
    if (existsSync(filePath)) {
      // Propagate read failures so a transient lock cannot erase unmerged history.
      var diskContent = await fs.readFile(filePath, 'utf8');
      var diskParsed;
      try {
        diskParsed = JSON.parse(diskContent);
      } catch (parseErr) {
        console.warn('[EXECUTION TRACE] Corrupt trace JSON detected at ' + filePath + ':', parseErr.message);
      }
      if (!Array.isArray(diskParsed)) {
        await rf.backupCorruptTraceFile(filePath);
      } else if (diskParsed.length && needsDiskMerge(diskParsed, sharedSnapshot)) {
        var merged = mergeDiskAndMemoryTraces(tr.redactSensitiveData(diskParsed), sharedSnapshot.sanitizedList);
        jsonStr = JSON.stringify(merged, null, 2);
      }
    }
    if (!jsonStr) jsonStr = getSharedSerializedJson(sharedSnapshot);
    await rf.atomicWriteTraceJson(filePath, jsonStr);
    return filePath;
  }

  // Hold the same cross-process lock for the entire read/merge/rename cycle.
  async function writeUnderLock() {
    return wl.withConversationLock(targetDir, filename, performSerializedWrite);
  }
  return await enqueueTraceFileWrite(filePath, writeUnderLock);
}

export async function saveTraceToDisk(globalStoragePath, sessionId, opts) {
  var traces = ts.getTraces(sessionId);
  if (!traces.length) {
    var active = ts.getActiveTrace(sessionId);
    if (active) traces = [active];
  }
  if (!traces.length) return '';

  var sharedSnapshot = buildTraceSnapshot(traces);
  var defStorage = ts.getDefaultStoragePath();
  var disableFallbackDirs = Boolean(opts && opts.disableFallbackDirs === true);
  var targetDirs = [];
  if (globalStoragePath) targetDirs.push(path.join(globalStoragePath, 'traces'));
  if (!disableFallbackDirs && defStorage && defStorage !== globalStoragePath) {
    targetDirs.push(path.join(defStorage, 'traces'));
  }
  if (!disableFallbackDirs) {
    var fallbackHome = path.join(os.homedir(), '.coderun', 'traces');
    if (targetDirs.indexOf(fallbackHome) === -1) targetDirs.push(fallbackHome);
  }
  if (!targetDirs.length) return '';

  var filename = getSafeTraceFilename(sessionId);
  var writePromises = [];
  for (var i = 0; i < targetDirs.length; i++) {
    writePromises.push(writeTraceDirectorySafe(targetDirs[i], filename, sharedSnapshot));
  }

  var results = await Promise.allSettled(writePromises);
  var savedPath = '';
  for (var j = 0; j < results.length; j++) {
    if (results[j].status === 'fulfilled' && results[j].value && !savedPath) {
      savedPath = results[j].value;
    }
    if (results[j].status === 'rejected') {
      var errMsg = results[j].reason && results[j].reason.message ? results[j].reason.message : String(results[j].reason);
      console.warn('[EXECUTION TRACE] Failed to save trace to disk at ' + targetDirs[j] + ':', errMsg);
    }
  }
  if (savedPath) {
    // Evict older completed runs from RAM only after disk flush is confirmed
    ts.evictFlushedCompletedTraces(sessionId, sharedSnapshot.memCompletedIds);
  }
  return savedPath;
}

export async function loadTracesFromDisk(globalStoragePath, sessionId) {
  if (!sessionId) return [];
  var defStorage = ts.getDefaultStoragePath();
  var searchDirs = [];
  if (globalStoragePath) searchDirs.push(path.join(globalStoragePath, 'traces'));
  if (defStorage && defStorage !== globalStoragePath) searchDirs.push(path.join(defStorage, 'traces'));
  searchDirs.push(path.join(os.homedir(), '.coderun', 'traces'));

  var filename = getSafeTraceFilename(sessionId);
  var refs = ts.getStateRefs();
  var combined = new Map();
  for (var i = 0; i < searchDirs.length; i++) {
    var filePath = path.join(searchDirs[i], filename);
    try {
      if (existsSync(filePath)) {
        var content = await fs.readFile(filePath, 'utf-8');
        var parsed = JSON.parse(content);
        if (Array.isArray(parsed)) {
          for (var trace of parsed) {
            if (!trace || (trace.sessionId && trace.sessionId !== sessionId)) continue;
            var key = trace.id || Symbol();
            var previous = combined.get(key);
            if (!previous) combined.set(key, trace);
            else if (JSON.stringify(previous) !== JSON.stringify(trace)) {
              var later = (trace.completedAt || trace.updatedAt || 0) > (previous.completedAt || previous.updatedAt || 0);
              combined.set(key, later ? mt.mergeChildTrace(trace, previous) : mt.mergeChildTrace(previous, trace));
            }
          }
        }
      }
    } catch (err) {
      console.warn('[EXECUTION TRACE] Failed to read trace from disk at ' + filePath + ':', err.message);
    }
  }
  var merged = Array.from(combined.values());
  if (merged.length) refs.completedTracesBySession[sessionId] = merged.slice(-ts.MAX_COMPLETED_TRACES_PER_SESSION);
  return merged;
}

export async function loadSubagentTracesFromDisk(globalStoragePath, parentSessionId, knownSubagentSessionIds) {
  if (!parentSessionId) return [];
  var defStorage = ts.getDefaultStoragePath();
  var primaryDirs = [];
  if (globalStoragePath) primaryDirs.push(path.join(globalStoragePath, 'traces'));
  if (defStorage && defStorage !== globalStoragePath) primaryDirs.push(path.join(defStorage, 'traces'));
  var fallbackHomeDir = path.join(os.homedir(), '.coderun', 'traces');

  var result = [];
  var seenIdxById = {};

  function addOrUpdateSubagentTrace(item) {
    if (!item || item.parentSessionId !== parentSessionId) return;
    if (item.id && seenIdxById[item.id] === undefined) {
      seenIdxById[item.id] = result.length;
      result.push(item);
    } else if (item.id && seenIdxById[item.id] !== undefined) {
      var prevIdx = seenIdxById[item.id];
      var prevItem = result[prevIdx];
      if (prevItem.sessionId === item.sessionId) result[prevIdx] = mt.mergeChildTrace(prevItem, item);
    }
  }

  async function readSingleSubagentTraceFile(filePath) {
    try {
      if (!existsSync(filePath)) return;
      var parsed = await ro.readTraceForParent(filePath, parentSessionId);
      for (var t = 0; t < parsed.length; t++) addOrUpdateSubagentTrace(parsed[t]);
    } catch (parseErr) {
      console.debug('[EXECUTION TRACE] Skipping unreadable subagent trace file:', parseErr ? parseErr.message : parseErr);
    }
  }

  async function scanTargetFilenamesInDir(targetDir, filenames) {
    if (!existsSync(targetDir) || !filenames.length) return;
    var batchSize = 20;
    for (var start = 0; start < filenames.length; start += batchSize) {
      var slice = filenames.slice(start, start + batchSize);
      var readPromises = [];
      for (var s = 0; s < slice.length; s++) readPromises.push(readSingleSubagentTraceFile(path.join(targetDir, slice[s])));
      await Promise.all(readPromises);
    }
  }

  async function scanDirForSubagentTraces(targetDir, onlyChildren) {
    try {
      if (!existsSync(targetDir)) return;
      var filenames = await fs.readdir(targetDir);
      // Include siblings missing from the registry.
      var traceFiles = [];
      for (var i = 0; i < filenames.length; i++) {
        if (onlyChildren && !filenames[i].startsWith('trace_session_sub_') && !knownFiles.includes(filenames[i])) continue;
        if (filenames[i].startsWith('trace_') && filenames[i].endsWith('.json')) traceFiles.push(filenames[i]);
      }
      await scanTargetFilenamesInDir(targetDir, traceFiles);
    } catch (dirErr) {
      console.debug('[EXECUTION TRACE] Skipping unreadable subagent trace directory:', dirErr ? dirErr.message : dirErr);
    }
  }

  var knownFiles = [];
  if (Array.isArray(knownSubagentSessionIds) && knownSubagentSessionIds.length > 0) {
    var seenFile = {};
    for (var k = 0; k < knownSubagentSessionIds.length; k++) {
      if (!knownSubagentSessionIds[k]) continue;
      var fname = getSafeTraceFilename(knownSubagentSessionIds[k]);
      if (!seenFile[fname]) {
        seenFile[fname] = true;
        knownFiles.push(fname);
      }
    }
  }

  for (var pd = 0; pd < primaryDirs.length; pd++) await scanDirForSubagentTraces(primaryDirs[pd]);
  if (!primaryDirs.includes(fallbackHomeDir)) {
    await scanDirForSubagentTraces(fallbackHomeDir, result.length > 0);
  }
  return result;
}

export async function saveTrace(workspaceRoot, sessionId) {
  var targetSid = sessionId || (ts.getActiveTrace(sessionId) && ts.getActiveTrace(sessionId).sessionId) || (ts.getActiveTrace() && ts.getActiveTrace().sessionId);
  if (!targetSid) return '';
  return await saveTraceToDisk(workspaceRoot || null, targetSid);
}
