// tracePersistence.js
// Serializes, snapshots, merges, and persists execution traces and subagent traces safely on disk.
// Pure functions, traditional function declarations only.

import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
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
        merged[foundIdx] = currT;
      }
    } else if (currT) {
      merged.push(currT);
    }
  }
  return merged;
}

function cloneTraceEntry(entry) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(entry);
    } catch (cloneErr) {
      console.debug('[EXECUTION TRACE] structuredClone fallback:', cloneErr ? cloneErr.message : cloneErr);
    }
  }
  return JSON.parse(JSON.stringify(entry));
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
    if (item.id && item.completedAt) {
      var stepsCount = Array.isArray(item.steps) ? item.steps.length : 0;
      var respLen = item.finalResponse && item.finalResponse.text ? item.finalResponse.text.length : 0;
      var cacheKey = item.id + '|' + item.completedAt + '|' + (item.status || '') + '|' + stepsCount + '|' + respLen;
      var cached = ts.getCompletedRunSnapshot(cacheKey);
      if (cached) {
        sanitizedList.push(cached);
        continue;
      }
      var clonedDone = tr.redactSensitiveData(cloneTraceEntry(item));
      ts.cacheCompletedRunSnapshot(cacheKey, clonedDone);
      sanitizedList.push(clonedDone);
    } else {
      sanitizedList.push(tr.redactSensitiveData(cloneTraceEntry(item)));
    }
  }
  return { sanitizedList: sanitizedList, memIds: memIds, memCompletedIds: memCompletedIds, serializedJson: null };
}

function needsDiskMerge(diskParsed, sharedSnapshot) {
  for (var i = 0; i < diskParsed.length; i++) {
    var entry = diskParsed[i];
    if (!entry || !entry.id) return true;
    if (!sharedSnapshot.memIds[entry.id]) return true;
    if (entry.completedAt && !sharedSnapshot.memCompletedIds[entry.id]) return true;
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
      var diskContent = '';
      var readSucceeded = false;
      try {
        diskContent = await fs.readFile(filePath, 'utf-8');
        readSucceeded = true;
      } catch (readErr) {
        console.warn('[EXECUTION TRACE] Failed reading existing trace file ' + filePath + ':', readErr ? readErr.message : readErr);
      }

      if (readSucceeded && diskContent && diskContent.trim()) {
        try {
          var diskParsed = JSON.parse(diskContent);
          if (Array.isArray(diskParsed)) {
            if (diskParsed.length > 0 && needsDiskMerge(diskParsed, sharedSnapshot)) {
              var merged = mergeDiskAndMemoryTraces(tr.redactSensitiveData(diskParsed), sharedSnapshot.sanitizedList);
              jsonStr = JSON.stringify(merged, null, 2);
            }
          } else {
            await rf.backupCorruptTraceFile(filePath);
          }
        } catch (parseErr) {
          console.warn('[EXECUTION TRACE] Corrupt trace JSON detected at ' + filePath + ':', parseErr ? parseErr.message : parseErr);
          await rf.backupCorruptTraceFile(filePath);
        }
      }
    }
    if (!jsonStr) jsonStr = getSharedSerializedJson(sharedSnapshot);
    await rf.atomicWriteTraceJson(filePath, jsonStr);
    return filePath;
  }

  return await enqueueTraceFileWrite(filePath, performSerializedWrite);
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
  for (var i = 0; i < searchDirs.length; i++) {
    var filePath = path.join(searchDirs[i], filename);
    try {
      if (existsSync(filePath)) {
        var content = await fs.readFile(filePath, 'utf-8');
        var parsed = JSON.parse(content);
        if (Array.isArray(parsed)) {
          refs.completedTracesBySession[sessionId] = parsed.slice(-ts.MAX_COMPLETED_TRACES_PER_SESSION);
          return parsed;
        }
      }
    } catch (err) {
      console.warn('[EXECUTION TRACE] Failed to read trace from disk at ' + filePath + ':', err.message);
    }
  }
  return [];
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
      var prevSteps = (prevItem && Array.isArray(prevItem.steps)) ? prevItem.steps.length : 0;
      var nextSteps = Array.isArray(item.steps) ? item.steps.length : 0;
      if ((!prevItem.completedAt && item.completedAt) || nextSteps > prevSteps) result[prevIdx] = item;
    }
  }

  async function readSingleSubagentTraceFile(filePath) {
    try {
      if (!existsSync(filePath)) return;
      var parsed = JSON.parse(await fs.readFile(filePath, 'utf-8'));
      if (!Array.isArray(parsed)) return;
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

  async function scanDirForSubagentTraces(targetDir) {
    try {
      if (!existsSync(targetDir)) return;
      var filenames = await fs.readdir(targetDir);
      var traceFiles = [];
      for (var i = 0; i < filenames.length; i++) {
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

  if (knownFiles.length > 0) {
    for (var d = 0; d < primaryDirs.length; d++) await scanTargetFilenamesInDir(primaryDirs[d], knownFiles);
    if (result.length === 0 && primaryDirs.indexOf(fallbackHomeDir) === -1) await scanTargetFilenamesInDir(fallbackHomeDir, knownFiles);
    if (result.length > 0) return result;
  }

  for (var pd = 0; pd < primaryDirs.length; pd++) await scanDirForSubagentTraces(primaryDirs[pd]);
  if (result.length === 0 && primaryDirs.indexOf(fallbackHomeDir) === -1) await scanDirForSubagentTraces(fallbackHomeDir);
  return result;
}

export async function saveTrace(workspaceRoot, sessionId) {
  var targetSid = sessionId || (ts.getActiveTrace(sessionId) && ts.getActiveTrace(sessionId).sessionId) || (ts.getActiveTrace() && ts.getActiveTrace().sessionId);
  if (!targetSid) return '';
  return await saveTraceToDisk(workspaceRoot || null, targetSid);
}
