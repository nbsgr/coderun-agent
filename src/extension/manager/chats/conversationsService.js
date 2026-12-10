// conversationsService.js
// Coordinates saving and loading conversation histories with webview media URI resolution.
// Pure functions, traditional function declarations only.

import * as fs from 'fs';
import * as path from 'path';
import * as cr from 'node:crypto';
import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as ccs from '../../repository/chats/compactionCheckpointStore.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as mu from '../media/mediaUriRewriter.js';
import * as cm from './conversationSchemaMigrator.js';
import * as csr from './conversationStatusReconciler.js';
import * as lsh from './liveStatusHooks.js';
import * as ps from './preserveStoredConversations.js';
import * as wcm from './windowConversationMessages.js';
import * as cds from './conversationDeltaSync.js';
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
var _deltaChainsByConvId = Object.create(null);

function enqueueConversationDeltaWrite(convId, deltaTaskFn) {
  var key = String(convId || '_default');
  var prev = _deltaChainsByConvId[key] || Promise.resolve();
  var next = prev.catch(function ignorePriorDeltaErr() { return null; }).then(deltaTaskFn);
  function clearDeltaChain() {
    if (_deltaChainsByConvId[key] === tracked) {
      delete _deltaChainsByConvId[key];
    }
    return null;
  }
  var tracked = next.then(clearDeltaChain, clearDeltaChain);
  _deltaChainsByConvId[key] = tracked;
  return next;
}

async function awaitPendingDeltaChains() {
  var pendingKeys = Object.keys(_deltaChainsByConvId);
  if (pendingKeys.length === 0) return;
  var promises = [];
  for (var i = 0; i < pendingKeys.length; i++) {
    promises.push(_deltaChainsByConvId[pendingKeys[i]]);
  }
  await Promise.allSettled(promises);
}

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

function computeConversationDigest(conv) {
  if (!conv) return '';
  var serialized = typeof conv === 'string' ? conv : JSON.stringify(conv);
  return cr.createHash('sha256').update(serialized).digest('hex') + ':' + serialized.length;
}

export function updateScopeSnapshotFromList(extensionContext, list) {
  if (!Array.isArray(list)) return;
  var snap = getScopeSnapshotMap(extensionContext);
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item && item.id && !item.isSummaryOnly) {
      snap[item.id] = computeConversationDigest(item);
    }
  }
}

// Check whether an array or JSON string contains unloaded UI summary stubs
function filterOutSummaryOnlyStubs(list) {
  if (!Array.isArray(list)) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item && item.id && item.isSummaryOnly !== true) {
      out.push(item);
    }
  }
  return out;
}

// Restore full existing records over any accidental isSummaryOnly stubs before full-list persistence
function restoreExistingRecordsOverSummaryStubs(existingList, incomingRawOrList) {
  var incomingArr = parseConversationArraySafe(incomingRawOrList);
  if (incomingArr.length === 0) return incomingRawOrList;
  var hasSummaryStub = false;
  for (var i = 0; i < incomingArr.length; i++) {
    if (incomingArr[i] && incomingArr[i].isSummaryOnly === true) {
      hasSummaryStub = true;
      break;
    }
  }
  if (!hasSummaryStub) return incomingRawOrList;
  var existingById = {};
  if (Array.isArray(existingList)) {
    for (var ei = 0; ei < existingList.length; ei++) {
      var ex = existingList[ei];
      if (ex && ex.id) existingById[ex.id] = ex;
    }
  }
  var merged = [];
  for (var mi = 0; mi < incomingArr.length; mi++) {
    var inc = incomingArr[mi];
    if (inc && inc.isSummaryOnly === true) {
      if (inc.id && existingById[inc.id]) {
        merged.push(existingById[inc.id]);
      }
      continue;
    }
    merged.push(inc);
  }
  return typeof incomingRawOrList === 'string' ? JSON.stringify(merged) : merged;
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
        var comparablePrev = (Number(prevItem.schemaVersion) >= 3)
          ? cm.migrateConversationsPayload([prevItem])[0]
          : prevItem;
        prevJsonById[prevItem.id] = computeConversationDigest(comparablePrev);
      }
    }
    for (var ni = 0; ni < nextList.length; ni++) {
      var nc = nextList[ni];
      if (!nc || !nc.id) continue;
      if (computeConversationDigest(nc) !== prevJsonById[nc.id]) {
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
      var partialList = filterOutSummaryOnlyStubs(parseConversationArraySafe(message.partialConversations));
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
        var finalConv = wcm.stripWindowingRuntimeFields(protectedArr[0] || nextConv);
        await csa.saveConversationFileAtomic(chatsDir, finalConv);
        snapPartial[finalConv.id] = computeConversationDigest(finalConv);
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
      var partialItems = filterOutSummaryOnlyStubs(parseConversationArraySafe(message.partialConversations));
      incomingPayload = mergePartialConversationsIntoList(existingList, partialItems);
      if (!dirtyMap) {
        dirtyMap = {};
        for (var pdi = 0; pdi < partialItems.length; pdi++) {
          if (partialItems[pdi] && partialItems[pdi].id) {
            dirtyMap[partialItems[pdi].id] = true;
          }
        }
      }
    } else if (incomingPayload) {
      incomingPayload = restoreExistingRecordsOverSummaryStubs(existingList, incomingPayload);
    }

    var stampedPayload = cm.migrateConversationsPayload(incomingPayload);
    var protectedPayload = ps.preserveStoredConversationToolData(existingRaw, stampedPayload);
    var cleanedPayloadList = parseConversationArraySafe(protectedPayload).map(wcm.stripWindowingRuntimeFields);
    var cleanedPayloadStr = typeof protectedPayload === 'string' ? JSON.stringify(cleanedPayloadList) : cleanedPayloadList;
    if (!dirtyMap) {
      dirtyMap = detectChangedConversationIds(existingRaw, cleanedPayloadList);
    }
    var configuredThreshold = 0;
    try {
      var vsCfg = vs.workspace && typeof vs.workspace.getConfiguration === 'function' ? vs.workspace.getConfiguration('coderun') : null;
      configuredThreshold = Number((vsCfg && typeof vsCfg.get === 'function' && vsCfg.get('storage.perChatThresholdBytes')) || 0);
    } catch (cfgErr) {
      console.debug('[STORAGE] Threshold config fallback:', cfgErr ? cfgErr.message : cfgErr);
    }
    var thresholdBytes = (opts && opts.thresholdBytes) || (configuredThreshold >= 65536 ? configuredThreshold : csa.DEFAULT_PER_CHAT_OFFLOAD_BYTES);
    var result = await csa.saveStoredConversationsUnified(extensionContext, cleanedPayloadStr, {
      dirtyIds: dirtyMap,
      thresholdBytes: thresholdBytes
    });
    updateScopeSnapshotFromList(extensionContext, cleanedPayloadList);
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
    var partialArr = filterOutSummaryOnlyStubs(parseConversationArraySafe(message.partialConversations));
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
      if (!conv || !conv.id || conv.isSummaryOnly === true) continue;
      if (!hasKnownSnap || computeConversationDigest(conv) !== snap[conv.id]) {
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
  await awaitPendingDeltaChains();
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

// Normalize a parsed conversation array once for webview display (single-pass pipeline)
export function normalizeConversationsListForWebview(webview, extensionContext, convList, opts) {
  if (!Array.isArray(convList)) return [];
  var migrated = cm.migrateConversationsPayload(convList);
  var reconciled = csr.reconcileOrphanedToolStatuses(migrated, lsh.getLiveConversationHooks());
  var withBanners = attachExternalV2CheckpointBanners(reconciled, extensionContext);
  var windowedList = withBanners;
  if (!(opts && opts.disableWindowing === true)) {
    windowedList = [];
    for (var wi = 0; wi < withBanners.length; wi++) {
      var item = withBanners[wi];
      if (item && Array.isArray(item.messages) && (item.messages.length > wcm.DEFAULT_MIN_MESSAGES_TO_WINDOW || (opts && opts.forceWindow))) {
        windowedList.push(wcm.windowConversationMessages(item, opts));
      } else {
        windowedList.push(item);
      }
    }
  }
  return mu.convertStoredConversationsToWebviewUris(webview, windowedList);
}

function sendLoadedConversationsToWebview(webview, extensionContext, storedPayload) {
  var parsed = parseConversationArraySafe(storedPayload);
  var normalized = normalizeConversationsListForWebview(webview, extensionContext, parsed);
  var selectedModel = sm.getSelectedModel(extensionContext);
  var selectedProvider = sm.getSelectedProvider(extensionContext);
  wr.postWebviewMessage(webview, {
    type: 'loadConversations',
    conversations: JSON.stringify(normalized),
    selectedModel: selectedModel,
    selectedProvider: selectedProvider
  }, '[CHAT]');
}

// Hydrate a single full conversation on demand when user clicks an unloaded summary thread
export async function loadAndSendSingleConversation(webview, extensionContext, conversationId) {
  if (!webview || !extensionContext || !conversationId) return { ok: false };
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var targetConv = null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      targetConv = await csa.loadSingleOffloadedConversation(extensionContext, conversationId);
    } else {
      var inlineList = parseConversationArraySafe(cs.loadStoredConversations(extensionContext));
      for (var i = 0; i < inlineList.length; i++) {
        if (inlineList[i] && inlineList[i].id === conversationId) {
          targetConv = inlineList[i];
          break;
        }
      }
    }
    if (!targetConv) {
      wr.postWebviewMessage(webview, {
        type: 'singleConversationLoaded',
        conversationId: conversationId,
        conversation: null,
        notFound: true
      }, '[CHAT]');
      return { ok: false, notFound: true };
    }
    updateScopeSnapshotFromList(extensionContext, [targetConv]);
    if (idxState && idxState.mode === 'file_offloaded' && (Number(targetConv.schemaVersion) || 0) < cm.CURRENT_CHAT_SCHEMA_VERSION) {
      cm.migrateSingleOffloadedConversationOnOpen(extensionContext, targetConv).catch(function onSingleMigErr(migErr) {
        console.debug('[CHAT SCHEMA] Background v4 migration skipped:', migErr ? migErr.message : migErr);
      });
    }
    var normalizedArr = normalizeConversationsListForWebview(webview, extensionContext, [targetConv]);
    var normalizedConv = normalizedArr[0] || targetConv;
    wr.postWebviewMessage(webview, {
      type: 'singleConversationLoaded',
      conversationId: conversationId,
      conversation: normalizedConv
    }, '[CHAT]');
    return { ok: true, conversation: normalizedConv };
  } catch (loadErr) {
    console.error('[CHAT] Failed loading single conversation ' + conversationId + ':', loadErr ? loadErr.message : loadErr);
    wr.postWebviewMessage(webview, {
      type: 'singleConversationLoaded',
      conversationId: conversationId,
      conversation: null,
      error: loadErr ? loadErr.message : 'Load failed'
    }, '[CHAT]');
    return { ok: false, error: loadErr ? loadErr.message : 'Load failed' };
  }
}

// Apply a host-authoritative delta upsert/truncate onto storage without risking prefix loss
export async function saveConversationDeltaOnHost(message, webview, extensionContext, opts) {
  var convId = (message && (message.conversationId || (message.delta && message.delta.conversationId) || message.id)) || '';
  if (!extensionContext || !convId) {
    return { ok: false, error: 'Missing extensionContext or conversationId' };
  }
  return await enqueueConversationDeltaWrite(convId, async function runLockedDeltaSave() {
    try {
      var deltaObj = Object.assign({ conversationId: convId }, (message && message.delta && typeof message.delta === 'object') ? message.delta : message);
      var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
        ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
        : null;
      var isOffloaded = Boolean(idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri);

      var existingConv = null;
      var inlineList = null;
      var inlineMatchIdx = -1;
      if (isOffloaded) {
        existingConv = await csa.loadSingleOffloadedConversation(extensionContext, convId);
      } else {
        inlineList = parseConversationArraySafe(cs.loadStoredConversations(extensionContext));
        for (var ii = 0; ii < inlineList.length; ii++) {
          if (inlineList[ii] && inlineList[ii].id === convId) {
            existingConv = inlineList[ii];
            inlineMatchIdx = ii;
            break;
          }
        }
      }

      var deltaResult = cds.applyConversationDeltaToRecord(existingConv, deltaObj);
      var finalConv = wcm.stripWindowingRuntimeFields(deltaResult.conversation);

      if (isOffloaded) {
        var chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
        await csa.saveConversationFileAtomic(chatsDir, finalConv);
      } else {
        var nextList = Array.isArray(inlineList) ? inlineList.slice() : [];
        if (inlineMatchIdx !== -1) {
          nextList[inlineMatchIdx] = finalConv;
        } else {
          nextList.unshift(finalConv);
        }
        var thresholdBytes = (opts && opts.thresholdBytes) || csa.DEFAULT_PER_CHAT_OFFLOAD_BYTES;
        await csa.saveStoredConversationsUnified(extensionContext, JSON.stringify(nextList), {
          dirtyIds: Object.assign({}, { [convId]: true }),
          thresholdBytes: thresholdBytes
        });
      }

      updateScopeSnapshotFromList(extensionContext, [finalConv]);
      delete _dirtyConversationIds[convId];
      delete _pendingPartialsById[convId];

      if (webview) {
        wr.postWebviewMessage(webview, {
          type: 'conversationDeltaAck',
          conversationId: convId,
          seqAssigns: deltaResult.seqAssigns,
          totalMessageCount: deltaResult.totalMessageCount
        }, '[CHAT]');
      }
      return {
        ok: true,
        conversation: finalConv,
        seqAssigns: deltaResult.seqAssigns,
        totalMessageCount: deltaResult.totalMessageCount
      };
    } catch (deltaErr) {
      console.error('[STORAGE] Failed saving conversation delta for ' + convId + ':', deltaErr ? deltaErr.message : deltaErr);
      return { ok: false, error: deltaErr ? deltaErr.message : 'Delta save failed' };
    }
  });
}

// Load the preceding batch of older turns for a windowed conversation on user request
export async function loadAndSendOlderTurns(message, webview, extensionContext) {
  var convId = (message && (message.conversationId || message.id)) || '';
  if (!webview || !extensionContext || !convId) return { ok: false };
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var targetConv = null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      targetConv = await csa.loadSingleOffloadedConversation(extensionContext, convId);
    } else {
      var inlineList = parseConversationArraySafe(cs.loadStoredConversations(extensionContext));
      for (var i = 0; i < inlineList.length; i++) {
        if (inlineList[i] && inlineList[i].id === convId) {
          targetConv = inlineList[i];
          break;
        }
      }
    }
    if (!targetConv) {
      wr.postWebviewMessage(webview, {
        type: 'olderTurnsLoaded',
        conversationId: convId,
        olderMessages: [],
        windowStartIndex: 0,
        windowStartSeq: 0,
        hasMoreOlder: false,
        totalMessageCount: 0
      }, '[CHAT]');
      return { ok: false, notFound: true };
    }

    var migratedArr = cm.migrateConversationsPayload([targetConv]);
    var canonicalConv = migratedArr[0] || targetConv;
    var sliceRes = wcm.extractOlderConversationWindow(canonicalConv, {
      beforeSeq: message.beforeSeq,
      windowStartIndex: message.windowStartIndex,
      maxTurns: message.maxTurns,
      loadAll: Boolean(message.loadAll)
    });
    var uriFixedArr = mu.convertStoredConversationsToWebviewUris(webview, [{ id: convId, messages: sliceRes.olderMessages }]);
    var olderForWebview = (uriFixedArr && uriFixedArr[0] && Array.isArray(uriFixedArr[0].messages))
      ? uriFixedArr[0].messages
      : sliceRes.olderMessages;

    wr.postWebviewMessage(webview, {
      type: 'olderTurnsLoaded',
      conversationId: convId,
      olderMessages: olderForWebview,
      windowStartIndex: sliceRes.windowStartIndex,
      windowStartSeq: sliceRes.windowStartSeq,
      hasMoreOlder: sliceRes.hasMoreOlder,
      totalMessageCount: sliceRes.totalMessageCount
    }, '[CHAT]');
    return {
      ok: true,
      olderMessages: olderForWebview,
      windowStartIndex: sliceRes.windowStartIndex,
      windowStartSeq: sliceRes.windowStartSeq,
      hasMoreOlder: sliceRes.hasMoreOlder,
      totalMessageCount: sliceRes.totalMessageCount
    };
  } catch (olderErr) {
    console.error('[CHAT] Failed loading older turns for ' + convId + ':', olderErr ? olderErr.message : olderErr);
    return { ok: false, error: olderErr ? olderErr.message : 'Older turns load failed' };
  }
}

// Rename a single conversation safely on disk without overwriting unloaded messages
export async function renameConversationOnHost(extensionContext, conversationId, title) {
  if (!extensionContext || !conversationId || !title) return { ok: false };
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var patchRes = await csa.patchOffloadedConversationTitle(extensionContext, conversationId, title);
      if (patchRes && patchRes.ok && patchRes.conversation) {
        updateScopeSnapshotFromList(extensionContext, [patchRes.conversation]);
      }
      return patchRes;
    }
    var inlineList = parseConversationArraySafe(cs.loadStoredConversations(extensionContext));
    var changed = false;
    for (var i = 0; i < inlineList.length; i++) {
      if (inlineList[i] && inlineList[i].id === conversationId) {
        inlineList[i] = Object.assign({}, inlineList[i], {
          title: String(title),
          updatedAt: Math.max(Number(inlineList[i].updatedAt) || 0, Date.now())
        });
        changed = true;
        break;
      }
    }
    if (changed) {
      await cs.saveStoredConversations(extensionContext, JSON.stringify(inlineList));
      updateScopeSnapshotFromList(extensionContext, inlineList);
    }
    return { ok: changed };
  } catch (renameErr) {
    console.error('[CHAT] Failed renaming conversation ' + conversationId + ':', renameErr ? renameErr.message : renameErr);
    return { ok: false, error: renameErr ? renameErr.message : 'Rename failed' };
  }
}

// Delete a single conversation safely on host without rewriting surviving threads
export async function deleteConversationOnHost(extensionContext, conversationId) {
  if (!extensionContext || !conversationId) return { ok: false };
  try {
    delete _dirtyConversationIds[conversationId];
    delete _pendingPartialsById[conversationId];
    var snap = getScopeSnapshotMap(extensionContext);
    delete snap[conversationId];

    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      return await csa.deleteOffloadedConversationFile(extensionContext, conversationId);
    }
    var inlineList = parseConversationArraySafe(cs.loadStoredConversations(extensionContext));
    var remaining = [];
    for (var i = 0; i < inlineList.length; i++) {
      if (inlineList[i] && inlineList[i].id !== conversationId) {
        remaining.push(inlineList[i]);
      }
    }
    await cs.saveStoredConversations(extensionContext, JSON.stringify(remaining));
    return { ok: true };
  } catch (delErr) {
    console.error('[CHAT] Failed deleting conversation ' + conversationId + ':', delErr ? delErr.message : delErr);
    return { ok: false, error: delErr ? delErr.message : 'Delete failed' };
  }
}

// Clear all conversations cleanly on host without touching surviving caches
export async function clearAllConversationsOnHost(extensionContext) {
  if (!extensionContext) return { ok: false };
  _dirtyConversationIds = {};
  _pendingPartialsById = {};
  _pendingRawPayload = null;
  _knownJsonByScope[resolveStorageScopeKey(extensionContext)] = Object.create(null);
  return await csa.clearAllOffloadedConversationFiles(extensionContext);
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
