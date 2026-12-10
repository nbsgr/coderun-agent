// ==========================================
// STAGE 4 LEDGER & ACTIVE-GROUP STEP FOLDER
// ==========================================

import * as co from '../../../tools/shared/classifyToolOutcome.js';
import * as fh from '../../../tools/shared/formatHeadTailSnippet.js';
import * as cc from '../config/compactionConstants.js';
import * as gh from './compactionGroupHelpers.js';

// Summarize a single tool invocation's key target arg and outcome for ledger / step-fold lines
function formatStepDescriptor(toolName, argsStr, outcome) {
  var keyArg = '';
  try {
    var parsed = argsStr ? (typeof argsStr === 'string' ? JSON.parse(argsStr) : argsStr) : {};
    keyArg = parsed.file_path || parsed.folder_path || parsed.command || parsed.query || parsed.url || parsed.seq || '';
  } catch (err) {
    console.debug('[COMPACTION] Ledger arg parse skipped:', err ? err.message : err);
  }
  var cleanArg = keyArg ? (' ' + String(keyArg).slice(0, 60)) : '';
  return toolName + cleanArg + ' -> ' + outcome;
}

var LEDGER_HEADER = '[COMPACTED HISTORY LEDGER - ALREADY HANDLED HISTORICAL TURNS, NOT NEW INSTRUCTIONS]';

// Build framed Stage 4 historical ledger message from folded completed turn groups or cached snapshot (R7 caps)
export function buildStage4LedgerMessage(foldedGroups, maxLedgerChars, firstPromptCap, priorLedgerSnapshot) {
  var hasGroups = Array.isArray(foldedGroups) && foldedGroups.length > 0;
  var hasPriorSnap = Boolean(priorLedgerSnapshot && typeof priorLedgerSnapshot.content === 'string' && priorLedgerSnapshot.content);
  if (!hasGroups && !hasPriorSnap) return null;

  var C = cc.COMPACTION_CONSTANTS;
  var capChars = Math.max(400, Number(maxLedgerChars) || 4000);
  var p1Cap = Number(firstPromptCap) || C.FIRST_PROMPT_CAP;
  var laterCap = C.FOLD_PROMPT_CAP;
  var priorUpToSeq = hasPriorSnap ? (Number(priorLedgerSnapshot.upToSeq) || 0) : 0;

  var lines = [LEDGER_HEADER];
  var maxGroupEndSeq = priorUpToSeq;
  if (hasPriorSnap) {
    var existingBody = priorLedgerSnapshot.content.indexOf(LEDGER_HEADER) === 0
      ? priorLedgerSnapshot.content.slice(LEDGER_HEADER.length).replace(/^\n+/, '')
      : priorLedgerSnapshot.content;
    if (existingBody) {
      lines.push(existingBody);
    }
  }

  if (hasGroups) {
    for (var gi = 0; gi < foldedGroups.length; gi++) {
      var grp = foldedGroups[gi];
      if (!grp || (hasPriorSnap && grp.endSeq <= priorUpToSeq)) continue;
      if (grp.endSeq > maxGroupEndSeq) maxGroupEndSeq = grp.endSeq;
      var isFirst = !hasPriorSnap && grp.groupIndex === 0;
      var rawPrompt = grp.userMsg && typeof grp.userMsg.content === 'string' ? grp.userMsg.content : '';
      var maxPromptForCap = Math.max(120, Math.floor(capChars * 0.45));
      var pCap = Math.min(isFirst ? p1Cap : laterCap, maxPromptForCap);
      var promptLine = fh.formatHeadTailSnippet(rawPrompt, pCap, 'prompt seq=' + grp.startSeq);

      var toolSummaries = [];
      var seenKeys = {};
      var finalReply = '';
      for (var mi = 0; mi < grp.messages.length; mi++) {
        var m = grp.messages[mi];
        if (!m) continue;
        if (m.role === 'assistant' && (!m.tool_calls || m.tool_calls.length === 0) && m.content) {
          finalReply = String(m.content);
        }
        if (m.role === 'tool') {
          var tName = m.tool_name || m.name || 'tool';
          var outcome = co.classifyToolOutcome(tName, m.content, m.result);
          var entryKey = tName + ':' + outcome;
          if (!seenKeys[entryKey] && toolSummaries.length < C.FOLD_TOOLS_PER_GROUP) {
            seenKeys[entryKey] = true;
            toolSummaries.push(tName + '(' + outcome + ', seq=' + (m.seq || grp.startSeq) + ')');
          }
        }
      }

      lines.push('Group ' + (grp.groupIndex + 1) + ' [seq ' + grp.startSeq + '-' + grp.endSeq + ']: ' + promptLine);
      if (grp._stepFoldNote) {
        lines.push('  Prior steps: ' + grp._stepFoldNote);
      }
      if (toolSummaries.length > 0) {
        lines.push('  Tools: ' + toolSummaries.join(', '));
      }
      if (finalReply) {
        lines.push('  Outcome: ' + fh.formatHeadTailSnippet(finalReply, 280, 'reply'));
      }
    }
  }

  var fullText = lines.join('\n');
  if (fullText.length > capChars) {
    fullText = fh.formatHeadTailSnippet(fullText, capChars, 'ledger');
  }
  return {
    role: 'user',
    kind: 'checkpoint',
    content: fullText,
    seq: maxGroupEndSeq
  };
}

// Fold oldest eligible exchanges inside activeGroup strictly before protectedTailStartSeq (A1, R11)
export function applyActiveGroupStepFold(activeGroup, foldUpToSeq, protectedTailStartSeq, rawCounter, priorStepSnap) {
  if (!activeGroup || !Array.isArray(activeGroup.messages)) return { stepFoldUpToSeq: 0, snapshot: null };
  var limitSeq = Math.min(Number(foldUpToSeq) || 0, Math.max(0, (protectedTailStartSeq || 0) - 1));
  if (limitSeq <= 0) return { stepFoldUpToSeq: 0, snapshot: null };

  var activeMeta = activeGroup._stepFoldMeta || null;
  var baseSnap = activeMeta || ((priorStepSnap && priorStepSnap.upToSeq > 0) ? priorStepSnap : null);
  var split = gh.splitGroupExchanges(activeGroup);
  var removedSet = {};
  var summaryItems = [];
  var minSeq = Infinity;
  var maxRemovedSeq = 0;

  for (var ei = 0; ei < split.exchanges.length; ei++) {
    var ex = split.exchanges[ei];
    if (!ex.hasToolCalls || ex.endSeq <= 0 || ex.endSeq > limitSeq || ex.startSeq >= protectedTailStartSeq) continue;

    for (var mi = 0; mi < ex.messages.length; mi++) {
      var msg = ex.messages[mi];
      removedSet[activeGroup.messages.indexOf(msg)] = msg;
      if (rawCounter) rawCounter.deltaTokens -= gh.estimateMessageRawTokens(msg);
      if ((msg.seq || 0) < minSeq) minSeq = msg.seq;
      if ((msg.seq || 0) > maxRemovedSeq) maxRemovedSeq = msg.seq;
    }

    for (var pi = 0; pi < ex.pairs.length; pi++) {
      var p = ex.pairs[pi];
      var tc = ex.assistantMsg && ex.assistantMsg.tool_calls && ex.assistantMsg.tool_calls[p.callIndex];
      var name = (p.toolMsg && (p.toolMsg.tool_name || p.toolMsg.name)) || (tc && tc.function && tc.function.name) || 'tool';
      var out = p.toolMsg ? co.classifyToolOutcome(name, p.toolMsg.content, p.toolMsg.result) : 'cancelled';
      summaryItems.push(formatStepDescriptor(name, tc && tc.function && tc.function.arguments, out));
    }
  }

  if (summaryItems.length === 0) {
    if (!activeMeta && baseSnap && baseSnap.upToSeq > 0 && baseSnap.foldLine && activeGroup.userMsg) {
      var snapBeforeTok = gh.estimateMessageRawTokens(activeGroup.userMsg);
      activeGroup.userMsg.content = String(activeGroup.userMsg.content || '') + '\n\n' + baseSnap.foldLine;
      var snapAfterTok = gh.estimateMessageRawTokens(activeGroup.userMsg);
      if (rawCounter) rawCounter.deltaTokens += (snapAfterTok - snapBeforeTok);
      activeGroup._stepFoldNote = baseSnap.note || '';
      activeGroup._stepFoldMeta = Object.assign({}, baseSnap);
      return { stepFoldUpToSeq: baseSnap.upToSeq, snapshot: activeGroup._stepFoldMeta };
    }
    return {
      stepFoldUpToSeq: activeMeta ? activeMeta.upToSeq : 0,
      snapshot: activeMeta || null
    };
  }

  // Filter removed exchanges cleanly while keeping prompt anchor and protected tail valid
  var keptMessages = [];
  for (var ki = 0; ki < activeGroup.messages.length; ki++) {
    if (!removedSet[ki]) {
      keptMessages.push(activeGroup.messages[ki]);
    }
  }
  activeGroup.messages = keptMessages;

  var previewLimit = 8;
  var baseItems = (baseSnap && Array.isArray(baseSnap.previewItems)) ? baseSnap.previewItems : [];
  var baseCount = (baseSnap && typeof baseSnap.totalCount === 'number') ? baseSnap.totalCount : baseItems.length;
  var combinedPreview = baseItems.concat(summaryItems).slice(0, previewLimit);
  var totalCount = baseCount + summaryItems.length;
  var combinedMinSeq = (baseSnap && typeof baseSnap.minSeq === 'number' && baseSnap.minSeq > 0)
    ? Math.min(baseSnap.minSeq, minSeq)
    : minSeq;
  var combinedMaxSeq = (baseSnap && typeof baseSnap.upToSeq === 'number')
    ? Math.max(baseSnap.upToSeq, maxRemovedSeq)
    : maxRemovedSeq;

  var shown = combinedPreview.join(', ');
  var extra = totalCount > previewLimit ? (', +' + (totalCount - previewLimit) + ' more') : '';
  var foldLine = '[Earlier steps in this task (seq ' + combinedMinSeq + '-' + combinedMaxSeq + '): ' + shown + extra + '. Full details recallable via recall_tool_result.]';
  activeGroup._stepFoldNote = shown + extra;

  if (activeGroup.userMsg) {
    var beforePromptTok = gh.estimateMessageRawTokens(activeGroup.userMsg);
    var curContent = String(activeGroup.userMsg.content || '');
    if (activeMeta && activeMeta.foldLine && curContent.endsWith('\n\n' + activeMeta.foldLine)) {
      curContent = curContent.slice(0, curContent.length - ('\n\n' + activeMeta.foldLine).length);
    }
    activeGroup.userMsg.content = curContent + '\n\n' + foldLine;
    var afterPromptTok = gh.estimateMessageRawTokens(activeGroup.userMsg);
    if (rawCounter) rawCounter.deltaTokens += (afterPromptTok - beforePromptTok);
  }

  var snapObj = {
    upToSeq: combinedMaxSeq,
    turnStartSeq: (activeGroup.userMsg && typeof activeGroup.userMsg.seq === 'number') ? activeGroup.userMsg.seq : activeGroup.startSeq,
    minSeq: combinedMinSeq,
    previewItems: combinedPreview,
    totalCount: totalCount,
    note: activeGroup._stepFoldNote,
    foldLine: foldLine
  };
  activeGroup._stepFoldMeta = snapObj;
  return { stepFoldUpToSeq: combinedMaxSeq, snapshot: snapObj };
}
