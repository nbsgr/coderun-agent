// jsonlChatStore.js
// Append-only JSONL + sparse byte-offset index repository for multi-hundred-MB chats without full-file rewrites.
// Pure functions, traditional function declarations only.

import * as fs from 'fs';
import * as path from 'path';
import * as tb from './toolBlobStore.js';
import * as wa from './resolveWindowAnchorIndex.js';

// ==========================================
// INDEXED APPEND-ONLY JSONL CONVERSATION STORE
// ==========================================

export var JSONL_FORMAT_VERSION = 'jsonl_v1';
var INDEX_FILE_VERSION = 1;
var READ_CHUNK_LIMIT_BYTES = 16 * 1024 * 1024;
var VACUUM_MIN_DEAD_BYTES = 1048576; // 1 MB
var WINDOWS_RENAME_BACKOFF_MS = [40, 120, 280];
var _jsonlTmpCounter = 0;
var _jsonlOpChains = Object.create(null);

function sanitizeConvId(convId) {
  var safe = String(convId || 'default').replace(/[^A-Za-z0-9_-]/g, '_');
  return safe || 'default';
}

function buildTempPath(targetPath) {
  _jsonlTmpCounter += 1;
  return targetPath + '.tmp.' + process.pid + '.' + _jsonlTmpCounter + '.' + Date.now();
}

function waitDelayMs(ms) {
  return new Promise(function onDelayWait(resolve) {
    setTimeout(resolve, ms);
  });
}

async function renameAtomicWithRetry(tmpPath, targetPath) {
  var lastErr = null;
  for (var attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
    try {
      await fs.promises.rename(tmpPath, targetPath);
      return true;
    } catch (err) {
      lastErr = err;
      var code = err && err.code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < WINDOWS_RENAME_BACKOFF_MS.length) {
        await waitDelayMs(WINDOWS_RENAME_BACKOFF_MS[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function writeJsonAtomic(filePath, obj) {
  var tmpPath = buildTempPath(filePath);
  var serialized = JSON.stringify(obj);
  try {
    await fs.promises.writeFile(tmpPath, serialized, 'utf8');
    await renameAtomicWithRetry(tmpPath, filePath);
    return Buffer.byteLength(serialized, 'utf8');
  } catch (err) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch (cleanErr) {
      console.debug('[JSONL] Temp file cleanup note:', cleanErr ? cleanErr.message : cleanErr);
    }
    throw err;
  }
}

export function enqueueJsonlOperation(convId, taskFn) {
  var key = sanitizeConvId(convId);
  var prev = _jsonlOpChains[key] || Promise.resolve();
  var next = prev.catch(function ignorePriorJsonlErr() { return null; }).then(taskFn);
  function releaseJsonlChain() {
    if (_jsonlOpChains[key] === tracked) {
      delete _jsonlOpChains[key];
    }
    return null;
  }
  var tracked = next.then(releaseJsonlChain, releaseJsonlChain);
  _jsonlOpChains[key] = tracked;
  return next;
}

export function resolveJsonlPaths(chatsDir, convId) {
  var safeId = sanitizeConvId(convId);
  return {
    safeId: safeId,
    headPath: path.join(chatsDir, safeId + '.head.json'),
    jsonlPath: path.join(chatsDir, safeId + '.jsonl'),
    idxPath: path.join(chatsDir, safeId + '.idx.json'),
    metaPath: path.join(chatsDir, safeId + '.meta.json')
  };
}

function isUserBoundaryMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.role !== 'user') return false;
  if (msg.kind === 'notice' || msg.kind === 'checkpoint') return false;
  if (msg.isSystemFeedback === true || msg._isCompactedCheckpoint === true) return false;
  var txt = typeof msg.content === 'string' ? msg.content.trim() : '';
  return txt.indexOf('[SYSTEM RUNTIME NOTICE:') !== 0;
}

function buildIndexEntry(msg, byteOffset, byteLength, blobHashes) {
  return {
    s: (msg && typeof msg.seq === 'number' && Number.isFinite(msg.seq)) ? Math.floor(msg.seq) : 0,
    id: (msg && typeof msg.msgId === 'string') ? msg.msgId : '',
    r: (msg && msg.role) || '',
    k: (msg && (msg.kind || msg.role)) || '',
    tc: (msg && msg.role === 'tool' && typeof msg.tool_call_id === 'string') ? msg.tool_call_id : '',
    o: byteOffset,
    l: byteLength,
    u: isUserBoundaryMessage(msg) ? 1 : 0,
    b: Array.isArray(blobHashes) ? blobHashes : tb.collectMessageBlobHashes(msg)
  };
}

function extractHeaderFromConversation(conv, convIdFallback) {
  return {
    id: (conv && conv.id) || convIdFallback,
    title: (conv && conv.title) || 'New Chat',
    createdAt: (conv && Number(conv.createdAt)) || Date.now(),
    updatedAt: (conv && Number(conv.updatedAt)) || Date.now(),
    model: (conv && conv.model) || '',
    provider: (conv && conv.provider) || '',
    usage: (conv && conv.usage) || null,
    plan: (conv && conv.plan !== undefined) ? conv.plan : null,
    compactCheckpoint: (conv && conv.compactCheckpoint) || null,
    v2CompactionCheckpoint: (conv && conv.v2CompactionCheckpoint) || null,
    schemaVersion: (conv && Number(conv.schemaVersion)) || 4,
    storageFormat: JSONL_FORMAT_VERSION,
    _nextSeq: (conv && Number(conv._nextSeq)) || 1
  };
}

function computePreviewFromMessages(messages, existingPreview) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return typeof existingPreview === 'string' && existingPreview ? existingPreview : 'No messages yet';
  }
  var target = null;
  for (var i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === 'user' && messages[i].content) {
      target = messages[i];
      break;
    }
  }
  if (!target) {
    target = messages[messages.length - 1];
  }
  if (target && typeof target.content === 'string' && target.content) {
    var clean = target.content.replace(/\s+/g, ' ').trim();
    if (clean) {
      return clean.length > 55 ? clean.slice(0, 52) + '...' : clean;
    }
  }
  return typeof existingPreview === 'string' && existingPreview ? existingPreview : 'No messages yet';
}

function buildMetaFromHeaderAndStats(headObj, messageCount, sizeBytes, previewText) {
  return {
    id: headObj.id,
    title: headObj.title || 'New Chat',
    updatedAt: Number(headObj.updatedAt) || Number(headObj.createdAt) || Date.now(),
    preview: previewText || 'No messages yet',
    messageCount: messageCount,
    sizeBytes: sizeBytes || 0,
    schemaVersion: Number(headObj.schemaVersion) || 4,
    storageFormat: JSONL_FORMAT_VERSION
  };
}

// Determine whether jsonl_v1 files exist on disk for a conversation
export async function hasJsonlConversationFiles(chatsDir, convId) {
  if (!chatsDir || !convId) return false;
  var p = resolveJsonlPaths(chatsDir, convId);
  try {
    await fs.promises.access(p.headPath, fs.constants.F_OK);
    await fs.promises.access(p.jsonlPath, fs.constants.F_OK);
    return true;
  } catch (accErr) {
    return false;
  }
}

// Stream raw .jsonl chunks to rebuild a missing or corrupted .idx.json sidecar losslessly
export async function rebuildJsonlIndexFromDisk(chatsDir, convId) {
  var p = resolveJsonlPaths(chatsDir, convId);
  var stat = await fs.promises.stat(p.jsonlPath);
  var entries = [];
  var bySeq = Object.create(null);
  var byMsgId = Object.create(null);
  var deadBytes = 0;

  var stream = fs.createReadStream(p.jsonlPath, { highWaterMark: 65536 });
  var remainder = Buffer.alloc(0);
  var fileOffset = 0;

  await new Promise(function scanJsonlStream(resolve, reject) {
    function processLineBuffer(lineBuf, lineStartOffset, totalLineBytes) {
      var lineStr = lineBuf.toString('utf8').trim();
      if (!lineStr) {
        deadBytes += totalLineBytes;
        return;
      }
      try {
        var msg = JSON.parse(lineStr);
        var entry = buildIndexEntry(msg, lineStartOffset, totalLineBytes, tb.collectMessageBlobHashes(msg));
        var replacePos = -1;
        if (entry.s > 0 && Object.prototype.hasOwnProperty.call(bySeq, entry.s)) {
          replacePos = bySeq[entry.s];
        } else if (entry.id && Object.prototype.hasOwnProperty.call(byMsgId, entry.id)) {
          replacePos = byMsgId[entry.id];
        }
        if (replacePos !== -1) {
          deadBytes += entries[replacePos].l;
          entries[replacePos] = entry;
          if (entry.s > 0) bySeq[entry.s] = replacePos;
          if (entry.id) byMsgId[entry.id] = replacePos;
        } else {
          var nextPos = entries.length;
          entries.push(entry);
          if (entry.s > 0) bySeq[entry.s] = nextPos;
          if (entry.id) byMsgId[entry.id] = nextPos;
        }
      } catch (parseLineErr) {
        // Ignore truncated trailing line cleanly after unexpected crash mid-write
        deadBytes += totalLineBytes;
        console.warn('[JSONL] Skipped unreadable line during index rebuild:', parseLineErr ? parseLineErr.message : parseLineErr);
      }
    }

    function onChunk(chunk) {
      var buf = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
      var pos = 0;
      while (pos < buf.length) {
        var nlIdx = buf.indexOf(0x0a, pos);
        if (nlIdx === -1) break;
        var lineBytes = (nlIdx - pos) + 1;
        processLineBuffer(buf.subarray(pos, nlIdx), fileOffset, lineBytes);
        fileOffset += lineBytes;
        pos = nlIdx + 1;
      }
      remainder = pos < buf.length ? Buffer.from(buf.subarray(pos)) : Buffer.alloc(0);
    }

    function onEnd() {
      if (remainder.length > 0) {
        processLineBuffer(remainder, fileOffset, remainder.length);
      }
      resolve();
    }

    stream.on('data', onChunk);
    stream.on('end', onEnd);
    stream.on('error', reject);
  });

  var idxObj = {
    version: INDEX_FILE_VERSION,
    convId: convId,
    fileBytes: stat.size,
    deadBytes: deadBytes,
    entries: entries
  };
  await writeJsonAtomic(p.idxPath, idxObj);
  return idxObj;
}

async function readOrRebuildHeadAndIndex(chatsDir, convId) {
  var p = resolveJsonlPaths(chatsDir, convId);
  var headRaw = await fs.promises.readFile(p.headPath, 'utf8');
  var headObj = JSON.parse(headRaw);
  var jsonlStat = await fs.promises.stat(p.jsonlPath);
  var idxObj = null;
  try {
    var idxRaw = await fs.promises.readFile(p.idxPath, 'utf8');
    idxObj = JSON.parse(idxRaw);
    if (!idxObj ||
        !Array.isArray(idxObj.entries) ||
        idxObj.version !== INDEX_FILE_VERSION ||
        Number(idxObj.fileBytes) !== jsonlStat.size) {
      idxObj = null;
    }
  } catch (idxErr) {
    console.warn('[JSONL] Rebuilding index sidecar for ' + p.safeId + ':', idxErr ? idxErr.message : idxErr);
    idxObj = null;
  }
  if (!idxObj) {
    idxObj = await rebuildJsonlIndexFromDisk(chatsDir, convId);
  }
  return { paths: p, head: headObj, index: idxObj };
}

// Read specific byte ranges from .jsonl without allocating one giant file string
async function readEntriesFromJsonlFile(jsonlPath, entriesSlice) {
  if (!Array.isArray(entriesSlice) || entriesSlice.length === 0) return [];
  var out = new Array(entriesSlice.length);
  var fh = await fs.promises.open(jsonlPath, 'r');
  try {
    var i = 0;
    while (i < entriesSlice.length) {
      var startEntry = entriesSlice[i];
      var runStartOffset = startEntry.o;
      var runEndOffset = startEntry.o + startEntry.l;
      var runEndIdx = i;

      while (runEndIdx + 1 < entriesSlice.length) {
        var nextEntry = entriesSlice[runEndIdx + 1];
        if (nextEntry.o === runEndOffset && ((nextEntry.o + nextEntry.l) - runStartOffset) <= READ_CHUNK_LIMIT_BYTES) {
          runEndOffset = nextEntry.o + nextEntry.l;
          runEndIdx++;
        } else {
          break;
        }
      }

      var totalSpan = runEndOffset - runStartOffset;
      var spanBuf = Buffer.allocUnsafe(totalSpan);
      var bytesRead = 0;
      while (bytesRead < totalSpan) {
        var readRes = await fh.read(spanBuf, bytesRead, totalSpan - bytesRead, runStartOffset + bytesRead);
        if (!readRes || readRes.bytesRead <= 0) break;
        bytesRead += readRes.bytesRead;
      }

      for (var k = i; k <= runEndIdx; k++) {
        var e = entriesSlice[k];
        var localStart = e.o - runStartOffset;
        var localEnd = Math.min(bytesRead, localStart + e.l);
        var lineText = spanBuf.subarray(localStart, localEnd).toString('utf8').trim();
        out[k] = JSON.parse(lineText);
      }
      i = runEndIdx + 1;
    }
  } finally {
    await fh.close();
  }
  return out;
}

// Write a complete conversation atomically into jsonl_v1 layout with external >64 KB tool blobs
export async function writeFullJsonlConversation(chatsDir, conv, opts) {
  if (!chatsDir || !conv || !conv.id) return { ok: false, error: 'Missing chatsDir or conv.id' };
  return await enqueueJsonlOperation(conv.id, async function executeFullJsonlWrite() {
    await fs.promises.mkdir(chatsDir, { recursive: true });
    var p = resolveJsonlPaths(chatsDir, conv.id);
    var tmpJsonlPath = buildTempPath(p.jsonlPath);
    var headObj = extractHeaderFromConversation(conv, conv.id);
    var msgs = Array.isArray(conv.messages) ? conv.messages : [];
    var entries = [];
    var offset = 0;
    var maxSeq = Math.max(0, (Number(headObj._nextSeq) || 1) - 1);

    var fh = await fs.promises.open(tmpJsonlPath, 'w');
    try {
      var chunkLines = [];
      var chunkBytes = 0;
      for (var i = 0; i < msgs.length; i++) {
        var extRes = await tb.externalizeToolMessageBlobs(chatsDir, msgs[i], opts);
        var storedMsg = extRes.message;
        if (storedMsg && typeof storedMsg.seq === 'number' && storedMsg.seq > maxSeq) {
          maxSeq = Math.floor(storedMsg.seq);
        }
        var lineStr = JSON.stringify(storedMsg) + '\n';
        var lineLen = Buffer.byteLength(lineStr, 'utf8');
        entries.push(buildIndexEntry(storedMsg, offset, lineLen, extRes.blobHashes));
        offset += lineLen;
        chunkLines.push(lineStr);
        chunkBytes += lineLen;
        if (chunkBytes >= 4194304) {
          await fh.write(chunkLines.join(''), null, 'utf8');
          chunkLines = [];
          chunkBytes = 0;
        }
      }
      if (chunkLines.length > 0) {
        await fh.write(chunkLines.join(''), null, 'utf8');
      }
    } finally {
      await fh.close();
    }

    headObj._nextSeq = Math.max(Number(headObj._nextSeq) || 1, maxSeq + 1);
    await renameAtomicWithRetry(tmpJsonlPath, p.jsonlPath);

    var idxObj = {
      version: INDEX_FILE_VERSION,
      convId: headObj.id,
      fileBytes: offset,
      deadBytes: 0,
      entries: entries
    };
    var idxBytes = await writeJsonAtomic(p.idxPath, idxObj);
    var headBytes = await writeJsonAtomic(p.headPath, headObj);
    var totalSizeBytes = offset + idxBytes + headBytes;
    var preview = computePreviewFromMessages(msgs.slice(-25), conv.preview);
    var metaObj = buildMetaFromHeaderAndStats(headObj, entries.length, totalSizeBytes, preview);
    await writeJsonAtomic(p.metaPath, metaObj);

    return {
      ok: true,
      storageFormat: JSONL_FORMAT_VERSION,
      messageCount: entries.length,
      jsonlBytes: offset,
      sizeBytes: totalSizeBytes,
      head: headObj,
      meta: metaObj
    };
  });
}

// Reclaim dead lines from .jsonl only when deadBytes exceed both 1 MB and 25% of fileBytes
async function vacuumJsonlIfNeeded(chatsDir, convId, headObj, idxObj) {
  if (!idxObj || idxObj.deadBytes <= VACUUM_MIN_DEAD_BYTES || idxObj.deadBytes <= idxObj.fileBytes * 0.25) {
    return idxObj;
  }
  var p = resolveJsonlPaths(chatsDir, convId);
  var liveEntries = idxObj.entries || [];
  var liveMsgs = await readEntriesFromJsonlFile(p.jsonlPath, liveEntries);
  var tmpJsonl = buildTempPath(p.jsonlPath);
  var nextEntries = [];
  var nextOffset = 0;

  var fh = await fs.promises.open(tmpJsonl, 'w');
  try {
    var batch = [];
    var batchBytes = 0;
    for (var i = 0; i < liveMsgs.length; i++) {
      var lineStr = JSON.stringify(liveMsgs[i]) + '\n';
      var lineLen = Buffer.byteLength(lineStr, 'utf8');
      nextEntries.push(buildIndexEntry(liveMsgs[i], nextOffset, lineLen, tb.collectMessageBlobHashes(liveMsgs[i])));
      nextOffset += lineLen;
      batch.push(lineStr);
      batchBytes += lineLen;
      if (batchBytes >= 4194304) {
        await fh.write(batch.join(''), null, 'utf8');
        batch = [];
        batchBytes = 0;
      }
    }
    if (batch.length > 0) {
      await fh.write(batch.join(''), null, 'utf8');
    }
  } finally {
    await fh.close();
  }

  await renameAtomicWithRetry(tmpJsonl, p.jsonlPath);
  var vacuumedIdx = {
    version: INDEX_FILE_VERSION,
    convId: headObj.id,
    fileBytes: nextOffset,
    deadBytes: 0,
    entries: nextEntries
  };
  await writeJsonAtomic(p.idxPath, vacuumedIdx);
  return vacuumedIdx;
}

// Compute turn-boundary slice start directly from index entries without reading earlier turns
// Compute step-or-turn slice start directly from index entries without reading earlier turns
function isSafeStepIndexEntry(entry) {
  return Boolean(entry && (entry.u === 1 || entry.r === 'assistant'));
}

function resolveWindowSliceStartFromIndex(entries, totalCount, opts) {
  var o = opts || {};
  var minMessages = (typeof o.minMessagesToWindow === 'number' && o.minMessagesToWindow >= 0) ? o.minMessagesToWindow : 60;
  var maxDirectBytes = (typeof o.maxDirectBytes === 'number' && o.maxDirectBytes >= 0) ? o.maxDirectBytes : 4194304;
  var allowStepSlice = Boolean(o.allowStepSlice || (typeof o.tailSteps === 'number' && o.tailSteps >= 1));
  var tailTurns = (typeof o.tailUserTurns === 'number' && o.tailUserTurns >= 1) ? Math.floor(o.tailUserTurns) : 20;
  var tailSteps = (typeof o.tailSteps === 'number' && o.tailSteps >= 1) ? Math.floor(o.tailSteps) : 36;

  var totalIndexBytes = 0;
  for (var bi = 0; bi < totalCount; bi++) {
    if (entries[bi]) totalIndexBytes += (Number(entries[bi].l) || 0);
  }
  var overDirectBytes = maxDirectBytes > 0 && totalIndexBytes > maxDirectBytes;
  if (!o.forceWindow && totalCount <= minMessages && !overDirectBytes) {
    return 0;
  }

  if (allowStepSlice) {
    var stepStarts = [];
    for (var si = 0; si < totalCount; si++) {
      if (isSafeStepIndexEntry(entries[si])) {
        stepStarts.push(si);
      }
    }
    var goalIdx = Math.max(0, totalCount - tailSteps);
    var chosen = 0;
    for (var sj = 0; sj < stepStarts.length; sj++) {
      if (stepStarts[sj] >= goalIdx) {
        chosen = stepStarts[sj];
        break;
      }
    }
    if (chosen === 0 && stepStarts.length > 1 && totalCount > tailSteps) {
      chosen = stepStarts[stepStarts.length - 1];
    }
    // Enforce initial tail byte cap (<= 4 MB direct cap when triggered by bytes, else <= 6 MB steady window) using .idx byte lengths
    var steadyCap = (typeof o.steadyWindowMaxBytes === 'number' && o.steadyWindowMaxBytes > 0) ? o.steadyWindowMaxBytes : 6291456;
    if (overDirectBytes && maxDirectBytes > 0 && steadyCap > maxDirectBytes) {
      steadyCap = maxDirectBytes;
    }
    var tailBytes = 0;
    for (var ti = chosen; ti < totalCount; ti++) {
      if (entries[ti]) tailBytes += (Number(entries[ti].l) || 0);
    }
    while (tailBytes > steadyCap && chosen < totalCount - 1) {
      var nextStep = -1;
      for (var sk = 0; sk < stepStarts.length; sk++) {
        if (stepStarts[sk] > chosen) {
          nextStep = stepStarts[sk];
          break;
        }
      }
      if (nextStep === -1) break;
      for (var d = chosen; d < nextStep; d++) {
        if (entries[d]) tailBytes -= (Number(entries[d].l) || 0);
      }
      chosen = nextStep;
    }
    return chosen;
  }

  var userTurnIndices = [];
  for (var i = 0; i < totalCount; i++) {
    if (entries[i] && entries[i].u === 1) {
      userTurnIndices.push(i);
    }
  }
  if (userTurnIndices.length > tailTurns) {
    return userTurnIndices[userTurnIndices.length - tailTurns];
  }
  return 0;
}

// Read only the trailing window of a jsonl_v1 conversation cleanly in O(window) bytes
export async function readJsonlWindow(chatsDir, convId, opts) {
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  var entries = state.index.entries;
  var totalCount = entries.length;
  var sliceStartIdx = resolveWindowSliceStartFromIndex(entries, totalCount, opts);
  var targetEntries = sliceStartIdx > 0 ? entries.slice(sliceStartIdx) : entries;
  var msgs = await readEntriesFromJsonlFile(state.paths.jsonlPath, targetEntries);

  var isWindowed = sliceStartIdx > 0;
  var startSeq = (entries[sliceStartIdx] && typeof entries[sliceStartIdx].s === 'number') ? entries[sliceStartIdx].s : 0;
  var lastIdx = totalCount > 0 ? totalCount - 1 : 0;
  var endSeq = (entries[lastIdx] && typeof entries[lastIdx].s === 'number') ? entries[lastIdx].s : 0;
  var conv = Object.assign({}, state.head, {
    messages: msgs,
    storageFormat: JSONL_FORMAT_VERSION
  });
  if (isWindowed) {
    conv.isWindowed = true;
    conv.hasMoreOlder = true;
    conv.hasMoreNewer = false;
    conv.windowStartIndex = sliceStartIdx;
    conv.windowStartSeq = startSeq;
    conv.windowEndIndex = lastIdx;
    conv.windowEndSeq = endSeq;
    conv.totalMessageCount = totalCount;
  }
  return {
    conversation: conv,
    head: state.head,
    index: state.index
  };
}

// Read preceding N turns or steps strictly from .jsonl byte offsets for backward scrolling
export async function extractOlderJsonlWindow(chatsDir, convId, opts) {
  var o = opts || {};
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  var entries = state.index.entries;
  var totalCount = entries.length;
  if (totalCount === 0) {
    return { olderMessages: [], windowStartIndex: 0, windowStartSeq: 0, hasMoreOlder: false, totalMessageCount: 0 };
  }

  var anchorIdx = wa.resolveWindowOlderAnchorIndex(entries, o.beforeSeq, o.windowStartIndex);

  if (anchorIdx <= 0) {
    var topSeq = (entries[0] && typeof entries[0].s === 'number') ? entries[0].s : 0;
    return { olderMessages: [], windowStartIndex: 0, windowStartSeq: topSeq, hasMoreOlder: false, totalMessageCount: totalCount };
  }

  var newStartIdx = 0;
  if (!o.loadAll) {
    var useSteps = Boolean(o.allowStepSlice || (typeof o.maxSteps === 'number' && o.maxSteps >= 1));
    if (useSteps) {
      var maxSteps = (typeof o.maxSteps === 'number' && o.maxSteps >= 1) ? Math.floor(o.maxSteps) : 18;
      var goalIdx = Math.max(0, anchorIdx - maxSteps);
      if (goalIdx > 0) {
        for (var si = goalIdx; si >= 0; si--) {
          if (isSafeStepIndexEntry(entries[si])) {
            newStartIdx = si;
            break;
          }
        }
      }
    } else {
      var maxTurns = (typeof o.maxTurns === 'number' && o.maxTurns >= 1) ? Math.floor(o.maxTurns) : 20;
      var earlierTurns = [];
      for (var ti = 0; ti < anchorIdx; ti++) {
        if (entries[ti] && entries[ti].u === 1) {
          earlierTurns.push(ti);
        }
      }
      if (earlierTurns.length > maxTurns) {
        newStartIdx = earlierTurns[earlierTurns.length - maxTurns];
      }
    }
  }

  var olderEntries = entries.slice(newStartIdx, anchorIdx);
  var olderMessages = await readEntriesFromJsonlFile(state.paths.jsonlPath, olderEntries);
  var nextStartSeq = (entries[newStartIdx] && typeof entries[newStartIdx].s === 'number') ? entries[newStartIdx].s : 0;

  return {
    olderMessages: olderMessages,
    windowStartIndex: newStartIdx,
    windowStartSeq: nextStartSeq,
    hasMoreOlder: newStartIdx > 0,
    totalMessageCount: totalCount
  };
}

// Read newer N steps strictly from .jsonl byte offsets or jump directly to the trailing window
export async function extractNewerJsonlWindow(chatsDir, convId, opts) {
  var o = opts || {};
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  var entries = state.index.entries;
  var totalCount = entries.length;
  if (totalCount === 0) {
    return {
      newerMessages: [],
      windowStartIndex: 0,
      windowStartSeq: 0,
      windowEndIndex: 0,
      windowEndSeq: 0,
      hasMoreOlder: false,
      hasMoreNewer: false,
      totalMessageCount: 0,
      jumpToLatest: Boolean(o.jumpToLatest)
    };
  }

  if (o.jumpToLatest) {
    var winRes = await readJsonlWindow(chatsDir, convId, Object.assign({ allowStepSlice: true }, o));
    var wConv = winRes.conversation;
    return {
      newerMessages: wConv.messages || [],
      windowStartIndex: wConv.windowStartIndex || 0,
      windowStartSeq: wConv.windowStartSeq || 0,
      windowEndIndex: totalCount - 1,
      windowEndSeq: (entries[totalCount - 1] && typeof entries[totalCount - 1].s === 'number') ? entries[totalCount - 1].s : 0,
      hasMoreOlder: Boolean(wConv.hasMoreOlder),
      hasMoreNewer: false,
      totalMessageCount: totalCount,
      jumpToLatest: true
    };
  }

  var anchorEndExclusive = wa.resolveWindowNewerAnchorEndExclusive(entries, o.afterSeq, o.windowEndIndex);

  if (anchorEndExclusive >= totalCount) {
    var endSeqDone = (entries[totalCount - 1] && typeof entries[totalCount - 1].s === 'number') ? entries[totalCount - 1].s : 0;
    return {
      newerMessages: [],
      windowEndIndex: totalCount - 1,
      windowEndSeq: endSeqDone,
      hasMoreNewer: false,
      totalMessageCount: totalCount,
      jumpToLatest: false
    };
  }

  var maxSteps = (typeof o.maxSteps === 'number' && o.maxSteps >= 1) ? Math.floor(o.maxSteps) : 18;
  var nextEndExclusive = Math.min(totalCount, anchorEndExclusive + maxSteps);
  if (nextEndExclusive < totalCount) {
    while (nextEndExclusive < totalCount && entries[nextEndExclusive] && !isSafeStepIndexEntry(entries[nextEndExclusive])) {
      nextEndExclusive++;
    }
  }

  var newerEntries = entries.slice(anchorEndExclusive, nextEndExclusive);
  var newerMessages = await readEntriesFromJsonlFile(state.paths.jsonlPath, newerEntries);
  var lastIdx = nextEndExclusive - 1;
  var nextEndSeq = (entries[lastIdx] && typeof entries[lastIdx].s === 'number') ? entries[lastIdx].s : 0;

  return {
    newerMessages: newerMessages,
    windowEndIndex: lastIdx,
    windowEndSeq: nextEndSeq,
    hasMoreNewer: nextEndExclusive < totalCount,
    totalMessageCount: totalCount,
    jumpToLatest: false
  };
}

function selectEntriesForTailRead(entries, afterSeq, includeSeqs) {
  var cutSeq = Number(afterSeq) || 0;
  var includeSet = Object.create(null);
  var hasInclude = false;
  if (Array.isArray(includeSeqs)) {
    for (var isi = 0; isi < includeSeqs.length; isi++) {
      var sVal = Number(includeSeqs[isi]) || 0;
      if (sVal > 0) {
        includeSet[sVal] = true;
        hasInclude = true;
      }
    }
  }
  if (cutSeq <= 0 && !hasInclude) return entries;

  // Scan backward from tail past entries <= cutSeq so out-of-order prefix seqs never force start=0
  var tailStartIdx = entries.length;
  while (tailStartIdx > 0 && entries[tailStartIdx - 1] && ((entries[tailStartIdx - 1].s > cutSeq) || entries[tailStartIdx - 1].s <= 0)) {
    tailStartIdx -= 1;
  }
  while (tailStartIdx > 0 && tailStartIdx < entries.length && entries[tailStartIdx] && entries[tailStartIdx].r === 'tool') {
    tailStartIdx -= 1;
  }

  var selected = [];
  var seenIdx = Object.create(null);
  if (hasInclude) {
    for (var hi = 0; hi < tailStartIdx; hi++) {
      if (entries[hi] && includeSet[entries[hi].s]) {
        selected.push(entries[hi]);
        seenIdx[hi] = true;
      }
    }
  }
  for (var ti = tailStartIdx; ti < entries.length; ti++) {
    if (!seenIdx[ti]) {
      selected.push(entries[ti]);
    }
  }
  return selected;
}

async function hydrateMessagesSliceFromEntries(chatsDir, jsonlPath, entriesSlice, opts) {
  var o = opts || {};
  var rawMessages = await readEntriesFromJsonlFile(jsonlPath, entriesSlice);
  if (o.hydrateBlobs === false) {
    return rawMessages;
  }
  var skipBlobsUpToSeq = Number(o.skipBlobsUpToSeq) || 0;
  var hydrated = [];
  for (var mi = 0; mi < rawMessages.length; mi++) {
    var m = rawMessages[mi];
    if (skipBlobsUpToSeq > 0 && m && typeof m.seq === 'number' && m.seq <= skipBlobsUpToSeq) {
      hydrated.push(m);
    } else {
      hydrated.push(await tb.hydrateToolMessageBlobs(chatsDir, m));
    }
  }
  return hydrated;
}

// Read only post-checkpoint tail lines (plus explicit anchor seqs like active turn user prompt) via .idx.json
export async function readJsonlTailFromSeq(chatsDir, convId, opts) {
  var o = opts || {};
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  var selectedEntries = selectEntriesForTailRead(state.index.entries, o.afterSeq, o.includeSeqs);
  var finalMessages = await hydrateMessagesSliceFromEntries(chatsDir, state.paths.jsonlPath, selectedEntries, o);
  return Object.assign({}, state.head, {
    messages: finalMessages,
    storageFormat: JSONL_FORMAT_VERSION,
    totalMessageCount: state.index.entries.length,
    tailHydratedFromSeq: Number(o.afterSeq) || 0
  });
}

// Locate and hydrate a single stored tool message on disk in O(1) .jsonl seek via .idx.json
export async function readSingleJsonlMessageBySeqOrCallId(chatsDir, convId, opts) {
  var o = opts || {};
  var seqNum = (typeof o.seq === 'number' && Number.isFinite(o.seq)) ? Math.floor(o.seq) : 0;
  var targetCallId = o.toolCallId ? String(o.toolCallId) : '';
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  var entries = state.index.entries;
  var picked = null;
  var ambiguous = false;
  var matchCount = 0;

  if (seqNum > 0) {
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e && e.s === seqNum && (!e.r || e.r === 'tool')) {
        picked = e;
        matchCount = 1;
        break;
      }
    }
  }

  if (!picked && targetCallId) {
    var matches = [];
    for (var j = 0; j < entries.length; j++) {
      var ej = entries[j];
      if (ej && ej.tc === targetCallId) {
        matches.push(ej);
      }
    }
    if (matches.length > 0) {
      picked = matches[matches.length - 1];
      matchCount = matches.length;
      ambiguous = matches.length > 1;
    }
  }

  if (!picked) {
    return { message: null, ambiguous: false, matchCount: 0 };
  }
  var parsedList = await readEntriesFromJsonlFile(state.paths.jsonlPath, [picked]);
  if (!parsedList || !parsedList[0]) {
    return { message: null, ambiguous: false, matchCount: 0 };
  }
  var hydrated = await tb.hydrateToolMessageBlobs(chatsDir, parsedList[0]);
  return { message: hydrated, ambiguous: ambiguous, matchCount: matchCount };
}

// Stream full jsonl_v1 conversation cleanly into memory (optionally restoring >64 KB tool blobs)
export async function readFullJsonlConversation(chatsDir, convId, opts) {
  var o = opts || {};
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  var selectedEntries = selectEntriesForTailRead(state.index.entries, o.afterSeq, o.includeSeqs);
  var finalMessages = await hydrateMessagesSliceFromEntries(chatsDir, state.paths.jsonlPath, selectedEntries, o);

  return Object.assign({}, state.head, {
    messages: finalMessages,
    storageFormat: JSONL_FORMAT_VERSION
  });
}

// Update only .head.json and .meta.json for a fast rename without scanning .jsonl messages
export async function patchJsonlTitle(chatsDir, convId, newTitle) {
  return await enqueueJsonlOperation(convId, async function runJsonlRename() {
    var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
    var nextHead = Object.assign({}, state.head, {
      title: String(newTitle),
      updatedAt: Math.max(Number(state.head.updatedAt) || 0, Date.now())
    });
    var existingMeta = {};
    try {
      existingMeta = JSON.parse(await fs.promises.readFile(state.paths.metaPath, 'utf8'));
    } catch (metaErr) {
      console.debug('[JSONL] Rebuilding missing meta during title patch:', metaErr ? metaErr.message : metaErr);
    }
    var nextMeta = buildMetaFromHeaderAndStats(
      nextHead,
      state.index.entries.length,
      state.index.fileBytes,
      (existingMeta && existingMeta.preview) || 'New Chat'
    );
    await writeJsonAtomic(state.paths.headPath, nextHead);
    await writeJsonAtomic(state.paths.metaPath, nextMeta);
    return { ok: true, head: nextHead, meta: nextMeta };
  });
}

// Apply an O(delta) append, in-place revision upsert, or truncateFromSeq cleanly under per-chat lock
export async function applyDeltaToJsonlConversation(chatsDir, convId, delta, applyDeltaFn, opts) {
  return await enqueueJsonlOperation(convId, async function runJsonlDelta() {
    var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
    var p = state.paths;
    var headObj = Object.assign({}, state.head);
    var idxObj = {
      version: state.index.version || INDEX_FILE_VERSION,
      convId: headObj.id,
      fileBytes: Number(state.index.fileBytes) || 0,
      deadBytes: Number(state.index.deadBytes) || 0,
      entries: Array.isArray(state.index.entries) ? state.index.entries.slice() : []
    };

    var d = delta && typeof delta === 'object' ? delta : {};
    var truncated = false;
    var cutoffSeq = (typeof d.truncateFromSeq === 'number' && Number.isFinite(d.truncateFromSeq) && d.truncateFromSeq > 0)
      ? Math.floor(d.truncateFromSeq)
      : 0;

    if (cutoffSeq > 0) {
      var keptEntries = [];
      var maxKeptSeq = 0;
      var maxKeptEndByte = 0;
      var contiguousPrefix = true;
      for (var ti = 0; ti < idxObj.entries.length; ti++) {
        var te = idxObj.entries[ti];
        if (!te) continue;
        if (te.s >= cutoffSeq) {
          idxObj.deadBytes += te.l;
          truncated = true;
          continue;
        }
        if (te.o !== maxKeptEndByte) {
          contiguousPrefix = false;
        }
        maxKeptEndByte = Math.max(maxKeptEndByte, te.o + te.l);
        if (te.s > maxKeptSeq) maxKeptSeq = te.s;
        keptEntries.push(te);
      }
      if (truncated) {
        idxObj.entries = keptEntries;
        headObj._nextSeq = Math.max(1, maxKeptSeq + 1);
        if (headObj.compactCheckpoint && typeof headObj.compactCheckpoint === 'object') {
          var cpSeq = Number(headObj.compactCheckpoint.compactedUpToSeq) || 0;
          var cpIdx = Number(headObj.compactCheckpoint.compactedUpTo);
          if ((cpSeq > 0 && cpSeq >= cutoffSeq) || (Number.isFinite(cpIdx) && cpIdx >= keptEntries.length)) {
            headObj.compactCheckpoint = null;
          }
        }
        if (contiguousPrefix && maxKeptEndByte <= idxObj.fileBytes) {
          await fs.promises.truncate(p.jsonlPath, maxKeptEndByte);
          idxObj.fileBytes = maxKeptEndByte;
          idxObj.deadBytes = 0;
        }
      }
    }

    // Build lookup maps on index entries so we only read existing lines actually touched by this delta
    var idxBySeq = Object.create(null);
    var idxByMsgId = Object.create(null);
    var idxByToolCallId = Object.create(null);
    var highestSeqInIdx = Math.max(0, (Number(headObj._nextSeq) || 1) - 1);
    for (var ei = 0; ei < idxObj.entries.length; ei++) {
      var ent = idxObj.entries[ei];
      if (!ent) continue;
      if (ent.s > highestSeqInIdx) highestSeqInIdx = ent.s;
      if (ent.s > 0) idxBySeq[ent.s] = ei;
      if (ent.id) idxByMsgId[ent.id] = ei;
      if (ent.r === 'tool' && ent.tc) idxByToolCallId[ent.tc] = ei;
    }

    var rawUpserts = Array.isArray(d.upsertMessages) ? d.upsertMessages : [];
    var matchedEntryPositions = [];
    var seenMatchedPos = Object.create(null);
    for (var ui = 0; ui < rawUpserts.length; ui++) {
      var up = rawUpserts[ui];
      if (!up || typeof up !== 'object') continue;
      var mPos = -1;
      var uSeq = (typeof up.seq === 'number' && Number.isFinite(up.seq) && up.seq > 0) ? Math.floor(up.seq) : 0;
      if (uSeq > 0 && Object.prototype.hasOwnProperty.call(idxBySeq, uSeq)) {
        mPos = idxBySeq[uSeq];
      } else if (typeof up.msgId === 'string' && up.msgId && Object.prototype.hasOwnProperty.call(idxByMsgId, up.msgId)) {
        mPos = idxByMsgId[up.msgId];
      } else if (up.role === 'tool' && typeof up.tool_call_id === 'string' && up.tool_call_id && Object.prototype.hasOwnProperty.call(idxByToolCallId, up.tool_call_id)) {
        mPos = idxByToolCallId[up.tool_call_id];
      }
      if (mPos !== -1 && !seenMatchedPos[mPos]) {
        seenMatchedPos[mPos] = true;
        matchedEntryPositions.push(mPos);
      }
    }

    var matchedIdxEntries = [];
    for (var mp = 0; mp < matchedEntryPositions.length; mp++) {
      matchedIdxEntries.push(idxObj.entries[matchedEntryPositions[mp]]);
    }
    var loadedMatchedMsgs = await readEntriesFromJsonlFile(p.jsonlPath, matchedIdxEntries);
    // Hydrate external blobs ONLY on matched tool messages that are being updated so rich content is preserved
    for (var lm = 0; lm < loadedMatchedMsgs.length; lm++) {
      loadedMatchedMsgs[lm] = await tb.hydrateToolMessageBlobs(chatsDir, loadedMatchedMsgs[lm]);
    }

    var subsetConv = Object.assign({}, headObj, {
      _nextSeq: Math.max(highestSeqInIdx + 1, Number(headObj._nextSeq) || 1),
      messages: loadedMatchedMsgs
    });
    var deltaWithoutTruncate = Object.assign({}, d);
    delete deltaWithoutTruncate.truncateFromSeq;

    var applied = applyDeltaFn(subsetConv, deltaWithoutTruncate);
    var nextHead = extractHeaderFromConversation(applied.conversation, convId);
    var resultingMsgs = Array.isArray(applied.conversation.messages) ? applied.conversation.messages : [];

    var linesToAppend = [];
    var appendOffset = idxObj.fileBytes;
    var tailMsgsForPreview = [];

    for (var rm = 0; rm < resultingMsgs.length; rm++) {
      var resMsg = resultingMsgs[rm];
      if (!resMsg || typeof resMsg !== 'object') continue;
      var extRes = await tb.externalizeToolMessageBlobs(chatsDir, resMsg, opts);
      var storedMsg = extRes.message;
      var lineStr = JSON.stringify(storedMsg) + '\n';
      var lineBytes = Buffer.byteLength(lineStr, 'utf8');
      var entryRec = buildIndexEntry(storedMsg, appendOffset, lineBytes, extRes.blobHashes);
      linesToAppend.push(lineStr);
      appendOffset += lineBytes;
      tailMsgsForPreview.push(storedMsg);

      var existingIdxPos = -1;
      if (entryRec.s > 0 && Object.prototype.hasOwnProperty.call(idxBySeq, entryRec.s)) {
        existingIdxPos = idxBySeq[entryRec.s];
      } else if (entryRec.id && Object.prototype.hasOwnProperty.call(idxByMsgId, entryRec.id)) {
        existingIdxPos = idxByMsgId[entryRec.id];
      }

      if (existingIdxPos !== -1) {
        idxObj.deadBytes += idxObj.entries[existingIdxPos].l;
        idxObj.entries[existingIdxPos] = entryRec;
      } else {
        var insertedPos = idxObj.entries.length;
        idxObj.entries.push(entryRec);
        if (entryRec.s > 0) idxBySeq[entryRec.s] = insertedPos;
        if (entryRec.id) idxByMsgId[entryRec.id] = insertedPos;
        if (entryRec.r === 'tool' && entryRec.tc) idxByToolCallId[entryRec.tc] = insertedPos;
      }
    }

    if (linesToAppend.length > 0) {
      await fs.promises.appendFile(p.jsonlPath, linesToAppend.join(''), 'utf8');
      idxObj.fileBytes = appendOffset;
    }

    idxObj = await vacuumJsonlIfNeeded(chatsDir, convId, nextHead, idxObj);

    var existingMeta = null;
    try {
      existingMeta = JSON.parse(await fs.promises.readFile(p.metaPath, 'utf8'));
    } catch (metaReadErr) {
      console.debug('[JSONL] Meta rebuild note during delta:', metaReadErr ? metaReadErr.message : metaReadErr);
    }
    var previewText = computePreviewFromMessages(tailMsgsForPreview, existingMeta && existingMeta.preview);
    await writeJsonAtomic(p.idxPath, idxObj);
    await writeJsonAtomic(p.headPath, nextHead);
    var metaObj = buildMetaFromHeaderAndStats(nextHead, idxObj.entries.length, idxObj.fileBytes, previewText);
    await writeJsonAtomic(p.metaPath, metaObj);

    return {
      ok: true,
      head: nextHead,
      meta: metaObj,
      index: idxObj,
      seqAssigns: applied.seqAssigns,
      totalMessageCount: idxObj.entries.length
    };
  });
}

// Compute fast O(1) snapshot fingerprint for _knownJsonByScope without reading .jsonl body
export async function computeJsonlHeadFingerprint(chatsDir, convId) {
  try {
    var p = resolveJsonlPaths(chatsDir, convId);
    var headRaw = await fs.promises.readFile(p.headPath, 'utf8');
    var idxRaw = await fs.promises.readFile(p.idxPath, 'utf8');
    var idxObj = JSON.parse(idxRaw);
    var lastEntry = idxObj && Array.isArray(idxObj.entries) && idxObj.entries.length > 0
      ? idxObj.entries[idxObj.entries.length - 1]
      : null;
    return headRaw + '|len:' + (idxObj && idxObj.entries ? idxObj.entries.length : 0) + '|last:' + (lastEntry ? (lastEntry.s + ':' + lastEntry.o) : '0');
  } catch (err) {
    return '';
  }
}
