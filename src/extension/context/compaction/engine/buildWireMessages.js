// ==========================================
// PURE 4-STAGE FRONTIER WIRE PROJECTION ENGINE
// ==========================================

import * as cc from '../config/compactionConstants.js';
import * as gh from './compactionGroupHelpers.js';
import * as s1 from './compactStageReasoning.js';
import * as s2 from './compactStageTools.js';
import * as s3 from './compactStageNarration.js';
import * as s4 from './compactStageFoldGroups.js';
import * as sw from './sanitizeProviderWire.js';

// Compute highest message seq present in grouped history
function getMaxSeqFromGroups(groups) {
  var maxS = 0;
  for (var i = 0; i < groups.length; i++) {
    if (groups[i] && groups[i].endSeq > maxS) maxS = groups[i].endSeq;
  }
  return maxS;
}

// Compute Adaptive Protected Tail startSeq using max(floorTokens, min(capTokens, available)) (R1, T6)
function computeProtectedTailStartSeq(activeGroup, budget, fixedTaxTokens, actualLedgerTokens) {
  if (!activeGroup) return 1;
  var C = cc.COMPACTION_CONSTANTS;
  var split = gh.splitGroupExchanges(activeGroup);
  var exchanges = split.exchanges;
  if (!exchanges || exchanges.length === 0) return activeGroup.endSeq + 1;

  var floorCount = Math.min(C.PROTECTED_TAIL_MIN_EXCHANGES, exchanges.length);
  var floorTokens = 0;
  for (var fi = exchanges.length - floorCount; fi < exchanges.length; fi++) {
    floorTokens += exchanges[fi].rawTokens;
  }

  var capTokens = Math.floor(C.PROTECTED_TAIL_MAX_PCT * budget.effectiveInputLimit);
  var openingTokens = split.openingPrompt ? gh.estimateMessageRawTokens(split.openingPrompt) : 0;
  var available = budget.targetTokens - fixedTaxTokens - actualLedgerTokens - openingTokens;
  var tailBudget = Math.max(floorTokens, Math.min(capTokens, available));

  var accumulated = 0;
  var keptCount = 0;
  var startSeq = exchanges[exchanges.length - 1].startSeq;
  for (var ei = exchanges.length - 1; ei >= 0; ei--) {
    var ex = exchanges[ei];
    var isWithinFloor = keptCount < floorCount;
    if (!isWithinFloor && (keptCount >= C.PROTECTED_TAIL_MAX_EXCHANGES || (accumulated + ex.rawTokens) > tailBudget)) {
      break;
    }
    accumulated += ex.rawTokens;
    keptCount++;
    startSeq = ex.startSeq;
  }
  return startSeq;
}

// Assemble flat outbound list from remaining non-folded groups, optional Stage 4 ledger, and live state block
function assembleProjectedMessages(fixedContext, liveState, ledgerMsg, groups, foldFrontierSeq) {
  var out = [];
  var sysText = (fixedContext && fixedContext.systemPromptText) ? String(fixedContext.systemPromptText) : '';
  if (liveState && (liveState.currentPageState || liveState.planSummary)) {
    var liveParts = [];
    if (liveState.planSummary) liveParts.push('## ACTIVE PLAN\n' + liveState.planSummary);
    if (liveState.currentPageState) liveParts.push('## CURRENT BROWSER PAGE STATE\n' + liveState.currentPageState);
    sysText = sysText + '\n\n' + liveParts.join('\n\n');
  }
  if (sysText) {
    out.push({ role: 'system', content: sysText });
  }
  if (ledgerMsg) {
    out.push(ledgerMsg);
  }
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i];
    if (!g.isActiveGroup && g.endSeq <= foldFrontierSeq) continue;
    for (var mi = 0; mi < g.messages.length; mi++) {
      out.push(g.messages[mi]);
    }
  }
  return out;
}

// Pure deterministic 4-stage frontier compaction projection (never mutates history or prevRecord)
export function buildWireMessages(history, prevRecord, budget, fixedContext, liveState, providerCaps) {
  var C = cc.COMPACTION_CONSTANTS;
  var caps = providerCaps || {};
  var calRatio = (budget && typeof budget.calibrationRatio === 'number' && budget.calibrationRatio > 0) ? budget.calibrationRatio : 1.0;
  var charsPerToken = (budget && typeof budget.charsPerToken === 'number' && budget.charsPerToken > 0) ? budget.charsPerToken : 2.6;
  var inlineCapChars = Math.max(400, Math.floor((budget.inlineCapTokens || 1000) * charsPerToken));

  var groups = gh.groupHistoryTurns(history);
  var maxHistorySeq = getMaxSeqFromGroups(groups);
  var fixedTaxTokens = (fixedContext && Number(fixedContext.fixedTaxTokens)) || 0;

  var baselineRawHistory = 0;
  for (var gi = 0; gi < groups.length; gi++) {
    for (var mi = 0; mi < groups[gi].messages.length; mi++) {
      baselineRawHistory += gh.estimateMessageRawTokens(groups[gi].messages[mi]);
    }
  }
  var initialCalTokens = Math.round((fixedTaxTokens + baselineRawHistory) * calRatio);

  // Determine active frontiers with rewind clamping (T9) and 2x budget growth reset (S9)
  var frontiers = { reasoningSeq: 0, toolSeq: 0, narrationSeq: 0, foldSeq: 0 };
  var stepFoldUpToSeq = 0;
  var prevLedgerSnap = (prevRecord && prevRecord.ledgerSnapshot && typeof prevRecord.ledgerSnapshot.upToSeq === 'number' && prevRecord.ledgerSnapshot.upToSeq > 0)
    ? prevRecord.ledgerSnapshot
    : null;
  var prevStepSnap = (prevRecord && prevRecord.stepFoldSnapshot && typeof prevRecord.stepFoldSnapshot.upToSeq === 'number' && prevRecord.stepFoldSnapshot.upToSeq > 0)
    ? prevRecord.stepFoldSnapshot
    : null;
  var lowestHistorySeq = groups.length > 0 ? groups[0].startSeq : 0;
  var tailHydratedLedger = Boolean(prevLedgerSnap && (groups.length === 0 || lowestHistorySeq > prevLedgerSnap.upToSeq));
  var activeGroupPreview = groups.length > 0 ? groups[groups.length - 1] : null;
  var stepSnapTargetGroup = null;
  var stepSnapHasRawPreFold = false;
  if (prevStepSnap) {
    for (var sgi = 0; sgi < groups.length; sgi++) {
      if (groups[sgi] && groups[sgi].startSeq === prevStepSnap.turnStartSeq) {
        stepSnapTargetGroup = groups[sgi];
        for (var sChk = 0; sChk < stepSnapTargetGroup.messages.length; sChk++) {
          var sMsg = stepSnapTargetGroup.messages[sChk];
          if (sMsg && sMsg !== stepSnapTargetGroup.userMsg && typeof sMsg.seq === 'number' && sMsg.seq > 0 && sMsg.seq <= prevStepSnap.upToSeq) {
            stepSnapHasRawPreFold = true;
            break;
          }
        }
        break;
      }
    }
  }
  var tailHydratedStepFold = Boolean(prevStepSnap && stepSnapTargetGroup && !stepSnapHasRawPreFold);
  var isTailHydratedHistory = tailHydratedLedger || tailHydratedStepFold;

  var lastCompactionLimit = prevRecord && prevRecord.lastEffectiveInputLimit ? prevRecord.lastEffectiveInputLimit : 0;
  var grewByTwoX = Boolean(!isTailHydratedHistory && lastCompactionLimit > 0 && budget.effectiveInputLimit >= (2 * lastCompactionLimit));
  var hasPriorCompaction = Boolean(prevRecord && !grewByTwoX && (
    (prevRecord.frontiers && (prevRecord.frontiers.reasoningSeq > 0 || prevRecord.frontiers.toolSeq > 0 || prevRecord.frontiers.narrationSeq > 0 || prevRecord.frontiers.foldSeq > 0)) ||
    prevRecord.stepFoldUpToSeq > 0 ||
    isTailHydratedHistory
  ));

  if (hasPriorCompaction) {
    var pf = prevRecord.frontiers || {};
    frontiers.reasoningSeq = Math.min(maxHistorySeq, Number(pf.reasoningSeq) || 0);
    frontiers.toolSeq = Math.min(maxHistorySeq, Number(pf.toolSeq) || 0);
    frontiers.narrationSeq = Math.min(maxHistorySeq, Number(pf.narrationSeq) || 0);
    frontiers.foldSeq = Math.min(maxHistorySeq, Number(pf.foldSeq) || 0);
    stepFoldUpToSeq = Math.min(maxHistorySeq, Number(prevRecord.stepFoldUpToSeq) || 0);
  }

  var signature = fixedTaxTokens + ':' + budget.effectiveInputLimit + ':' + budget.targetTokens;
  var activeGroup = activeGroupPreview;
  var counter = { deltaTokens: 0 };

  // Compute current ledger tokens ONLY if Stage 4 already folded earlier groups or cached snapshot exists (T6)
  var ledgerMsg = null;
  var actualLedgerTokens = 0;
  var maxLedgerChars = Math.max(400, Math.floor(C.LEDGER_MAX_PCT * budget.effectiveInputLimit * charsPerToken));
  var baseLedgerSnap = (hasPriorCompaction && tailHydratedLedger) ? prevLedgerSnap : null;
  if (hasPriorCompaction && (frontiers.foldSeq > 0 || baseLedgerSnap)) {
    var preFolded = groups.filter(function isFolded(g) { return !g.isActiveGroup && g.endSeq <= frontiers.foldSeq; });
    ledgerMsg = s4.buildStage4LedgerMessage(preFolded, maxLedgerChars, C.FIRST_PROMPT_CAP, baseLedgerSnap);
    actualLedgerTokens = ledgerMsg ? gh.estimateMessageRawTokens(ledgerMsg) : 0;
    for (var pfi = 0; pfi < preFolded.length; pfi++) {
      for (var pfm = 0; pfm < preFolded[pfi].messages.length; pfm++) {
        counter.deltaTokens -= gh.estimateMessageRawTokens(preFolded[pfi].messages[pfm]);
      }
    }
    counter.deltaTokens += actualLedgerTokens;
  }

  var protectedTailStartSeq = computeProtectedTailStartSeq(activeGroup, budget, fixedTaxTokens, actualLedgerTokens);

  // Replay existing frontiers first; skip projection inline caps when history is completely below trigger without prior compaction
  var effectiveInlineCap = (hasPriorCompaction || initialCalTokens > budget.triggerTokens) ? inlineCapChars : Infinity;
  if (frontiers.reasoningSeq > 0) {
    s1.applyStage1Reasoning(groups.filter(function upToR(g) { return g.endSeq <= frontiers.reasoningSeq || g.isActiveGroup; }), frontiers.reasoningSeq, caps, counter);
  }
  s2.applyStage2Tools(groups, frontiers.toolSeq, protectedTailStartSeq, effectiveInlineCap, counter);
  if (frontiers.narrationSeq > 0) {
    s3.applyStage3Narration(groups, frontiers.narrationSeq, protectedTailStartSeq, counter);
  }
  var latestStepFoldSnap = null;
  if (hasPriorCompaction && (stepFoldUpToSeq > 0 || tailHydratedStepFold)) {
    for (var sfi = 0; sfi < groups.length; sfi++) {
      var sfGrp = groups[sfi];
      if (!sfGrp || (!sfGrp.isActiveGroup && sfGrp.endSeq <= frontiers.foldSeq)) continue;
      var matchesStepSnapGroup = Boolean(prevStepSnap && sfGrp.startSeq === prevStepSnap.turnStartSeq);
      if (sfGrp.startSeq > stepFoldUpToSeq && !matchesStepSnapGroup) continue;
      var sfTailBound = sfGrp.isActiveGroup ? protectedTailStartSeq : (sfGrp.endSeq + 1);
      var groupSnapArg = (matchesStepSnapGroup && !stepSnapHasRawPreFold) ? prevStepSnap : null;
      var replaySfRes = s4.applyActiveGroupStepFold(sfGrp, Math.min(stepFoldUpToSeq, sfGrp.endSeq), sfTailBound, counter, groupSnapArg);
      if (sfGrp.isActiveGroup && replaySfRes && replaySfRes.snapshot) {
        latestStepFoldSnap = replaySfRes.snapshot;
      }
    }
  }

  var runningCalibrated = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
  var needsCompaction = (runningCalibrated > budget.triggerTokens) || hasPriorCompaction;

  if (!needsCompaction) {
    var cleanFast = assembleProjectedMessages(fixedContext, liveState, null, groups, 0);
    var fastMapped = sw.sanitizeProviderWireWithMap(cleanFast, caps);
    return {
      wire: fastMapped.wire,
      origByWireId: fastMapped.origByWireId,
      nextRecord: grewByTwoX ? null : (prevRecord || null),
      metrics: { beforeTokens: initialCalTokens, afterTokens: runningCalibrated, compactionRan: false, grewReset: grewByTwoX },
      status: 'below_trigger'
    };
  }

  // Avoid re-compacting every turn when budget signature matches previously detected unreachable target
  var alreadyUnreachable = Boolean(
    !grewByTwoX && prevRecord && prevRecord.targetUnreachableSignature === signature && runningCalibrated > budget.targetTokens &&
    frontiers.foldSeq >= (groups.length > 1 ? groups[groups.length - 2].endSeq : 0)
  );

  var stageMetrics = { stage1Saved: 0, stage2Saved: 0, stage3Saved: 0, stage4Saved: 0, activeFoldSaved: 0 };
  if (!alreadyUnreachable && runningCalibrated > budget.targetTokens) {
    var compStartTok = runningCalibrated;

    // Stage 1: Strip reasoning/thinking from completed turns first
    if (runningCalibrated > budget.targetTokens) {
      var preS1 = counter.deltaTokens;
      var s1Res = s1.applyStage1Reasoning(groups, maxHistorySeq, caps, counter);
      if (s1Res.reasoningSeq > frontiers.reasoningSeq) frontiers.reasoningSeq = s1Res.reasoningSeq;
      stageMetrics.stage1Saved = Math.max(0, preS1 - counter.deltaTokens);
      runningCalibrated = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
    }

    // Stage 2: Compact older tool args & outputs up to Protected Tail boundary
    if (runningCalibrated > budget.targetTokens) {
      var preS2 = counter.deltaTokens;
      var maxEligibleSeq = Math.max(frontiers.toolSeq, protectedTailStartSeq - 1);
      var s2Res = s2.applyStage2Tools(groups, maxEligibleSeq, protectedTailStartSeq, inlineCapChars, counter);
      if (s2Res.toolSeq > frontiers.toolSeq) frontiers.toolSeq = s2Res.toolSeq;
      stageMetrics.stage2Saved = Math.max(0, preS2 - counter.deltaTokens);
      runningCalibrated = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
    }

    // Stage 3: Trim inter-tool assistant narration up to Protected Tail boundary
    if (runningCalibrated > budget.targetTokens) {
      var preS3 = counter.deltaTokens;
      var maxNarrSeq = Math.max(frontiers.narrationSeq, protectedTailStartSeq - 1);
      var s3Res = s3.applyStage3Narration(groups, maxNarrSeq, protectedTailStartSeq, counter);
      if (s3Res.narrationSeq > frontiers.narrationSeq) frontiers.narrationSeq = s3Res.narrationSeq;
      stageMetrics.stage3Saved = Math.max(0, preS3 - counter.deltaTokens);
      runningCalibrated = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
    }

    // Stage 4: Fold oldest completed turn groups into bounded framed ledger (R7)
    if (runningCalibrated > budget.targetTokens && groups.length > 1) {
      var preS4 = counter.deltaTokens;
      var foldedCandidates = groups.filter(function isHistDone(g) { return !g.isActiveGroup && g.endSeq <= frontiers.foldSeq; });
      for (var fgIdx = 0; fgIdx < groups.length - 1 && runningCalibrated > budget.targetTokens; fgIdx++) {
        var histGrp = groups[fgIdx];
        if (histGrp.endSeq <= frontiers.foldSeq) continue;
        frontiers.foldSeq = histGrp.endSeq;
        foldedCandidates.push(histGrp);
        for (var hm = 0; hm < histGrp.messages.length; hm++) {
          counter.deltaTokens -= gh.estimateMessageRawTokens(histGrp.messages[hm]);
        }
        var nextLedgerMsg = s4.buildStage4LedgerMessage(foldedCandidates, maxLedgerChars, C.FIRST_PROMPT_CAP, baseLedgerSnap);
        var nextLedgerTok = nextLedgerMsg ? gh.estimateMessageRawTokens(nextLedgerMsg) : 0;
        counter.deltaTokens += (nextLedgerTok - actualLedgerTokens);
        ledgerMsg = nextLedgerMsg;
        actualLedgerTokens = nextLedgerTok;
        runningCalibrated = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
      }
      stageMetrics.stage4Saved = Math.max(0, preS4 - counter.deltaTokens);
    }

    // Stage 5 / Active-Group Step Fold (A1): compress oldest non-tail active exchanges when still over budget
    if (runningCalibrated > budget.targetTokens && activeGroup) {
      var preFold = counter.deltaTokens;
      var stage5SnapArg = tailHydratedStepFold ? prevStepSnap : null;
      var stepRes = s4.applyActiveGroupStepFold(activeGroup, protectedTailStartSeq - 1, protectedTailStartSeq, counter, stage5SnapArg);
      if (stepRes.stepFoldUpToSeq > stepFoldUpToSeq) {
        stepFoldUpToSeq = stepRes.stepFoldUpToSeq;
      }
      if (stepRes && stepRes.snapshot) {
        latestStepFoldSnap = stepRes.snapshot;
      }
      stageMetrics.activeFoldSaved = Math.max(0, preFold - counter.deltaTokens);
      runningCalibrated = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
    }
    lastCompactionLimit = budget.effectiveInputLimit;
    stageMetrics.compactionRan = (compStartTok > runningCalibrated) || hasPriorCompaction;
  }

  // Enforce monotonic frontier ordering invariant (reasoningSeq >= toolSeq >= narrationSeq >= foldSeq)
  frontiers.narrationSeq = Math.max(frontiers.narrationSeq, frontiers.foldSeq);
  frontiers.toolSeq = Math.max(frontiers.toolSeq, frontiers.narrationSeq);
  frontiers.reasoningSeq = Math.max(frontiers.reasoningSeq, frontiers.toolSeq);

  var stillOverTarget = runningCalibrated > budget.targetTokens;
  var nextRecord = {
    schemaVersion: 1,
    frontiers: frontiers,
    stepFoldUpToSeq: stepFoldUpToSeq,
    ledgerSnapshot: (ledgerMsg && frontiers.foldSeq > 0)
      ? { upToSeq: frontiers.foldSeq, content: ledgerMsg.content }
      : (baseLedgerSnap && frontiers.foldSeq > 0 ? baseLedgerSnap : null),
    stepFoldSnapshot: (stepFoldUpToSeq > 0 && latestStepFoldSnap)
      ? latestStepFoldSnap
      : ((stepFoldUpToSeq > 0 && prevStepSnap && prevStepSnap.upToSeq <= stepFoldUpToSeq) ? prevStepSnap : null),
    lastEffectiveInputLimit: lastCompactionLimit || budget.effectiveInputLimit,
    targetUnreachableSignature: stillOverTarget ? signature : '',
    lastMetrics: Object.assign({
      beforeTokens: initialCalTokens,
      afterTokens: runningCalibrated
    }, stageMetrics)
  };

  var finalProjected = assembleProjectedMessages(fixedContext, liveState, ledgerMsg, groups, frontiers.foldSeq);
  var statusLabel = stillOverTarget
    ? (alreadyUnreachable ? 'target_unreachable_cached' : 'target_unreachable')
    : 'compacted';

  var finalMapped = sw.sanitizeProviderWireWithMap(finalProjected, caps);
  return {
    wire: finalMapped.wire,
    origByWireId: finalMapped.origByWireId,
    nextRecord: nextRecord,
    metrics: nextRecord.lastMetrics,
    status: statusLabel
  };
}
