// ==========================================
// ADAPTIVE ATOMIC PER-CHAT STORAGE ADAPTER
// ==========================================
// Both legacy files and JSONL share the same cross-window transaction.
import * as sg from '../../manager/chats/merge/verifySnapshot.js';
import * as fk from './conversationFileKey.js';
import * as fs from 'fs';
import * as path from 'path';
import * as cs from './conversationStore.js';
import * as jcs from './jsonlChatStore.js';
import * as tb from './toolBlobStore.js';

export var DEFAULT_PER_CHAT_OFFLOAD_BYTES = 2621440; // 2.5 MB
var STORAGE_INDEX_KEY = 'coderun_conversations_storage_index';
var _tempWriteCounter = 0;


function isStaleTempFilename(name) {
  return /\.tmp(?:\.|$)/.test(String(name || ''));
}

function buildUniqueTempPath(targetPath) {
  _tempWriteCounter += 1;
  return targetPath + '.tmp.' + process.pid + '.' + _tempWriteCounter + '.' + Date.now();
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

async function buildLegacyMetaDescriptorFromFile(chatsDir, fileName, convId) {
  var chatPath = path.join(chatsDir, fileName);
  var stat = await fs.promises.stat(chatPath);
  var previewConv = await jcs.readLegacyJsonConversationWindow(chatPath, {
    tailUserTurns: 1,
    directLoadMaxMessages: 60,
    directLoadMaxBytes: 4194304
  });
  var descriptor = buildMetaDescriptorFromConversation(previewConv, convId, stat.size);
  descriptor.messageCount = Number(previewConv.totalMessageCount) || (Array.isArray(previewConv.messages) ? previewConv.messages.length : 0);
  return descriptor;
}

// Execute atomic rename with shared Windows EPERM/EBUSY retry without a destructive copy fallback
export async function renameWithWindowsRetry(tempPath, targetPath) {
  return await jcs.renameAtomicWithRetry(tempPath, targetPath);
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
        // Never sweep another window's active staging file.
        var owner = /\.tmp\.(\d+)\./.exec(entries[i]);
        if (owner) {
          try {
            process.kill(Number(owner[1]), 0);
            continue;
          } catch (error) {
            if (error.code !== 'ESRCH') continue;
          }
        }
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

// A repair must never replace a fresh metadata publication from another window.
async function enqueueSerializedWrite(file, write) {
  var directory = path.dirname(file);
  var stem = path.basename(file, '.meta.json');
  var id = fk.readConversationOwner(directory, stem) || stem;
  async function repairIfNeeded() {
    try {
      var current = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (typeof current.preview === 'string' && typeof current.messageCount === 'number') return;
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      if (error instanceof SyntaxError) console.warn('[STORAGE] Repairing invalid metadata', stem);
    }
    await write();
  }
  return await jcs.enqueueJsonlOperation(id, repairIfNeeded, directory);
}

// The caller holds the conversation transaction.
async function writeLegacyJsonConversationUnlocked(chatsDir, conv, safeId, chatPath, metaPath) {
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
}

// Persist one conversation atomically under per-file serialized lock (unique temp -> rename -> verify -> .meta.json last)
export async function saveConversationFileAtomic(chatsDir, conv, opts) {
  if (!chatsDir || !conv || !conv.id) return { ok: false, error: 'Missing chatsDir or conv.id' };
  if (conv.storageFormat === jcs.JSONL_FORMAT_VERSION) {
    return await jcs.writeFullJsonlConversation(chatsDir, conv, opts);
  }

  var safeId = fk.conversationFileKey(conv.id, chatsDir);
  var chatPath = path.join(chatsDir, safeId + '.json');
  var metaPath = path.join(chatsDir, safeId + '.meta.json');

  return await jcs.enqueueJsonlOperation(conv.id, async function executeLockedChatWrite() {
    if (await jcs.hasJsonlConversationFiles(chatsDir, conv.id)) {
      return await jcs.writeFullJsonlConversation(chatsDir, conv, opts);
    }
    if (fs.existsSync(chatPath)) {
      var stored = await jcs.readFullLegacyJsonConversation(chatPath);
      sg.verifySnapshot(stored, conv, opts);
    }
    return await writeLegacyJsonConversationUnlocked(chatsDir, conv, safeId, chatPath, metaPath);
  }, chatsDir);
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

  var chatFiles = Object.create(null);
  var metaFiles = Object.create(null);
  var headFiles = Object.create(null);
  var jsonlFiles = Object.create(null);
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (isStaleTempFilename(e)) continue;
    if (e.endsWith('.meta.json')) {
      metaFiles[e.slice(0, -10)] = e;
    } else if (e.endsWith('.head.json')) {
      headFiles[e.slice(0, -10)] = e;
    } else if (e.endsWith('.idx.json')) {
      continue;
    } else if (e.endsWith('.jsonl')) {
      jsonlFiles[e.slice(0, -6)] = e;
    } else if (e.endsWith('.json')) {
      chatFiles[e.slice(0, -5)] = e;
    }
  }

  var jsonlReady = Object.create(null);
  for (var jKey in headFiles) {
    if (Object.prototype.hasOwnProperty.call(jsonlFiles, jKey)) {
      jsonlReady[jKey] = true;
    }
  }

  var metas = [];
  var rebuilt = 0;
  var orphanedMetas = 0;

  // Ignore and log orphan .meta.json missing both paired .json and jsonl_v1 data files (T10)
  for (var mKey in metaFiles) {
    var hasLegacyFile = Object.prototype.hasOwnProperty.call(chatFiles, mKey);
    var hasJsonlFile = Object.prototype.hasOwnProperty.call(jsonlReady, mKey);
    if (!hasLegacyFile && !hasJsonlFile) {
      orphanedMetas++;
      console.warn('[STORAGE] Ignoring orphan metadata sidecar without chat file: ' + metaFiles[mKey]);
      continue;
    }
    try {
      var metaRaw = await fs.promises.readFile(path.join(chatsDir, metaFiles[mKey]), 'utf8');
      var parsedMeta = JSON.parse(metaRaw);
      if (parsedMeta && typeof parsedMeta.preview === 'string' && typeof parsedMeta.messageCount === 'number') {
        if (hasJsonlFile && parsedMeta.storageFormat !== jcs.JSONL_FORMAT_VERSION) {
          parsedMeta.storageFormat = jcs.JSONL_FORMAT_VERSION;
        }
        metas.push(parsedMeta);
      } else if (hasJsonlFile) {
        var winMetaRes = await jcs.readJsonlWindow(chatsDir, fk.readConversationOwner(chatsDir, mKey) || mKey, { tailUserTurns: 1, minMessagesToWindow: 0 });
        var enrichedJsonlMeta = buildMetaDescriptorFromConversation(winMetaRes.conversation, mKey, winMetaRes.index.fileBytes);
        enrichedJsonlMeta.messageCount = winMetaRes.index.entryCount;
        enrichedJsonlMeta.storageFormat = jcs.JSONL_FORMAT_VERSION;
        var enrichMetaPathJ = path.join(chatsDir, mKey + '.meta.json');
        var enrichTmpMetaJ = buildUniqueTempPath(enrichMetaPathJ);
        await enqueueSerializedWrite(enrichMetaPathJ, async function executeJsonlMetaBackfill() {
          await fs.promises.writeFile(enrichTmpMetaJ, JSON.stringify(enrichedJsonlMeta), 'utf8');
          await renameWithWindowsRetry(enrichTmpMetaJ, enrichMetaPathJ);
        });
        metas.push(enrichedJsonlMeta);
      } else {
        // Backfill missing preview/messageCount into .meta.json once without touching <convId>.json
        var enrichedMeta = await buildLegacyMetaDescriptorFromFile(chatsDir, chatFiles[mKey], mKey);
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

  // Rebuild missing .meta.json sidecars for jsonl_v1 chats cleanly using bounded tail window read
  for (var jlKey in jsonlReady) {
    if (Object.prototype.hasOwnProperty.call(metaFiles, jlKey)) continue;
    try {
      var winRebuild = await jcs.readJsonlWindow(chatsDir, fk.readConversationOwner(chatsDir, jlKey) || jlKey, { tailUserTurns: 1, minMessagesToWindow: 0 });
      var rebuiltJsonlMeta = buildMetaDescriptorFromConversation(winRebuild.conversation, jlKey, winRebuild.index.fileBytes);
      rebuiltJsonlMeta.messageCount = winRebuild.index.entryCount;
      rebuiltJsonlMeta.storageFormat = jcs.JSONL_FORMAT_VERSION;
      var metaPathJ = path.join(chatsDir, jlKey + '.meta.json');
      var tmpMetaJ = buildUniqueTempPath(metaPathJ);
      await enqueueSerializedWrite(metaPathJ, async function executeJsonlMetaRebuild() {
        await fs.promises.writeFile(tmpMetaJ, JSON.stringify(rebuiltJsonlMeta), 'utf8');
        await renameWithWindowsRetry(tmpMetaJ, metaPathJ);
      });
      metas.push(rebuiltJsonlMeta);
      metaFiles[jlKey] = jlKey + '.meta.json';
      rebuilt++;
    } catch (rebuildJErr) {
      console.warn('[STORAGE] Failed rebuilding missing jsonl meta for ' + jlKey + ':', rebuildJErr ? rebuildJErr.message : rebuildJErr);
    }
  }

  // Rebuild missing .meta.json sidecars for any legacy chat .json lacking metadata (T10)
  for (var cKey in chatFiles) {
    if (Object.prototype.hasOwnProperty.call(metaFiles, cKey)) continue;
    try {
      var rebuiltMeta = await buildLegacyMetaDescriptorFromFile(chatsDir, chatFiles[cKey], cKey);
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
    var metaItem = dirState.metas[i];
    var safeId = fk.conversationFileKey(metaItem.id, chatsDir);
    try {
      if (await jcs.hasJsonlConversationFiles(chatsDir, metaItem.id)) {
        loaded.push(await jcs.readFullJsonlConversation(chatsDir, metaItem.id));
      } else {
        var raw = await fs.promises.readFile(path.join(chatsDir, safeId + '.json'), 'utf8');
        loaded.push(JSON.parse(raw));
      }
    } catch (readErr) {
      console.warn('[STORAGE] Skipped unreadable per-chat file ' + safeId + ':', readErr ? readErr.message : readErr);
    }
  }
  loaded.sort(function sortLoadedByRecentActivity(a, b) {
    return resolveConversationActivityTimestamp(b) - resolveConversationActivityTimestamp(a);
  });
  return JSON.stringify(loaded);
}

// Read a single offloaded per-chat file (jsonl_v1 window/tail/full or legacy .json) without touching other threads
export async function loadSingleOffloadedConversation(context, convId, opts) {
  if (!context || !context.globalStorageUri || !convId) return null;
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  if (!chatsDir) return null;
  var safeId = fk.conversationFileKey(convId, chatsDir);
  try {
    if (await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
      if (opts && opts.windowOnly === true) {
        var winRes = await jcs.readJsonlWindow(chatsDir, convId, opts);
        return winRes ? winRes.conversation : null;
      }
      if (opts && (Number(opts.afterSeq) > 0 || (Array.isArray(opts.includeSeqs) && opts.includeSeqs.length > 0))) {
        return await jcs.readJsonlTailFromSeq(chatsDir, convId, opts);
      }
      return await jcs.readFullJsonlConversation(chatsDir, convId, opts);
    }
    var chatPath = path.join(chatsDir, safeId + '.json');
    return await jcs.enqueueJsonlOperation(convId, async function readLockedLegacyJsonConversation() {
      if (opts && opts.windowOnly === true) {
        return await jcs.readLegacyJsonConversationWindow(chatPath, opts);
      }
      if (opts && (Number(opts.afterSeq) > 0 || (Array.isArray(opts.includeSeqs) && opts.includeSeqs.length > 0))) {
        return await jcs.readLegacyJsonConversationTail(chatPath, opts);
      }
      return await jcs.readFullLegacyJsonConversation(chatPath);
    }, chatsDir);
  } catch (readErr) {
    if (!readErr || readErr.code !== 'ENOENT') {
      console.warn('[STORAGE] Single chat load warning for ' + safeId + ':', readErr ? readErr.message : readErr);
    }
    return null;
  }
}

// Retrieve one compacted or archived tool message by seq/toolCallId directly from disk storage
export async function loadSingleOffloadedMessageBySeqOrCallId(context, convId, targetSeq, targetCallId) {
  if (!context || !context.globalStorageUri || !convId) {
    return { message: null, ambiguous: false, matchCount: 0 };
  }
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  if (!chatsDir) {
    return { message: null, ambiguous: false, matchCount: 0 };
  }
  var safeId = fk.conversationFileKey(convId, chatsDir);
  try {
    if (await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
      return await jcs.readSingleJsonlMessageBySeqOrCallId(chatsDir, convId, {
        seq: targetSeq,
        toolCallId: targetCallId
      });
    }
    var chatPath = path.join(chatsDir, safeId + '.json');
    return await jcs.enqueueJsonlOperation(convId, async function readLockedLegacySingleMsg() {
      return await jcs.readLegacyJsonMessageBySeqOrCallId(chatPath, targetSeq, targetCallId);
    }, chatsDir);
  } catch (lookupErr) {
    if (!lookupErr || lookupErr.code !== 'ENOENT') {
      console.debug('[STORAGE] Single message disk lookup skipped for ' + safeId + ':', lookupErr ? lookupErr.message : lookupErr);
    }
  }
  return { message: null, ambiguous: false, matchCount: 0 };
}

// Update only title and updatedAt on an offloaded chat and its sidecar atomically without dropping messages
export async function patchOffloadedConversationTitle(context, convId, newTitle) {
  if (!context || !context.globalStorageUri || !convId || !newTitle) {
    return { ok: false, conversation: null };
  }
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  if (!chatsDir) {
    return { ok: false, conversation: null };
  }
  if (await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
    var patchJsonl = await jcs.patchJsonlTitle(chatsDir, convId, newTitle);
    return { ok: Boolean(patchJsonl && patchJsonl.ok), conversation: (patchJsonl && patchJsonl.head) || null };
  }
  var safeId = fk.conversationFileKey(convId, chatsDir);
  var chatPath = path.join(chatsDir, safeId + '.json');
  var metaPath = path.join(chatsDir, safeId + '.meta.json');
  return await jcs.enqueueJsonlOperation(convId, async function executeLockedTitlePatch() {
    // Re-check JSONL migration status after acquiring lock so concurrent conversion is never bypassed
    if (await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
      var patchJsonlLocked = await jcs.patchJsonlTitle(chatsDir, convId, newTitle);
      return { ok: Boolean(patchJsonlLocked && patchJsonlLocked.ok), conversation: (patchJsonlLocked && patchJsonlLocked.head) || null };
    }
    var existing = await jcs.readFullLegacyJsonConversation(chatPath);
    if (!existing || !existing.id) {
      return { ok: false, conversation: null };
    }
    var updated = Object.assign({}, existing, {
      revision: (Number(existing.revision) || 0) + 1,
      title: String(newTitle),
      updatedAt: Math.max(Number(existing.updatedAt) || 0, Date.now())
    });
    await writeLegacyJsonConversationUnlocked(chatsDir, updated, safeId, chatPath, metaPath);
    return { ok: true, conversation: updated };
  }, chatsDir);
}

// Atomically read, transform, and persist a legacy .json chat under one per-file lock so background tasks never overwrite newer disk edits
export async function updateLegacyJsonConversationAtomic(context, convId, transformFn) {
  if (!context || !context.globalStorageUri || !convId || typeof transformFn !== 'function') {
    return { ok: false, updated: false };
  }
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  if (!chatsDir) {
    return { ok: false, updated: false };
  }
  var safeId = fk.conversationFileKey(convId, chatsDir);
  var chatPath = path.join(chatsDir, safeId + '.json');
  var metaPath = path.join(chatsDir, safeId + '.meta.json');
  return await jcs.enqueueJsonlOperation(convId, async function executeLockedLegacyTransform() {
    if (await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
      return { ok: false, updated: false, skippedJsonl: true };
    }
    var existing = await jcs.readFullLegacyJsonConversation(chatPath);
    if (!existing || !existing.id) {
      return { ok: false, updated: false, skippedMissing: true };
    }
    var nextConv = transformFn(existing);
    if (!nextConv || nextConv === existing) {
      return { ok: true, updated: false, conversation: existing };
    }
    await writeLegacyJsonConversationUnlocked(chatsDir, nextConv, safeId, chatPath, metaPath);
    return { ok: true, updated: true, conversation: nextConv };
  }, chatsDir);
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
  // Local VS Code windows have independent memento caches. Use shared disk from the first save.
  var localStorage = context.globalStorageUri?.scheme === 'file';
  var shouldOffload = Boolean(context.globalStorageUri && (localStorage || alreadyOffloaded || totalBytes >= thresholdBytes));

  if (!shouldOffload) {
    await cs.saveStoredConversations(context, serialized);
    return { ok: true, mode: 'globalState', bytes: totalBytes };
  }

  var parsedList = typeof conversationsPayload === 'string' ? JSON.parse(serialized || '[]') : conversationsPayload;
  if (!Array.isArray(parsedList)) {
    return { ok: false, mode: 'invalid', bytes: totalBytes };
  }

  var dirtySet = (o.dirtyIds && typeof o.dirtyIds === 'object') ? o.dirtyIds : null;
  var migratingInlineChats = !alreadyOffloaded;
  var chatsDir = resolveChatsDir(context.globalStorageUri);
  var writtenCount = 0;

  // Offload order (S7): write file -> verify -> update meta last -> remove inline globalState payload
  for (var i = 0; i < parsedList.length; i++) {
    var conv = parsedList[i];
    if (!conv || !conv.id) continue;
    if (!migratingInlineChats && dirtySet && !Object.prototype.hasOwnProperty.call(dirtySet, conv.id)) {
      continue;
    }
    if (migratingInlineChats) {
      var jsonlWrite = await jcs.writeFullJsonlConversation(chatsDir, conv, o);
      var expectedMessageCount = Array.isArray(conv.messages) ? conv.messages.length : 0;
      if (!jsonlWrite || jsonlWrite.ok !== true || jsonlWrite.storageFormat !== jcs.JSONL_FORMAT_VERSION || jsonlWrite.messageCount !== expectedMessageCount) {
        throw new Error('Initial JSONL offload verification failed for conversation ' + conv.id);
      }
    } else {
      await saveConversationFileAtomic(chatsDir, conv, o);
    }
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

// Delete an explicitly removed conversation's offloaded chat, meta, jsonl_v1 files, external checkpoints, and unreferenced blobs
export async function deleteOffloadedConversationFile(context, convId) {
  if (!context || !convId) return { ok: false };
  var chatsDir = context.globalStorageUri ? resolveChatsDir(context.globalStorageUri) : '';
  if (chatsDir) {
    await jcs.enqueueJsonlOperation(convId, async function runLockedDeleteOffload() {
      var safeId = fk.conversationFileKey(convId, chatsDir);
      var owner = fk.readConversationOwner(chatsDir, safeId);
      if (owner && owner !== convId) throw new Error('Refusing to delete a different conversation');
      if (!owner && (fs.existsSync(path.join(chatsDir, safeId + '.json')) ||
          fs.existsSync(path.join(chatsDir, safeId + '.jsonl')))) {
        throw new Error('Unable to verify conversation ownership before deletion');
      }
      var targets = [
        path.join(chatsDir, safeId + '.json'),
        path.join(chatsDir, safeId + '.meta.json'),
        path.join(chatsDir, safeId + '.head.json'),
        path.join(chatsDir, safeId + '.jsonl'),
        path.join(chatsDir, safeId + '.idx.json')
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
      try {
        var indexPageFiles = await fs.promises.readdir(chatsDir);
        var indexPagePrefix = safeId + '.idxp.';
        for (var pageIndex = 0; pageIndex < indexPageFiles.length; pageIndex++) {
          if (indexPageFiles[pageIndex].indexOf(indexPagePrefix) !== 0) continue;
          try {
            await fs.promises.unlink(path.join(chatsDir, indexPageFiles[pageIndex]));
          } catch (pageDeleteErr) {
            if (!pageDeleteErr || pageDeleteErr.code !== 'ENOENT') {
              console.warn('[STORAGE] Failed deleting index page ' + indexPageFiles[pageIndex] + ':', pageDeleteErr ? pageDeleteErr.message : pageDeleteErr);
            }
          }
        }
      } catch (pageScanErr) {
        if (!pageScanErr || pageScanErr.code !== 'ENOENT') {
          console.warn('[STORAGE] Failed scanning index pages for ' + safeId + ':', pageScanErr ? pageScanErr.message : pageScanErr);
        }
      }
    }, chatsDir);
    try {
      await tb.garbageCollectUnreferencedBlobs(chatsDir);
    } catch (gcErr) {
      console.warn('[STORAGE] Blob GC notice after delete:', gcErr ? gcErr.message : gcErr);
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
        if (entries[i].endsWith('.json') || entries[i].endsWith('.jsonl') ||
            entries[i].indexOf('.idxp.') !== -1 || isStaleTempFilename(entries[i])) {
          try {
            await fs.promises.unlink(path.join(chatsDir, entries[i]));
          } catch (unlinkErr) {
            console.warn('[STORAGE] Clear-all unlink warning for ' + entries[i] + ':', unlinkErr ? unlinkErr.message : unlinkErr);
          }
        }
      }
      var blobsDir = tb.resolveBlobsDir(chatsDir);
      try {
        var blobEntries = await fs.promises.readdir(blobsDir);
        for (var bi = 0; bi < blobEntries.length; bi++) {
          await fs.promises.unlink(path.join(blobsDir, blobEntries[bi]));
        }
      } catch (blobClrErr) {
        if (!blobClrErr || blobClrErr.code !== 'ENOENT') {
          console.warn('[STORAGE] Clear-all blobsDir warning:', blobClrErr ? blobClrErr.message : blobClrErr);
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
