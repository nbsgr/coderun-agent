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
      if (g.foldSummary && g.messages[mi] === g.userMsg) out.push(g.foldSummary);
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
    prevRecord.inlineCapped || prevRecord.stepFoldUpToSeq > 0 ||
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
  if (!hasPriorCompaction && initialCalTokens > budget.triggerTokens) fixedContext?.progress?.start();
  var effectiveInlineCap = (hasPriorCompaction || initialCalTokens > budget.triggerTokens) ? inlineCapChars : Infinity;
  if (frontiers.reasoningSeq > 0) {
    s1.applyStage1Reasoning(groups.filter(function upToR(g) { return g.endSeq <= frontiers.reasoningSeq || g.isActiveGroup; }), frontiers.reasoningSeq, caps, counter);
  }
  if (frontiers.toolSeq > 0 || hasPriorCompaction || initialCalTokens > budget.triggerTokens) {
    var beforeTools = counter.deltaTokens;
    s2.applyStage2Tools(groups, frontiers.toolSeq, protectedTailStartSeq, effectiveInlineCap, counter);
    var cappedTools = counter.deltaTokens < beforeTools;
  }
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
  var beforeTokens = fixedContext?.manual && hasPriorCompaction ? runningCalibrated : initialCalTokens;
  // Manual requests target the remaining history after replay. Keep the automatic
  // safety limit and the same protected exchanges on the next request.
  if (fixedContext?.manual) {
    var fixed = Math.round(fixedTaxTokens * calRatio);
    var target = fixed + Math.floor(Math.max(0, runningCalibrated - fixed) * 0.6);
    budget = { ...budget, targetTokens: Math.min(budget.targetTokens, target) };
  }
  var signature = fixedTaxTokens + ':' + budget.effectiveInputLimit + ':' + budget.targetTokens;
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

  // Avoid re-compacting every turn when budget signature matches previously detected unreachable target and no new messages arrived
  var alreadyUnreachable = Boolean(
    !grewByTwoX && prevRecord && prevRecord.targetUnreachableSignature === signature && runningCalibrated > budget.targetTokens &&
    prevRecord.lastMaxHistorySeq === maxHistorySeq &&
    frontiers.foldSeq >= (groups.length > 1 ? groups[groups.length - 2].endSeq : 0)
  );

  var stageMetrics = { stage1Saved: 0, stage2Saved: 0, stage3Saved: 0, stage4Saved: 0, activeFoldSaved: 0 };
  if (!alreadyUnreachable && runningCalibrated > budget.targetTokens) {
    fixedContext?.progress?.start();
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
        if (histGrp.foldSummary) counter.deltaTokens -= gh.estimateMessageRawTokens(histGrp.foldSummary);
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

  // Stage 6: Emergency tail-shrink when prompt STILL exceeds 100% hard effectiveInputLimit
  var emergencyStatus = '';
  var emergencyError = '';
  if (runningCalibrated > budget.effectiveInputLimit) {
    var emResult = runEmergencyStage6(
      groups,
      frontiers.foldSeq,
      ledgerMsg,
      activeGroup,
      protectedTailStartSeq,
      liveState,
      budget,
      fixedTaxTokens,
      baselineRawHistory,
      counter,
      calRatio
    );
    runningCalibrated = emResult.runningCalibrated;
    emergencyStatus = emResult.status;
    emergencyError = emResult.error || '';
    if (emResult.condensedPlanSummary !== null && liveState) {
      liveState = Object.assign({}, liveState, { planSummary: emResult.condensedPlanSummary });
    }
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
    inlineCapped: Boolean(!frontiers.toolSeq && cappedTools),
    lastEffectiveInputLimit: lastCompactionLimit || budget.effectiveInputLimit,
    lastMaxHistorySeq: maxHistorySeq,
    targetUnreachableSignature: (stillOverTarget && !emergencyStatus) ? signature : '',
    lastMetrics: Object.assign({
      beforeTokens: beforeTokens,
      afterTokens: runningCalibrated
    }, stageMetrics)
  };

  var finalProjected = assembleProjectedMessages(fixedContext, liveState, ledgerMsg, groups, frontiers.foldSeq);
  var statusLabel = emergencyStatus
    ? emergencyStatus
    : (stillOverTarget ? (alreadyUnreachable ? 'target_unreachable_cached' : 'target_unreachable') : (runningCalibrated < initialCalTokens ? 'compacted' : 'unchanged'));

  var finalMapped = sw.sanitizeProviderWireWithMap(finalProjected, caps);
  // Store counts only. Do not duplicate message content or attachment data in checkpoints.
  var snapshot = { messages: finalMapped.wire.length, tools: fixedContext?.toolCount,
    users: 0, replies: 0, results: 0, images: 0, files: 0, instructions: false, summary: Boolean(ledgerMsg) };
  for (var part of finalMapped.wire) {
    if (part.role === 'system') snapshot.instructions = true;
    if (part.role === 'tool') snapshot.results++;
    if (part.role === 'user') snapshot.users++;
    if (part.role === 'assistant') snapshot.replies++;
    snapshot.images += part.images?.length || (part.image ? 1 : 0);
    snapshot.files += part.attachments?.length || 0;
  }
  nextRecord.lastMetrics.snapshot = snapshot;
  var outResult = {
    wire: finalMapped.wire,
    origByWireId: finalMapped.origByWireId,
    nextRecord: nextRecord,
    metrics: nextRecord.lastMetrics,
    status: statusLabel
  };
  if (emergencyError) {
    outResult.error = emergencyError;
  }
  return outResult;
}

// Condense plan block to only active and next pending line when emergency space is needed
function condensePlanToCurrentAndNext(planText) {
  var lines = String(planText || '').split('\n').filter(Boolean);
  var kept = [];
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].trim();
    if (l.indexOf('[/]') !== -1 || l.indexOf('[→]') !== -1 || l.indexOf('Active') !== -1) {
      kept.push(l);
      if (i + 1 < lines.length) kept.push(lines[i + 1].trim());
      break;
    }
  }
  if (kept.length === 0) kept = lines.slice(0, 2);
  return kept.join('\n').slice(0, 240);
}

// Recompute authoritative assembled token total before failing budget_impossible to eliminate incremental counter drift
function computeAssembledWireTokens(groups, foldFrontierSeq, ledgerMsg, fixedTaxTokens, calRatio) {
  var rawTotal = Math.max(0, Number(fixedTaxTokens) || 0);
  if (ledgerMsg) {
    rawTotal += gh.estimateMessageRawTokens(ledgerMsg);
  }
  for (var gi = 0; gi < (groups || []).length; gi++) {
    var g = groups[gi];
    if (!g || (!g.isActiveGroup && g.endSeq <= foldFrontierSeq)) continue;
    if (g.foldSummary) rawTotal += gh.estimateMessageRawTokens(g.foldSummary);
    for (var mi = 0; mi < g.messages.length; mi++) {
      rawTotal += gh.estimateMessageRawTokens(g.messages[mi]);
    }
  }
  return Math.round(rawTotal * calRatio);
}

// Stage 6 emergency handler: cap protected-tail tool outputs, shrink oldest protected exchange, condense plan, or flag budget_impossible
function runEmergencyStage6(groups, foldFrontierSeq, ledgerMsg, activeGroup, protectedTailStartSeq, liveState, budget, fixedTaxTokens, baselineRawHistory, counter, calRatio) {
  var running = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
  var condensedPlanSummary = null;

  if (activeGroup && Array.isArray(activeGroup.messages)) {
    var split = gh.splitGroupExchanges(activeGroup);
    var tailExchanges = [];
    for (var ei = 0; ei < split.exchanges.length; ei++) {
      var ex = split.exchanges[ei];
      if (ex && ex.endSeq >= protectedTailStartSeq) {
        tailExchanges.push(ex);
      }
    }

    // Step 1: Replace oversized tool outputs inside protected tail with recall stubs (never mutating immutableUiMessages)
    for (var ti = 0; ti < tailExchanges.length && running > budget.effectiveInputLimit; ti++) {
      var tMsgs = tailExchanges[ti].messages || [];
      for (var mi = 0; mi < tMsgs.length && running > budget.effectiveInputLimit; mi++) {
        var m = tMsgs[mi];
        if (!m || m.role !== 'tool') continue;
        var rawTxt = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
        if (rawTxt.length <= 180) continue;
        var beforeTok = gh.estimateMessageRawTokens(m);
        var targetSeq = m.seq || tailExchanges[ti].startSeq || 0;
        var tName = m.tool_name || m.name || 'tool';
        m.content = '[emergency_capped] ' + tName + ' output (' + rawTxt.length + ' chars omitted; call recall_tool_result(seq=' + targetSeq + ') to view).';
        var afterTok = gh.estimateMessageRawTokens(m);
        counter.deltaTokens += (afterTok - beforeTok);
        running = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
      }
    }

    // Step 2: Shrink oldest protected exchanges (tool outputs to minimal stub, then narration/reasoning)
    for (var oi = 0; oi < tailExchanges.length && running > budget.effectiveInputLimit; oi++) {
      var oEx = tailExchanges[oi];
      var oMsgs = oEx.messages || [];
      for (var omi = 0; omi < oMsgs.length && running > budget.effectiveInputLimit; omi++) {
        var om = oMsgs[omi];
        if (!om) continue;
        var oBefore = gh.estimateMessageRawTokens(om);
        if (om.role === 'tool') {
          var oSeq = om.seq || oEx.startSeq || 0;
          var stub = 'recall_tool_result(seq=' + oSeq + ')';
          // Keep the latest short observation usable even when fixed prompt costs exceed the budget.
          var keep = oi === tailExchanges.length - 1 ? 180 : stub.length;
          if (typeof om.content !== 'string' || om.content.length > keep) om.content = stub;
        } else if (om.role === 'assistant') {
          if (om.reasoning_content) delete om.reasoning_content;
          if (om.thinking) delete om.thinking;
          if (om.thought) delete om.thought;
          if (typeof om.content === 'string' && om.content.length > 80) {
            om.content = om.content.slice(0, 60) + '...';
          } else if (Array.isArray(om.content)) {
            for (var oci = 0; oci < om.content.length; oci++) {
              var part = om.content[oci];
              if (part && part.type === 'text' && typeof part.text === 'string' && part.text.length > 120) {
                part.text = part.text.slice(0, 80) + '...';
              }
            }
          }
          if (Array.isArray(om.tool_calls)) {
            for (var tci = 0; tci < om.tool_calls.length; tci++) {
              var otc = om.tool_calls[tci];
              if (otc && otc.function && otc.function.arguments !== undefined) {
                var rawFnArgs = typeof otc.function.arguments === 'string'
                  ? otc.function.arguments
                  : JSON.stringify(otc.function.arguments || {});
                if (rawFnArgs.length > 1000) {
                  otc.function.arguments = JSON.stringify({ _omitted_chars: rawFnArgs.length });
                }
              }
            }
          }
        }
        if (om.attachments) delete om.attachments;
        if (om.images) delete om.images;
        if (om.image) delete om.image;
        var oAfter = gh.estimateMessageRawTokens(om);
        counter.deltaTokens += (oAfter - oBefore);
        running = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
      }
    }

    // Step 2b: Shrink any pre-tail non-tool messages inside activeGroup left behind by Stage 5
    if (running > budget.effectiveInputLimit && Array.isArray(activeGroup.messages)) {
      for (var ami = 0; ami < activeGroup.messages.length && running > budget.effectiveInputLimit; ami++) {
        var am = activeGroup.messages[ami];
        if (!am || am === split.openingPrompt) continue;
        var aSeq = am.seq || 0;
        if (aSeq >= protectedTailStartSeq) continue;
        var aBefore = gh.estimateMessageRawTokens(am);
        if (am.reasoning_content) delete am.reasoning_content;
        if (am.thinking) delete am.thinking;
        if (am.thought) delete am.thought;
        if (am.attachments) delete am.attachments;
        if (am.images) delete am.images;
        if (am.image) delete am.image;
        if (typeof am.content === 'string' && am.content.length > 140) {
          am.content = am.content.slice(0, 100) + '...';
        }
        var aAfter = gh.estimateMessageRawTokens(am);
        counter.deltaTokens += (aAfter - aBefore);
        running = Math.round((fixedTaxTokens + baselineRawHistory + counter.deltaTokens) * calRatio);
      }
    }
  }

  // Step 3: Condense plan summary block to current + next step only
  if (running > budget.effectiveInputLimit && liveState && liveState.planSummary) {
    var origPlan = String(liveState.planSummary);
    var shortPlan = condensePlanToCurrentAndNext(origPlan);
    if (shortPlan.length < origPlan.length) {
      condensedPlanSummary = shortPlan;
      var savedPlanTok = Math.floor((origPlan.length - shortPlan.length) / 2.6);
      running = Math.max(0, running - Math.round(savedPlanTok * calRatio));
    }
  }

  // Reconcile against authoritative assembled wire total so incremental delta drift never false-triggers budget_impossible
  if (running > budget.effectiveInputLimit) {
    var verifiedRunning = computeAssembledWireTokens(groups, foldFrontierSeq, ledgerMsg, fixedTaxTokens, calRatio);
    if (verifiedRunning < running) {
      running = verifiedRunning;
    }
  }

  // Step 4: Goal and system constraints are never dropped; fail explicitly if still impossible
  if (running > budget.effectiveInputLimit) {
    return {
      runningCalibrated: running,
      condensedPlanSummary: condensedPlanSummary,
      status: 'budget_impossible',
      error: 'Prompt exceeds model input budget (' + running + ' tokens > ' + budget.effectiveInputLimit + ' limit) even after emergency compaction; cannot fit goal and required context.'
    };
  }
  return {
    runningCalibrated: running,
    condensedPlanSummary: condensedPlanSummary,
    status: 'emergency_compacted',
    error: ''
  };
}
