// jsonlChatStore.js
// Append-only JSONL + sparse byte-offset index repository for multi-hundred-MB chats without full-file rewrites.
// Pure functions, traditional function declarations only.

import * as sg from '../../manager/chats/merge/verifySnapshot.js';
import * as ak from './resolveConversationKey.js';
import * as fk from './conversationFileKey.js';
import * as step from './toolOnlyStep.js';
import * as hw from './blobs/hydrateWindowFields.js';
import * as rv from '../../manager/chats/merge/checkRevision.js';
import * as rc from './journal/removeConversation.js';
import * as gb from './locking/storageBarrier.js';
import * as rg from './journal/restoreGeneration.js';
import * as wg from './journal/withGeneration.js';
import * as wl from './locking/withConversationLock.js';
import * as jt from './indexing/validateJsonlTail.js';
import * as fs from 'fs';
import * as path from 'path';
import * as cr from 'node:crypto';
import * as ix from './indexing/pageMembership.js';
import * as tb from './toolBlobStore.js';
import * as cds from '../../manager/chats/conversationDeltaSync.js';
import * as rdm from '../../manager/chats/merge/resolveDeltaMessageMatch.js';
import { parser as jsonParser } from 'stream-json';
import { pick as pickJsonValue } from 'stream-json/filters/pick.js';
import { ignore as ignoreJsonValue } from 'stream-json/filters/ignore.js';
import { streamArray as streamJsonArray } from 'stream-json/streamers/stream-array.js';
import { streamObject as streamJsonObject } from 'stream-json/streamers/stream-object.js';
import chainJson from 'stream-chain';

// ==========================================
// INDEXED APPEND-ONLY JSONL CONVERSATION STORE
// ==========================================

export var JSONL_FORMAT_VERSION = 'jsonl_v1';
var INDEX_FILE_VERSION = 2;
var LEGACY_INDEX_FILE_VERSION = 1;
var INDEX_PAGE_SIZE = 512;
var MAX_INDEX_MANIFEST_BYTES = 4194304;
var READ_CHUNK_LIMIT_BYTES = 16 * 1024 * 1024;
var VACUUM_MIN_DEAD_BYTES = 1048576; // 1 MB
var WINDOWS_RENAME_BACKOFF_MS = [40, 120, 280, 600];
var _jsonlTmpCounter = 0;
var _jsonlOpChains = Object.create(null);

function buildTempPath(targetPath) {
  _jsonlTmpCounter += 1;
  return targetPath + '.tmp.' + process.pid + '.' + _jsonlTmpCounter + '.' + Date.now();
}

function waitDelayMs(ms) {
  return new Promise(function onDelayWait(resolve) {
    setTimeout(resolve, ms);
  });
}

export async function renameAtomicWithRetry(tmpPath, targetPath) {
  var lastErr = null;
  for (var attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
    try {
      await fs.promises.rename(tmpPath, targetPath);
      return true;
    } catch (err) {
      lastErr = err;
      var code = err && err.code;
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < WINDOWS_RENAME_BACKOFF_MS.length) {
        await waitDelayMs(WINDOWS_RENAME_BACKOFF_MS[attempt]);
        continue;
      }
      // Leave the committed file intact and report the failed publication.
      throw err;
    }
  }
  throw lastErr;
}

async function writeJsonAtomic(filePath, obj) {
  var tmpPath = buildTempPath(filePath);
  var serialized = JSON.stringify(obj);
  try {
    await fs.promises.writeFile(tmpPath, serialized, { encoding: 'utf8', flush: true });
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

// Hash a JSONL file incrementally before making it the active conversation payload.
async function computeFileSha256(filePath) {
  var hash = cr.createHash('sha256');
  var stream = fs.createReadStream(filePath, { highWaterMark: 65536 });
  for await (var chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function createPagedIndexBuilder(chatsDir, convId) {
  _jsonlTmpCounter += 1;
  return {
    chatsDir: chatsDir,
    safeId: fk.conversationFileKey(convId, chatsDir),
    convId: convId,
    generation: process.pid + '-' + Date.now() + '-' + _jsonlTmpCounter,
    entries: [],
    pages: [],
    entryCount: 0,
    liveBytes: 0
  };
}

async function writePagedIndexPage(chatsDir, safeId, generation, pageNumber, entries) {
  var fileName = safeId + '.idxp.' + generation + '.' + pageNumber;
  var pageBytes = 0;
  var userBoundaryCount = 0;
  for (var i = 0; i < entries.length; i++) {
    pageBytes += Number(entries[i].l) || 0;
    if (entries[i].u === 1) userBoundaryCount++;
  }
  await writeJsonAtomic(path.join(chatsDir, fileName), entries);
  return {
    ...ix.describePage(entries),
    digest: cr.createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
    file: fileName,
    count: entries.length,
    liveBytes: pageBytes,
    userBoundaryCount: userBoundaryCount
  };
}

async function flushPagedIndexBuilderPage(builder) {
  if (!builder || builder.entries.length === 0) return;
  var pageNumber = builder.pages.length;
  var entries = builder.entries;
  var pageDescriptor = await writePagedIndexPage(
    builder.chatsDir,
    builder.safeId,
    builder.generation,
    pageNumber,
    entries
  );
  builder.pages.push(pageDescriptor);
  builder.entryCount += entries.length;
  builder.liveBytes += pageDescriptor.liveBytes;
  builder.entries = [];
}

async function appendPagedIndexEntry(builder, entry) {
  builder.entries.push(entry);
  if (builder.entries.length >= INDEX_PAGE_SIZE) {
    await flushPagedIndexBuilderPage(builder);
  }
}

async function replacePagedIndexEntry(builder, position, entry, oldEntry) {
  var pageNumber = Math.floor(position / INDEX_PAGE_SIZE);
  var localIndex = position % INDEX_PAGE_SIZE;
  if (pageNumber === builder.pages.length) {
    builder.entries[localIndex] = entry;
    return;
  }
  var pageEntries = JSON.parse(await fs.promises.readFile(
    path.join(builder.chatsDir, builder.pages[pageNumber].file),
    'utf8'
  ));
  pageEntries[localIndex] = entry;
  var nextDescriptor = await writePagedIndexPage(
    builder.chatsDir,
    builder.safeId,
    builder.generation,
    pageNumber,
    pageEntries
  );
  builder.pages[pageNumber] = nextDescriptor;
  builder.liveBytes += (Number(entry.l) || 0) - (Number(oldEntry.l) || 0);
}

async function readPagedIndexBuilderEntry(builder, position) {
  var pageNumber = Math.floor(position / INDEX_PAGE_SIZE);
  var localIndex = position % INDEX_PAGE_SIZE;
  if (pageNumber === builder.pages.length) return builder.entries[localIndex] || null;
  var pageEntries = JSON.parse(await fs.promises.readFile(
    path.join(builder.chatsDir, builder.pages[pageNumber].file),
    'utf8'
  ));
  return pageEntries[localIndex] || null;
}

async function listPagedIndexFiles(chatsDir, safeId) {
  var prefix = safeId + '.idxp.';
  var files = [];
  try {
    var names = await fs.promises.readdir(chatsDir);
    for (var i = 0; i < names.length; i++) {
      if (names[i].indexOf(prefix) === 0) files.push(names[i]);
    }
  } catch (readDirErr) {
    if (!readDirErr || readDirErr.code !== 'ENOENT') throw readDirErr;
  }
  return files;
}

async function commitPagedIndexManifest(chatsDir, safeId, convId, generation, pages, stats, entryCount, liveBytes) {
  var described = 0;
  for (var page of pages) described += page.count;
  if (described !== entryCount) throw new Error("JSONL page count mismatch before publication");
  var manifest = {
    version: INDEX_FILE_VERSION,
    convId: convId,
    generation: generation,
    fileBytes: Number(stats && stats.fileBytes) || 0,
    deadBytes: Number(stats && stats.deadBytes) || 0,
    entryCount: entryCount,
    liveBytes: liveBytes,
    pageSize: INDEX_PAGE_SIZE,
    pages: pages
  };
  var idxPath = resolveJsonlPaths(chatsDir, convId).idxPath;
  await writeJsonAtomic(idxPath, manifest);

  if (!wg.deferPageCleanup(cleanupPages)) await cleanupPages();
  return manifest;

  async function cleanupPages() {
    var currentFiles = Object.create(null);
    for (var i = 0; i < pages.length; i++) {
      currentFiles[pages[i].file] = true;
    }
    var existingFiles = await listPagedIndexFiles(chatsDir, safeId);
    for (var j = 0; j < existingFiles.length; j++) {
      if (currentFiles[existingFiles[j]]) continue;
      try {
        await fs.promises.unlink(path.join(chatsDir, existingFiles[j]));
      } catch (unlinkErr) {
        if (!unlinkErr || unlinkErr.code !== 'ENOENT') {
          console.warn('[JSONL] Obsolete index page cleanup deferred:', unlinkErr ? unlinkErr.message : unlinkErr);
        }
      }
    }
  }
}

async function finalizePagedIndexBuilder(builder, stats) {
  await flushPagedIndexBuilderPage(builder);
  return await commitPagedIndexManifest(
    builder.chatsDir,
    builder.safeId,
    builder.convId,
    builder.generation,
    builder.pages,
    stats,
    builder.entryCount,
    builder.liveBytes
  );
}

// Reuse the last verified page only within a single locked window read.
var windowPages = new WeakMap();

async function readPagedIndexPage(chatsDir, index, pageNumber) {
  var cached = windowPages.get(index);
  if (cached && cached.number === pageNumber) return cached.entries;
  var page = index && Array.isArray(index.pages) ? index.pages[pageNumber] : null;
  if (!page || typeof page.file !== 'string' || path.basename(page.file) !== page.file ||
      page.file.indexOf(fk.conversationFileKey(index.convId, chatsDir) + '.idxp.') !== 0) {
    throw new Error('Invalid JSONL index page descriptor at page ' + pageNumber);
  }
  var rawPage = await fs.promises.readFile(path.join(chatsDir, page.file), 'utf8');
  if (page.digest && cr.createHash('sha256').update(rawPage).digest('hex') !== page.digest) {
    throw new Error('Corrupt JSONL index page ' + pageNumber);
  }
  var pageEntries;
  try {
    pageEntries = JSON.parse(rawPage);
  } catch (error) {
    throw new Error('Corrupt JSONL index page ' + pageNumber, { cause: error });
  }
  if (!Array.isArray(pageEntries) || pageEntries.length !== page.count) {
    throw new Error('JSONL index page length mismatch at page ' + pageNumber);
  }
  if (windowPages.has(index)) windowPages.set(index, { number: pageNumber, entries: pageEntries });
  return pageEntries;
}

async function readPagedIndexRange(chatsDir, index, startIndex, endIndex) {
  var start = Math.max(0, Math.floor(startIndex));
  var end = Math.min(Number(index.entryCount) || 0, Math.max(start, Math.floor(endIndex)));
  if (start >= end) return [];
  var result = [];
  var firstPage = Math.floor(start / index.pageSize);
  var lastPage = Math.floor((end - 1) / index.pageSize);
  for (var pageNumber = firstPage; pageNumber <= lastPage; pageNumber++) {
    var pageEntries = await readPagedIndexPage(chatsDir, index, pageNumber);
    var pageStart = pageNumber * index.pageSize;
    var localStart = Math.max(0, start - pageStart);
    var localEnd = Math.min(pageEntries.length, end - pageStart);
    for (var i = localStart; i < localEnd; i++) result.push(pageEntries[i]);
  }
  return result;
}

export function enqueueJsonlOperation(convId, taskFn, directory) {
  var stem = fk.currentKey(directory, convId);
  if (stem && wl.ownsConversationLock(directory, stem)) return taskFn();
  var key = JSON.stringify([directory, convId]);
  var prev = _jsonlOpChains[key] || Promise.resolve();
  var next = prev.catch(function ignorePriorJsonlErr() { return null; }).then(function runExclusive() {
    if (!directory) return taskFn();
    return resolveIdentity();
  });
  async function resolveIdentity() {
    var resolved = await ak.resolveConversationKey(convId, directory);
    return fk.withKey(directory, convId, resolved, enterLane);
  }
  function enterLane() {
    return gb.withChatLane(directory, fk.currentKey(directory, convId), lockConversation);
  }
  function lockConversation() {
    return wl.withConversationLock(directory, fk.currentKey(directory, convId), recoverBeforeUse);
  }
  async function recoverBeforeUse() {
    await rg.restoreGeneration(directory, fk.currentKey(directory, convId));
    return taskFn();
  }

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

// Retry once if another process swaps index generation pages (.idxp.) mid-read
async function runWithIdxPageRetry(chatsDir, convId, readTaskFn) {
  try {
    return await readTaskFn();
  } catch (readErr) {
    var targetPath = readErr && (readErr.path || readErr.message || '');
    if ((readErr?.code === 'ENOENT' && String(targetPath).includes('.idxp.')) ||
        /^(Corrupt JSONL index page|Invalid JSONL index page|JSONL index page length mismatch)/.test(readErr.message)) {
      console.warn('[JSONL] Rebuilding unreadable index:', readErr.message);
      await rebuildJsonlIndexFromDisk(chatsDir, convId);
      return await readTaskFn();
    }
    throw readErr;
  }
}

export function resolveJsonlPaths(chatsDir, convId) {
  var safeId = fk.conversationFileKey(convId, chatsDir);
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
  if (msg.kind === 'user') return true;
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
    ...(step.toolOnlyStep(msg) ? { grouped: 1 } : {}),
    b: Array.isArray(blobHashes) ? blobHashes : tb.collectMessageBlobHashes(msg)
  };
}

function extractHeaderFromConversation(conv, convIdFallback) {
  var header = Object.assign({}, conv || {});
  delete header.messages;
  delete header.isWindowed;
  delete header.hasMoreOlder;
  delete header.hasMoreNewer;
  delete header.windowStartIndex;
  delete header.windowStartSeq;
  delete header.windowEndIndex;
  delete header.windowEndSeq;
  delete header.totalMessageCount;
  delete header.tailHydratedFromSeq;
  return Object.assign(header, {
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
  });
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
  if (!fk.currentKey(chatsDir, convId)) {
    async function checkLocked() { return hasJsonlConversationFiles(chatsDir, convId); }
    return enqueueJsonlOperation(convId, checkLocked, chatsDir);
  }
  var p = resolveJsonlPaths(chatsDir, convId);
  try {
    await fs.promises.access(p.headPath, fs.constants.F_OK);
    await fs.promises.access(p.jsonlPath, fs.constants.F_OK);
    return true;
  } catch (accErr) {
    if (accErr.code !== 'ENOENT') throw accErr;
    return false;
  }
}

// Stream raw .jsonl chunks to rebuild a missing or corrupted .idx.json sidecar losslessly
export async function rebuildJsonlIndexFromDisk(chatsDir, convId) {
  var p = resolveJsonlPaths(chatsDir, convId);
  var stat = await fs.promises.stat(p.jsonlPath);
  var builder = createPagedIndexBuilder(chatsDir, convId);
  var bySeq = Object.create(null);
  var byMsgId = Object.create(null);
  var deadBytes = 0;

  var stream = fs.createReadStream(p.jsonlPath, { highWaterMark: 65536 });
  var remainder = Buffer.alloc(0);
  var fileOffset = 0;

  async function processIndexLine(lineBuf, lineStartOffset, totalLineBytes) {
    var lineStr = lineBuf.toString('utf8').trim();
    if (!lineStr) {
      deadBytes += totalLineBytes;
      return;
    }
    var msg;
    try {
      msg = JSON.parse(lineStr);
    } catch (parseLineErr) {
      deadBytes += totalLineBytes;
      console.warn('[JSONL] Skipped unreadable line during index rebuild:', parseLineErr ? parseLineErr.message : parseLineErr);
      return;
    }

    var entry = buildIndexEntry(msg, lineStartOffset, totalLineBytes, tb.collectMessageBlobHashes(msg));
    var replacePos = -1;
    if (entry.s > 0 && Object.prototype.hasOwnProperty.call(bySeq, entry.s)) {
      replacePos = bySeq[entry.s];
    } else if (entry.id && Object.prototype.hasOwnProperty.call(byMsgId, entry.id)) {
      replacePos = byMsgId[entry.id];
    }
    if (replacePos !== -1) {
      var oldEntry = await readPagedIndexBuilderEntry(builder, replacePos);
      deadBytes += Number(oldEntry && oldEntry.l) || 0;
      await replacePagedIndexEntry(builder, replacePos, entry, oldEntry);
      if (entry.s > 0) bySeq[entry.s] = replacePos;
      if (entry.id) byMsgId[entry.id] = replacePos;
    } else {
      var nextPos = (builder.pages.length * INDEX_PAGE_SIZE) + builder.entries.length;
      await appendPagedIndexEntry(builder, entry);
      if (entry.s > 0) bySeq[entry.s] = nextPos;
      if (entry.id) byMsgId[entry.id] = nextPos;
    }
  }

  for await (var chunk of stream) {
    var buf = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
    var pos = 0;
    while (pos < buf.length) {
      var nlIdx = buf.indexOf(0x0a, pos);
      if (nlIdx === -1) break;
      var lineBytes = (nlIdx - pos) + 1;
      await processIndexLine(buf.subarray(pos, nlIdx), fileOffset, lineBytes);
      fileOffset += lineBytes;
      pos = nlIdx + 1;
    }
    remainder = pos < buf.length ? Buffer.from(buf.subarray(pos)) : Buffer.alloc(0);
  }
  if (remainder.length > 0) await processIndexLine(remainder, fileOffset, remainder.length);
  return await finalizePagedIndexBuilder(builder, {
    fileBytes: stat.size,
    deadBytes: deadBytes
  });
}

async function convertLegacyJsonlIndexToPages(chatsDir, convId, jsonlStat) {
  var p = resolveJsonlPaths(chatsDir, convId);
  var builder = createPagedIndexBuilder(chatsDir, convId);
  var source = chainJson([
    fs.createReadStream(p.idxPath, { highWaterMark: 65536 }),
    jsonParser(),
    pickJsonValue({ filter: 'entries' }),
    streamJsonArray()
  ]);
  try {
    for await (var item of source) {
      await appendPagedIndexEntry(builder, item.value);
    }
  } catch (parseErr) {
    source.destroy();
    throw new Error('Legacy JSONL index could not be streamed: ' + (parseErr ? parseErr.message : parseErr));
  }
  await flushPagedIndexBuilderPage(builder);
  return await commitPagedIndexManifest(
    chatsDir,
    builder.safeId,
    convId,
    builder.generation,
    builder.pages,
    {
      fileBytes: jsonlStat.size,
      deadBytes: Math.max(0, jsonlStat.size - builder.liveBytes)
    },
    builder.entryCount,
    builder.liveBytes
  );
}

async function readJsonlIndexManifest(chatsDir, convId, jsonlStat) {
  var p = resolveJsonlPaths(chatsDir, convId);
  var idxStat = await fs.promises.stat(p.idxPath);
  if (idxStat.size > MAX_INDEX_MANIFEST_BYTES) {
    var fh = await fs.promises.open(p.idxPath, 'r');
    var prefixBuf = Buffer.alloc(512);
    var prefixRead;
    try {
      prefixRead = await fh.read(prefixBuf, 0, prefixBuf.length, 0);
    } finally {
      await fh.close();
    }
    var prefix = prefixBuf.subarray(0, prefixRead.bytesRead).toString('utf8');
    if (/"version"\s*:\s*1(?:\s*[,}])/.test(prefix)) {
      var fileBytesMatch = /"fileBytes"\s*:\s*(\d+)/.exec(prefix);
      if (!fileBytesMatch || Number(fileBytesMatch[1]) !== jsonlStat.size) return null;
      return await convertLegacyJsonlIndexToPages(chatsDir, convId, jsonlStat);
    }
    throw new Error('JSONL index manifest exceeds the supported size limit');
  }

  var idxRaw = await fs.promises.readFile(p.idxPath, 'utf8');
  var idxObj = JSON.parse(idxRaw);
  if (idxObj && idxObj.version === LEGACY_INDEX_FILE_VERSION && Array.isArray(idxObj.entries)) {
    if (Number(idxObj.fileBytes) !== jsonlStat.size) return null;
    var builder = createPagedIndexBuilder(chatsDir, convId);
    for (var i = 0; i < idxObj.entries.length; i++) {
      await appendPagedIndexEntry(builder, idxObj.entries[i]);
    }
    return await finalizePagedIndexBuilder(builder, {
      fileBytes: jsonlStat.size,
      deadBytes: Number(idxObj.deadBytes) || 0
    });
  }
  if (!idxObj ||
      idxObj.version !== INDEX_FILE_VERSION ||
      idxObj.convId !== convId ||
      !Array.isArray(idxObj.pages) ||
      !Number.isInteger(idxObj.entryCount) ||
      idxObj.entryCount < 0 ||
      idxObj.pageSize !== INDEX_PAGE_SIZE ||
      Number(idxObj.fileBytes) !== jsonlStat.size) {
    return null;
  }
  var pageCount = idxObj.pages.length;
  var describedCount = 0;
  for (var pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    var page = idxObj.pages[pageIndex];
    if (!page || typeof page.file !== 'string' || !Number.isInteger(page.count) ||
        page.count <= 0 || page.count > INDEX_PAGE_SIZE || (pageIndex < pageCount - 1 && page.count !== INDEX_PAGE_SIZE)) {
      return null;
    }
    describedCount += page.count;
  }
  if (describedCount !== idxObj.entryCount || (idxObj.entryCount === 0 && pageCount !== 0)) {
    return null;
  }
  return idxObj;
}

async function readOrRebuildHeadAndIndex(chatsDir, convId) {
  var p = resolveJsonlPaths(chatsDir, convId);
  var headRaw = await fs.promises.readFile(p.headPath, 'utf8');
  var headObj = JSON.parse(headRaw);
  if (headObj.id !== convId) throw new Error('Conversation file identity mismatch');
  var jsonlStat = await fs.promises.stat(p.jsonlPath);
  var idxObj = null;
  try {
    idxObj = await readJsonlIndexManifest(chatsDir, convId, jsonlStat);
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

      if (bytesRead !== totalSpan) throw new Error("Incomplete JSONL read at byte " + runStartOffset);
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

// Read legacy conversation metadata while dropping the large messages property from assembly.
export async function readLegacyJsonConversationMetadata(filePath) {
  var header = {};
  var source = chainJson([
    fs.createReadStream(filePath, { highWaterMark: 65536 }),
    jsonParser(),
    ignoreJsonValue({ filter: 'messages' }),
    streamJsonObject()
  ]);
  try {
    for await (var field of source) {
      header[field.key] = field.value;
    }
  } catch (parseErr) {
    source.destroy();
    throw new Error('Legacy conversation metadata could not be streamed: ' + (parseErr ? parseErr.message : parseErr));
  }
  return header;
}

function createLegacyJsonStreamPair(filePath) {
  var tokenSource = chainJson([
    fs.createReadStream(filePath, { highWaterMark: 65536 }),
    jsonParser()
  ]);
  return {
    metadata: chainJson([tokenSource, ignoreJsonValue({ filter: 'messages' }), streamJsonObject()]),
    messages: chainJson([tokenSource, pickJsonValue({ filter: 'messages' }), streamJsonArray()])
  };
}

// Yield one legacy message at a time without parsing the full conversation document.
export async function* streamLegacyJsonConversationMessages(filePath) {
  var source = chainJson([
    fs.createReadStream(filePath, { highWaterMark: 65536 }),
    jsonParser(),
    pickJsonValue({ filter: 'messages' }),
    streamJsonArray()
  ]);
  try {
    for await (var item of source) yield item.value;
  } catch (parseErr) {
    source.destroy();
    throw new Error('Legacy conversation messages could not be streamed: ' + (parseErr ? parseErr.message : parseErr));
  }
}

// Scan header fields and message sequence metadata in one parser pass.
export async function scanLegacyJsonConversation(filePath) {
  var streams = createLegacyJsonStreamPair(filePath);
  var scan = { header: {}, count: 0, maxSeq: 0, alreadyNormalized: true };
  async function readHeaderFields() {
    for await (var field of streams.metadata) scan.header[field.key] = field.value;
  }
  async function inspectMessages() {
    for await (var item of streams.messages) {
      scan.count++;
      var message = item.value;
      if (!message || typeof message !== 'object') continue;
      if (message.role === 'tool' && !message.result && typeof message.content === 'string') {
        scan.alreadyNormalized = false;
      }
      if (typeof message.kind !== 'string' || !message.kind) scan.alreadyNormalized = false;
      if (typeof message.seq !== 'number' || !Number.isFinite(message.seq) ||
          message.seq <= 0 || Math.floor(message.seq) !== message.seq) {
        scan.alreadyNormalized = false;
      } else if (message.seq > scan.maxSeq) {
        scan.maxSeq = Math.floor(message.seq);
      }
    }
  }
  try {
    await Promise.all([readHeaderFields(), inspectMessages()]);
  } catch (scanErr) {
    streams.metadata.destroy();
    streams.messages.destroy();
    throw new Error('Legacy conversation could not be scanned: ' + (scanErr ? scanErr.message : scanErr));
  }
  return scan;
}

// Load a legacy chat when a caller genuinely requires the entire message array.
export async function readFullLegacyJsonConversation(filePath) {
  var streams = createLegacyJsonStreamPair(filePath);
  var conv = { messages: [] };
  async function collectHeader() {
    for await (var field of streams.metadata) conv[field.key] = field.value;
  }
  async function collectMessages() {
    for await (var item of streams.messages) conv.messages.push(item.value);
  }
  await Promise.all([collectHeader(), collectMessages()]);
  return conv;
}

// Hydrate only post-checkpoint legacy messages and explicit sequence anchors.
export async function readLegacyJsonConversationTail(filePath, opts) {
  var o = opts || {};
  var streams = createLegacyJsonStreamPair(filePath);
  var conv = {};
  var afterSeq = Number(o.afterSeq) || 0;
  var includeSeqs = Object.create(null);
  var includeMatches = [];
  var tail = [];
  var tailStartIndex = 0;
  var totalCount = 0;
  var previousMessage = null;
  if (Array.isArray(o.includeSeqs)) {
    for (var si = 0; si < o.includeSeqs.length; si++) {
      var seq = Number(o.includeSeqs[si]) || 0;
      if (seq > 0) includeSeqs[seq] = true;
    }
  }

  async function readHeader() {
    for await (var field of streams.metadata) conv[field.key] = field.value;
  }

  async function readMessages() {
    for await (var item of streams.messages) {
      var message = item.value;
      var messageIndex = totalCount;
      var seq = Number(message && message.seq) || 0;
      if (includeSeqs[seq] && seq <= afterSeq) {
        includeMatches.push({ index: messageIndex, message: message });
      }
      if (afterSeq <= 0 || seq > afterSeq || seq <= 0) {
        if (tail.length === 0 && message && message.role === 'tool' &&
            previousMessage && previousMessage.role === 'assistant') {
          tail.push(previousMessage);
          tailStartIndex = Math.max(0, messageIndex - 1);
        }
        tail.push(message);
      } else {
        tail = [];
        tailStartIndex = messageIndex + 1;
      }
      previousMessage = message;
      totalCount++;
    }
  }

  try {
    await Promise.all([readHeader(), readMessages()]);
  } catch (streamErr) {
    streams.metadata.destroy();
    streams.messages.destroy();
    throw new Error('Legacy conversation tail could not be streamed: ' + (streamErr ? streamErr.message : streamErr));
  }

  function filterPreFrontier(item) {
    return item.index < tailStartIndex;
  }
  function sortByOriginalPosition(a, b) {
    return a.index - b.index;
  }
  var selected = includeMatches.filter(filterPreFrontier);
  for (var ti = 0; ti < tail.length; ti++) {
    selected.push({ index: tailStartIndex + ti, message: tail[ti] });
  }
  selected.sort(sortByOriginalPosition);
  conv.messages = [];
  for (var selectedIndex = 0; selectedIndex < selected.length; selectedIndex++) {
    var selectedMessage = selected[selectedIndex].message;
    if (o.hydrateBlobs !== false) {
      selectedMessage = await tb.hydrateToolMessageBlobs(path.dirname(filePath), selectedMessage);
    }
    conv.messages.push(selectedMessage);
  }
  conv.totalMessageCount = totalCount;
  conv.tailHydratedFromSeq = afterSeq;
  return conv;
}

// Find one legacy tool result without loading the complete transcript into memory.
export async function readLegacyJsonMessageBySeqOrCallId(filePath, targetSeq, targetCallId) {
  var seqNum = (typeof targetSeq === 'number' && Number.isFinite(targetSeq)) ? Math.floor(targetSeq) : 0;
  var callId = targetCallId ? String(targetCallId) : '';
  var seqMatch = null;
  var callMatch = null;
  var callMatchCount = 0;
  for await (var message of streamLegacyJsonConversationMessages(filePath)) {
    if (!message || message.role !== 'tool') continue;
    if (seqNum > 0 && message.seq === seqNum) {
      seqMatch = message;
      break;
    }
    if (callId && message.tool_call_id === callId) {
      callMatch = message;
      callMatchCount++;
    }
  }
  if (seqMatch) return { message: seqMatch, ambiguous: false, matchCount: 1 };
  return {
    message: callMatch,
    ambiguous: callMatchCount > 1,
    matchCount: callMatchCount
  };
}

// Stream a bounded trailing legacy window, preserving the original transcript on disk.
export async function readLegacyJsonConversationWindow(filePath, opts) {
  var o = opts || {};
  var streams = createLegacyJsonStreamPair(filePath);
  var conv = {};
  var maxMessages = (typeof o.directLoadMaxMessages === 'number' && o.directLoadMaxMessages > 0) ? Math.floor(o.directLoadMaxMessages) : 60;
  var maxBytes = (typeof o.directLoadMaxBytes === 'number' && o.directLoadMaxBytes > 0) ? o.directLoadMaxBytes : 4194304;
  var tailTurns = (typeof o.tailUserTurns === 'number' && o.tailUserTurns > 0) ? Math.floor(o.tailUserTurns) : 20;
  var tailSteps = (typeof o.tailSteps === 'number' && o.tailSteps > 0) ? Math.floor(o.tailSteps) : 36;
  var allowStepSlice = Boolean(o.allowStepSlice || (typeof o.tailSteps === 'number' && o.tailSteps > 0));
  var messages = [];
  var messageBytes = [];
  var totalBytes = 0;
  var totalCount = 0;
  var startIndex = 0;
  var userBoundaryCount = 0;
  var windowed = false;

  async function readLegacyHeader() {
    for await (var field of streams.metadata) conv[field.key] = field.value;
  }

  async function readLegacyMessages() {
    for await (var item of streams.messages) {
      var message = item.value;
      var messageSize = Buffer.byteLength(JSON.stringify(message), 'utf8');
      messages.push(message);
      messageBytes.push(messageSize);
      totalBytes += messageSize;
      totalCount++;
      if (isUserBoundaryMessage(message)) userBoundaryCount++;

      if (!windowed && (totalCount > maxMessages || totalBytes > maxBytes)) windowed = true;
      if (!windowed) continue;

      if (allowStepSlice) {
        while (messages.length > tailSteps) {
          totalBytes -= messageBytes.shift();
          messages.shift();
          startIndex++;
        }
        while (messages.length > 1 && !isSafeStepIndexEntry(messages[0])) {
          totalBytes -= messageBytes.shift();
          messages.shift();
          startIndex++;
        }
      } else {
        while (userBoundaryCount > tailTurns && messages.length > 1) {
          var nextTurnStart = -1;
          for (var turnSearch = 1; turnSearch < messages.length; turnSearch++) {
            if (isUserBoundaryMessage(messages[turnSearch])) {
              nextTurnStart = turnSearch;
              break;
            }
          }
          if (nextTurnStart < 0) break;
          for (var turnDrop = 0; turnDrop < nextTurnStart; turnDrop++) {
            var dropped = messages.shift();
            totalBytes -= messageBytes.shift();
            startIndex++;
            if (isUserBoundaryMessage(dropped)) userBoundaryCount--;
          }
        }
      }

      while (messages.length > maxMessages) {
        var hardCapStart = -1;
        for (var hardCapSearch = 1; hardCapSearch < messages.length; hardCapSearch++) {
          if (isSafeStepIndexEntry(messages[hardCapSearch])) {
            hardCapStart = hardCapSearch;
            break;
          }
        }
        var hardCapDropCount = hardCapStart > 0 ? hardCapStart : 1;
        for (var hardCapDrop = 0; hardCapDrop < hardCapDropCount; hardCapDrop++) {
          var hardCapDropped = messages.shift();
          totalBytes -= messageBytes.shift();
          startIndex++;
          if (isUserBoundaryMessage(hardCapDropped)) userBoundaryCount--;
        }
      }

      while (totalBytes > maxBytes && messages.length > 1) {
        var boundaryIndex = -1;
        for (var boundarySearch = 1; boundarySearch < messages.length; boundarySearch++) {
          if (allowStepSlice
            ? isSafeStepIndexEntry(messages[boundarySearch])
            : isUserBoundaryMessage(messages[boundarySearch])) {
            boundaryIndex = boundarySearch;
            break;
          }
        }
        if (boundaryIndex < 0) {
          for (var safeSearch = 1; safeSearch < messages.length; safeSearch++) {
            if (isSafeStepIndexEntry(messages[safeSearch])) {
              boundaryIndex = safeSearch;
              break;
            }
          }
        }
        if (boundaryIndex < 0) boundaryIndex = messages.length - 1;
        for (var trimIndex = 0; trimIndex < boundaryIndex; trimIndex++) {
          var trimmed = messages.shift();
          totalBytes -= messageBytes.shift();
          startIndex++;
          if (isUserBoundaryMessage(trimmed)) userBoundaryCount--;
        }
      }
    }
  }

  try {
    await Promise.all([readLegacyHeader(), readLegacyMessages()]);
  } catch (streamErr) {
    streams.metadata.destroy();
    streams.messages.destroy();
    throw new Error('Legacy conversation window could not be streamed: ' + (streamErr ? streamErr.message : streamErr));
  }

  conv.messages = messages;
  if (windowed) {
    conv.isWindowed = true;
    conv.hasMoreOlder = startIndex > 0;
    conv.hasMoreNewer = false;
    conv.windowStartIndex = startIndex;
    conv.windowStartSeq = (messages[0] && Number(messages[0].seq)) || 0;
    conv.windowEndIndex = totalCount > 0 ? totalCount - 1 : 0;
    conv.windowEndSeq = (messages.length > 0 && Number(messages[messages.length - 1].seq)) || 0;
    conv.totalMessageCount = totalCount;
  }
  return conv;
}

// Write a complete conversation atomically into jsonl_v1 layout with external >64 KB tool blobs
export async function writeFullJsonlConversation(chatsDir, conv, opts) {
  if (!chatsDir || !conv || !conv.id) return { ok: false, error: 'Missing chatsDir or conv.id' };
  async function* iterateConversationMessages() {
    var messages = Array.isArray(conv.messages) ? conv.messages : [];
    for (var i = 0; i < messages.length; i++) yield messages[i];
  }
  async function publishSnapshot() {
    if (await hasJsonlConversationFiles(chatsDir, conv.id)) {
      var stored = await readFullJsonlConversationUnlocked(chatsDir, conv.id, opts);
      sg.verifySnapshot(stored, conv, opts);
    } else {
      var legacy = path.join(chatsDir, fk.conversationFileKey(conv.id, chatsDir) + '.json');
      if (fs.existsSync(legacy)) sg.verifySnapshot(await readFullLegacyJsonConversation(legacy), conv, opts);
    }
    return await writeJsonlConversationStreamUnlocked(chatsDir, conv, iterateConversationMessages(), opts);
  }
  return await enqueueJsonlOperation(conv.id, publishSnapshot, chatsDir);
}

// Write a full jsonl_v1 conversation stream while caller already holds enqueueJsonlOperation(conv.id)
async function writeJsonlConversationStreamUnlocked(chatsDir, conv, messageStream, opts, writerHeld) {
  if (!writerHeld) {
    await rc.assertWritable(chatsDir, conv.id);
    async function writeUnderBlobLock() {
      return await writeJsonlConversationStreamUnlocked(chatsDir, conv, messageStream, opts, true);
    }
    return await wg.withGeneration(chatsDir, fk.conversationFileKey(conv.id, chatsDir), writeUnderBlobLock);
  }
  await tb.beginBlobStorageWrite();
  try {
    await fs.promises.mkdir(chatsDir, { recursive: true });
    var p = resolveJsonlPaths(chatsDir, conv.id);
    var tmpJsonlPath = buildTempPath(p.jsonlPath);
    var headObj = extractHeaderFromConversation(conv, conv.id);
    var indexBuilder = createPagedIndexBuilder(chatsDir, conv.id);
    var offset = 0;
    var expectedPayloadHash = cr.createHash('sha256');
    var maxSeq = Math.max(0, (Number(headObj._nextSeq) || 1) - 1);
    var previewMessages = [];

    var fh = await fs.promises.open(tmpJsonlPath, 'w');
    try {
      var chunkLines = [];
      var chunkBytes = 0;
      for await (var sourceMessage of messageStream) {
        var extRes = await tb.externalizeToolMessageBlobs(chatsDir, sourceMessage, opts);
        var storedMsg = extRes.message;
        if (storedMsg && typeof storedMsg.seq === 'number' && storedMsg.seq > maxSeq) {
          maxSeq = Math.floor(storedMsg.seq);
        }
        var lineStr = JSON.stringify(storedMsg) + '\n';
        var lineLen = Buffer.byteLength(lineStr, 'utf8');
        expectedPayloadHash.update(lineStr, 'utf8');
        await appendPagedIndexEntry(indexBuilder, buildIndexEntry(storedMsg, offset, lineLen, extRes.blobHashes));
        offset += lineLen;
        previewMessages.push(storedMsg);
        if (previewMessages.length > 25) previewMessages.shift();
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
      await fh.sync();
    } finally {
      await fh.close();
    }

    headObj = Object.assign(headObj, extractHeaderFromConversation(conv, conv.id));
    var expectedPayloadDigest = expectedPayloadHash.digest('hex');
    var actualPayloadDigest = await computeFileSha256(tmpJsonlPath);
    if (actualPayloadDigest !== expectedPayloadDigest) {
      await fs.promises.unlink(tmpJsonlPath);
      throw new Error('JSONL payload integrity verification failed for conversation ' + conv.id);
    }

    headObj._nextSeq = Math.max(Number(headObj._nextSeq) || 1, maxSeq + 1);
    await renameAtomicWithRetry(tmpJsonlPath, p.jsonlPath);

    var idxObj = await finalizePagedIndexBuilder(indexBuilder, { fileBytes: offset, deadBytes: 0 });
    var idxBytes = Buffer.byteLength(JSON.stringify(idxObj), 'utf8');
    var headBytes = await writeJsonAtomic(p.headPath, headObj);
    var totalSizeBytes = offset + idxBytes + headBytes;
    var preview = computePreviewFromMessages(previewMessages, conv.preview);
    var metaObj = buildMetaFromHeaderAndStats(headObj, indexBuilder.entryCount, totalSizeBytes, preview);
    await writeJsonAtomic(p.metaPath, metaObj);

    return {
      ok: true,
      storageFormat: JSONL_FORMAT_VERSION,
      messageCount: indexBuilder.entryCount,
      index: idxObj,
      jsonlBytes: offset,
      sizeBytes: totalSizeBytes,
      head: headObj,
      meta: metaObj
    };
  } finally {
    tb.endBlobStorageWrite();
  }
}

// Persist an async message stream without materializing the conversation's full messages array.
export async function writeJsonlConversationStream(chatsDir, conv, messageStream, opts) {
  if (!chatsDir || !conv || !conv.id || !messageStream || typeof messageStream[Symbol.asyncIterator] !== 'function') {
    return { ok: false, error: 'Missing chatsDir, conv.id, or async message stream' };
  }
  return await enqueueJsonlOperation(conv.id, async function executeFullJsonlWrite() {
    if (await hasJsonlConversationFiles(chatsDir, conv.id)) throw new Error('Stream migration would overwrite an existing conversation');
    return await writeJsonlConversationStreamUnlocked(chatsDir, conv, messageStream, opts);
  }, chatsDir);
}

// Atomically read, transform, and rewrite a jsonl_v1 conversation under one enqueueJsonlOperation lock
export async function transformFullJsonlConversation(chatsDir, convId, transformFn, opts) {
  if (!chatsDir || !convId || typeof transformFn !== 'function') {
    return { ok: false, updated: false };
  }
  return await enqueueJsonlOperation(convId, async function runLockedJsonlTransform() {
    if (!(await hasJsonlConversationFiles(chatsDir, convId))) {
      return { ok: false, updated: false, skippedMissing: true };
    }
    var existing = await readFullJsonlConversationUnlocked(chatsDir, convId, opts);
    if (!existing || !existing.id) {
      return { ok: false, updated: false, skippedMissing: true };
    }
    var nextConv = transformFn(existing);
    if (!nextConv || nextConv === existing) {
      return { ok: true, updated: false, conversation: existing };
    }
    if (nextConv.id !== convId) throw new Error('Conversation file identity mismatch');
    nextConv.revision = (Number(existing.revision) || 0) + 1;
    var nextMessages = Array.isArray(nextConv.messages) ? nextConv.messages : [];
    async function* iterateTransformedMessages() {
      for (var i = 0; i < nextMessages.length; i++) {
        yield nextMessages[i];
      }
    }
    await writeJsonlConversationStreamUnlocked(chatsDir, nextConv, iterateTransformedMessages(), opts);
    return { ok: true, updated: true, conversation: nextConv };
  }, chatsDir);
}

// Reclaim dead lines from .jsonl only when deadBytes exceed both 1 MB and 25% of fileBytes
async function vacuumJsonlIfNeeded(chatsDir, convId, headObj, idxObj) {
  if (!idxObj || idxObj.deadBytes <= VACUUM_MIN_DEAD_BYTES || idxObj.deadBytes <= idxObj.fileBytes * 0.25) {
    return idxObj;
  }
  var p = resolveJsonlPaths(chatsDir, convId);
  var tmpJsonl = buildTempPath(p.jsonlPath);
  var builder = createPagedIndexBuilder(chatsDir, convId);
  var nextOffset = 0;

  var fh = await fs.promises.open(tmpJsonl, 'w');
  try {
    for (var pageNumber = 0; pageNumber < idxObj.pages.length; pageNumber++) {
      var entries = await readPagedIndexPage(chatsDir, idxObj, pageNumber);
      for (var i = 0; i < entries.length; i++) {
        var parsed = await readEntriesFromJsonlFile(p.jsonlPath, [entries[i]]);
        var message = parsed[0];
        var lineStr = JSON.stringify(message) + '\n';
        var lineLen = Buffer.byteLength(lineStr, 'utf8');
        await fh.write(lineStr, null, 'utf8');
        await appendPagedIndexEntry(builder, buildIndexEntry(message, nextOffset, lineLen, tb.collectMessageBlobHashes(message)));
        nextOffset += lineLen;
      }
    }
  } finally {
    await fh.close();
  }

  await renameAtomicWithRetry(tmpJsonl, p.jsonlPath);
  return await finalizePagedIndexBuilder(builder, { fileBytes: nextOffset, deadBytes: 0 }, idxObj);
}

function isSafeStepIndexEntry(entry) {
  return Boolean(entry && !entry.grouped && !step.toolOnlyStep(entry) && (entry.u === 1 || entry.r === 'assistant' || entry.role === 'user' || entry.role === 'assistant'));
}

async function resolvePagedWindowSlice(chatsDir, index, opts) {
  var o = opts || {};
  var totalCount = Number(index.entryCount) || 0;
  var minMessages = (typeof o.minMessagesToWindow === 'number' && o.minMessagesToWindow >= 0) ? o.minMessagesToWindow : 60;
  var maxDirectBytes = (typeof o.maxDirectBytes === 'number' && o.maxDirectBytes >= 0) ? o.maxDirectBytes : 4194304;
  var allowStepSlice = Boolean(o.allowStepSlice || (typeof o.tailSteps === 'number' && o.tailSteps >= 1));
  var tailTurns = (typeof o.tailUserTurns === 'number' && o.tailUserTurns >= 1) ? Math.floor(o.tailUserTurns) : 20;
  var tailSteps = (typeof o.tailSteps === 'number' && o.tailSteps >= 1) ? Math.floor(o.tailSteps) : 36;
  var liveBytes = Number(index.liveBytes) || 0;
  var overDirectBytes = maxDirectBytes > 0 && liveBytes > maxDirectBytes;

  if (!o.forceWindow && totalCount <= minMessages && !overDirectBytes) {
    return { startIndex: 0, entries: await readPagedIndexRange(chatsDir, index, 0, totalCount) };
  }
  if (totalCount === 0) {
    return { startIndex: 0, entries: [] };
  }

  var startIndex = 0;
  if (allowStepSlice) {
    var goalIndex = Math.max(0, totalCount - tailSteps);
    startIndex = goalIndex;
    var tailEntries = await readPagedIndexRange(chatsDir, index, goalIndex, totalCount);
    var chosenLocal = -1;
    for (var i = 0; i < tailEntries.length; i++) {
      if (isSafeStepIndexEntry(tailEntries[i])) {
        chosenLocal = i;
        break;
      }
    }
    if (chosenLocal === -1) {
      for (var pageNumber = index.pages.length - 1; pageNumber >= 0 && chosenLocal === -1; pageNumber--) {
        var pageEntries = await readPagedIndexPage(chatsDir, index, pageNumber);
        for (var ri = pageEntries.length - 1; ri >= 0; ri--) {
          if (isSafeStepIndexEntry(pageEntries[ri])) {
            startIndex = pageNumber * index.pageSize + ri;
            chosenLocal = -2;
            break;
          }
        }
      }
    } else {
      startIndex += chosenLocal;
    }

    var steadyCap = (typeof o.steadyWindowMaxBytes === 'number' && o.steadyWindowMaxBytes > 0) ? o.steadyWindowMaxBytes : 6291456;
    if (overDirectBytes && maxDirectBytes > 0 && steadyCap > maxDirectBytes) steadyCap = maxDirectBytes;
    if (chosenLocal === -1) startIndex = 0;
    var selected = await readPagedIndexRange(chatsDir, index, startIndex, totalCount);
    var selectedBytes = 0;
    for (var bi = 0; bi < selected.length; bi++) selectedBytes += Number(selected[bi].l) || 0;
    while (selectedBytes > steadyCap && startIndex < totalCount - 1) {
      var nextSafeOffset = -1;
      for (var si = 1; si < selected.length; si++) {
        if (isSafeStepIndexEntry(selected[si])) {
          nextSafeOffset = si;
          break;
        }
      }
      if (nextSafeOffset === -1) break;
      for (var drop = 0; drop < nextSafeOffset; drop++) selectedBytes -= Number(selected[drop].l) || 0;
      startIndex += nextSafeOffset;
      selected = selected.slice(nextSafeOffset);
    }
    return { startIndex: startIndex, entries: selected };
  }

  var boundaryCount = 0;
  for (var pn = index.pages.length - 1; pn >= 0; pn--) {
    var page = index.pages[pn];
    if (boundaryCount + (Number(page.userBoundaryCount) || 0) < tailTurns) {
      boundaryCount += Number(page.userBoundaryCount) || 0;
      continue;
    }
    var pageEntriesForBoundary = await readPagedIndexPage(chatsDir, index, pn);
    for (var ui = pageEntriesForBoundary.length - 1; ui >= 0; ui--) {
      if (pageEntriesForBoundary[ui].u === 1) {
        boundaryCount++;
        if (boundaryCount === tailTurns) {
          startIndex = pn * index.pageSize + ui;
          break;
        }
      }
    }
    break;
  }
  return {
    startIndex: startIndex,
    entries: await readPagedIndexRange(chatsDir, index, startIndex, totalCount)
  };
}

// Read only the trailing window of a jsonl_v1 conversation while caller already holds enqueueJsonlOperation(convId)
async function readJsonlWindowUnlocked(chatsDir, convId, opts) {
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  windowPages.set(state.index, null);
  var totalCount = state.index.entryCount;
  var windowSlice = await resolvePagedWindowSlice(chatsDir, state.index, opts);
  var sliceStartIdx = windowSlice.startIndex;
  var targetEntries = windowSlice.entries;
  var msgs = await readEntriesFromJsonlFile(state.paths.jsonlPath, targetEntries);
  await hw.hydrateWindowFields(chatsDir, msgs);

  var isWindowed = sliceStartIdx > 0;
  var startSeq = (targetEntries[0] && typeof targetEntries[0].s === 'number') ? targetEntries[0].s : 0;
  var endEntries = totalCount > 0 ? await readPagedIndexRange(chatsDir, state.index, totalCount - 1, totalCount) : [];
  var lastIdx = totalCount > 0 ? totalCount - 1 : 0;
  var endSeq = (endEntries[0] && typeof endEntries[0].s === 'number') ? endEntries[0].s : 0;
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

// Read only the trailing window of a jsonl_v1 conversation cleanly in O(window) bytes
export async function readJsonlWindow(chatsDir, convId, opts) {
  async function executeWindowRead() {
    return await runWithIdxPageRetry(chatsDir, convId, async function attemptWindowRead() {
      return await readJsonlWindowUnlocked(chatsDir, convId, opts);
    });
  }
  return await enqueueJsonlOperation(convId, executeWindowRead, chatsDir);
}

// Read preceding N turns or steps strictly from .jsonl byte offsets for backward scrolling
async function findIndexAnchor(chatsDir, index, targetSeq, fallbackIndex, newer) {
  var totalCount = index.entryCount;
  var target = Number(targetSeq) || 0;
  var hint = Number.isFinite(Number(fallbackIndex)) ? Math.floor(Number(fallbackIndex)) : -1;
  if (hint >= 0 && hint < totalCount) {
    var hinted = await readPagedIndexRange(chatsDir, index, hint, hint + 1);
    if (hinted[0] && (target <= 0 || hinted[0].s === target)) return newer ? hint + 1 : hint;
  } else if (hint === totalCount && !newer) {
    return hint;
  }
  var firstPassing = -1;
  var lastExact = -1;
  for (var pageNumber = 0; pageNumber < index.pages.length; pageNumber++) {
    var entries = await readPagedIndexPage(chatsDir, index, pageNumber);
    var pageStart = pageNumber * index.pageSize;
    for (var i = 0; i < entries.length; i++) {
      var seq = Number(entries[i] && entries[i].s) || 0;
      if (target > 0 && seq === target) lastExact = pageStart + i;
      if (firstPassing === -1 && target > 0 && (newer ? seq > target : seq >= target)) {
        firstPassing = pageStart + i;
      }
    }
  }
  if (lastExact !== -1) return newer ? lastExact + 1 : lastExact;
  if (hint >= 0 && hint <= totalCount) return newer ? Math.min(totalCount, hint + 1) : hint;
  if (firstPassing !== -1) return firstPassing;
  return newer ? 0 : totalCount;
}

async function findPreviousSafeIndex(chatsDir, index, fromIndex) {
  var end = Math.min(index.entryCount - 1, Math.floor(fromIndex));
  if (end < 0) return 0;
  var firstPage = Math.floor(end / index.pageSize);
  for (var pageNumber = firstPage; pageNumber >= 0; pageNumber--) {
    var entries = await readPagedIndexPage(chatsDir, index, pageNumber);
    var pageStart = pageNumber * index.pageSize;
    var localEnd = Math.min(entries.length - 1, end - pageStart);
    for (var i = localEnd; i >= 0; i--) {
      if (isSafeStepIndexEntry(entries[i])) return pageStart + i;
    }
  }
  return 0;
}

async function findNextSafeIndex(chatsDir, index, fromIndex) {
  var start = Math.max(0, Math.floor(fromIndex));
  for (var pageNumber = Math.floor(start / index.pageSize); pageNumber < index.pages.length; pageNumber++) {
    var entries = await readPagedIndexPage(chatsDir, index, pageNumber);
    var pageStart = pageNumber * index.pageSize;
    var localStart = Math.max(0, start - pageStart);
    for (var i = localStart; i < entries.length; i++) {
      if (isSafeStepIndexEntry(entries[i])) return pageStart + i;
    }
  }
  return index.entryCount;
}

async function extractOlderJsonlWindowUnlocked(chatsDir, convId, opts) {
  var o = opts || {};
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  windowPages.set(state.index, null);
  var totalCount = state.index.entryCount;
  if (totalCount === 0) {
    return { revision: Number(state.head.revision) || 0, olderMessages: [], windowStartIndex: 0, windowStartSeq: 0, hasMoreOlder: false, totalMessageCount: 0 };
  }

  var anchorIdx = await findIndexAnchor(chatsDir, state.index, o.beforeSeq, o.windowStartIndex, false);

  if (anchorIdx <= 0) {
    var firstEntry = await readPagedIndexRange(chatsDir, state.index, 0, 1);
    var topSeq = (firstEntry[0] && typeof firstEntry[0].s === 'number') ? firstEntry[0].s : 0;
    return { revision: Number(state.head.revision) || 0, olderMessages: [], windowStartIndex: 0, windowStartSeq: topSeq, hasMoreOlder: false, totalMessageCount: totalCount };
  }

  var newStartIdx = 0;
  if (!o.loadAll) {
    var useSteps = Boolean(o.allowStepSlice || (typeof o.maxSteps === 'number' && o.maxSteps >= 1));
    if (useSteps) {
      var maxSteps = (typeof o.maxSteps === 'number' && o.maxSteps >= 1) ? Math.floor(o.maxSteps) : 18;
      var goalIdx = Math.max(0, anchorIdx - maxSteps);
      newStartIdx = await findPreviousSafeIndex(chatsDir, state.index, goalIdx);
    } else {
      var maxTurns = (typeof o.maxTurns === 'number' && o.maxTurns >= 1) ? Math.floor(o.maxTurns) : 20;
      var turnsFound = 0;
      for (var pageNumber = Math.floor(Math.max(0, anchorIdx - 1) / state.index.pageSize); pageNumber >= 0 && turnsFound < maxTurns; pageNumber--) {
        var pageEntries = await readPagedIndexPage(chatsDir, state.index, pageNumber);
        var pageStart = pageNumber * state.index.pageSize;
        var localEnd = Math.min(pageEntries.length - 1, anchorIdx - 1 - pageStart);
        for (var ti = localEnd; ti >= 0; ti--) {
          if (pageEntries[ti] && pageEntries[ti].u === 1) {
            turnsFound++;
            newStartIdx = pageStart + ti;
            if (turnsFound === maxTurns) break;
          }
        }
      }
    }
  }

  var olderEntries = await readPagedIndexRange(chatsDir, state.index, newStartIdx, anchorIdx);
  var olderMessages = await readEntriesFromJsonlFile(state.paths.jsonlPath, olderEntries);
  await hw.hydrateWindowFields(chatsDir, olderMessages);
  var startEntry = olderEntries[0] || (await readPagedIndexRange(chatsDir, state.index, newStartIdx, newStartIdx + 1))[0];
  var nextStartSeq = (startEntry && typeof startEntry.s === 'number') ? startEntry.s : 0;

  return {
    revision: Number(state.head.revision) || 0,
    olderMessages: olderMessages,
    windowStartIndex: newStartIdx,
    windowStartSeq: nextStartSeq,
    hasMoreOlder: newStartIdx > 0,
    totalMessageCount: totalCount
  };
}

export async function extractOlderJsonlWindow(chatsDir, convId, opts) {
  async function executeOlderRead() {
    return await runWithIdxPageRetry(chatsDir, convId, async function attemptOlderRead() {
      return await extractOlderJsonlWindowUnlocked(chatsDir, convId, opts);
    });
  }
  return await enqueueJsonlOperation(convId, executeOlderRead, chatsDir);
}

// Read newer N steps strictly from .jsonl byte offsets or jump directly to the trailing window
async function extractNewerJsonlWindowUnlocked(chatsDir, convId, opts) {
  var o = opts || {};
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  windowPages.set(state.index, null);
  var totalCount = state.index.entryCount;
  if (totalCount === 0) {
    return {
      revision: Number(state.head.revision) || 0,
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
    var winRes = await readJsonlWindowUnlocked(chatsDir, convId, Object.assign({ allowStepSlice: true }, o));
    var wConv = winRes.conversation;
    var lastEntry = await readPagedIndexRange(chatsDir, state.index, totalCount - 1, totalCount);
    return {
      revision: Number(state.head.revision) || 0,
      newerMessages: wConv.messages || [],
      windowStartIndex: wConv.windowStartIndex || 0,
      windowStartSeq: wConv.windowStartSeq || 0,
      windowEndIndex: totalCount - 1,
      windowEndSeq: (lastEntry[0] && typeof lastEntry[0].s === 'number') ? lastEntry[0].s : 0,
      hasMoreOlder: Boolean(wConv.hasMoreOlder),
      hasMoreNewer: false,
      totalMessageCount: totalCount,
      jumpToLatest: true
    };
  }

  var anchorEndExclusive = await findIndexAnchor(chatsDir, state.index, o.afterSeq, o.windowEndIndex, true);

  if (anchorEndExclusive >= totalCount) {
    var lastDone = await readPagedIndexRange(chatsDir, state.index, totalCount - 1, totalCount);
    var endSeqDone = (lastDone[0] && typeof lastDone[0].s === 'number') ? lastDone[0].s : 0;
    return {
      revision: Number(state.head.revision) || 0,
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
    var safeIndex = await findNextSafeIndex(chatsDir, state.index, nextEndExclusive);
    nextEndExclusive = safeIndex;
  }

  var newerEntries = await readPagedIndexRange(chatsDir, state.index, anchorEndExclusive, nextEndExclusive);
  var newerMessages = await readEntriesFromJsonlFile(state.paths.jsonlPath, newerEntries);
  await hw.hydrateWindowFields(chatsDir, newerMessages);
  var lastIdx = nextEndExclusive - 1;
  var lastAdded = newerEntries.length > 0 ? newerEntries[newerEntries.length - 1] : null;
  var nextEndSeq = (lastAdded && typeof lastAdded.s === 'number') ? lastAdded.s : 0;

  return {
    revision: Number(state.head.revision) || 0,
    newerMessages: newerMessages,
    windowEndIndex: lastIdx,
    windowEndSeq: nextEndSeq,
    hasMoreNewer: nextEndExclusive < totalCount,
    totalMessageCount: totalCount,
    jumpToLatest: false
  };
}

export async function extractNewerJsonlWindow(chatsDir, convId, opts) {
  async function executeNewerRead() {
    return await runWithIdxPageRetry(chatsDir, convId, async function attemptNewerRead() {
      return await extractNewerJsonlWindowUnlocked(chatsDir, convId, opts);
    });
  }
  return await enqueueJsonlOperation(convId, executeNewerRead, chatsDir);
}

async function findTailStartIndex(chatsDir, index, afterSeq) {
  var cutSeq = Number(afterSeq) || 0;
  for (var pageNumber = index.pages.length - 1; pageNumber >= 0; pageNumber--) {
    var entries = await readPagedIndexPage(chatsDir, index, pageNumber);
    for (var i = entries.length - 1; i >= 0; i--) {
      var seq = Number(entries[i] && entries[i].s) || 0;
      if (!(seq > cutSeq || seq <= 0)) {
        return Math.min(index.entryCount, pageNumber * index.pageSize + i + 1);
      }
    }
  }
  return 0;
}

async function readSelectedJsonlMessages(chatsDir, jsonlPath, index, opts) {
  var o = opts || {};
  var afterSeq = Number(o.afterSeq) || 0;
  var includes = Object.create(null);
  var hasIncludes = false;
  if (Array.isArray(o.includeSeqs)) {
    for (var i = 0; i < o.includeSeqs.length; i++) {
      var includeSeq = Number(o.includeSeqs[i]) || 0;
      if (includeSeq > 0) {
        includes[includeSeq] = true;
        hasIncludes = true;
      }
    }
  }
  var tailStart = (afterSeq <= 0 && !hasIncludes)
    ? 0
    : await findTailStartIndex(chatsDir, index, afterSeq);
  if (tailStart > 0) {
    while (tailStart < index.entryCount) {
      var firstTail = await readPagedIndexRange(chatsDir, index, tailStart, tailStart + 1);
      if (!firstTail[0] || firstTail[0].r !== 'tool') break;
      tailStart--;
    }
  }

  var messages = [];
  for (var pageNumber = 0; pageNumber < index.pages.length; pageNumber++) {
    var pageEntries = await readPagedIndexPage(chatsDir, index, pageNumber);
    var pageStart = pageNumber * index.pageSize;
    var selected = [];
    for (var entryIndex = 0; entryIndex < pageEntries.length; entryIndex++) {
      var globalIndex = pageStart + entryIndex;
      var entry = pageEntries[entryIndex];
      if (globalIndex >= tailStart || (globalIndex < tailStart && hasIncludes && includes[entry.s])) {
        selected.push(entry);
      }
    }
    if (selected.length > 0) {
      var pageMessages = await hydrateMessagesSliceFromEntries(chatsDir, jsonlPath, selected, o);
      for (var mi = 0; mi < pageMessages.length; mi++) messages.push(pageMessages[mi]);
    }
  }
  return messages;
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
  async function executeTailRead() {
    return await runWithIdxPageRetry(chatsDir, convId, async function attemptTailRead() {
      var o = opts || {};
      var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
      var finalMessages = await readSelectedJsonlMessages(chatsDir, state.paths.jsonlPath, state.index, o);
      return Object.assign({}, state.head, {
        messages: finalMessages,
        storageFormat: JSONL_FORMAT_VERSION,
        totalMessageCount: state.index.entryCount,
        tailHydratedFromSeq: Number(o.afterSeq) || 0
      });
    });
  }
  return await enqueueJsonlOperation(convId, executeTailRead, chatsDir);
}

// Locate and hydrate a single stored tool message on disk in O(1) .jsonl seek via .idx.json
export async function readSingleJsonlMessageBySeqOrCallId(chatsDir, convId, opts) {
  async function executeSingleMsgRead() {
    return await runWithIdxPageRetry(chatsDir, convId, async function attemptSingleMsgRead() {
      var o = opts || {};
      var seqNum = (typeof o.seq === 'number' && Number.isFinite(o.seq)) ? Math.floor(o.seq) : 0;
      var targetCallId = o.toolCallId ? String(o.toolCallId) : '';
      var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
      var picked = null;
      var ambiguous = false;
      var matchCount = 0;

      if (seqNum > 0) {
        for (var seqPage = 0; seqPage < state.index.pages.length && !picked; seqPage++) {
          var seqEntries = await readPagedIndexPage(chatsDir, state.index, seqPage);
          for (var seqItem = 0; seqItem < seqEntries.length; seqItem++) {
            var seqEntry = seqEntries[seqItem];
            if (seqEntry && seqEntry.s === seqNum && (!seqEntry.r || seqEntry.r === (o.assistant ? 'assistant' : 'tool'))) {
              picked = seqEntry;
              matchCount = 1;
              break;
            }
          }
        }
      }
      if (!picked && targetCallId) {
        for (var callPage = 0; callPage < state.index.pages.length; callPage++) {
          var callEntries = await readPagedIndexPage(chatsDir, state.index, callPage);
          for (var callItem = 0; callItem < callEntries.length; callItem++) {
            var callEntry = callEntries[callItem];
            if (callEntry && callEntry.tc === targetCallId) {
              picked = callEntry;
              matchCount++;
            }
          }
        }
        ambiguous = matchCount > 1;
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
    });
  }
  return await enqueueJsonlOperation(convId, executeSingleMsgRead, chatsDir);
}

// Stream full jsonl_v1 conversation cleanly into memory while caller already holds enqueueJsonlOperation(convId)
async function readFullJsonlConversationUnlocked(chatsDir, convId, opts) {
  var o = opts || {};
  var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
  var finalMessages = await readSelectedJsonlMessages(chatsDir, state.paths.jsonlPath, state.index, o);

  return Object.assign({}, state.head, {
    messages: finalMessages,
    storageFormat: JSONL_FORMAT_VERSION
  });
}

// Stream full jsonl_v1 conversation cleanly into memory (optionally restoring >64 KB tool blobs)
export async function readFullJsonlConversation(chatsDir, convId, opts) {
  async function executeFullRead() {
    return await runWithIdxPageRetry(chatsDir, convId, async function attemptFullRead() {
      return await readFullJsonlConversationUnlocked(chatsDir, convId, opts);
    });
  }
  return await enqueueJsonlOperation(convId, executeFullRead, chatsDir);
}

// Update only .head.json and .meta.json for a fast rename without scanning .jsonl messages
export async function patchJsonlTitle(chatsDir, convId, newTitle) {
  async function publishTitle() {
    return wg.withGeneration(chatsDir, fk.conversationFileKey(convId, chatsDir), runJsonlRename);
  }
  return await enqueueJsonlOperation(convId, publishTitle, chatsDir);
  async function runJsonlRename() {
    var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
    var nextHead = Object.assign({}, state.head, {
      revision: (Number(state.head.revision) || 0) + 1,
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
      state.index.entryCount,
      state.index.fileBytes,
      (existingMeta && existingMeta.preview) || 'New Chat'
    );
    await writeJsonAtomic(state.paths.headPath, nextHead);
    await writeJsonAtomic(state.paths.metaPath, nextMeta);
    return { ok: true, head: nextHead, meta: nextMeta };
  }
}

// Apply an O(delta) append, in-place revision upsert, or truncateFromSeq cleanly under per-chat lock
export async function applyDeltaToJsonlConversation(chatsDir, convId, delta, applyDeltaFn, opts) {
  async function lockDeltaPublication() {
    return await wg.withGeneration(chatsDir, fk.conversationFileKey(convId, chatsDir), runJsonlDelta);
  }
  return await enqueueJsonlOperation(convId, lockDeltaPublication, chatsDir);

  async function runJsonlDelta() {
    await tb.beginBlobStorageWrite();
    try {
      var state = await readOrRebuildHeadAndIndex(chatsDir, convId);
      var p = state.paths;
      var headObj = Object.assign({}, state.head);
      var index = state.index;

      var d = Object.assign({}, delta);
      var cutoffSeq = (typeof d.truncateFromSeq === 'number' && Number.isFinite(d.truncateFromSeq) && d.truncateFromSeq > 0)
        ? Math.floor(d.truncateFromSeq)
        : 0;

      var rawUpserts = Array.isArray(d.upsertMessages) ? d.upsertMessages : [];
      var wantedSeqs = Object.create(null);
      var wantedMsgIds = Object.create(null);
      var wantedToolCallIds = Object.create(null);
      for (var ui = 0; ui < rawUpserts.length; ui++) {
        var up = rawUpserts[ui];
        if (!up || typeof up !== 'object') continue;
        if (typeof up.seq === 'number' && Number.isFinite(up.seq) && up.seq > 0) {
          wantedSeqs[Math.floor(up.seq)] = true;
        }
        if (typeof up.msgId === 'string' && up.msgId) {
          wantedMsgIds[up.msgId] = true;
        }
        if (up.role === 'tool' && typeof up.tool_call_id === 'string' && up.tool_call_id) {
          wantedToolCallIds[up.tool_call_id] = true;
        }
      }

      // Keep lookup maps bounded to IDs in this delta rather than duplicating every index entry.
      var idxBySeq = Object.create(null);
      var idxByMsgId = Object.create(null);
      var idxByToolCallId = Object.create(null);
      var highestSeqInIdx = Math.max(0, (Number(headObj._nextSeq) || 1) - 1);
      var didTruncate = false;
      var retainedBeforeCutoff = 0;
      var deadBytes = Number(index.deadBytes) || 0;
      var globalIndex = 0;
      var seqs = Object.keys(wantedSeqs);
      var ids = Object.keys(wantedMsgIds).concat(Object.keys(wantedToolCallIds));

      for (var pageNumber = 0; pageNumber < index.pages.length; pageNumber++) {
        var descriptor = index.pages[pageNumber];
        if (!cutoffSeq && !ix.mayMatch(descriptor, seqs, ids)) {
          highestSeqInIdx = Math.max(highestSeqInIdx, descriptor.maxSeq);
          globalIndex += descriptor.count;
          continue;
        }
        var pageEntries = await readPagedIndexPage(chatsDir, index, pageNumber);
        for (var ei = 0; ei < pageEntries.length; ei++) {
          var ent = pageEntries[ei];
          var isTruncated = Boolean(cutoffSeq > 0 && ent && ent.s >= cutoffSeq);
          if (isTruncated) {
            didTruncate = true;
            deadBytes += Number(ent.l) || 0;
            globalIndex++;
            continue;
          }
          if (ent) {
            if (cutoffSeq > 0) retainedBeforeCutoff++;
            if (ent.s > highestSeqInIdx) highestSeqInIdx = ent.s;
            var candidate = { position: globalIndex, entry: ent };
            if (ent.s > 0 && wantedSeqs[ent.s]) idxBySeq[ent.s] = candidate;
            if (ent.id && wantedMsgIds[ent.id]) idxByMsgId[ent.id] = candidate;
            if (ent.r === 'tool' && ent.tc && wantedToolCallIds[ent.tc]) idxByToolCallId[ent.tc] = candidate;
          }
          globalIndex++;
        }
      }

      var matchedEntries = [];
      var seenMatchedPos = Object.create(null);
      var idxBundle = { bySeq: idxBySeq, byMsgId: idxByMsgId, byToolCallId: idxByToolCallId };
      for (var ui = 0; ui < rawUpserts.length; ui++) {
        var up = rawUpserts[ui];
        if (!up || typeof up !== 'object') continue;
        var matchRes = rdm.resolveDeltaMessageMatch(idxBundle, up);
        var match = matchRes.matched || null;
        if (!match && matchRes.conflict) {
          var uSeq = (typeof up.seq === 'number' && Number.isFinite(up.seq) && up.seq > 0) ? Math.floor(up.seq) : 0;
          match = (uSeq > 0 && idxBySeq[uSeq]) || (up.msgId && idxByMsgId[up.msgId]) || null;
        }
        if (match && !seenMatchedPos[match.position]) {
          seenMatchedPos[match.position] = true;
          matchedEntries.push(match);
        }
      }

      if (rv.checkRevision(headObj, d, matchedEntries.length)) {
        return { duplicate: true, head: headObj, index, seqAssigns: [], conflicts: [], totalMessageCount: index.entryCount };
      }
      var matchedIdxEntries = matchedEntries.map(function mapMatchedEntry(item) { return item.entry; });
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
      if (applied.conflicts?.length) {
        return { head: headObj, index, seqAssigns: [], conflicts: applied.conflicts, totalMessageCount: index.entryCount };
      }
      rv.advanceRevision(nextHead, headObj, d);
      var resultingMsgs = Array.isArray(applied.conversation.messages) ? applied.conversation.messages : [];

      // Rewinds publish a verified snapshot. Retired records must never reappear on rebuild.
      if (didTruncate) {
        cds.clearInvalidatedCheckpoints(nextHead, cutoffSeq, retainedBeforeCutoff);
        var replacements = new Map();
        var additions = [];
        for (var updated of resultingMsgs) {
          var hit = rdm.resolveDeltaMessageMatch(idxBundle, updated);
          if (hit.matched) replacements.set(hit.matched.position, updated);
          else if (!hit.conflict) additions.push(updated);
        }
        // Stream one page at a time into the verified replacement file.
        async function* retainedMessages() {
          var position = 0;
          for (var pn = 0; pn < index.pages.length; pn++) {
            var entries = await readPagedIndexPage(chatsDir, index, pn);
            var records = await readEntriesFromJsonlFile(p.jsonlPath, entries);
            for (var ri = 0; ri < entries.length; ri++, position++) {
              if (entries[ri].s < cutoffSeq) yield replacements.get(position) || records[ri];
            }
          }
          yield* additions;
        }
        var rewritten = await writeJsonlConversationStreamUnlocked(chatsDir, nextHead, retainedMessages(), opts, true);
        return Object.assign(rewritten, { totalMessageCount: rewritten.messageCount, conflicts: applied.conflicts || [], seqAssigns: applied.seqAssigns });
      }
      var linesToAppend = [];
      var appendOffset = index.fileBytes;
      if (resultingMsgs.length && await jt.needsSeparator(p.jsonlPath, appendOffset)) {
        linesToAppend.push('\n');
        appendOffset++;
      }
      var replacementEntries = Object.create(null);
      var appendedEntries = [];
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
        if (tailMsgsForPreview.length < 25) {
          tailMsgsForPreview.push(storedMsg);
        } else {
          tailMsgsForPreview.shift();
          tailMsgsForPreview.push(storedMsg);
        }

        var replaceRes = rdm.resolveDeltaMessageMatch(idxBundle, resMsg);
        var existingMatch = (!replaceRes.conflict && replaceRes.matched) ? replaceRes.matched : null;
        if (existingMatch) {
          replacementEntries[existingMatch.position] = entryRec;
        } else if (!replaceRes.conflict) {
          appendedEntries.push(entryRec);
        }
      }

      if (linesToAppend.length > 0) {
        await fs.promises.appendFile(p.jsonlPath, linesToAppend.join(''), { encoding: 'utf8', flush: true });
      }

      var generation = createPagedIndexBuilder(chatsDir, convId).generation;
      var nextPages = [];
      var nextEntryCount = 0;
      var nextLiveBytes = 0;
      {
        nextPages = index.pages.slice();
        nextEntryCount = index.entryCount;
        nextLiveBytes = Number(index.liveBytes) || 0;
        var replacementPositions = Object.keys(replacementEntries);
        var changedPageNumbers = Object.create(null);
        for (var rp = 0; rp < replacementPositions.length; rp++) {
          changedPageNumbers[Math.floor(Number(replacementPositions[rp]) / index.pageSize)] = true;
        }
        for (var changedPageKey in changedPageNumbers) {
          if (!Object.prototype.hasOwnProperty.call(changedPageNumbers, changedPageKey)) continue;
          var changedPageNumber = Number(changedPageKey);
          var changedEntries = await readPagedIndexPage(chatsDir, index, changedPageNumber);
          var pageStart = changedPageNumber * index.pageSize;
          for (var ci = 0; ci < changedEntries.length; ci++) {
            var changedPosition = pageStart + ci;
            if (!Object.prototype.hasOwnProperty.call(replacementEntries, changedPosition)) continue;
            var oldEntry = changedEntries[ci];
            var newEntry = replacementEntries[changedPosition];
            deadBytes += Number(oldEntry.l) || 0;
            nextLiveBytes += (Number(newEntry.l) || 0) - (Number(oldEntry.l) || 0);
            changedEntries[ci] = newEntry;
          }
          nextPages[changedPageNumber] = await writePagedIndexPage(
            chatsDir,
            p.safeId,
            generation,
            changedPageNumber,
            changedEntries
          );
        }

        // Write each affected page once, even for a large burst of new messages.
        var cursor = 0;
        while (cursor < appendedEntries.length) {
          var lastPage = nextPages[nextPages.length - 1];
          var partial = lastPage && lastPage.count < INDEX_PAGE_SIZE;
          var targetPage = partial ? nextPages.length - 1 : nextPages.length;
          var pending = partial
            ? await readPagedIndexPage(chatsDir, Object.assign({}, index, { pages: nextPages }), targetPage)
            : [];
          while (cursor < appendedEntries.length && pending.length < INDEX_PAGE_SIZE) {
            var appended = appendedEntries[cursor++];
            pending.push(appended);
            nextEntryCount++;
            nextLiveBytes += Number(appended.l) || 0;
          }
          nextPages[targetPage] = await writePagedIndexPage(chatsDir, p.safeId, generation, targetPage, pending);
        }
      }

      var nextFileBytes = appendOffset;
      var idxObj = await commitPagedIndexManifest(
        chatsDir,
        p.safeId,
        convId,
        generation,
        nextPages,
        { fileBytes: nextFileBytes, deadBytes: deadBytes },
        nextEntryCount,
        nextLiveBytes
      );
      idxObj = await vacuumJsonlIfNeeded(chatsDir, convId, nextHead, idxObj);

      var existingMeta = null;
      try {
        existingMeta = JSON.parse(await fs.promises.readFile(p.metaPath, 'utf8'));
      } catch (metaReadErr) {
        console.debug('[JSONL] Meta rebuild note during delta:', metaReadErr ? metaReadErr.message : metaReadErr);
      }
      var previewText = computePreviewFromMessages(tailMsgsForPreview, existingMeta && existingMeta.preview);
      await writeJsonAtomic(p.headPath, nextHead);
      var metaObj = buildMetaFromHeaderAndStats(nextHead, idxObj.entryCount, idxObj.fileBytes, previewText);
      await writeJsonAtomic(p.metaPath, metaObj);

      return {
        ok: true,
        head: nextHead,
        meta: metaObj,
        index: idxObj,
        seqAssigns: applied.seqAssigns,
        conflicts: Array.isArray(applied.conflicts) ? applied.conflicts : [],
        totalMessageCount: idxObj.entryCount
      };
    } finally {
      tb.endBlobStorageWrite();
    }
  }
}

// Compute fast O(1) snapshot fingerprint for _knownJsonByScope without reading .jsonl body
export async function computeJsonlHeadFingerprint(chatsDir, convId) {
  async function executeFingerprintRead() {
    try {
      return await runWithIdxPageRetry(chatsDir, convId, async function attemptFingerprintRead() {
        var p = resolveJsonlPaths(chatsDir, convId);
        var headRaw = await fs.promises.readFile(p.headPath, 'utf8');
        var jsonlStat = await fs.promises.stat(p.jsonlPath);
        var idxObj = await readJsonlIndexManifest(chatsDir, convId, jsonlStat);
        if (!idxObj) idxObj = await rebuildJsonlIndexFromDisk(chatsDir, convId);
        var lastEntryList = idxObj.entryCount > 0
          ? await readPagedIndexRange(chatsDir, idxObj, idxObj.entryCount - 1, idxObj.entryCount)
          : [];
        var lastEntry = lastEntryList[0] || null;
        return headRaw + '|len:' + idxObj.entryCount + '|last:' + (lastEntry ? (lastEntry.s + ':' + lastEntry.o) : '0');
      });
    } catch (err) {
      return '';
    }
  }
  return await enqueueJsonlOperation(convId, executeFingerprintRead, chatsDir);
}
