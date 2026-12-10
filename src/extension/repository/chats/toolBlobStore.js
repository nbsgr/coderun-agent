// toolBlobStore.js
// Stores and restores content-addressed >64 KB tool text outputs cleanly under chats/blobs/.
// Pure functions, traditional function declarations only.

import * as fs from 'fs';
import * as path from 'path';
import * as cr from 'node:crypto';

// ==========================================
// CONTENT-ADDRESSED TOOL OUTPUT BLOB STORE
// ==========================================

export var EXTERNAL_BLOB_MIN_BYTES = 65536; // 64 KB
export var BLOB_PREVIEW_CHARS = 1024;
var _tmpBlobCounter = 0;

export function resolveBlobsDir(chatsDir) {
  if (!chatsDir) return '';
  return path.join(chatsDir, 'blobs');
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
      return { ok: true, hash: hash, byteLength: byteLength, deduplicated: true };
    }
  } catch (statErr) {
    if (!statErr || statErr.code !== 'ENOENT') {
      console.debug('[BLOB] Stat notice for ' + hash + ':', statErr ? statErr.message : statErr);
    }
  }

  await fs.promises.mkdir(blobsDir, { recursive: true });
  _tmpBlobCounter += 1;
  var tmpPath = blobPath + '.tmp.' + process.pid + '.' + _tmpBlobCounter;
  try {
    await fs.promises.writeFile(tmpPath, text, 'utf8');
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

// Read external tool text blob cleanly, returning missing: true instead of throwing when absent
export async function readToolTextBlob(chatsDir, hash) {
  if (!chatsDir || !isValidBlobHash(hash)) {
    return { ok: false, missing: true, content: null };
  }
  var blobPath = path.join(resolveBlobsDir(chatsDir), String(hash).toLowerCase() + '.txt');
  try {
    var raw = await fs.promises.readFile(blobPath, 'utf8');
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
      if (resWrite && resWrite.ok) {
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
      if (outerWrite && outerWrite.ok) {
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
      cloned.result.content = rPrev + '\n\n[Output unavailable: external blob missing on disk]';
      cloned.result.blobMissing = true;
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
      cloned.content = oPrev + '\n\n[Output unavailable: external blob missing on disk]';
      cloned.blobMissing = true;
    }
  }

  return cloned;
}

// Scan remaining .idx.json and .json files in chatsDir and delete unreferenced blob files cleanly
export async function garbageCollectUnreferencedBlobs(chatsDir) {
  var blobsDir = resolveBlobsDir(chatsDir);
  if (!blobsDir) return { deleted: 0, kept: 0 };

  var referenced = Object.create(null);
  try {
    var chatEntries = await fs.promises.readdir(chatsDir);
    for (var i = 0; i < chatEntries.length; i++) {
      var fname = chatEntries[i];
      if (fname.endsWith('.idx.json')) {
        try {
          var rawIdx = await fs.promises.readFile(path.join(chatsDir, fname), 'utf8');
          var parsedIdx = JSON.parse(rawIdx);
          var list = parsedIdx && Array.isArray(parsedIdx.entries) ? parsedIdx.entries : [];
          for (var ei = 0; ei < list.length; ei++) {
            var bArr = list[ei] && list[ei].b;
            if (Array.isArray(bArr)) {
              for (var bi = 0; bi < bArr.length; bi++) {
                if (isValidBlobHash(bArr[bi])) {
                  referenced[String(bArr[bi]).toLowerCase()] = true;
                }
              }
            }
          }
        } catch (idxErr) {
          console.debug('[BLOB GC] Index scan notice for ' + fname + ':', idxErr ? idxErr.message : idxErr);
        }
      } else if (fname.endsWith('.json') && !fname.endsWith('.meta.json') && !fname.endsWith('.head.json')) {
        try {
          var rawChat = await fs.promises.readFile(path.join(chatsDir, fname), 'utf8');
          var parsedChat = JSON.parse(rawChat);
          var msgs = parsedChat && Array.isArray(parsedChat.messages) ? parsedChat.messages : [];
          for (var mi = 0; mi < msgs.length; mi++) {
            var mHashes = collectMessageBlobHashes(msgs[mi]);
            for (var mhi = 0; mhi < mHashes.length; mhi++) {
              referenced[mHashes[mhi]] = true;
            }
          }
        } catch (chatErr) {
          console.debug('[BLOB GC] Chat scan notice for ' + fname + ':', chatErr ? chatErr.message : chatErr);
        }
      }
    }
  } catch (dirErr) {
    if (!dirErr || dirErr.code !== 'ENOENT') {
      console.warn('[BLOB GC] chatsDir scan failed:', dirErr ? dirErr.message : dirErr);
    }
    return { deleted: 0, kept: 0 };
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
}
