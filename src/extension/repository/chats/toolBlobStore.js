// toolBlobStore.js
// Stores and restores content-addressed >64 KB tool text outputs cleanly under chats/blobs/.
// Pure functions, traditional function declarations only.

import * as gb from './locking/storageBarrier.js';
import * as mf from './blobs/messageFields.js';
import * as fs from 'fs';
import * as path from 'path';
import * as rl from 'node:readline';
import * as cr from 'node:crypto';

// ==========================================
// CONTENT-ADDRESSED TOOL OUTPUT BLOB STORE
// ==========================================

export var EXTERNAL_BLOB_MIN_BYTES = 65536; // 64 KB
export var BLOB_PREVIEW_CHARS = 1024;
var _tmpBlobCounter = 0;
var _activeBlobWriters = 0;
var _blobGcActive = false;
var _blobWriteWaiters = [];
var _blobGcWaiters = [];
var _blobWriterDrainWaiters = [];

export function resolveBlobsDir(chatsDir) {
  if (!chatsDir) return '';
  return path.join(chatsDir, 'blobs');
}

// Keep blob collection exclusive with conversation payload writes while allowing writers to run concurrently.
export async function beginBlobStorageWrite() {
  while (_blobGcActive) {
    await new Promise(function waitForBlobGc(resolve) {
      _blobWriteWaiters.push(resolve);
    });
  }
  _activeBlobWriters += 1;
}

export function endBlobStorageWrite() {
  _activeBlobWriters = Math.max(0, _activeBlobWriters - 1);
  if (_activeBlobWriters === 0) {
    var waiters = _blobWriterDrainWaiters;
    _blobWriterDrainWaiters = [];
    for (var i = 0; i < waiters.length; i++) {
      waiters[i]();
    }
  }
}

async function beginBlobStorageGc() {
  while (_blobGcActive) {
    await new Promise(function waitForBlobGcTurn(resolve) {
      _blobGcWaiters.push(resolve);
    });
  }
  _blobGcActive = true;
  if (_activeBlobWriters > 0) {
    await new Promise(function waitForBlobWriters(resolve) {
      _blobWriterDrainWaiters.push(resolve);
    });
  }
}

function endBlobStorageGc() {
  _blobGcActive = false;
  var writeWaiters = _blobWriteWaiters;
  var gcWaiters = _blobGcWaiters;
  _blobWriteWaiters = [];
  _blobGcWaiters = [];
  for (var wi = 0; wi < writeWaiters.length; wi++) {
    writeWaiters[wi]();
  }
  for (var gi = 0; gi < gcWaiters.length; gi++) {
    gcWaiters[gi]();
  }
}

function isValidBlobHash(hash) {
  return typeof hash === 'string' && /^[a-f0-9]{16,128}$/i.test(hash);
}

function isVisualOrInlineProtectedText(text) {
  if (typeof text !== 'string') return false;
  return text.indexOf('![') !== -1 || text.indexOf('data:image/') !== -1;
}

// Compute SHA-256 hex digest of UTF-8 text
export function computeTextSha256(text) {
  return cr.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

// Write raw UTF-8 text atomically to chats/blobs/<hash>.txt with deduplication
export async function writeToolTextBlob(chatsDir, rawText) {
  var text = typeof rawText === 'string' ? rawText : String(rawText || '');
  var blobsDir = resolveBlobsDir(chatsDir);
  if (!blobsDir) {
    return { ok: false, error: 'Missing chatsDir for blob store' };
  }
  var hash = computeTextSha256(text);
  var byteLength = Buffer.byteLength(text, 'utf8');
  var blobPath = path.join(blobsDir, hash + '.txt');

  try {
    var existingStat = await fs.promises.stat(blobPath);
    if (existingStat && existingStat.size === byteLength) {
      var existingHash = await computeFileSha256(blobPath);
      if (existingHash === hash) {
        return { ok: true, hash: hash, byteLength: byteLength, deduplicated: true };
      }
    }
  } catch (statErr) {
    if (statErr && statErr.code !== 'ENOENT') {
      console.debug('[BLOB] Stat notice for ' + hash + ':', statErr ? statErr.message : statErr);
    }
  }

  await fs.promises.mkdir(blobsDir, { recursive: true });
  _tmpBlobCounter += 1;
  var tmpPath = blobPath + '.tmp.' + process.pid + '.' + _tmpBlobCounter;
  try {
    await fs.promises.writeFile(tmpPath, text, { encoding: 'utf8', flush: true });
    if (await computeFileSha256(tmpPath) !== hash) throw new Error('Blob verification failed before publication');
    await fs.promises.rename(tmpPath, blobPath);
    return { ok: true, hash: hash, byteLength: byteLength, deduplicated: false };
  } catch (writeErr) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch (cleanErr) {
      console.debug('[BLOB] Temp cleanup note for ' + hash + ':', cleanErr ? cleanErr.message : cleanErr);
    }
    return { ok: false, hash: hash, error: writeErr ? writeErr.message : 'Blob write failed' };
  }
}

// Hash a blob incrementally so integrity checks do not duplicate large tool outputs in memory.
async function computeFileSha256(filePath) {
  var hash = cr.createHash('sha256');
  var stream = fs.createReadStream(filePath, { highWaterMark: 65536 });
  for await (var chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

// Read external tool text blobs and reject content that does not match its content-addressed name.
export async function readToolTextBlob(chatsDir, hash) {
  if (!chatsDir || !isValidBlobHash(hash)) {
    return { ok: false, missing: true, content: null };
  }
  var blobPath = path.join(resolveBlobsDir(chatsDir), String(hash).toLowerCase() + '.txt');
  try {
    var raw = await fs.promises.readFile(blobPath, 'utf8');
    if (computeTextSha256(raw) !== String(hash).toLowerCase()) {
      console.error('[BLOB] Integrity check failed for blob ' + hash);
      return { ok: false, missing: false, corrupted: true, content: null, error: 'Blob SHA-256 mismatch' };
    }
    return { ok: true, missing: false, content: raw, byteLength: Buffer.byteLength(raw, 'utf8') };
  } catch (readErr) {
    if (!readErr || readErr.code !== 'ENOENT') {
      console.warn('[BLOB] Failed reading blob ' + hash + ':', readErr ? readErr.message : readErr);
    }
    return { ok: false, missing: true, content: null };
  }
}

// Extract all blob hashes referenced by a single message
export function collectMessageBlobHashes(msg) {
  var hashes = [];
  if (!msg || typeof msg !== 'object') return hashes;
  for (var ref of Object.values(msg.fieldRefs || {})) {
    if (ref && isValidBlobHash(ref.hash)) hashes.push(ref.hash.toLowerCase());
  }
  if (msg.contentBlobRef && isValidBlobHash(msg.contentBlobRef.hash)) {
    hashes.push(msg.contentBlobRef.hash.toLowerCase());
  }
  if (msg.result && typeof msg.result === 'object' && msg.result.blobRef && isValidBlobHash(msg.result.blobRef.hash)) {
    var rh = msg.result.blobRef.hash.toLowerCase();
    if (hashes.indexOf(rh) === -1) {
      hashes.push(rh);
    }
  }
  return hashes;
}

// Externalize oversized (>64 KB) raw tool text payloads onto disk while keeping prompts, thinking, diffs, and images inline
export async function externalizeToolMessageBlobs(chatsDir, msg, opts) {
  if (msg?.blobMissing || msg?.result?.blobMissing) throw new Error('Cannot overwrite an unavailable tool blob');
  if (chatsDir && msg && typeof msg === 'object') msg = await mf.externalizeFields(chatsDir, msg, writeToolTextBlob);
  if (!chatsDir || !msg || typeof msg !== 'object' || msg.role !== 'tool') {
    return { message: msg, blobHashes: collectMessageBlobHashes(msg) };
  }
  var minBytes = (opts && typeof opts.minBytes === 'number' && opts.minBytes > 0)
    ? opts.minBytes
    : EXTERNAL_BLOB_MIN_BYTES;

  var cloned = Object.assign({}, msg);
  if (msg.result && typeof msg.result === 'object') {
    cloned.result = Object.assign({}, msg.result);
  }
  var touched = false;

  if (
    cloned.result &&
    typeof cloned.result.content === 'string' &&
    !cloned.result.blobRef &&
    !isVisualOrInlineProtectedText(cloned.result.content)
  ) {
    var resBytes = Buffer.byteLength(cloned.result.content, 'utf8');
    if (resBytes >= minBytes) {
      var resWrite = await writeToolTextBlob(chatsDir, cloned.result.content);
      if (!resWrite?.ok) throw new Error('Failed to persist tool result blob');
      if (resWrite.ok) {
        var previewRes = cloned.result.content.slice(0, BLOB_PREVIEW_CHARS);
        cloned.result.blobRef = {
          hash: resWrite.hash,
          byteLength: resWrite.byteLength,
          preview: previewRes,
          truncatedChars: cloned.result.content.length
        };
        cloned.result.hasExternalBlob = true;
        cloned.result.content = previewRes + '\n\n[Externalized output: ' + resWrite.byteLength + ' bytes]';
        touched = true;
      }
    }
  }

  if (
    typeof cloned.content === 'string' &&
    !cloned.contentBlobRef &&
    !isVisualOrInlineProtectedText(cloned.content)
  ) {
    var outerBytes = Buffer.byteLength(cloned.content, 'utf8');
    if (outerBytes >= minBytes) {
      var outerWrite = await writeToolTextBlob(chatsDir, cloned.content);
      if (!outerWrite?.ok) throw new Error('Failed to persist tool content blob');
      if (outerWrite.ok) {
        var previewOuter = cloned.content.slice(0, BLOB_PREVIEW_CHARS);
        cloned.contentBlobRef = {
          hash: outerWrite.hash,
          byteLength: outerWrite.byteLength,
          preview: previewOuter,
          truncatedChars: cloned.content.length
        };
        cloned.content = previewOuter + '\n\n[Externalized output: ' + outerWrite.byteLength + ' bytes]';
        touched = true;
      }
    }
  }

  return {
    message: touched ? cloned : msg,
    blobHashes: collectMessageBlobHashes(touched ? cloned : msg)
  };
}

// Restore externalized tool text blobs into a cloned message copy cleanly (graceful fallback if missing)
export async function hydrateToolMessageBlobs(chatsDir, msg) {
  if (chatsDir && msg?.fieldRefs) msg = await mf.hydrateFields(chatsDir, msg, readToolTextBlob);
  if (!chatsDir || !msg || typeof msg !== 'object' || msg.role !== 'tool') {
    return msg;
  }
  var hasOuterRef = Boolean(msg.contentBlobRef && isValidBlobHash(msg.contentBlobRef.hash));
  var hasResultRef = Boolean(msg.result && typeof msg.result === 'object' && msg.result.blobRef && isValidBlobHash(msg.result.blobRef.hash));
  if (!hasOuterRef && !hasResultRef) {
    return msg;
  }

  var cloned = Object.assign({}, msg);
  if (msg.result && typeof msg.result === 'object') {
    cloned.result = Object.assign({}, msg.result);
  }

  if (hasResultRef) {
    var rRef = cloned.result.blobRef;
    var rRead = await readToolTextBlob(chatsDir, rRef.hash);
    if (rRead && rRead.ok && typeof rRead.content === 'string') {
      cloned.result.content = rRead.content;
      delete cloned.result.blobRef;
      delete cloned.result.hasExternalBlob;
    } else {
      var rPrev = typeof rRef.preview === 'string' ? rRef.preview : '';
      var rUnavailableReason = rRead && rRead.corrupted
        ? '[Output integrity check failed: external blob SHA-256 mismatch]'
        : '[Output unavailable: external blob missing on disk]';
      cloned.result.content = rPrev + '\n\n' + rUnavailableReason;
      cloned.result.blobMissing = true;
      if (rRead && rRead.corrupted) cloned.result.blobCorrupted = true;
    }
  }

  if (hasOuterRef) {
    var oRef = cloned.contentBlobRef;
    var oRead = await readToolTextBlob(chatsDir, oRef.hash);
    if (oRead && oRead.ok && typeof oRead.content === 'string') {
      cloned.content = oRead.content;
      delete cloned.contentBlobRef;
    } else {
      var oPrev = typeof oRef.preview === 'string' ? oRef.preview : '';
      var oUnavailableReason = oRead && oRead.corrupted
        ? '[Output integrity check failed: external blob SHA-256 mismatch]'
        : '[Output unavailable: external blob missing on disk]';
      cloned.content = oPrev + '\n\n' + oUnavailableReason;
      cloned.blobMissing = true;
      if (oRead && oRead.corrupted) cloned.blobCorrupted = true;
    }
  }

  return cloned;
}

// Scan JSONL records incrementally so blob collection does not trust a stale index or load a whole chat.
async function collectJsonlBlobReferences(chatsDir, fileName, referenced) {
  var stream = fs.createReadStream(path.join(chatsDir, fileName));
  var lines = rl.createInterface({ input: stream, crlfDelay: Infinity });
  for await (var line of lines) {
    if (!line) continue;
    var msg = JSON.parse(line);
    var hashes = collectMessageBlobHashes(msg);
    for (var i = 0; i < hashes.length; i++) {
      referenced[hashes[i]] = true;
    }
  }
}

// Delete unreferenced blobs only after scanning every stored conversation payload successfully.
export async function garbageCollectUnreferencedBlobs(chatsDir) {
  async function collectUnderLock() {
    return await collectUnusedBlobs(chatsDir);
  }
  return await gb.withExclusiveStorage(chatsDir, collectUnderLock);
}

async function collectUnusedBlobs(chatsDir) {
  var blobsDir = resolveBlobsDir(chatsDir);
  if (!blobsDir) return { deleted: 0, kept: 0 };

  await beginBlobStorageGc();
  try {
    var referenced = Object.create(null);
    var scanError = null;
    try {
      var chatEntries = await fs.promises.readdir(chatsDir);
      for (var i = 0; i < chatEntries.length; i++) {
        var fname = chatEntries[i];
        if (fname.endsWith('.pending-generation')) {
          scanError = 'Pending conversation recovery';
          break;
        }
        if (fname.endsWith('.jsonl')) {
          try {
            await collectJsonlBlobReferences(chatsDir, fname, referenced);
          } catch (jsonlErr) {
            scanError = 'Unable to verify blob references in ' + fname + ': ' + (jsonlErr ? jsonlErr.message : jsonlErr);
            break;
          }
        } else if (fname.endsWith('.json') && !fname.endsWith('.meta.json') && !fname.endsWith('.head.json') && !fname.endsWith('.idx.json')) {
          try {
            var rawChat = await fs.promises.readFile(path.join(chatsDir, fname), 'utf8');
            var parsedChat = JSON.parse(rawChat);
            if (!parsedChat || !Array.isArray(parsedChat.messages)) {
              throw new Error('Conversation has no messages array');
            }
            var msgs = parsedChat.messages;
            for (var mi = 0; mi < msgs.length; mi++) {
              var mHashes = collectMessageBlobHashes(msgs[mi]);
              for (var mhi = 0; mhi < mHashes.length; mhi++) {
                referenced[mHashes[mhi]] = true;
              }
            }
          } catch (chatErr) {
            scanError = 'Unable to verify blob references in ' + fname + ': ' + (chatErr ? chatErr.message : chatErr);
            break;
          }
        }
      }
    } catch (dirErr) {
      if (!dirErr || dirErr.code !== 'ENOENT') {
        console.warn('[BLOB GC] chatsDir scan failed:', dirErr ? dirErr.message : dirErr);
      }
      return { deleted: 0, kept: 0 };
    }
    if (scanError) {
      console.warn('[BLOB GC] Aborting cleanup to protect possibly referenced blobs:', scanError);
      return { deleted: 0, kept: 0, aborted: true, error: scanError };
    }

    var deleted = 0;
    var kept = 0;
    try {
      var blobFiles = await fs.promises.readdir(blobsDir);
      for (var fi = 0; fi < blobFiles.length; fi++) {
        var bFile = blobFiles[fi];
        if (!bFile.endsWith('.txt')) continue;
        var baseHash = bFile.slice(0, -4).toLowerCase();
        if (referenced[baseHash]) {
          kept++;
          continue;
        }
        try {
          await fs.promises.unlink(path.join(blobsDir, bFile));
          deleted++;
        } catch (delErr) {
          console.debug('[BLOB GC] Unlink notice for ' + bFile + ':', delErr ? delErr.message : delErr);
        }
      }
    } catch (blobDirErr) {
      if (!blobDirErr || blobDirErr.code !== 'ENOENT') {
        console.warn('[BLOB GC] blobsDir read failed:', blobDirErr ? blobDirErr.message : blobDirErr);
      }
    }
    return { deleted: deleted, kept: kept };
  } finally {
    endBlobStorageGc();
  }
}
