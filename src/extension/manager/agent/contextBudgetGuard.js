import * as progress from './compactionProgress.js';
// contextBudgetGuard.js
// Guards context limits via turn-boundary compaction, oversized tool trimming, and paired group eviction.
// Pure functions, traditional function declarations only.

import * as attachmentPolicy from '../../providers/attachmentPolicy.js';
import { sanitizeMessageSequence } from '../../agents/prompt/promptBuilder.js';
import { buildCompactCheckpoint, shouldAutoCompact } from '../../context/session/compactionManager.js';
import * as te from './tokenEstimator.js';
import * as bw from '../../context/compaction/engine/buildWireMessages.js';
import * as pct from '../../providers/capabilities/providerCapsTable.js';
import * as cc from '../../context/compaction/config/compactionConstants.js';
import * as ccs from '../../repository/chats/compactionCheckpointStore.js';
import * as uh from './uiHistoryMirrorService.js';

// ==========================================
// PRE-FLIGHT CONTEXT COMPACTION & TRIMMING
// ==========================================

function trimOversizedMessageContent(msg, limitTokens) {
  if (!msg || typeof msg.content !== 'string' || msg.content.length <= 4000) {
    return false;
  }
  var origLen = msg.content.length;
  var preview = msg.content.slice(0, 1600);
  msg.content = preview + '\n\n[... Tool output trimmed pre-flight (' + origLen.toLocaleString() + ' chars) to stay within model context window (' + limitTokens.toLocaleString() + ' tokens) ...]';
  return true;
}

// ==========================================
// RUNTIME NOTICE PRESERVATION HELPERS
// ==========================================

function isRuntimeNoticeMsg(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (
    msg.kind === 'notice' ||
    msg.isSystemFeedback ||
    msg.source === 'runtime_feedback' ||
    msg.source === 'subagent_result' ||
    msg.source === 'tool_visual_observation'
  ) {
    return true;
  }
  var text = typeof msg.content === 'string' ? msg.content : '';
  return text.startsWith('[SYSTEM RUNTIME NOTICE:') || text.startsWith('[SUBAGENT NOTIFICATION:');
}

export function recordActiveRuntimeNotice(sessionCtx, noticeMsg) {
  if (!sessionCtx || !noticeMsg || typeof noticeMsg !== 'object') return;
  if (!Array.isArray(sessionCtx.activeRuntimeNotices)) {
    sessionCtx.activeRuntimeNotices = [];
  }
  var text = String(noticeMsg.content || '');
  var imgCount = Array.isArray(noticeMsg.images) ? noticeMsg.images.length : 0;
  for (var i = 0; i < sessionCtx.activeRuntimeNotices.length; i++) {
    var existing = sessionCtx.activeRuntimeNotices[i];
    if (!existing) continue;
    var existingImgCount = Array.isArray(existing.images) ? existing.images.length : 0;
    if (String(existing.content || '') === text && existingImgCount === imgCount) {
      return;
    }
  }
  sessionCtx.activeRuntimeNotices.push(noticeMsg);
}

function collectActiveRuntimeNotices(list, sessionCtx) {
  var trailingNotices = [];
  if (Array.isArray(list)) {
    for (var i = list.length - 1; i >= 1; i--) {
      if (!isRuntimeNoticeMsg(list[i])) {
        break;
      }
      trailingNotices.unshift(list[i]);
    }
  }
  var collected = [];
  var seen = Object.create(null);
  function addIfUnique(item) {
    if (!item || typeof item !== 'object') return;
    var imgLen = Array.isArray(item.images) ? item.images.length : 0;
    var key = String(item.role || 'user') + '|' + String(item.content || '') + '|' + imgLen;
    if (seen[key]) return;
    seen[key] = true;
    collected.push(item);
  }
  var sessNotices = (sessionCtx && Array.isArray(sessionCtx.activeRuntimeNotices))
    ? sessionCtx.activeRuntimeNotices
    : [];
  for (var si = 0; si < sessNotices.length; si++) {
    addIfUnique(sessNotices[si]);
  }
  for (var ti = 0; ti < trailingNotices.length; ti++) {
    addIfUnique(trailingNotices[ti]);
  }
  return collected;
}

function sanitizeNoticeForWire(notice) {
  var clean = {
    role: notice && notice.role ? notice.role : 'user',
    content: notice && notice.content !== undefined ? notice.content : ''
  };
  if (notice && Array.isArray(notice.images) && notice.images.length > 0) {
    clean.images = notice.images.slice();
  }
  return clean;
}

function appendRuntimeNoticesToWire(list, notices, caps) {
  if (!Array.isArray(list) || !Array.isArray(notices) || notices.length === 0) return;
  var mergeConsecutiveUsers = Boolean(caps && caps.requiresAlternation);
  for (var ni = 0; ni < notices.length; ni++) {
    var cleanNotice = sanitizeNoticeForWire(notices[ni]);
    var alreadyInTail = false;
    for (var chk = Math.max(0, list.length - 4); chk < list.length; chk++) {
      var tailItem = list[chk];
      if (tailItem && typeof tailItem.content === 'string' && tailItem.content.indexOf(String(cleanNotice.content || '')) !== -1) {
        alreadyInTail = true;
        break;
      }
    }
    if (alreadyInTail) continue;
    var prevMsg = list.length > 0 ? list[list.length - 1] : null;
    if (mergeConsecutiveUsers && prevMsg && prevMsg.role === 'user' && cleanNotice.role === 'user') {
      prevMsg.content = String(prevMsg.content || '') + '\n\n' + String(cleanNotice.content || '');
      if (Array.isArray(cleanNotice.images) && cleanNotice.images.length > 0) {
        prevMsg.images = (prevMsg.images || []).concat(cleanNotice.images);
      }
    } else {
      list.push(cleanNotice);
    }
  }
}

export function tryAutoCompactInLoop(messages, activeToolDefinitions, limitTokens, sendEvent, sessionCtx, sessionId, triggerOpts) {
  var list = messages || [];
  var effectiveLimit = (typeof limitTokens === 'number' && limitTokens > 0) ? limitTokens : 131072;
  var preEst = te.estimatePromptTokens(list, activeToolDefinitions);

  // Unified non-destructive projection: >=80% on turn boundary/idle, >=92% emergency-only inside active loop
  if (sessionCtx && Array.isArray(sessionCtx.immutableUiMessages)) {
    var sysMsg = (list[0] && list[0].role === 'system') ? list[0] : (sessionCtx.systemPromptMessage || { role: 'system', content: '' });
    var toolsTax = Array.isArray(activeToolDefinitions) && activeToolDefinitions.length > 0
      ? te.estimatePromptTokens([], activeToolDefinitions) - te.estimatePromptTokens([], [])
      : 0;
    var sysTax = Math.ceil((String(sysMsg.content || '').length + 12) / 2.6);
    var cfg = sessionCtx.config || {};
    var isInLoop = Boolean(triggerOpts && triggerOpts.inActiveLoop);
    var triggerPct = (triggerOpts && typeof triggerOpts.triggerPct === 'number')
      ? triggerOpts.triggerPct
      : (isInLoop ? cc.COMPACTION_CONSTANTS.EMERGENCY_IN_LOOP_TRIGGER : cc.COMPACTION_CONSTANTS.TRIGGER);
    var unifiedBudget = te.resolveUnifiedCompactionBudget(cfg, Object.assign({
      learnedCap: sessionCtx.learnedContextCap || 0,
      triggerPct: triggerPct,
      suppressWarning: true
    }, sessionCtx.compactionSettings || {}));
    var v2Budget = unifiedBudget.budget;
    var reportedContextTokens = Number(sessionCtx.lastRequestContextTokens || 0);
    if (!isInLoop && reportedContextTokens >= v2Budget.triggerTokens) {
      v2Budget.triggerTokens = 1;
    }
    var caps = pct.resolveProviderCapabilities(cfg.provider, cfg.model, cfg);
    var prevRecBefore = sessionCtx.v2CompactionRecord || null;
    var source = sessionCtx.immutableUiMessages.slice();
    attachmentPolicy.filterHistory(source, cfg);
    var activity = progress.createProgress(sessionId, sessionCtx.compactionEvent || sendEvent);
    try {
      var proj = bw.buildWireMessages(source, prevRecBefore, v2Budget, {
        systemPromptText: String(sysMsg.content || ''), progress: activity,
        toolCount: activeToolDefinitions?.length || 0, fixedTaxTokens: sysTax + toolsTax
      }, null, caps);
    } catch (error) {
      activity.finish();
      throw error;
    }
    if (proj.status === 'below_trigger' || !proj.wire?.length) activity.finish();
    if (proj.status === 'below_trigger') {
      sessionCtx.v2CompactionRecord = proj.nextRecord;
      if (Array.isArray(sessionCtx.activeRuntimeNotices) && sessionCtx.activeRuntimeNotices.length > 0) {
        appendRuntimeNoticesToWire(list, sessionCtx.activeRuntimeNotices, caps);
      }
      return {
        compacted: false,
        checkpoint: proj.nextRecord,
        keptTailCount: list.length,
        estimatedTokens: proj.metrics ? proj.metrics.afterTokens : preEst
      };
    }
    if (proj.wire && proj.wire.length > 0) {
      sendEvent ||= sessionCtx.compactionEvent;
      var activeNotices = collectActiveRuntimeNotices(list, sessionCtx);
      if (proj.origByWireId) {
        sessionCtx._wireIdToOrigId = Object.assign(sessionCtx._wireIdToOrigId || {}, proj.origByWireId);
      }
      sessionCtx.contextCompacted = true;
      // A projected prompt can contain shortened replies and stripped tool metadata.
      sessionCtx.projectedMessages = new WeakSet(proj.wire);
      list.length = 0;
      for (var vi = 0; vi < proj.wire.length; vi++) {
        list.push(proj.wire[vi]);
      }
      appendRuntimeNoticesToWire(list, activeNotices, caps);
      var afterProjTokens = activeNotices.length > 0
        ? te.estimatePromptTokens(list, activeToolDefinitions)
        : proj.metrics.afterTokens;
      var overSafeBudget = proj.status === 'budget_impossible' || afterProjTokens > v2Budget.effectiveInputLimit;
      var compactedNow = (proj.status === 'compacted' || proj.status === 'emergency_compacted') ||
        Boolean(proj.metrics && proj.metrics.compactionRan && proj.metrics.afterTokens < proj.metrics.beforeTokens) ||
        (overSafeBudget && afterProjTokens < preEst);
      var prevF = (prevRecBefore && prevRecBefore.frontiers) || {};
      var nextF = (proj.nextRecord && proj.nextRecord.frontiers) || {};
      var frontiersAdvanced = Boolean(
        compactedNow && proj.nextRecord && (
          !prevRecBefore ||
          (nextF.reasoningSeq || 0) > (prevF.reasoningSeq || 0) ||
          (nextF.toolSeq || 0) > (prevF.toolSeq || 0) ||
          (nextF.narrationSeq || 0) > (prevF.narrationSeq || 0) ||
          (nextF.foldSeq || 0) > (prevF.foldSeq || 0) ||
          (proj.nextRecord.stepFoldUpToSeq || 0) > (prevRecBefore.stepFoldUpToSeq || 0)
        )
      );
      sessionCtx.v2CompactionRecord = proj.nextRecord;
      if (proj.nextRecord && sessionCtx.extensionContext && sessionId) {
        ccs.saveCompactionCheckpoint(sessionCtx.extensionContext, sessionId, ccs.scoped(proj.nextRecord, cfg)).catch(function onV2InLoopErr(err) {
          console.warn('[COMPACTION] Failed saving unified external checkpoint:', err ? err.message : err);
        }).finally(activity.finish);
      } else activity.finish();
      if (proj.nextRecord && uh.shouldArchiveImmutableUiHistory(sessionCtx) && typeof sessionCtx.flushLiveArchiveAndPrune === 'function') {
        sessionCtx.flushLiveArchiveAndPrune(sessionCtx, proj.nextRecord).catch(function onArchivePruneErr(pruneErr) {
          console.debug('[COMPACTION] Async marathon mirror prune skipped:', pruneErr ? pruneErr.message : pruneErr);
        });
      }
      if (frontiersAdvanced && compactedNow && typeof sendEvent === 'function') {
        sendEvent({
          type: 'compactCheckpoint',
          conversationId: sessionId || '',
          checkpoint: {
            isV2: true,
            id: 'v2_cp',
            frontiers: proj.nextRecord ? proj.nextRecord.frontiers : null,
            stepFoldUpToSeq: proj.nextRecord ? proj.nextRecord.stepFoldUpToSeq : 0,
            metrics: proj.metrics || null
          },
          estimatedTokens: proj.metrics ? proj.metrics.afterTokens : 0,
          auto: true
        });
      }
      return {
        compacted: compactedNow,
        budgetImpossible: overSafeBudget,
        overSafeLimit: overSafeBudget,
        limitTokens: v2Budget.effectiveInputLimit,
        error: proj.error || '',
        checkpoint: proj.nextRecord,
        keptTailCount: list.length,
        estimatedTokens: afterProjTokens
      };
    }
    if (proj.status === 'budget_impossible') {
      return {
        compacted: false,
        budgetImpossible: true,
        overSafeLimit: true,
        limitTokens: v2Budget.effectiveInputLimit,
        error: proj.error || 'Prompt exceeds model input budget even after emergency compaction.',
        checkpoint: proj.nextRecord,
        keptTailCount: 0,
        estimatedTokens: proj.metrics ? proj.metrics.afterTokens : preEst
      };
    }
  }

  var prevCp = (sessionCtx && sessionCtx.compactCheckpoint) || null;
  var overTokenThreshold = preEst >= Math.floor(effectiveLimit * 0.78);
  var overTurnThreshold = shouldAutoCompact(list, prevCp);

  if ((!overTokenThreshold && !overTurnThreshold) || list.length < 4) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  var keepTurns = overTokenThreshold ? 1 : 2;
  var seenUsers = 0;
  var splitEnd = -1;
  for (var i = list.length - 1; i >= 1; i--) {
    var msg = list[i];
    if (msg && msg.role === 'user') {
      if (msg.isSystemFeedback || msg.source === 'runtime_feedback' || msg._isCompactedCheckpoint) continue;
      var uRaw = typeof msg.content === 'string' ? msg.content : '';
      if (uRaw.startsWith('## COMPACTED CONTEXT CHECKPOINT') || uRaw.startsWith('[SYSTEM RUNTIME NOTICE:')) continue;
      seenUsers++;
      if (seenUsers >= keepTurns) {
        splitEnd = i;
        break;
      }
    }
  }

  if (splitEnd <= 2 && overTokenThreshold) {
    var asstCount = 0;
    for (var ai = list.length - 1; ai >= 2; ai--) {
      if (list[ai] && list[ai].role === 'assistant') {
        asstCount++;
        if (asstCount >= 2) {
          splitEnd = ai;
          break;
        }
      }
    }
  }
  if (splitEnd <= 1) {
    splitEnd = Math.max(2, list.length - 4);
  }

  while (splitEnd > 1 && list[splitEnd] && list[splitEnd].role === 'tool') {
    splitEnd--;
  }
  if (splitEnd <= 2) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  var hasExistingCpMsg = Boolean(list[1] && list[1].role === 'user' && (list[1]._isCompactedCheckpoint || (typeof list[1].content === 'string' && list[1].content.startsWith('## COMPACTED CONTEXT CHECKPOINT'))));
  var sliceStart = (prevCp && hasExistingCpMsg) ? 2 : 1;
  var sliceToCompact = list.slice(sliceStart, splitEnd);
  if (sliceToCompact.length < 2) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  var legacy = progress.createProgress(sessionId, sendEvent);
  legacy.start();
  try {
    var nextNum = 1;
    if (prevCp && prevCp.id) {
      var parsedNum = parseInt(String(prevCp.id).replace('cp', ''), 10);
      if (!isNaN(parsedNum) && parsedNum > 0) nextNum = parsedNum + 1;
    }

    var cpArg = prevCp ? Object.assign({}, prevCp, { _incrementalSlice: true }) : null;
    var checkpoint = buildCompactCheckpoint(sliceToCompact, nextNum, cpArg);
    if (!checkpoint || !checkpoint.content) {
      return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
    }

    var tailMessages = list.slice(splitEnd);
    var rebuilt = [list[0]];
    if (tailMessages.length > 0 && tailMessages[0] && tailMessages[0].role === 'user' && !String(tailMessages[0].content || '').startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
      var origTailUserContent = typeof tailMessages[0]._originalUserContent === 'string'
        ? tailMessages[0]._originalUserContent
        : String(tailMessages[0].content || '');
      var mergedUser = Object.assign({}, tailMessages[0], {
        kind: tailMessages[0].kind || 'user',
        content: checkpoint.content + '\n\n' + origTailUserContent,
        _hasCompactedCheckpointPrefix: true,
        _originalUserContent: origTailUserContent
      });
      rebuilt.push(mergedUser);
      rebuilt = rebuilt.concat(tailMessages.slice(1));
    } else {
      rebuilt.push({ role: 'user', kind: 'checkpoint', content: checkpoint.content, _isCompactedCheckpoint: true });
      rebuilt = rebuilt.concat(tailMessages);
    }
    var cleanRebuilt = sanitizeMessageSequence(rebuilt);
    var postCompactEst = te.estimatePromptTokens(cleanRebuilt, activeToolDefinitions);
    if (prevCp && postCompactEst >= preEst && !overTurnThreshold) {
      return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
    }
    list.length = 0;
    for (var r = 0; r < cleanRebuilt.length; r++) {
      list.push(cleanRebuilt[r]);
    }

    var keptTailCount = tailMessages.length;
    if (sessionCtx) {
      sessionCtx.compactCheckpoint = checkpoint;
      sessionCtx.contextCompacted = true;
    }
    if (typeof sendEvent === 'function') {
      sendEvent({
        type: 'compactCheckpoint',
        conversationId: sessionId || '',
        checkpoint: checkpoint,
        keptTailCount: keptTailCount,
        estimatedTokens: postCompactEst,
        auto: true
      });
    }

    return {
      compacted: true,
      checkpoint: checkpoint,
      keptTailCount: keptTailCount,
      estimatedTokens: postCompactEst
    };
  } finally {
    legacy.finish();
  }
}

export function evictOldestTurnOrToolGroup(list, startIndex) {
  if (!Array.isArray(list) || startIndex < 1 || startIndex >= list.length) {
    return 0;
  }
  for (var idx = startIndex; idx < list.length; idx++) {
    var item = list[idx];
    if (item && item.role === 'user') {
      var laterUsers = 0;
      for (var k = idx + 1; k < list.length; k++) {
        if (list[k] && list[k].role === 'user') laterUsers++;
      }
      if (laterUsers === 0) {
        continue;
      }
    }
    var endIndex = idx + 1;
    if (item && item.role === 'assistant' && Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
      while (endIndex < list.length && list[endIndex] && list[endIndex].role === 'tool') {
        endIndex++;
      }
    } else if (item && item.role === 'tool') {
      while (endIndex < list.length && list[endIndex] && list[endIndex].role === 'tool') {
        endIndex++;
      }
    }
    if (endIndex >= list.length && list.length - (endIndex - idx) <= 1) {
      return 0;
    }
    var removedCount = endIndex - idx;
    list.splice(idx, removedCount);
    return removedCount;
  }
  return 0;
}

export function autoTrimMessagesForContextLimit(messages, activeToolDefinitions, limitTokens) {
  var list = messages || [];
  var effectiveLimit = (typeof limitTokens === 'number' && limitTokens > 0) ? limitTokens : 131072;
  var threshold = Math.floor(effectiveLimit * 0.85);
  var estimate = te.estimatePromptTokens(list, activeToolDefinitions);
  var truncatedCount = 0;

  if (list.length === 0 || estimate < threshold) {
    return { trimmed: false, estimatedTokens: estimate, truncatedCount: 0 };
  }

  var recentBoundary = Math.max(1, list.length - 2);
  for (var i = 0; i < recentBoundary && estimate >= threshold; i++) {
    if (list[i] && list[i].role === 'tool' && trimOversizedMessageContent(list[i], effectiveLimit)) {
      truncatedCount += 1;
      estimate = te.estimatePromptTokens(list, activeToolDefinitions);
    }
  }

  for (var j = recentBoundary; j < list.length && estimate >= threshold; j++) {
    if (list[j] && list[j].role === 'tool' && trimOversizedMessageContent(list[j], effectiveLimit)) {
      truncatedCount += 1;
      estimate = te.estimatePromptTokens(list, activeToolDefinitions);
    }
  }

  var removedMiddle = 0;
  var minTailKeep = 3;
  while (estimate >= threshold && list.length > minTailKeep) {
    var removedNow = evictOldestTurnOrToolGroup(list, 1);
    if (!removedNow) break;
    removedMiddle += removedNow;
    truncatedCount += removedNow;
    estimate = te.estimatePromptTokens(list, activeToolDefinitions);
  }
  if (removedMiddle > 0) {
    var cleaned = sanitizeMessageSequence(list);
    list.length = 0;
    for (var ci = 0; ci < cleaned.length; ci++) {
      list.push(cleaned[ci]);
    }
    if (list.length > 1) {
      list.splice(1, 0, {
        role: 'system',
        _isPreFlightNotice: true,
        content: '[Pre-flight Context Guard: Dropped ' + removedMiddle + ' older history message(s) to keep request under ' + effectiveLimit.toLocaleString() + ' token limit.]'
      });
    }
    estimate = te.estimatePromptTokens(list, activeToolDefinitions);
  }

  return {
    trimmed: truncatedCount > 0,
    evicted: removedMiddle > 0,
    estimatedTokens: estimate,
    truncatedCount: truncatedCount
  };
}

// Project outbound wire messages during active loop using >=92% emergency threshold only
export function projectV2WireInLoop(messages, activeToolDefinitions, limitTokens, sessionCtx, sessionId) {
  return tryAutoCompactInLoop(messages, activeToolDefinitions, limitTokens, null, sessionCtx, sessionId, { inActiveLoop: true });
}

// Check single-call input+output usage on turn completion (loop idle) and compact at >=80% without blocking future turns
export function maybeCompactAfterTurnComplete(messages, activeToolDefinitions, sessionCtx, sessionId, sendEvent) {
  if (!sessionCtx || !Array.isArray(sessionCtx.immutableUiMessages) || sessionCtx.immutableUiMessages.length < 2) {
    return { compacted: false };
  }
  var cfg = sessionCtx.config || {};
  var modelWindow = te.getExtensionModelInputLimit(cfg.model, cfg);
  var reqBudget = te.resolveUnifiedCompactionBudget(cfg, Object.assign({
    learnedCap: sessionCtx.learnedContextCap || 0,
    suppressWarning: true
  }, sessionCtx.compactionSettings || {})).budget;
  var availableBudget = Math.max(1, reqBudget.effectiveInputLimit || modelWindow);
  var reportedCallTokens = Number(sessionCtx.lastRequestContextTokens || 0);
  var postEstTokens = te.estimatePromptTokens(messages, activeToolDefinitions);
  var measuredFill = Math.max(reportedCallTokens, postEstTokens);
  if (measuredFill < Math.floor(cc.COMPACTION_CONSTANTS.TRIGGER * availableBudget)) {
    return { compacted: false, measuredFill: measuredFill, threshold: Math.floor(cc.COMPACTION_CONSTANTS.TRIGGER * availableBudget) };
  }
  return tryAutoCompactInLoop(messages, activeToolDefinitions, availableBudget, sendEvent, sessionCtx, sessionId, { inActiveLoop: false });
}

// Recover once from a provider context-length overflow error by lowering learned cap and projecting harder
export function tryCompactOnOverflow(messages, activeToolDefinitions, limitTokens, errMessage, sessionCtx, sessionId) {
  var parsed = te.parseContextLimitErrorTokens(errMessage);
  var lowerErr = String(errMessage || '').toLowerCase();
  var isCtxErr = Boolean(
    parsed.limitTokens > 0 ||
    parsed.actualTokens > 0 ||
    lowerErr.indexOf('context length') !== -1 ||
    lowerErr.indexOf('maximum context') !== -1 ||
    lowerErr.indexOf('too many tokens') !== -1
  );
  if (!isCtxErr) return { compacted: false };

  var safeLowerWindow = parsed.limitTokens > 1024
    ? parsed.limitTokens
    : Math.max(2048, Math.floor((limitTokens || 32768) * 0.72));
  if (sessionCtx) {
    sessionCtx.learnedContextCap = sessionCtx.learnedContextCap > 0
      ? Math.min(sessionCtx.learnedContextCap, safeLowerWindow)
      : safeLowerWindow;
  }

  if (sessionCtx && Array.isArray(sessionCtx.immutableUiMessages)) {
    var v2Res = tryAutoCompactInLoop(messages, activeToolDefinitions, safeLowerWindow, null, sessionCtx, sessionId, { inActiveLoop: true, triggerPct: 0.50 });
    if (v2Res && v2Res.compacted && !v2Res.budgetImpossible && v2Res.estimatedTokens <= safeLowerWindow) {
      return v2Res;
    }
  }
  var fallbackTrim = autoTrimMessagesForContextLimit(messages, activeToolDefinitions, Math.floor(safeLowerWindow * 0.85));
  return {
    compacted: fallbackTrim.trimmed && fallbackTrim.estimatedTokens <= safeLowerWindow,
    budgetImpossible: fallbackTrim.estimatedTokens > safeLowerWindow,
    estimatedTokens: fallbackTrim.estimatedTokens
  };
}
