// conversationsService.js
// Coordinates saving and loading conversation histories with webview media URI resolution.
// Pure functions, traditional function declarations only.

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
var _pendingContext = null;
var _debounceTimer = null;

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
      if (prevList[pi] && prevList[pi].id) {
        prevJsonById[prevList[pi].id] = JSON.stringify(prevList[pi]);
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

// Persist conversations immediately through unified adapter (offloading > threshold atomically)
export async function saveConversations(message, extensionContext, opts) {
  if (!message || !message.conversations || !extensionContext) return { ok: false };
  try {
    var migGuard = await cm.migrateStoredConversationsWithBackup(extensionContext);
    var existingRaw = (migGuard && migGuard.payload)
      ? migGuard.payload
      : await csa.loadStoredConversationsUnified(extensionContext);
    var stampedPayload = cm.migrateConversationsPayload(message.conversations);
    var protectedPayload = ps.preserveStoredConversationToolData(existingRaw, stampedPayload);
    var dirtyMap = (opts && opts.dirtyIds) ? opts.dirtyIds : detectChangedConversationIds(existingRaw, protectedPayload);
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
    for (var flushedId in dirtyMap) {
      delete _dirtyConversationIds[flushedId];
    }
    return result;
  } catch (e) {
    console.error('[CODERUN] Failed to save conversations:', e ? e.message : e);
    return { ok: false, error: e ? e.message : 'save error' };
  }
}

// Schedule a host-owned 500ms debounced save (replaces unreliable webview timers, A8)
export function scheduleHostSaveConversations(message, extensionContext, delayMs) {
  if (!message || !message.conversations || !extensionContext) return;
  _pendingRawPayload = message.conversations;
  _pendingContext = extensionContext;
  try {
    var list = typeof message.conversations === 'string' ? JSON.parse(message.conversations || '[]') : message.conversations;
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id) {
          _dirtyConversationIds[list[i].id] = true;
        }
      }
    }
  } catch (parseErr) {
    console.debug('[STORAGE] Failed indexing scheduled dirty IDs:', parseErr ? parseErr.message : parseErr);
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
  if (!targetCtx || dirtyKeys.length === 0 || !_pendingRawPayload) {
    return { flushed: 0, dirtyIds: dirtyKeys };
  }
  var payloadToWrite = _pendingRawPayload;
  _pendingRawPayload = null;
  var dirtyMapSnapshot = Object.assign({}, _dirtyConversationIds);
  var res = await saveConversations({ conversations: payloadToWrite }, targetCtx, Object.assign({ dirtyIds: dirtyMapSnapshot }, opts || {}));
  return { flushed: dirtyKeys.length, dirtyIds: dirtyKeys, result: res };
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
