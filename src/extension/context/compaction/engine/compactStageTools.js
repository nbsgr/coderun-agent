// ==========================================
// STAGE 2: TOOL ARGS & OUTPUTS COMPACTOR
// ==========================================

import * as co from '../../../tools/shared/classifyToolOutcome.js';
import * as fh from '../../../tools/shared/formatHeadTailSnippet.js';
import * as cc from '../config/compactionConstants.js';
import * as gh from './compactionGroupHelpers.js';

var REFETCHABLE_TOOLS = {
  read_file: true,
  read_file_lines: true,
  list_directory: true,
  search_files: true,
  find_in_files: true,
  list_symbols: true,
  document_symbols: true,
  recall_tool_result: true
};

// Extract compact line/byte/path facts from a stored output string without guessing content
function buildRefetchableStub(toolName, rawText, toolArgs, callSeq) {
  var text = String(rawText || '');
  var lineCount = text ? text.split('\n').length : 0;
  var kbStr = (Buffer.byteLength(text, 'utf8') / 1024).toFixed(1);
  var args = (toolArgs && typeof toolArgs === 'object') ? toolArgs : {};

  // A6: recall_tool_result stub always points back to ORIGINAL target seq/id, never chaining self seq
  if (toolName === 'recall_tool_result') {
    var origRef = args.seq != null
      ? ('seq=' + args.seq)
      : (args.tool_call_id ? ('tool_call_id=' + args.tool_call_id) : ('seq=' + callSeq));
    return 'recall_tool_result ok (' + lineCount + ' lines, ' + kbStr + ' KB omitted; call recall_tool_result(' + origRef + ') to view).';
  }

  var target = args.file_path || args.folder_path || args.pattern || args.query || '';
  var hint = toolName === 'read_file' || toolName === 'read_file_lines'
    ? ('re-run read_file_lines or recall_tool_result(seq=' + callSeq + ') to inspect')
    : ('recall_tool_result(seq=' + callSeq + ') to inspect');
  return toolName + (target ? (' ' + target) : '') + ' ok (' + lineCount + ' lines, ' + kbStr + ' KB omitted; ' + hint + ').';
}

// Replace bulky write_file/patch_file string arguments in eligible old turns with concise write metadata
function shrinkOldToolCallArgs(tc) {
  if (!tc || !tc.function) return false;
  var name = tc.function.name || '';
  if (name !== 'write_file' && name !== 'patch_file' && name !== 'edit_file') return false;
  var argsStr = typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments || {});
  if (argsStr.length <= cc.COMPACTION_CONSTANTS.ARG_STRING_CAP) return false;

  try {
    var parsed = typeof tc.function.arguments === 'string' ? JSON.parse(argsStr) : Object.assign({}, tc.function.arguments);
    var changed = false;
    var largeFields = ['content', 'new_string', 'old_string', 'patch', 'edits'];
    for (var fi = 0; fi < largeFields.length; fi++) {
      var fld = largeFields[fi];
      if (parsed[fld] && String(parsed[fld]).length > 200) {
        var rawF = typeof parsed[fld] === 'string' ? parsed[fld] : JSON.stringify(parsed[fld]);
        var lines = rawF.split('\n').length;
        parsed[fld] = '[omitted ' + lines + ' lines (' + rawF.length + ' chars); inspect file on disk]';
        changed = true;
      }
    }
    if (changed) {
      tc.function.arguments = JSON.stringify(parsed);
      return true;
    }
  } catch (err) {
    console.debug('[COMPACTION] Arg shrink skipped:', err ? err.message : err);
  }
  return false;
}

// Safely parse arguments JSON for stub generation
function parseCallArgsSafe(tc) {
  if (!tc || !tc.function) return {};
  var raw = tc.function.arguments;
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.debug('[COMPACTION] Call args parse skipped:', err ? err.message : err);
    return {};
  }
}

// Enforce inline projection caps, pair synthesis for interrupted calls, and Stage 2 reduction up to toolFrontierSeq
export function applyStage2Tools(groups, toolFrontierSeq, protectedTailStartSeq, inlineCapChars, rawCounter) {
  var C = cc.COMPACTION_CONSTANTS;
  var list = Array.isArray(groups) ? groups : [];
  var maxAppliedSeq = Number(toolFrontierSeq) || 0;
  var inlineCap = (inlineCapChars === Infinity) ? Infinity : Math.max(400, Number(inlineCapChars) || 4000);
  var nonReproCap = Math.min(inlineCap, C.STAGE2_NONREPRO_CAP);

  for (var gi = 0; gi < list.length; gi++) {
    var group = list[gi];
    if (!group) continue;
    var split = gh.splitGroupExchanges(group);

    for (var ei = 0; ei < split.exchanges.length; ei++) {
      var ex = split.exchanges[ei];
      if (!ex.hasToolCalls || !ex.pairs || ex.pairs.length === 0) continue;

      // Guarantee 1:1 tool_call/tool_result pairing: inject synthetic 'cancelled' result when interrupted (T2)
      var insertedOffsetsByAsst = {};
      for (var pi = 0; pi < ex.pairs.length; pi++) {
        var pair = ex.pairs[pi];
        var callSeq = ex.startSeq;
        var asstMsg = pair.assistantMsg || group.messages[pair.assistantMsgIndex] || null;
        var tcList = (asstMsg && Array.isArray(asstMsg.tool_calls)) ? asstMsg.tool_calls : [];
        var tcObj = tcList[pair.callIndex] || null;
        if (!pair.toolMsg) {
          var liveAsstIdx = asstMsg ? group.messages.indexOf(asstMsg) : -1;
          var extraOffset = liveAsstIdx >= 0 ? (insertedOffsetsByAsst[liveAsstIdx] || 0) : 0;
          var synthResult = {
            role: 'tool',
            kind: 'tool',
            seq: callSeq,
            tool_call_id: pair.callId,
            tool_name: (tcObj && tcObj.function && tcObj.function.name) || 'tool',
            content: '[cancelled] Tool never started because execution was interrupted.',
            result: { outcomeStatus: 'cancelled', cancelled: true, success: false }
          };
          if (liveAsstIdx >= 0) {
            group.messages.splice(liveAsstIdx + 1 + extraOffset, 0, synthResult);
            insertedOffsetsByAsst[liveAsstIdx] = extraOffset + 1;
          } else {
            group.messages.push(synthResult);
          }
          if (rawCounter) rawCounter.deltaTokens += gh.estimateMessageRawTokens(synthResult);
          continue;
        }

        var tMsg = pair.toolMsg;
        var toolName = tMsg.tool_name || tMsg.name || (tcObj && tcObj.function && tcObj.function.name) || 'tool';
        var toolArgs = parseCallArgsSafe(tcObj);
        var origText = typeof tMsg.content === 'string' ? tMsg.content : JSON.stringify(tMsg.content || '');
        var outcome = co.classifyToolOutcome(toolName, origText, tMsg.result);
        var targetSeq = tMsg.seq || callSeq;
        var isProtected = group.isActiveGroup && targetSeq >= protectedTailStartSeq;
        var isEligibleForStage2 = !isProtected && targetSeq <= maxAppliedSeq;

        var beforeToolTok = gh.estimateMessageRawTokens(tMsg);
        var beforeAsstTok = asstMsg ? gh.estimateMessageRawTokens(asstMsg) : 0;

        if (isEligibleForStage2) {
          shrinkOldToolCallArgs(tcObj);
          if (outcome === 'succeeded' && REFETCHABLE_TOOLS[toolName]) {
            tMsg.content = buildRefetchableStub(toolName, origText, toolArgs, targetSeq);
          } else {
            // Preserve failures, denials, cancellations, stopped, timeout, unknown, and non-reproducible data with single head+tail trim (T1)
            var prefixTag = outcome !== 'succeeded' ? ('[' + outcome + '] ') : '';
            var trimCap = Math.max(200, nonReproCap - prefixTag.length);
            var trimmed = fh.formatHeadTailSnippet(origText, trimCap, toolName + ' seq=' + targetSeq);
            tMsg.content = origText.indexOf(prefixTag) === 0 ? trimmed : (prefixTag + trimmed);
          }
        } else if (origText.length > inlineCap) {
          // Apply projection-only inline cap once on original stored text without mutating stored DB (R8, T1)
          tMsg.content = fh.formatHeadTailSnippet(origText, inlineCap, 'recall_tool_result seq=' + targetSeq);
        }

        if (rawCounter) {
          var afterToolTok = gh.estimateMessageRawTokens(tMsg);
          var afterAsstTok = asstMsg ? gh.estimateMessageRawTokens(asstMsg) : 0;
          rawCounter.deltaTokens += (afterToolTok - beforeToolTok) + (afterAsstTok - beforeAsstTok);
        }
      }
    }
  }

  return { toolSeq: maxAppliedSeq };
}
