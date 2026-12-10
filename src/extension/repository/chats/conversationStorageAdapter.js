// ==========================================
// ADAPTIVE ATOMIC PER-CHAT STORAGE ADAPTER
// ==========================================
// Multi-window concurrency note (S7): Two VS Code windows sharing the same globalStorageUri/chats
// folder operate with last-writer-wins semantics per <convId>.json file; deriving the index
// dynamically from *.meta.json avoids shared-index corruption races across windows.

import * as fs from 'fs';
import * as path from 'path';
import * as cs from './conversationStore.js';

export var DEFAULT_PER_CHAT_OFFLOAD_BYTES = 2621440; // 2.5 MB
var STORAGE_INDEX_KEY = 'coderun_conversations_storage_index';
var WINDOWS_RENAME_BACKOFF_MS = [40, 120, 280];
var _tempWriteCounter = 0;
var _fileWriteChains = Object.create(null);

function isStaleTempFilename(name) {
  return /\.tmp(?:\.|$)/.test(String(name || ''));
}

function buildUniqueTempPath(targetPath) {
  _tempWriteCounter += 1;
  return targetPath + '.tmp.' + process.pid + '.' + _tempWriteCounter + '.' + Date.now();
}

function enqueueSerializedWrite(lockKey, writeTask) {
  var prev = _fileWriteChains[lockKey] || Promise.resolve();
  var next = prev.catch(function ignorePriorErr() { return null; }).then(writeTask);
  function cleanupChain() {
    if (_fileWriteChains[lockKey] === tracked) {
      delete _fileWriteChains[lockKey];
    }
    return null;
  }
  var tracked = next.then(cleanupChain, cleanupChain);
  _fileWriteChains[lockKey] = tracked;
  return next;
}

function waitMs(ms) {
  return new Promise(function onDelayResolve(resolve) {
    setTimeout(resolve, ms);
  });
}

// Resolve canonical globalStorageUri/chats directory path safely
export function resolveChatsDir(globalStorageUri) {
  var rootPath = globalStorageUri && (globalStorageUri.fsPath || globalStorageUri.path || (typeof globalStorageUri === 'string' ? globalStorageUri : ''));
  if (!rootPath) return '';
  return path.join(rootPath, 'chats');
}

// Sanitize conversation ID cleanly to prevent path traversal in chats/<convId>.json
function resolveConversationActivityTimestamp(conv) {
  if (!conv || typeof conv !== 'object') return Date.now();
  var latest = Math.max(Number(conv.updatedAt) || 0, Number(conv.createdAt) || 0);
  var msgs = Array.isArray(conv.messages) ? conv.messages : [];
  for (var i = msgs.length - 1; i >= 0; i--) {
    var msgTs = msgs[i] && Number(msgs[i].timestamp);
    if (Number.isFinite(msgTs) && msgTs > latest) {
      latest = msgTs;
    }
  }
  return latest || Date.now();
}

function sanitizeConvFileId(convId) {
  var safe = String(convId || 'default').replace(/[^A-Za-z0-9_-]/g, '_');
  return safe || 'default';
}

// Derive a compact UI sidebar preview string without modifying source messages
export function computeConversationPreview(conv) {
  if (!conv || !Array.isArray(conv.messages) || conv.messages.length === 0) {
    return typeof conv?.preview === 'string' && conv.preview ? conv.preview : 'No messages yet';
  }
  var lastUserMsg = null;
  var lastMsg = conv.messages[conv.messages.length - 1];
  for (var i = conv.messages.length - 1; i >= 0; i--) {
    var msg = conv.messages[i];
    if (msg && msg.role === 'user' && msg.content) {
      lastUserMsg = msg;
      break;
    }
  }
  var targetMsg = lastUserMsg || lastMsg;
  if (targetMsg && typeof targetMsg.content === 'string' && targetMsg.content) {
    var clean = targetMsg.content.replace(/\s+/g, ' ').trim();
    if (clean) {
      return clean.length > 55 ? clean.slice(0, 52) + '...' : clean;
    }
  }
  return 'No messages yet';
}

// Build lightweight metadata sidecar descriptor from a full conversation record
function buildMetaDescriptorFromConversation(conv, convIdFallback, byteLenFallback) {
  return {
    id: (conv && conv.id) || convIdFallback,
    title: (conv && conv.title) || 'New Chat',
    updatedAt: resolveConversationActivityTimestamp(conv),
    preview: computeConversationPreview(conv),
    messageCount: (conv && Array.isArray(conv.messages)) ? conv.messages.length : 0,
    sizeBytes: byteLenFallback || 0,
    schemaVersion: (conv && conv.schemaVersion) || 3
  };
}

// Execute atomic rename retried 2-3 times on transient Windows EPERM/EBUSY file locks (T11)
export async function renameWithWindowsRetry(tempPath, targetPath) {
  var lastErr = null;
  for (var attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
    try {
      await fs.promises.rename(tempPath, targetPath);
      return true;
    } catch (err) {
      lastErr = err;
      var code = err && err.code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < WINDOWS_RENAME_BACKOFF_MS.length) {
        await waitMs(WINDOWS_RENAME_BACKOFF_MS[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

// Delete stale *.tmp files left behind from crashes inside globalStorageUri/chats on startup (T11)
export async function sweepStaleChatTempFiles(globalStorageUri) {
  var chatsDir = resolveChatsDir(globalStorageUri);
  if (!chatsDir) return { deleted: 0 };
  var deleted = 0;
  try {
    var entries = await fs.promises.readdir(chatsDir);
    for (var i = 0; i < entries.length; i++) {
      if (isStaleTempFilename(entries[i])) {
        try {
          await fs.promises.unlink(path.join(chatsDir, entries[i]));
          deleted++;
        } catch (unlinkErr) {
          console.debug('[STORAGE] Stale tmp unlink skipped for ' + entries[i] + ':', unlinkErr ? unlinkErr.message : unlinkErr);
        }
      }
    }
    if (deleted > 0) {
      console.log('[STORAGE] Swept ' + deleted + ' stale .tmp file(s) from chats/');
    }
  } catch (dirErr) {
    if (dirErr && dirErr.code !== 'ENOENT') {
      console.warn('[STORAGE] Chats startup sweep warning:', dirErr ? dirErr.message : dirErr);
    }
  }
  return { deleted: deleted };
}

// Persist one conversation atomically under per-file serialized lock (unique temp -> rename -> verify -> .meta.json last)
export async function saveConversationFileAtomic(chatsDir, conv) {
  if (!chatsDir || !conv || !conv.id) return { ok: false, error: 'Missing chatsDir or conv.id' };

  var safeId = sanitizeConvFileId(conv.id);
  var chatPath = path.join(chatsDir, safeId + '.json');
  var metaPath = path.join(chatsDir, safeId + '.meta.json');

  return await enqueueSerializedWrite(chatPath, async function executeLockedChatWrite() {
    await fs.promises.mkdir(chatsDir, { recursive: true });
    var tmpChatPath = buildUniqueTempPath(chatPath);
    var tmpMetaPath = buildUniqueTempPath(metaPath);
    var serialized = JSON.stringify(conv);
    var byteLen = Buffer.byteLength(serialized, 'utf8');

    try {
      await fs.promises.writeFile(tmpChatPath, serialized, 'utf8');
      await renameWithWindowsRetry(tmpChatPath, chatPath);
    } catch (chatWriteErr) {
      try {
        await fs.promises.unlink(tmpChatPath);
      } catch (unlinkErr) {
        console.debug('[STORAGE] Chat tmp cleanup note:', unlinkErr ? unlinkErr.message : unlinkErr);
      }
      throw chatWriteErr;
    }

    // Verify written chat file before finalizing .meta.json sidecar (S7)
    var verified = await fs.promises.readFile(chatPath, 'utf8');
    var parsedVerify = JSON.parse(verified);
    if (!parsedVerify || parsedVerify.id !== conv.id) {
      throw new Error('Per-chat file verification mismatch for ' + safeId);
    }

    var metaObj = buildMetaDescriptorFromConversation(conv, conv.id, byteLen);
    try {
      await fs.promises.writeFile(tmpMetaPath, JSON.stringify(metaObj), 'utf8');
      await renameWithWindowsRetry(tmpMetaPath, metaPath);
    } catch (metaWriteErr) {
      try {
        await fs.promises.unlink(tmpMetaPath);
      } catch (unlinkErr2) {
        console.debug('[STORAGE] Meta tmp cleanup note:', unlinkErr2 ? unlinkErr2.message : unlinkErr2);
      }
      throw metaWriteErr;
    }
    return { ok: true, chatPath: chatPath, metaPath: metaPath, sizeBytes: byteLen };
  });
}

// Reconcile directory *.meta.json sidecars with *.json files at startup without reading multi-MB chats unnecessarily (T10)
export async function reconcileChatDirectoryMeta(globalStorageUri) {
  var chatsDir = resolveChatsDir(globalStorageUri);
  if (!chatsDir) return { metas: [], rebuilt: 0, orphanedMetas: 0 };

  var entries = [];
  try {
    entries = await fs.promises.readdir(chatsDir);
  } catch (readDirErr) {
    if (readDirErr && readDirErr.code !== 'ENOENT') {
      console.warn('[STORAGE] Reconcile readdir failed:', readDirErr ? readDirErr.message : readDirErr);
    }
    return { metas: [], rebuilt: 0, orphanedMetas: 0 };
  }

  var chatFiles = {};
  var metaFiles = {};
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (e.endsWith('.meta.json')) {
      metaFiles[e.slice(0, -10)] = e;
    } else if (e.endsWith('.json') && !isStaleTempFilename(e)) {
      chatFiles[e.slice(0, -5)] = e;
    }
  }

  var metas = [];
  var rebuilt = 0;
  var orphanedMetas = 0;

  // Ignore and log orphan .meta.json missing its paired .json data file (T10)
  for (var mKey in metaFiles) {
    if (!Object.prototype.hasOwnProperty.call(chatFiles, mKey)) {
      orphanedMetas++;
      console.warn('[STORAGE] Ignoring orphan metadata sidecar without chat file: ' + metaFiles[mKey]);
      continue;
    }
    try {
      var metaRaw = await fs.promises.readFile(path.join(chatsDir, metaFiles[mKey]), 'utf8');
      var parsedMeta = JSON.parse(metaRaw);
      if (parsedMeta && typeof parsedMeta.preview === 'string' && typeof parsedMeta.messageCount === 'number') {
        metas.push(parsedMeta);
      } else {
        // Backfill missing preview/messageCount into .meta.json once without touching <convId>.json
        var srcChatRaw = await fs.promises.readFile(path.join(chatsDir, chatFiles[mKey]), 'utf8');
        var srcChatObj = JSON.parse(srcChatRaw);
        var enrichedMeta = buildMetaDescriptorFromConversation(srcChatObj, mKey, Buffer.byteLength(srcChatRaw, 'utf8'));
        var enrichMetaPath = path.join(chatsDir, mKey + '.meta.json');
        var enrichTmpMeta = buildUniqueTempPath(enrichMetaPath);
        await enqueueSerializedWrite(enrichMetaPath, async function executeMetaBackfillWrite() {
          await fs.promises.writeFile(enrichTmpMeta, JSON.stringify(enrichedMeta), 'utf8');
          await renameWithWindowsRetry(enrichTmpMeta, enrichMetaPath);
        });
        metas.push(enrichedMeta);
      }
    } catch (metaParseErr) {
      console.warn('[STORAGE] Rebuilding unreadable meta sidecar for ' + mKey + ':', metaParseErr ? metaParseErr.message : metaParseErr);
      delete metaFiles[mKey];
    }
  }

  // Rebuild missing .meta.json sidecars for any chat .json lacking metadata (T10)
  for (var cKey in chatFiles) {
    if (Object.prototype.hasOwnProperty.call(metaFiles, cKey)) continue;
    try {
      var rawChat = await fs.promises.readFile(path.join(chatsDir, chatFiles[cKey]), 'utf8');
      var parsedChat = JSON.parse(rawChat);
      var rebuiltMeta = buildMetaDescriptorFromConversation(parsedChat, cKey, Buffer.byteLength(rawChat, 'utf8'));
      var metaPath = path.join(chatsDir, cKey + '.meta.json');
      var tmpMeta = buildUniqueTempPath(metaPath);
      await enqueueSerializedWrite(metaPath, async function executeMetaRebuildWrite() {
        await fs.promises.writeFile(tmpMeta, JSON.stringify(rebuiltMeta), 'utf8');
        await renameWithWindowsRetry(tmpMeta, metaPath);
      });
      metas.push(rebuiltMeta);
      rebuilt++;
    } catch (rebuildErr) {
      console.warn('[STORAGE] Failed rebuilding missing meta for ' + cKey + ':', rebuildErr ? rebuildErr.message : rebuildErr);
    }
  }

  metas.sort(function sortByRecent(a, b) {
    return (Number(b && b.updatedAt) || 0) - (Number(a && a.updatedAt) || 0);
  });
  return { metas: metas, rebuilt: rebuilt, orphanedMetas: orphanedMetas };
}

// Read all offloaded conversations from per-chat files on disk cleanly
export async function loadStoredConversationsUnified(context) {
  if (!context || !context.globalState) return '[]';
  var idxState = context.globalState.get(STORAGE_INDEX_KEY, null);
  var rawInline = cs.loadStoredConversations(context);
  if (!idxState || idxState.mode !== 'file_offloaded' || !context.globalStorageUri) {
    return rawInline;
  }

  var chatsDir = resolveChatsDir(context.globalStorageUri);
  var dirState = await reconcileChatDirectoryMeta(context.globalStorageUri);
  var loaded = [];
  for (var i = 0; i < dirState.metas.length; i++) {
    var safeId = sanitizeConvFileId(dirState.metas[i].id);
    try {
      var raw = await fs.promises.readFile(path.join(chatsDir, safeId + '.json'), 'utf8');
      loaded.push(JSON.parse(raw));
    } catch (readErr) {
      console.warn('[STORAGE] Skipped unreadable per-chat file ' + safeId + ':', readErr ? readErr.message : readErr);
    }
  }
  loaded.sort(function sortLoadedByRecentActivity(a, b) {
    return resolveConversationActivityTimestamp(b) - resolveConversationActivityTimestamp(a);
  });
  return JSON.stringify(loaded);
}

// Read a single offloaded per-chat file cleanly without touching other threads on disk
export async function loadSingleOffloadedConversation(context, convId) {
  if (!context || !context.globalStorageUri || !convId) return null;
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  if (!chatsDir) return null;
  var safeId = sanitizeConvFileId(convId);
  var chatPath = path.join(chatsDir, safeId + '.json');
  try {
    var raw = await fs.promises.readFile(chatPath, 'utf8');
    return JSON.parse(raw);
  } catch (readErr) {
    if (!readErr || readErr.code !== 'ENOENT') {
      console.warn('[STORAGE] Single chat load warning for ' + safeId + ':', readErr ? readErr.message : readErr);
    }
    return null;
  }
}

// Update only title and updatedAt on an offloaded chat and its sidecar without dropping messages
export async function patchOffloadedConversationTitle(context, convId, newTitle) {
  if (!context || !context.globalStorageUri || !convId || !newTitle) {
    return { ok: false, conversation: null };
  }
  var existing = await loadSingleOffloadedConversation(context, convId);
  if (!existing || !existing.id) {
    return { ok: false, conversation: null };
  }
  var updated = Object.assign({}, existing, {
    title: String(newTitle),
    updatedAt: Math.max(Number(existing.updatedAt) || 0, Date.now())
  });
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  await saveConversationFileAtomic(chatsDir, updated);
  return { ok: true, conversation: updated };
}

// Persist conversations either to globalState or atomically offload per-chat files once above threshold (R9, S7, T12)
export async function saveStoredConversationsUnified(context, conversationsPayload, opts) {
  if (!context || !context.globalState || !conversationsPayload) {
    return { ok: false, mode: 'none', bytes: 0 };
  }
  var o = opts || {};
  var thresholdBytes = (typeof o.thresholdBytes === 'number' && o.thresholdBytes > 0)
    ? o.thresholdBytes
    : DEFAULT_PER_CHAT_OFFLOAD_BYTES;

  var serialized = typeof conversationsPayload === 'string'
    ? conversationsPayload
    : JSON.stringify(conversationsPayload);
  var totalBytes = Buffer.byteLength(serialized, 'utf8');
  console.log('[STORAGE] Serialized conversations payload size: ' + totalBytes + ' bytes (offload threshold ' + thresholdBytes + ' bytes)');

  var idxState = context.globalState.get(STORAGE_INDEX_KEY, null);
  var alreadyOffloaded = Boolean(idxState && idxState.mode === 'file_offloaded');
  var shouldOffload = Boolean(context.globalStorageUri && (alreadyOffloaded || totalBytes >= thresholdBytes));

  if (!shouldOffload) {
    await cs.saveStoredConversations(context, serialized);
    return { ok: true, mode: 'globalState', bytes: totalBytes };
  }

  var parsedList = typeof conversationsPayload === 'string' ? JSON.parse(serialized || '[]') : conversationsPayload;
  if (!Array.isArray(parsedList)) {
    return { ok: false, mode: 'invalid', bytes: totalBytes };
  }

  var dirtySet = (o.dirtyIds && typeof o.dirtyIds === 'object') ? o.dirtyIds : null;
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  var writtenCount = 0;

  // Offload order (S7): write file -> verify -> update meta last -> remove inline globalState payload
  for (var i = 0; i < parsedList.length; i++) {
    var conv = parsedList[i];
    if (!conv || !conv.id) continue;
    if (dirtySet && !Object.prototype.hasOwnProperty.call(dirtySet, conv.id)) {
      continue;
    }
    await saveConversationFileAtomic(chatsDir, conv);
    writtenCount++;
  }

  await context.globalState.update(STORAGE_INDEX_KEY, {
    mode: 'file_offloaded',
    chatsDir: chatsDir,
    updatedAt: Date.now()
  });
  await context.globalState.update('coderun_conversations', '[]');
  console.log('[STORAGE] Offloaded/flushed ' + writtenCount + ' dirty conversation file(s) atomically under ' + chatsDir);
  return { ok: true, mode: 'file_offloaded', bytes: totalBytes, writtenCount: writtenCount };
}

// Delete an explicitly removed conversation's offloaded chat, meta, and external checkpoint files
export async function deleteOffloadedConversationFile(context, convId) {
  if (!context || !convId) return { ok: false };
  var chatsDir = context.globalStorageUri ? resolveChatsDir(context.globalStorageUri) : '';
  if (chatsDir) {
    var safeId = sanitizeConvFileId(convId);
    var targets = [
      path.join(chatsDir, safeId + '.json'),
      path.join(chatsDir, safeId + '.meta.json')
    ];
    for (var i = 0; i < targets.length; i++) {
      try {
        await fs.promises.unlink(targets[i]);
      } catch (err) {
        if (!err || err.code !== 'ENOENT') {
          console.warn('[STORAGE] Failed deleting offloaded file ' + targets[i] + ':', err ? err.message : err);
        }
      }
    }
  }
  if (context.globalState && typeof context.globalState.get === 'function') {
    try {
      var cpMap = context.globalState.get('coderun_compaction_checkpoints', null);
      if (cpMap && typeof cpMap === 'object' && Object.prototype.hasOwnProperty.call(cpMap, convId)) {
        var nextMap = Object.assign({}, cpMap);
        delete nextMap[convId];
        await context.globalState.update('coderun_compaction_checkpoints', nextMap);
      }
    } catch (cpDelErr) {
      console.warn('[STORAGE] Failed clearing external compaction checkpoint for deleted chat:', cpDelErr ? cpDelErr.message : cpDelErr);
    }
  }
  return { ok: true };
}

// Remove all offloaded per-chat files and external compaction checkpoints when user clears all chats
export async function clearAllOffloadedConversationFiles(context) {
  if (!context) return { ok: false };
  var chatsDir = context.globalStorageUri ? resolveChatsDir(context.globalStorageUri) : '';
  if (chatsDir) {
    try {
      var entries = await fs.promises.readdir(chatsDir);
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].endsWith('.json') || isStaleTempFilename(entries[i])) {
          try {
            await fs.promises.unlink(path.join(chatsDir, entries[i]));
          } catch (unlinkErr) {
            console.warn('[STORAGE] Clear-all unlink warning for ' + entries[i] + ':', unlinkErr ? unlinkErr.message : unlinkErr);
          }
        }
      }
    } catch (dirErr) {
      if (!dirErr || dirErr.code !== 'ENOENT') {
        console.warn('[STORAGE] Clear-all chatsDir warning:', dirErr ? dirErr.message : dirErr);
      }
    }
  }
  if (context.globalState && typeof context.globalState.update === 'function') {
    await context.globalState.update('coderun_compaction_checkpoints', {});
    await context.globalState.update(STORAGE_INDEX_KEY, null);
    await context.globalState.update('coderun_conversations', '[]');
  }
  return { ok: true };
}
