import * as inbox from './inbox.js';
import * as wm from '../agent/workModes.js';
import * as pm from '../../tools/permissionModes.js';
// conversationsService.js
// Coordinates saving and loading conversation histories with webview media URI resolution.
// Pure functions, traditional function declarations only.

import * as sn from './merge/saveSnapshot.js';
import * as rv from './merge/checkRevision.js';
import * as rj from './recoverTurnJournals.js';
import * as cr from 'node:crypto';
import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as jcs from '../../repository/chats/jsonlChatStore.js';
import * as tb from '../../repository/chats/toolBlobStore.js';
import * as ccs from '../../repository/chats/compactionCheckpointStore.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as mu from '../media/mediaUriRewriter.js';
import * as cm from './conversationSchemaMigrator.js';
import * as csr from './conversationStatusReconciler.js';
import * as lsh from './liveStatusHooks.js';
import * as ps from './preserveStoredConversations.js';
import * as tp from './toolProjection.js';
import * as wcm from './windowConversationMessages.js';
import * as cds from './conversationDeltaSync.js';
import * as jms from './jsonlMigrationService.js';
import * as sd from './stopAndDrainRuns.js';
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
var pendingWebview = null;
var pendingReceipts = new Map();
var _debounceTimer = null;
var _knownJsonByScope = Object.create(null);
var _deltaChainsByConvId = Object.create(null);
var _inlineGlobalStateDeltaChain = Promise.resolve();

function enqueuePerConversationDeltaWrite(convId, deltaTaskFn) {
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

function enqueueConversationDeltaWrite(convId, deltaTaskFn, serializeGlobalState) {
  if (!serializeGlobalState) {
    return enqueuePerConversationDeltaWrite(convId, deltaTaskFn);
  }
  function runInlineDelta() {
    return enqueuePerConversationDeltaWrite(convId, deltaTaskFn);
  }
  return enqueueInlineWrite(runInlineDelta);
}

// Snapshots, renames and deltas all rewrite the same inline conversation array.
// Serialize the entire read/modify/write, including the first migration to disk.
function enqueueInlineWrite(write) {
  var next = _inlineGlobalStateDeltaChain.then(write, write);
  _inlineGlobalStateDeltaChain = next.then(function clearInlineSuccess() { return null; }, function clearInlineFailure() { return null; });
  return next;
}

async function awaitPendingDeltaChains() {
  var pendingKeys = Object.keys(_deltaChainsByConvId);
  var promises = [_inlineGlobalStateDeltaChain];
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
  var comparable = conv;
  if (typeof conv !== 'string' && conv.storageFormat) {
    comparable = Object.assign({}, conv);
    delete comparable.storageFormat;
  }
  var serialized = typeof comparable === 'string' ? comparable : JSON.stringify(comparable);
  return cr.createHash('sha256').update(serialized).digest('hex') + ':' + serialized.length;
}

export function updateScopeSnapshotFromList(extensionContext, list) {
  if (!Array.isArray(list)) return;
  var snap = getScopeSnapshotMap(extensionContext);
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item && item.id && !item.isSummaryOnly) {
      if (item.storageFormat === jcs.JSONL_FORMAT_VERSION && item.messages?.length > 100) delete snap[item.id];
      else snap[item.id] = computeConversationDigest(item);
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
  function save() {
    return saveSnapshot(message, extensionContext, opts);
  }
  if (extensionContext?.globalStorageUri && extensionContext.globalState?.get?.('coderun_conversations_storage_index')?.mode === 'file_offloaded') return save();
  return enqueueInlineWrite(save);
}

async function saveSnapshot(message, extensionContext, opts) {
  if (!message || (!message.conversations && !message.partialConversations) || !extensionContext) {
    return { ok: false };
  }
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;

    // Skip unloaded summaries and never inflate unrelated offloaded chats.
    if (idxState?.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var partialList = filterOutSummaryOnlyStubs(parseConversationArraySafe(message.conversations || message.partialConversations));
      var chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
      var snapPartial = getScopeSnapshotMap(extensionContext);
      var partialWritten = 0;
      var staleIds = [];
      var revisions = Object.create(null);
      for (var pi = 0; pi < partialList.length; pi++) {
        var nextConv = partialList[pi];
        if (!nextConv || !nextConv.id) continue;
        if (opts?.dirtyIds && !Object.hasOwn(opts.dirtyIds, nextConv.id)) continue;
        try {
          var saved = await sn.saveSnapshot(extensionContext, chatsDir, nextConv);
        } catch (error) {
          if (error.code !== 'STALE_SNAPSHOT') throw error;
          staleIds.push(nextConv.id);
          continue;
        }
        var finalConv = saved.conversation;
        delete snapPartial[finalConv.id];
        if (!_pendingPartialsById[finalConv.id] && !_pendingRawPayload) delete _dirtyConversationIds[finalConv.id];
        revisions[finalConv.id] = Number(finalConv.revision) || 0;
        if (saved.updated) partialWritten++;
      }
      if (partialWritten > 0) {
        console.log('[STORAGE] Saved ' + partialWritten + ' dirty conversation file(s) atomically under ' + chatsDir);
      }
      if (staleIds.length) {
        return { ok: false, stale: true, staleIds, revisions, writtenCount: partialWritten,
          error: 'Stale conversation revision. Reload before resubmitting edits.' };
      }
      return { ok: true, mode: 'file_offloaded', writtenCount: partialWritten, revisions };
    }

    var migGuard = await cm.migrateStoredConversationsWithBackup(extensionContext);
    var existingRaw = migGuard?.payload || await csa.loadStoredConversationsUnified(extensionContext);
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

    var storedById = new Map();
    for (var existing of existingList) storedById.set(existing.id, existing);
    function restoreRows(conv) { return tp.restore(storedById.get(conv.id), conv); }
    incomingPayload = parseConversationArraySafe(incomingPayload).map(restoreRows);
    // Rebase before migration assigns sequence numbers to unsaved prompts.
    var reconciled = ps.preserveStoredConversationToolData(existingRaw, incomingPayload);
    var protectedPayload = cm.migrateConversationsPayload(reconciled);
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
      snapshot: true,
      thresholdBytes: thresholdBytes
    });
    updateScopeSnapshotFromList(extensionContext, cleanedPayloadList);
    for (var flushedId in dirtyMap) {
      if (!_pendingPartialsById[flushedId] && !_pendingRawPayload) delete _dirtyConversationIds[flushedId];
    }
    return result;
  } catch (e) {
    if (e.code === 'STALE_SNAPSHOT') return { ok: false, stale: true, error: e.message };
    console.error('[CODERUN] Failed to save conversations:', e ? e.message : e);
    return { ok: false, error: e ? e.message : 'save error' };
  }
}

// Schedule a host-owned 500ms debounced save (tracks only changed conversation IDs)
export function scheduleHostSaveConversations(message, extensionContext, delayMs, webview) {
  if (webview) pendingWebview = webview;
  if (!message || (!message.conversations && !message.partialConversations) || !extensionContext) return;
  if (webview && message.snapshotReceipt?.token && Array.isArray(message.snapshotReceipt.ids)) {
    var batch = pendingReceipts.get(webview) || [];
    batch.push(message.snapshotReceipt);
    pendingReceipts.set(webview, batch);
  }
  _pendingContext = extensionContext;
  _flushRetryAttempts = 0;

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
    // A complete record supersedes earlier partials only for its own ID.
    var current = filterOutSummaryOnlyStubs(parseConversationArraySafe(message.conversations));
    for (var item of current) {
      if (item?.id) delete _pendingPartialsById[item.id];
    }
    _pendingRawPayload = JSON.stringify(mergePartialConversationsIntoList(
      parseConversationArraySafe(_pendingRawPayload || '[]'), current));

    var snap = getScopeSnapshotMap(extensionContext);
    var list = current;
    for (var i = 0; i < list.length; i++) {
      var conv = list[i];
      if (!conv || !conv.id || conv.isSummaryOnly === true) continue;
      // Large snapshots are compared inside the writer instead of hashing on the IPC path.
      if (!snap[conv.id] || _pendingRawPayload.length > 262144 || computeConversationDigest(conv) !== snap[conv.id]) {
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
var flushChain = Promise.resolve();

// Serialize snapshots to prevent an older save finishing after a newer turn.
export function flushDirtyConversations(extensionContext, opts) {
  function flushQueued() {
    return flushPendingConversations(extensionContext, opts);
  }
  var queued = flushChain.then(flushQueued, flushQueued);
  flushChain = queued;
  return queued;
}

async function flushPendingConversations(extensionContext, opts) {
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  await awaitPendingDeltaChains();
  var targetCtx = extensionContext || _pendingContext;
  var recipient = pendingWebview;
  var receipts = pendingReceipts;
  pendingReceipts = new Map();
  var dirtyKeys = Object.keys(_dirtyConversationIds);
  var pendingPartialKeys = Object.keys(_pendingPartialsById);
  if (!dirtyKeys.length && !pendingPartialKeys.length) _pendingRawPayload = null;
  if (!targetCtx || (!_pendingRawPayload && pendingPartialKeys.length === 0)) {
    for (var [target, tokens] of receipts) reportSnapshotResult(target, { ok: true }, tokens);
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
  if (!saveOpts.dirtyIds) {
    saveOpts.dirtyIds = Object.assign({}, _dirtyConversationIds);
  }
  var res;
  try {
    res = await saveConversations(saveMsg, targetCtx, saveOpts);
  } catch (saveErr) {
    console.error('[STORAGE] Conversation save rejected:', saveErr ? saveErr.message : saveErr);
    res = { ok: false, error: saveErr ? (saveErr.message || String(saveErr)) : 'Conversation save rejected' };
  }
  if (res?.stale && (res.staleIds || dirtyKeys.length === 1)) {
    // Keep the draft in the webview and report the conflict once. Never replay
    // an obsolete snapshot on every tool batch or retire a newer queued edit.
    for (var id of res.staleIds || dirtyKeys) {
      if (!_pendingRawPayload && !_pendingPartialsById[id]) delete _dirtyConversationIds[id];
    }
  } else if (!res || res.ok !== true) {
    restoreFailedConversationSave(payloadToWrite, partialsToWrite, dirtyKeys);
    scheduleFailedConversationSaveRetry(targetCtx);
  } else {
    _flushRetryAttempts = 0;
  }
  for (var [view, batch] of receipts) {
    if (!res?.ok && !res?.stale && _debounceTimer) {
      pendingReceipts.set(view, batch.concat(pendingReceipts.get(view) || []));
    } else {
      reportSnapshotResult(view, res, batch);
    }
  }
  if (recipient && !receipts.has(recipient)) reportSnapshotResult(recipient, res);
  return { flushed: Math.max(dirtyKeys.length, partialsToWrite.length), dirtyIds: dirtyKeys, result: res };
}

export function reportSnapshotResult(webview, result, receipts) {
  if (!webview) return;
  wr.postWebviewMessage(webview, {
    type: 'conversationSnapshotAck', revisions: result?.revisions || {},
    receipts: receipts || [], staleIds: result?.staleIds || [],
    error: result?.ok ? null : result?.error || 'Conversation save failed'
  }, '[CHAT]');
}

var _flushRetryAttempts = 0;

function restoreFailedConversationSave(payloadToWrite, partialsToWrite, dirtyKeys) {
  var latestList = filterOutSummaryOnlyStubs(parseConversationArraySafe(_pendingRawPayload || '[]'));
  if (payloadToWrite) {
    if (_pendingRawPayload) {
      var failedList = filterOutSummaryOnlyStubs(parseConversationArraySafe(payloadToWrite));
      _pendingRawPayload = JSON.stringify(mergePartialConversationsIntoList(failedList, latestList));
    } else {
      _pendingRawPayload = payloadToWrite;
    }
  }

  for (var i = 0; i < partialsToWrite.length; i++) {
    var partial = partialsToWrite[i];
    if (partial && partial.id && !latestList?.some(function newer(row) { return row.id === partial.id; }) && !Object.prototype.hasOwnProperty.call(_pendingPartialsById, partial.id)) {
      _pendingPartialsById[partial.id] = partial;
    }
  }
  for (var di = 0; di < dirtyKeys.length; di++) {
    _dirtyConversationIds[dirtyKeys[di]] = true;
  }
}

function scheduleFailedConversationSaveRetry(extensionContext) {
  if (_debounceTimer || _flushRetryAttempts >= 3) {
    console.error('[STORAGE] Conversation save failed; pending changes are retained for a later flush.');
    return;
  }
  var retryDelayMs = HOST_SAVE_DEBOUNCE_MS * Math.pow(2, _flushRetryAttempts);
  _flushRetryAttempts += 1;
  _pendingContext = extensionContext;
  _debounceTimer = setTimeout(function retryFailedConversationSave() {
    _debounceTimer = null;
    flushDirtyConversations(extensionContext).catch(function onRetryFlushErr(err) {
      console.error('[STORAGE] Retried conversation flush failed:', err ? err.message : err);
    });
  }, retryDelayMs);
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

// Resolve initial sliding window and 150 MB chat-only memory budgets from workspace configuration
export function resolveInitialWindowOptions() {
  var configuredTurns = wcm.DEFAULT_WINDOW_USER_TURNS;
  var directLoadMaxBytes = wcm.DEFAULT_DIRECT_LOAD_MAX_BYTES;
  var directLoadMaxMessages = wcm.DEFAULT_MIN_MESSAGES_TO_WINDOW;
  var activeWindowMaxBytes = 8388608;
  var activeWindowMaxMessages = 60;
  var webviewCacheMaxBytes = 10485760;

  try {
    var vsCfg = vs.workspace && typeof vs.workspace.getConfiguration === 'function' ? vs.workspace.getConfiguration('coderun') : null;
    if (vsCfg && typeof vsCfg.get === 'function') {
      var rawTurns = Number(vsCfg.get('storage.initialWindowTurns') || 0);
      if (Number.isFinite(rawTurns) && rawTurns >= 3) configuredTurns = Math.floor(rawTurns);

      var rawDirectBytes = Number(vsCfg.get('storage.directLoadMaxBytes') || 0);
      if (Number.isFinite(rawDirectBytes) && rawDirectBytes >= 262144) directLoadMaxBytes = Math.floor(rawDirectBytes);

      var rawDirectMsgs = Number(vsCfg.get('storage.directLoadMaxMessages') || 0);
      if (Number.isFinite(rawDirectMsgs) && rawDirectMsgs >= 10) directLoadMaxMessages = Math.floor(rawDirectMsgs);

      var rawWinBytes = Number(vsCfg.get('storage.activeWindowMaxBytes') || 0);
      if (Number.isFinite(rawWinBytes) && rawWinBytes >= 524288) activeWindowMaxBytes = Math.floor(rawWinBytes);

      var rawWinMsgs = Number(vsCfg.get('storage.activeWindowMaxMessages') || 0);
      if (Number.isFinite(rawWinMsgs) && rawWinMsgs >= 12) activeWindowMaxMessages = Math.floor(rawWinMsgs);

      var rawCacheBytes = Number(vsCfg.get('storage.webviewCacheMaxBytes') || 0);
      if (Number.isFinite(rawCacheBytes) && rawCacheBytes >= 1048576) webviewCacheMaxBytes = Math.floor(rawCacheBytes);
    }
  } catch (cfgErr) {
    console.debug('[STORAGE] Window budget config fallback:', cfgErr ? cfgErr.message : cfgErr);
  }

  return {
    tailUserTurns: configuredTurns,
    tailSteps: wcm.DEFAULT_SLIDING_TAIL_STEPS,
    allowStepSlice: true,
    minMessagesToWindow: directLoadMaxMessages,
    maxDirectBytes: directLoadMaxBytes,
    steadyWindowMaxBytes: Math.max(524288, Math.floor(activeWindowMaxBytes * 0.72)),
    storageBudget: {
      directLoadMaxBytes: directLoadMaxBytes,
      directLoadMaxMessages: directLoadMaxMessages,
      activeWindowMaxBytes: activeWindowMaxBytes,
      activeWindowMaxMessages: activeWindowMaxMessages,
      steadyWindowMaxBytes: Math.max(524288, Math.floor(activeWindowMaxBytes * 0.72)),
      steadyWindowMaxSteps: Math.max(12, Math.floor(activeWindowMaxMessages * 0.7)),
      webviewCacheMaxBytes: webviewCacheMaxBytes,
      maxInactiveCachedChats: 2
    }
  };
}

// Normalize a parsed conversation array once for webview display (single-pass pipeline)
export function normalizeConversationsListForWebview(webview, extensionContext, convList, opts) {
  if (!Array.isArray(convList)) return [];
  var migrated = cm.migrateConversationsPayload(convList);
  var reconciled = csr.reconcileOrphanedToolStatuses(migrated, lsh.getLiveConversationHooks());
  var withBanners = attachExternalV2CheckpointBanners(reconciled, extensionContext);
  var winOpts = opts || resolveInitialWindowOptions();
  var windowedList = withBanners;
  if (!(opts && opts.disableWindowing === true)) {
    windowedList = [];
    for (var wi = 0; wi < withBanners.length; wi++) {
      var item = withBanners[wi];
      if (!item || item.isWindowed === true || item.isSummaryOnly === true) {
        windowedList.push(item);
      } else {
        var winCandidate = wcm.windowConversationMessages(item, winOpts);
        windowedList.push(winCandidate && winCandidate.isWindowed ? winCandidate : item);
      }
    }
  }
  var payload = webview && extensionContext?.globalStorageUri ? windowedList.map(tp.conversation) : windowedList;
  return mu.convertStoredConversationsToWebviewUris(webview, payload);
}

function sendLoadedConversationsToWebview(webview, extensionContext, storedPayload) {
  var winOpts = resolveInitialWindowOptions();
  var parsed = parseConversationArraySafe(storedPayload);
  var normalized = normalizeConversationsListForWebview(webview, extensionContext, parsed, winOpts);
  var selectedModel = sm.getSelectedModel(extensionContext);
  var selectedProvider = sm.getSelectedProvider(extensionContext);
  wr.postWebviewMessage(webview, {
    type: 'loadConversations',
    conversations: JSON.stringify(normalized),
    selectedModel: selectedModel,
    selectedProvider: selectedProvider,
    storageBudget: winOpts.storageBudget
  }, '[CHAT]');
}

// Hydrate a single full conversation on demand when user clicks an unloaded summary thread
export async function loadAndSendSingleConversation(webview, extensionContext, conversationId) {
  if (!webview || !extensionContext || !conversationId) return { ok: false };
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var winOpts = resolveInitialWindowOptions();
    var targetConv = null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      targetConv = await csa.loadSingleOffloadedConversation(extensionContext, conversationId, Object.assign({ windowOnly: true }, winOpts));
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
    if (targetConv.storageFormat === jcs.JSONL_FORMAT_VERSION && extensionContext.globalStorageUri) {
      var fpChatDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
      var fp = await jcs.computeJsonlHeadFingerprint(fpChatDir, conversationId);
      if (fp) {
        getScopeSnapshotMap(extensionContext)[conversationId] = computeConversationDigest(fp);
      }
    } else {
      updateScopeSnapshotFromList(extensionContext, [targetConv]);
    }
    if (idxState && idxState.mode === 'file_offloaded') {
      if ((Number(targetConv.schemaVersion) || 0) < cm.CURRENT_CHAT_SCHEMA_VERSION) {
        function reportMigration(migration) {
          if (migration.migrated) reportSnapshotResult(webview, { ok: true, revisions: { [targetConv.id]: migration.revision } });
        }
        cm.migrateSingleOffloadedConversationOnOpen(extensionContext, targetConv).then(reportMigration).catch(function onSingleMigErr(migErr) {
          console.debug('[CHAT SCHEMA] Background v4 migration skipped:', migErr ? migErr.message : migErr);
        });
      }
      jms.maybeScheduleLazyJsonlMigration(extensionContext, targetConv);
    }
    var normalizedArr = normalizeConversationsListForWebview(webview, extensionContext, [targetConv], winOpts);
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
  try {
    // Drain older snapshots before registering a delta. Never wait for our own queue.
    await flushChain;
    if (_pendingPartialsById[convId] || _pendingRawPayload) await flushDirtyConversations(extensionContext);
    var queueIndexState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var serializeGlobalState = !(queueIndexState && queueIndexState.mode === 'file_offloaded' && extensionContext.globalStorageUri);
    return await enqueueConversationDeltaWrite(convId, runTransaction, serializeGlobalState);
  } catch (error) {
    if (webview) wr.postWebviewMessage(webview, {
      type: 'conversationDeltaAck', conversationId: convId, committed: false,
      mutationId: message.delta?.mutationId || message.mutationId, error: error.message
    }, '[CHAT]');
    return { ok: false, error: error.message };
  }

  async function runTransaction() {
    if (serializeGlobalState) return await runLockedDeltaSave();
    var directory = csa.resolveChatsDir(extensionContext.globalStorageUri);
    return await jcs.enqueueJsonlOperation(convId, runLockedDeltaSave, directory);
  }

  async function runLockedDeltaSave() {
    try {
      var deltaObj = Object.assign({ conversationId: convId }, (message && message.delta && typeof message.delta === 'object') ? message.delta : message);
      if (Array.isArray(deltaObj.upsertMessages)) {
        function writable(row) { return !row?.toolProjection; }
        deltaObj.upsertMessages = deltaObj.upsertMessages.filter(writable);
      }
      async function invalidateRewoundCheckpoint() {
        if (!(deltaObj.truncateFromSeq > 0)) return;
        var existingV2 = ccs.loadCompactionCheckpoint(extensionContext, convId);
        var boundary = Number(existingV2?.stepFoldUpToSeq) || 0;
        if (boundary <= 0 || boundary >= deltaObj.truncateFromSeq) {
          await ccs.deleteCompactionCheckpoint(extensionContext, convId);
        }
      }
      var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
        ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
        : null;
      var isOffloaded = Boolean(idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri);
      var chatsDir = isOffloaded ? csa.resolveChatsDir(extensionContext.globalStorageUri) : '';

      if (isOffloaded && chatsDir && await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
        var jsonlDeltaRes = await jcs.applyDeltaToJsonlConversation(
          chatsDir,
          convId,
          deltaObj,
          cds.applyConversationDeltaToRecord,
          opts
        );
        if (!jsonlDeltaRes.conflicts?.length && !jsonlDeltaRes.duplicate) await invalidateRewoundCheckpoint();
        // Invalidate only this cached digest. The delta already returned its revision.
        delete getScopeSnapshotMap(extensionContext)[convId];

        if (webview) {
          wr.postWebviewMessage(webview, {
            type: 'conversationDeltaAck',
            conversationId: convId,
            revision: jsonlDeltaRes.head.revision || 0,
            mutationId: deltaObj.mutationId,
            committed: !jsonlDeltaRes.conflicts?.length,
            toolHeaders: tp.assignedHeaders(deltaObj.upsertMessages, jsonlDeltaRes.seqAssigns),
            seqAssigns: jsonlDeltaRes.seqAssigns,
            conflicts: Array.isArray(jsonlDeltaRes.conflicts) ? jsonlDeltaRes.conflicts : [],
            totalMessageCount: jsonlDeltaRes.totalMessageCount
          }, '[CHAT]');
        }
        return {
          ok: !jsonlDeltaRes.conflicts?.length,
          conversation: jsonlDeltaRes.head,
          seqAssigns: jsonlDeltaRes.seqAssigns,
          conflicts: Array.isArray(jsonlDeltaRes.conflicts) ? jsonlDeltaRes.conflicts : [],
          totalMessageCount: jsonlDeltaRes.totalMessageCount
        };
      }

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

      var previousIds = new Set();
      for (var old of existingConv?.messages || []) previousIds.add(old.msgId);
      var matched = false;
      for (var row of deltaObj.upsertMessages || []) if (previousIds.has(row.msgId)) matched = true;
      var duplicate = rv.checkRevision(existingConv, deltaObj, matched);
      var deltaResult = duplicate
        ? { conversation: existingConv, seqAssigns: [], conflicts: [], totalMessageCount: existingConv.messages.length }
        : cds.applyConversationDeltaToRecord(existingConv, deltaObj);
      if (deltaResult.conflicts.length) throw new Error('Chat conflict: ' + deltaResult.conflicts[0].reason);
      if (!duplicate) rv.advanceRevision(deltaResult.conversation, existingConv, deltaObj);
      var finalConv = wcm.stripWindowingRuntimeFields(deltaResult.conversation);

      if (isOffloaded) {
        await csa.saveConversationFileAtomic(chatsDir, finalConv, Object.assign({}, opts, {
          expectedRevision: Number(existingConv?.revision) || 0
        }));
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

      if (!duplicate) await invalidateRewoundCheckpoint();
      updateScopeSnapshotFromList(extensionContext, [finalConv]);


      if (webview) {
        wr.postWebviewMessage(webview, {
          type: 'conversationDeltaAck',
          conversationId: convId,
          revision: finalConv.revision,
          mutationId: deltaObj.mutationId,
          committed: true,
          toolHeaders: tp.assignedHeaders(deltaObj.upsertMessages, deltaResult.seqAssigns),
          seqAssigns: deltaResult.seqAssigns,
          conflicts: Array.isArray(deltaResult.conflicts) ? deltaResult.conflicts : [],
          totalMessageCount: deltaResult.totalMessageCount
        }, '[CHAT]');
      }
      return {
        ok: true,
        conversation: finalConv,
        seqAssigns: deltaResult.seqAssigns,
        conflicts: Array.isArray(deltaResult.conflicts) ? deltaResult.conflicts : [],
        totalMessageCount: deltaResult.totalMessageCount
      };
    } catch (deltaErr) {
      if (webview) wr.postWebviewMessage(webview, {
        type: 'conversationDeltaAck', conversationId: convId, committed: false,
        mutationId: deltaObj?.mutationId, error: deltaErr.message
      }, '[CHAT]');
      console.error('[STORAGE] Failed saving conversation delta for ' + convId + ':', deltaErr ? deltaErr.message : deltaErr);
      return { ok: false, error: deltaErr ? deltaErr.message : 'Delta save failed' };
    }
  }
}

// Load one legacy or inline conversation cleanly for directional range slicing
export async function loadCanonicalConversationForRange(extensionContext, convId) {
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
  if (!targetConv) return null;
  var migratedArr = cm.migrateConversationsPayload([targetConv]);
  return migratedArr[0] || targetConv;
}

function rewriteSliceMediaUris(webview, convId, msgs) {
  if (!Array.isArray(msgs) || msgs.length === 0) return msgs || [];
  var uriFixedArr = mu.convertStoredConversationsToWebviewUris(webview, [{ id: convId, messages: msgs }]);
  return (uriFixedArr && uriFixedArr[0] && Array.isArray(uriFixedArr[0].messages))
    ? uriFixedArr[0].messages
    : msgs;
}

// Complete the matching request even when no range can be read.
function reportRangeFailure(webview, message, convId, direction, error) {
  var reason = error ? 'History read failed. Retry loading the conversation.' : 'Conversation no longer available.';
  wr.postWebviewMessage(webview, {
    type: direction + 'TurnsLoaded', conversationId: convId, requestId: message.requestId,
    jumpToLatest: Boolean(message.jumpToLatest), error: reason
  }, '[CHAT]');
  return { ok: false, notFound: !error, error: error?.message || reason };
}

// Load the preceding batch of older turns/steps for a windowed conversation on scroll or user request
export async function loadAndSendOlderTurns(message, webview, extensionContext) {
  var convId = (message && (message.conversationId || message.id)) || '';
  if (!webview || !extensionContext || !convId) return { ok: false };
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var sliceOpts = {
      beforeSeq: message.beforeSeq,
      windowStartIndex: message.windowStartIndex,
      maxTurns: message.maxTurns,
      maxSteps: message.maxSteps,
      allowStepSlice: message.allowStepSlice !== undefined ? Boolean(message.allowStepSlice) : Boolean(message.maxSteps),
      loadAll: Boolean(message.loadAll)
    };

    var sliceRes = null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var jsonlChatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
      if (jsonlChatsDir && await jcs.hasJsonlConversationFiles(jsonlChatsDir, convId)) {
        sliceRes = await jcs.extractOlderJsonlWindow(jsonlChatsDir, convId, sliceOpts);
      }
    }
    if (!sliceRes) {
      var canonicalConv = await loadCanonicalConversationForRange(extensionContext, convId);
      if (!canonicalConv) return reportRangeFailure(webview, message, convId, 'older', null);
      sliceRes = wcm.extractOlderConversationWindow(canonicalConv, sliceOpts);
      sliceRes.revision = Number(canonicalConv.revision) || 0;
    }

    var olderForWebview = rewriteSliceMediaUris(webview, convId, sliceRes.olderMessages?.map(tp.project));
    wr.postWebviewMessage(webview, {
      type: 'olderTurnsLoaded',
      requestId: message.requestId,
      revision: sliceRes.revision,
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
    return reportRangeFailure(webview, message, convId, 'older', olderErr);
  }
}

// Load the following batch of newer turns/steps forward (or jump directly to trailing tail)
export async function loadAndSendNewerTurns(message, webview, extensionContext) {
  var convId = (message && (message.conversationId || message.id)) || '';
  if (!webview || !extensionContext || !convId) return { ok: false };
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var winOpts = resolveInitialWindowOptions();
    var sliceOpts = Object.assign({}, winOpts, {
      afterSeq: message.afterSeq,
      windowEndIndex: message.windowEndIndex,
      maxSteps: message.maxSteps || wcm.DEFAULT_SLIDING_CHUNK_STEPS,
      jumpToLatest: Boolean(message.jumpToLatest)
    });

    var sliceRes = null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var jsonlChatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
      if (jsonlChatsDir && await jcs.hasJsonlConversationFiles(jsonlChatsDir, convId)) {
        sliceRes = await jcs.extractNewerJsonlWindow(jsonlChatsDir, convId, sliceOpts);
      }
    }
    if (!sliceRes) {
      var canonicalConv = await loadCanonicalConversationForRange(extensionContext, convId);
      if (!canonicalConv) return reportRangeFailure(webview, message, convId, 'newer', null);
      sliceRes = wcm.extractNewerConversationWindow(canonicalConv, sliceOpts);
      sliceRes.revision = Number(canonicalConv.revision) || 0;
    }

    var newerForWebview = rewriteSliceMediaUris(webview, convId, sliceRes.newerMessages?.map(tp.project));
    var payload = {
      type: 'newerTurnsLoaded',
      requestId: message.requestId,
      revision: sliceRes.revision,
      conversationId: convId,
      newerMessages: newerForWebview,
      windowEndIndex: sliceRes.windowEndIndex,
      windowEndSeq: sliceRes.windowEndSeq,
      hasMoreNewer: sliceRes.hasMoreNewer,
      totalMessageCount: sliceRes.totalMessageCount,
      jumpToLatest: Boolean(sliceRes.jumpToLatest)
    };
    if (sliceRes.jumpToLatest) {
      payload.windowStartIndex = sliceRes.windowStartIndex;
      payload.windowStartSeq = sliceRes.windowStartSeq;
      payload.hasMoreOlder = sliceRes.hasMoreOlder;
    }
    wr.postWebviewMessage(webview, payload, '[CHAT]');
    return Object.assign({ ok: true }, payload);
  } catch (newerErr) {
    console.error('[CHAT] Failed loading newer turns for ' + convId + ':', newerErr ? newerErr.message : newerErr);
    return reportRangeFailure(webview, message, convId, 'newer', newerErr);
  }
}

// Detail responses are scoped to the requesting view and exact immutable row identities.
export async function loadToolDetails(message, webview, context) {
  var { conversationId, requestId } = message;
  var response = { type: 'toolDetailsLoaded', conversationId, requestId };
  try {
    if (!conversationId || !requestId || !context.globalStorageUri) throw new Error('Missing request identity');
    var dir = csa.resolveChatsDir(context.globalStorageUri);
    var indexed = context.globalState?.get('coderun_conversations_storage_index')?.mode === 'file_offloaded' &&
      await jcs.hasJsonlConversationFiles(dir, conversationId);
    var legacy = indexed ? null : await loadCanonicalConversationForRange(context, conversationId);
    for (var role of ['assistant', 'tool']) {
      var ref = message[role];
      if (!ref) continue;
      if (!ref.msgId || !Number.isSafeInteger(ref.seq) || ref.seq < 1) throw new Error('Invalid reference');
      var row;
      if (indexed) {
        var read = await jcs.readSingleJsonlMessageBySeqOrCallId(dir, conversationId, { seq: ref.seq, assistant: role === 'assistant' });
        row = read.message;
      } else {
        row = null;
        for (var candidate of legacy?.messages || []) {
          if (candidate.seq === ref.seq && candidate.msgId === ref.msgId) row = candidate;
        }
      }
      if (!row || row.role !== role || row.msgId !== ref.msgId || row.seq !== ref.seq) throw new Error('Stale reference');
      if (role === 'assistant') {
        var call = row.tool_calls?.[ref.index];
        if (!call || (call.id || '') !== (ref.callId || '')) throw new Error('Changed tool call');
        response.args = call.function?.arguments ?? call.arguments ?? {};
      } else {
        if (row.tool_call_id !== ref.callId) throw new Error('Changed result');
        response.result = rewriteSliceMediaUris(webview, conversationId, [row])[0].result;
      }
    }
  } catch (error) {
    delete response.args;
    delete response.result;
    response.error = 'Unable to read original tool details.';
  }
  wr.postWebviewMessage(webview, response, '[CHAT]');
}

// Fetch a lazy >64 KB external tool text blob on user card expand or copy
export async function loadAndSendToolOutputBlob(message, webview, extensionContext) {
  var hash = (message && message.hash) || '';
  var cardKey = (message && message.cardKey) || '';
  var convId = (message && message.conversationId) || '';
  if (!webview || !extensionContext || !extensionContext.globalStorageUri || !hash) {
    return { ok: false, missing: true };
  }
  var chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
  var blobRes = await tb.readToolTextBlob(chatsDir, hash);
  wr.postWebviewMessage(webview, {
    type: 'toolOutputBlobLoaded',
    conversationId: convId,
    cardKey: cardKey,
    hash: hash,
    content: blobRes.content,
    missing: Boolean(blobRes.missing),
    integrityError: Boolean(blobRes.corrupted)
  }, '[CHAT]');
  return blobRes;
}

// Rename a single conversation safely on disk without overwriting unloaded messages
export async function renameConversationOnHost(extensionContext, conversationId, title) {
  function rename() {
    return renameStoredConversation(extensionContext, conversationId, title);
  }
  if (extensionContext?.globalStorageUri && extensionContext.globalState?.get?.('coderun_conversations_storage_index')?.mode === 'file_offloaded') return rename();
  return enqueueInlineWrite(rename);
}

async function renameStoredConversation(extensionContext, conversationId, title) {
  if (!extensionContext || !conversationId || !title) return { ok: false };
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var patchRes = await csa.patchOffloadedConversationTitle(extensionContext, conversationId, title);
      if (patchRes && patchRes.ok && patchRes.conversation) {
        updateScopeSnapshotFromList(extensionContext, [patchRes.conversation]);
        patchRes.revisions = { [conversationId]: patchRes.conversation.revision };
      }
      return patchRes;
    }
    var inlineList = parseConversationArraySafe(cs.loadStoredConversations(extensionContext));
    var changed = false;
    for (var i = 0; i < inlineList.length; i++) {
      if (inlineList[i] && inlineList[i].id === conversationId) {
        inlineList[i] = Object.assign({}, inlineList[i], {
          revision: (Number(inlineList[i].revision) || 0) + 1,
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
    return { ok: changed, revisions: changed ? { [conversationId]: inlineList[i].revision } : {} };
  } catch (renameErr) {
    console.error('[CHAT] Failed renaming conversation ' + conversationId + ':', renameErr ? renameErr.message : renameErr);
    return { ok: false, error: renameErr ? renameErr.message : 'Rename failed' };
  }
}

// The sidebar retains its current rows until the storage operation succeeds.
export async function removeAndReport(context, webview, id) {
  var result;
  try {
    await sd.stopAndDrainRuns(id || undefined);
    result = id ? await deleteConversationOnHost(context, id) : await clearAllConversationsOnHost(context);
  } catch (error) {
    console.error('[CHAT] Removal failed', error.message);
    result = { ok: false, error: error.message };
  }
  if (webview) wr.postWebviewMessage(webview, {
    type: 'conversationRemovalResult', id, ok: result.ok, error: result.error
  }, '[CHAT]');
  return result;
}

// Delete a single conversation safely on host without rewriting surviving threads
export async function deleteConversationOnHost(extensionContext, conversationId) {
  if (!extensionContext || !conversationId) return { ok: false };
  try {
    function keepOtherChats(record) {
      return record && record.id !== conversationId;
    }
    function stripPendingConversationQueue() {
      if (_pendingRawPayload) {
        _pendingRawPayload = JSON.stringify(parseConversationArraySafe(_pendingRawPayload).filter(keepOtherChats));
      }
      delete _dirtyConversationIds[conversationId];
      delete _pendingPartialsById[conversationId];
      var snap = getScopeSnapshotMap(extensionContext);
      delete snap[conversationId];
      if (_debounceTimer && Object.keys(_dirtyConversationIds).length === 0 && Object.keys(_pendingPartialsById).length === 0) {
        clearTimeout(_debounceTimer);
        _debounceTimer = null;
      }
    }

    await flushChain;
    await awaitPendingDeltaChains();
    var result = await csa.deleteOffloadedConversationFile(extensionContext, conversationId);
    if (result.ok) {
      stripPendingConversationQueue();
      wm.forget(conversationId, pm.isModeLocked);
      await inbox.clear(extensionContext, conversationId);
    }
    return result;
  } catch (delErr) {
    console.error('[CHAT] Failed deleting conversation ' + conversationId + ':', delErr ? delErr.message : delErr);
    return { ok: false, error: delErr ? delErr.message : 'Delete failed' };
  }
}

// Clear all conversations cleanly on host without touching surviving caches
export async function clearAllConversationsOnHost(extensionContext) {
  if (!extensionContext) return { ok: false };
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  await awaitPendingDeltaChains();
  await flushChain;
  var result;
  try {
    result = await csa.clearAllOffloadedConversationFiles(extensionContext);
  } catch (error) {
    scheduleFailedConversationSaveRetry(extensionContext);
    throw error;
  }
  if (result.ok) {
    wm.forget(null, pm.isModeLocked);
    await inbox.clear(extensionContext);
    pendingReceipts.clear();
    _dirtyConversationIds = {};
    _pendingPartialsById = {};
    _pendingRawPayload = null;
    _knownJsonByScope[resolveStorageScopeKey(extensionContext)] = Object.create(null);
  }
  return result;
}

export async function requestConversations(webview, extensionContext) {
  if (extensionContext?.globalStorageUri) {
    try {
      await rj.recoverTurnJournals(extensionContext, saveConversationDeltaOnHost);
    } catch (error) {
      console.error('[RECOVERY] Pending history retained:', error.message);
      wr.postWebviewMessage(webview, { type: 'historyRecoveryFailed', error: error.message }, '[CHAT]');
    }
  }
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
