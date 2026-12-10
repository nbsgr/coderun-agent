// conversationsService.js
// Coordinates saving and loading conversation histories with webview media URI resolution.
// Pure functions, traditional function declarations only.

import * as fs from 'fs';
import * as path from 'path';
import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as ccs from '../../repository/chats/compactionCheckpointStore.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as mu from '../media/mediaUriRewriter.js';
import * as cm from './conversationSchemaMigrator.js';
import * as csr from './conversationStatusReconciler.js';
import * as lsh from './liveStatusHooks.js';
import * as ps from './preserveStoredConversations.js';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as vs from 'vscode';

// ==========================================
// CONVERSATION SYNC SERVICE (HOST-OWNED DEBOUNCE)
// ==========================================

var HOST_SAVE_DEBOUNCE_MS = 500;
var _dirtyConversationIds = {};
var _pendingRawPayload = null;
var _pendingPartialsById = {};
var _pendingContext = null;
var _debounceTimer = null;
var _knownJsonByScope = Object.create(null);

function resolveStorageScopeKey(extensionContext) {
  var uri = extensionContext && extensionContext.globalStorageUri;
  var fsPath = uri && (uri.fsPath || uri.path || (typeof uri === 'string' ? uri : ''));
  return fsPath || 'default';
}

function getScopeSnapshotMap(extensionContext) {
  var key = resolveStorageScopeKey(extensionContext);
  if (!_knownJsonByScope[key]) {
    _knownJsonByScope[key] = Object.create(null);
  }
  return _knownJsonByScope[key];
}

function updateScopeSnapshotFromList(extensionContext, list) {
  if (!Array.isArray(list)) return;
  var snap = getScopeSnapshotMap(extensionContext);
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item && item.id) {
      snap[item.id] = JSON.stringify(item);
    }
  }
}

function parseConversationArraySafe(payload) {
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== 'string') return [];
  try {
    var parsed = JSON.parse(payload || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (parseErr) {
    console.debug('[STORAGE] Failed parsing conversation array:', parseErr ? parseErr.message : parseErr);
    return [];
  }
}

async function readSingleOffloadedConversation(extensionContext, convId) {
  if (!extensionContext || !extensionContext.globalStorageUri || !convId) return null;
  var chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
  if (!chatsDir) return null;
  var safeId = String(convId).replace(/[^A-Za-z0-9_-]/g, '_') || 'default';
  var filePath = path.join(chatsDir, safeId + '.json');
  try {
    var raw = await fs.promises.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (readErr) {
    if (!readErr || readErr.code !== 'ENOENT') {
      console.debug('[STORAGE] Single offloaded chat read skipped for ' + safeId + ':', readErr ? readErr.message : readErr);
    }
    return null;
  }
}

function mergePartialConversationsIntoList(existingList, partialList) {
  var mergedById = {};
  var out = [];
  for (var i = 0; i < existingList.length; i++) {
    var ec = existingList[i];
    if (ec && ec.id) {
      mergedById[ec.id] = out.length;
      out.push(ec);
    }
  }
  for (var j = 0; j < partialList.length; j++) {
    var pc = partialList[j];
    if (!pc || !pc.id) continue;
    if (Object.prototype.hasOwnProperty.call(mergedById, pc.id)) {
      out[mergedById[pc.id]] = pc;
    } else {
      mergedById[pc.id] = out.length;
      out.push(pc);
    }
  }
  return out;
}

// Mark a conversation ID as having unsaved changes in host memory
export function markConversationDirty(conversationId) {
  if (conversationId) {
    _dirtyConversationIds[String(conversationId)] = true;
  }
}

// Read currently dirty conversation IDs (used by tests and deactivate() diagnostics)
export function getDirtyConversationIds() {
  return Object.keys(_dirtyConversationIds);
}

// Detect which conversation IDs changed between existing and incoming arrays
function detectChangedConversationIds(existingRaw, nextRaw) {
  var changed = {};
  try {
    var prevList = typeof existingRaw === 'string' ? JSON.parse(existingRaw || '[]') : (existingRaw || []);
    var nextList = typeof nextRaw === 'string' ? JSON.parse(nextRaw || '[]') : (nextRaw || []);
    var prevJsonById = {};
    for (var pi = 0; pi < prevList.length; pi++) {
      var prevItem = prevList[pi];
      if (prevItem && prevItem.id) {
        var comparablePrev = (Number(prevItem.schemaVersion) >= cm.CURRENT_CHAT_SCHEMA_VERSION)
          ? cm.migrateConversationsPayload([prevItem])[0]
          : prevItem;
        prevJsonById[prevItem.id] = JSON.stringify(comparablePrev);
      }
    }
    for (var ni = 0; ni < nextList.length; ni++) {
      var nc = nextList[ni];
      if (!nc || !nc.id) continue;
      if (JSON.stringify(nc) !== prevJsonById[nc.id]) {
        changed[nc.id] = true;
      }
    }
  } catch (diffErr) {
    console.debug('[STORAGE] Dirty scan fallback:', diffErr ? diffErr.message : diffErr);
  }
  return changed;
}

// Persist conversations immediately through unified adapter (supports full payload or single-chat partial updates)
export async function saveConversations(message, extensionContext, opts) {
  if (!message || (!message.conversations && !message.partialConversations) || !extensionContext) {
    return { ok: false };
  }
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;

    // Fast path: when already offloaded and only partial conversations arrived, touch ONLY those chat files on disk
    if (message.partialConversations && !message.conversations && idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var partialList = parseConversationArraySafe(message.partialConversations);
      var stampedPartials = cm.migrateConversationsPayload(partialList);
      var chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
      var snapPartial = getScopeSnapshotMap(extensionContext);
      var partialWritten = 0;
      for (var pi = 0; pi < stampedPartials.length; pi++) {
        var nextConv = stampedPartials[pi];
        if (!nextConv || !nextConv.id) continue;
        var existingSingle = await readSingleOffloadedConversation(extensionContext, nextConv.id);
        var protectedArr = existingSingle
          ? ps.preserveStoredConversationToolData([existingSingle], [nextConv])
          : [nextConv];
        var finalConv = protectedArr[0] || nextConv;
        await csa.saveConversationFileAtomic(chatsDir, finalConv);
        snapPartial[finalConv.id] = JSON.stringify(finalConv);
        delete _dirtyConversationIds[finalConv.id];
        partialWritten++;
      }
      if (partialWritten > 0) {
        console.log('[STORAGE] Saved ' + partialWritten + ' dirty conversation file(s) atomically under ' + chatsDir);
      }
      return { ok: true, mode: 'file_offloaded', writtenCount: partialWritten };
    }

    var existingRaw = '[]';
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      existingRaw = await csa.loadStoredConversationsUnified(extensionContext);
    } else {
      var migGuard = await cm.migrateStoredConversationsWithBackup(extensionContext);
      existingRaw = (migGuard && migGuard.payload)
        ? migGuard.payload
        : await csa.loadStoredConversationsUnified(extensionContext);
    }
    var existingList = parseConversationArraySafe(existingRaw);
    updateScopeSnapshotFromList(extensionContext, existingList);

    var incomingPayload = message.conversations;
    var dirtyMap = (opts && opts.dirtyIds) ? opts.dirtyIds : null;
    if (!incomingPayload && message.partialConversations) {
      var partialItems = parseConversationArraySafe(message.partialConversations);
      incomingPayload = mergePartialConversationsIntoList(existingList, partialItems);
      if (!dirtyMap) {
        dirtyMap = {};
        for (var pdi = 0; pdi < partialItems.length; pdi++) {
          if (partialItems[pdi] && partialItems[pdi].id) {
            dirtyMap[partialItems[pdi].id] = true;
          }
        }
      }
    }

    var stampedPayload = cm.migrateConversationsPayload(incomingPayload);
    var protectedPayload = ps.preserveStoredConversationToolData(existingRaw, stampedPayload);
    if (!dirtyMap) {
      dirtyMap = detectChangedConversationIds(existingRaw, protectedPayload);
    }
    var configuredThreshold = 0;
    try {
      var vsCfg = vs.workspace && typeof vs.workspace.getConfiguration === 'function' ? vs.workspace.getConfiguration('coderun') : null;
      configuredThreshold = Number((vsCfg && typeof vsCfg.get === 'function' && vsCfg.get('storage.perChatThresholdBytes')) || 0);
    } catch (cfgErr) {
      console.debug('[STORAGE] Threshold config fallback:', cfgErr ? cfgErr.message : cfgErr);
    }
    var thresholdBytes = (opts && opts.thresholdBytes) || (configuredThreshold >= 65536 ? configuredThreshold : csa.DEFAULT_PER_CHAT_OFFLOAD_BYTES);
    var result = await csa.saveStoredConversationsUnified(extensionContext, protectedPayload, {
      dirtyIds: dirtyMap,
      thresholdBytes: thresholdBytes
    });
    updateScopeSnapshotFromList(extensionContext, parseConversationArraySafe(protectedPayload));
    for (var flushedId in dirtyMap) {
      delete _dirtyConversationIds[flushedId];
    }
    return result;
  } catch (e) {
    console.error('[CODERUN] Failed to save conversations:', e ? e.message : e);
    return { ok: false, error: e ? e.message : 'save error' };
  }
}

// Schedule a host-owned 500ms debounced save (tracks only changed conversation IDs)
export function scheduleHostSaveConversations(message, extensionContext, delayMs) {
  if (!message || (!message.conversations && !message.partialConversations) || !extensionContext) return;
  _pendingContext = extensionContext;

  if (message.partialConversations) {
    var partialArr = parseConversationArraySafe(message.partialConversations);
    for (var pi = 0; pi < partialArr.length; pi++) {
      var pConv = partialArr[pi];
      if (pConv && pConv.id) {
        _pendingPartialsById[pConv.id] = pConv;
        _dirtyConversationIds[pConv.id] = true;
      }
    }
    if (Array.isArray(message.changedIds)) {
      for (var ci = 0; ci < message.changedIds.length; ci++) {
        if (message.changedIds[ci]) {
          _dirtyConversationIds[message.changedIds[ci]] = true;
        }
      }
    }
  }

  if (message.conversations) {
    _pendingRawPayload = message.conversations;
    var snap = getScopeSnapshotMap(extensionContext);
    var hasKnownSnap = Object.keys(snap).length > 0;
    var list = parseConversationArraySafe(message.conversations);
    for (var i = 0; i < list.length; i++) {
      var conv = list[i];
      if (!conv || !conv.id) continue;
      if (!hasKnownSnap || JSON.stringify(conv) !== snap[conv.id]) {
        _dirtyConversationIds[conv.id] = true;
      }
    }
  }

  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
  }
  var waitMs = (typeof delayMs === 'number' && delayMs >= 0) ? delayMs : HOST_SAVE_DEBOUNCE_MS;
  _debounceTimer = setTimeout(function onHostDebounceFire() {
    _debounceTimer = null;
    flushDirtyConversations(_pendingContext).catch(function onFlushErr(err) {
      console.error('[STORAGE] Debounced flush error:', err ? err.message : err);
    });
  }, waitMs);
}

// Immediately flush only dirty conversations (called on permission decision, tool batch end, dispose, and deactivate T12)
export async function flushDirtyConversations(extensionContext, opts) {
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  var targetCtx = extensionContext || _pendingContext;
  var dirtyKeys = Object.keys(_dirtyConversationIds);
  var pendingPartialKeys = Object.keys(_pendingPartialsById);
  if (!targetCtx || (dirtyKeys.length === 0 && pendingPartialKeys.length === 0) || (!_pendingRawPayload && pendingPartialKeys.length === 0)) {
    return { flushed: 0, dirtyIds: dirtyKeys };
  }

  var payloadToWrite = _pendingRawPayload;
  _pendingRawPayload = null;
  var partialsToWrite = [];
  for (var pki = 0; pki < pendingPartialKeys.length; pki++) {
    partialsToWrite.push(_pendingPartialsById[pendingPartialKeys[pki]]);
  }
  _pendingPartialsById = {};

  var saveMsg = {};
  if (payloadToWrite) {
    saveMsg.conversations = payloadToWrite;
    if (partialsToWrite.length > 0) {
      saveMsg.conversations = mergePartialConversationsIntoList(parseConversationArraySafe(payloadToWrite), partialsToWrite);
    }
  } else {
    saveMsg.partialConversations = partialsToWrite;
  }

  var saveOpts = Object.assign({}, opts || {});
  if (!saveOpts.dirtyIds && !payloadToWrite) {
    saveOpts.dirtyIds = Object.assign({}, _dirtyConversationIds);
  }
  var res = await saveConversations(saveMsg, targetCtx, saveOpts);
  return { flushed: Math.max(dirtyKeys.length, partialsToWrite.length), dirtyIds: dirtyKeys, result: res };
}

export function attachExternalV2CheckpointBanners(reconciledPayload, extensionContext) {
  var cpMap = ccs.loadAllCompactionCheckpoints(extensionContext);
  if (!cpMap || Object.keys(cpMap).length === 0) return reconciledPayload;
  var wasString = typeof reconciledPayload === 'string';
  var list = reconciledPayload;
  if (wasString) {
    try {
      list = JSON.parse(reconciledPayload || '[]');
    } catch (cpParseErr) {
      console.debug('[CHAT] External checkpoint banner parse skipped:', cpParseErr ? cpParseErr.message : cpParseErr);
      return reconciledPayload;
    }
  }
  if (!Array.isArray(list)) return reconciledPayload;
  var changed = false;
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var conv = list[i];
    if (conv && conv.id && cpMap[conv.id]) {
      var rec = cpMap[conv.id];
      out.push(Object.assign({}, conv, {
        v2CompactionCheckpoint: {
          isV2: true,
          id: 'v2_cp',
          frontiers: rec.frontiers || null,
          stepFoldUpToSeq: rec.stepFoldUpToSeq || 0,
          metrics: rec.lastMetrics || null
        }
      }));
      changed = true;
    } else {
      out.push(conv);
    }
  }
  if (!changed) return reconciledPayload;
  return wasString ? JSON.stringify(out) : out;
}

function sendLoadedConversationsToWebview(webview, extensionContext, storedPayload) {
  var migrated = cm.migrateConversationsPayload(storedPayload);
  var reconciled = csr.reconcileOrphanedToolStatuses(migrated, lsh.getLiveConversationHooks());
  var withBanners = attachExternalV2CheckpointBanners(reconciled, extensionContext);
  var selectedModel = sm.getSelectedModel(extensionContext);
  var selectedProvider = sm.getSelectedProvider(extensionContext);
  var storedWithWebviewUris = mu.convertStoredConversationsToWebviewUris(webview, withBanners);
  wr.postWebviewMessage(webview, {
    type: 'loadConversations',
    conversations: storedWithWebviewUris,
    selectedModel: selectedModel,
    selectedProvider: selectedProvider
  }, '[CHAT]');
}

export function requestConversations(webview, extensionContext) {
  if (!extensionContext) {
    wr.postWebviewMessage(webview, { type: 'loadConversations', conversations: '[]', selectedModel: '', selectedProvider: '' }, '[CHAT]');
    return Promise.resolve();
  }
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    if (idxState && idxState.mode === 'file_offloaded') {
      return csa.loadStoredConversationsUnified(extensionContext).then(function onLoadedOffload(offloadedRaw) {
        updateScopeSnapshotFromList(extensionContext, parseConversationArraySafe(offloadedRaw));
        sendLoadedConversationsToWebview(webview, extensionContext, offloadedRaw);
      }).catch(function onLoadOffloadErr(err) {
        console.debug('[CHAT] Error loading offloaded conversations:', err ? err.message : err);
        wr.postWebviewMessage(webview, { type: 'loadConversations', conversations: '[]', selectedModel: '', selectedProvider: '' }, '[CHAT]');
      });
    }

    var stored = cs.loadStoredConversations(extensionContext);
    if (cm.needsSchemaMigration(stored) && extensionContext.globalStorageUri) {
      return cm.migrateStoredConversationsWithBackup(extensionContext).then(function onMigDone(migState) {
        var nextStored = (migState && migState.payload) ? migState.payload : stored;
        sendLoadedConversationsToWebview(webview, extensionContext, nextStored);
      }).catch(function onMigErr(e) {
        console.debug('[CHAT] Error loading stored conversations:', e ? e.message : e);
        wr.postWebviewMessage(webview, { type: 'loadConversations', conversations: '[]', selectedModel: '', selectedProvider: '' }, '[CHAT]');
      });
    }
    sendLoadedConversationsToWebview(webview, extensionContext, stored);
    return Promise.resolve();
  } catch (e) {
    console.debug('[CHAT] Error loading stored conversations:', e ? e.message : e);
    wr.postWebviewMessage(webview, { type: 'loadConversations', conversations: '[]', selectedModel: '', selectedProvider: '' }, '[CHAT]');
    return Promise.resolve();
  }
}
