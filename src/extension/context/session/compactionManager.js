// compactionManager.js — Conversation compaction engine
// 100% local, deterministic compaction of conversation turns.
// No LLM API calls, no provider dependencies, executes instantly (0ms).

import { COMPACT_TURN_THRESHOLD } from '../../agents/config/constants.js';

function truncateTextMiddle(str, maxChars) {
  var text = String(str || '');
  if (!maxChars || text.length <= maxChars) return text;
  if (maxChars < 80) return text.slice(0, maxChars);
  var headLen = Math.floor(maxChars * 0.65);
  var tailLen = Math.max(0, maxChars - headLen - 24);
  return text.slice(0, headLen) + '\n... [trimmed ' + (text.length - headLen - tailLen) + ' chars] ...\n' + text.slice(text.length - tailLen);
}

// Helper to extract text from string or multimodal/structured content
function getMessageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    var parts = [];
    for (var i = 0; i < content.length; i++) {
      var item = content[i];
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

function formatReadFileCompact(ctx) {
  return ctx.icon + " Read file '" + (ctx.filePath || 'file') + "' " + ctx.statusWord;
}

function formatReadFileLinesCompact(ctx) {
  var rangeLabel = (ctx.result.start_line && ctx.result.end_line)
    ? (' (lines ' + ctx.result.start_line + '-' + ctx.result.end_line + ')')
    : '';
  return ctx.icon + " Read lines" + rangeLabel + " of '" + (ctx.filePath || 'file') + "' " + ctx.statusWord;
}

function formatWriteFileCompact(ctx) {
  return ctx.icon + " Wrote file '" + (ctx.filePath || 'file') + "' " + ctx.statusWord;
}

function formatPatchFileCompact(ctx) {
  return ctx.icon + " Patched file '" + (ctx.filePath || 'file') + "' " + ctx.statusWord;
}

function formatDeleteFileCompact(ctx) {
  return ctx.icon + " Deleted file '" + (ctx.filePath || 'file') + "' " + ctx.statusWord;
}

function formatCreateFolderCompact(ctx) {
  return ctx.icon + " Created folder '" + (ctx.filePath || 'folder') + "' " + ctx.statusWord;
}

function formatDeleteFolderCompact(ctx) {
  return ctx.icon + " Deleted folder '" + (ctx.filePath || 'folder') + "' " + ctx.statusWord;
}

function formatListDirectoryCompact(ctx) {
  return ctx.icon + " Listed directory '" + (ctx.filePath || '.') + "' " + ctx.statusWord;
}

function formatSearchFilesCompact(ctx) {
  var pattern = ctx.result.pattern || ctx.result.glob_pattern || '';
  return ctx.icon + " Searched files for '" + pattern + "' " + ctx.statusWord;
}

function formatSearchContentCompact(ctx) {
  var query = ctx.result.query || '';
  return ctx.icon + " Found matches for '" + query + "' " + ctx.statusWord;
}

function formatListSymbolsCompact(ctx) {
  return ctx.icon + " Listed symbols in '" + (ctx.filePath || 'file') + "' " + ctx.statusWord;
}

function formatGetFileInfoCompact(ctx) {
  return ctx.icon + " Got file info for '" + (ctx.result.info ? ctx.result.info.file_path : (ctx.filePath || 'file')) + "' " + ctx.statusWord;
}

function formatTerminalRunCompact(ctx) {
  var command = ctx.result.command || '';
  var exitCode = ctx.result.exit_code !== undefined ? ctx.result.exit_code : ctx.result.exitCode;
  if (ctx.success) {
    return "✅ Command '" + (command || 'command') + "' executed successfully (exit code " + (exitCode !== undefined ? exitCode : 0) + ")";
  }
  var errorOutput = truncateTextMiddle(String(ctx.result.stderr || ctx.result.output || ctx.result.message || ''), 600);
  return "❌ Command '" + (command || 'command') + "' failed with exit code " + (exitCode !== undefined ? exitCode : '?') + ": " + errorOutput;
}

function formatTerminalInputCompact(ctx) {
  return ctx.icon + ' Sent terminal input ' + ctx.statusWord;
}

function formatStopTerminalCompact(ctx) {
  return ctx.icon + ' Stopped terminal ' + ctx.statusWord;
}

function formatCheckTerminalCompact(ctx) {
  return ctx.icon + ' Checked terminal state ' + ctx.statusWord;
}

function formatCreatePlanCompact(ctx) {
  if (ctx.result?.pending_evidence?.length) return pendingPlanSummary(ctx);
  return ctx.icon + (ctx.success ? ' Created plan successfully' : ' Failed to create plan');
}

function formatUpdatePlanCompact(ctx) {
  if (ctx.result?.pending_evidence?.length) return pendingPlanSummary(ctx);
  return ctx.icon + (ctx.success ? ' Updated plan successfully' : ' Failed to update plan');
}

function pendingPlanSummary(ctx) {
  return ctx.icon + ' Still pending: ' + ctx.result.pending_evidence.join(', ') + '. Execute missing steps and inspect results before calling update_plan again.';
}

function formatDateTimeCompact(ctx) {
  return '🕐 ' + (ctx.result.datetime || ctx.content || 'Checked date/time');
}

function formatWebRequestCompact(ctx) {
  return ctx.success ? '✅ Fetched webpage content successfully' : '❌ Failed to fetch webpage content';
}

function formatQueryDbCompact(ctx) {
  return ctx.icon + ' Queried project database ' + ctx.statusWord;
}

function formatAskQuestionCompact(ctx) {
  var ans = ctx.result.answer || ctx.result.output || '';
  return '❓ Asked user: ' + (ctx.result.question || 'clarification') + (ans ? ' -> Answered: "' + ans + '"' : '');
}

function formatSpeakCompact(ctx) {
  var spokenSample = ctx.result.spokenText || ctx.result.text || '';
  if (spokenSample.length > 80) spokenSample = spokenSample.substring(0, 80) + '...';
  return ctx.success ? ('🔊 Spoke aloud: "' + spokenSample + '"') : '🔇 Voice update skipped';
}

var TOOL_COMPACT_FORMATTERS = {
  read_file: formatReadFileCompact,
  read_file_lines: formatReadFileLinesCompact,
  write_file: formatWriteFileCompact,
  edit_file: formatPatchFileCompact,
  patch_file: formatPatchFileCompact,
  apply_diff: formatPatchFileCompact,
  delete_file: formatDeleteFileCompact,
  create_folder: formatCreateFolderCompact,
  delete_folder: formatDeleteFolderCompact,
  list_directory: formatListDirectoryCompact,
  search_files: formatSearchFilesCompact,
  find_by_name: formatSearchFilesCompact,
  find_in_files: formatSearchContentCompact,
  grep_search: formatSearchContentCompact,
  list_symbols: formatListSymbolsCompact,
  get_file_info: formatGetFileInfoCompact,
  run_terminal: formatTerminalRunCompact,
  bash: formatTerminalRunCompact,
  execute_command: formatTerminalRunCompact,
  terminal_input: formatTerminalInputCompact,
  stop_terminal: formatStopTerminalCompact,
  check_terminal_state: formatCheckTerminalCompact,
  get_terminal_state: formatCheckTerminalCompact,
  create_plan: formatCreatePlanCompact,
  update_plan: formatUpdatePlanCompact,
  get_current_datetime: formatDateTimeCompact,
  web_request: formatWebRequestCompact,
  query_project_db: formatQueryDbCompact,
  ask_question: formatAskQuestionCompact,
  speak: formatSpeakCompact
};

// Compact a single tool result into a one-liner status string via Open/Closed formatter lookup
function compactToolResult(toolName, toolMsg) {
  var result = (toolMsg && toolMsg.result) || {};
  var content = (toolMsg && toolMsg.content) || '';
  var success = result.success !== undefined ? result.success : !content.toLowerCase().includes('success: false');

  var filePath = result.file_path || result.folder_path || '';
  if (!filePath && (toolName === 'list_directory' || toolName === 'create_folder' || toolName === 'delete_folder')) {
    filePath = result.path || (toolName === 'list_directory' ? '.' : '');
  }
  var statusWord = success ? 'successfully' : 'failed';
  var icon = success ? '✅' : '❌';
  var formatter = Object.prototype.hasOwnProperty.call(TOOL_COMPACT_FORMATTERS, toolName)
    ? TOOL_COMPACT_FORMATTERS[toolName]
    : null;

  if (formatter) {
    return formatter({
      result: result,
      content: content,
      success: success,
      filePath: filePath,
      statusWord: statusWord,
      icon: icon
    });
  }

  var actionTarget = filePath || result.command || result.query || result.pattern || '';
  var label = toolName ? toolName : (actionTarget ? actionTarget : 'action');
  return icon + ' ' + label + (actionTarget && toolName ? " '" + actionTarget + "'" : '') + ' ' + statusWord;
}

function isSyntheticFeedbackMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.isSystemFeedback || msg.source === 'runtime_feedback') return true;
  if (msg._isCompactedCheckpoint) return true;
  var raw = getMessageText(msg.content);
  var trimmed = String(raw || '').trim();
  if (trimmed.startsWith('[SYSTEM RUNTIME NOTICE:')) return true;
  if (trimmed.startsWith('## COMPACTED CONTEXT CHECKPOINT')) return true;
  return false;
}

// Extract user prompts from messages
function extractUserPrompts(messages) {
  var prompts = [];
  var promptIndex = 0;
  if (!Array.isArray(messages)) return prompts;

  for (var i = 0; i < messages.length; i++) {
    if (messages[i] && messages[i].role === 'user') {
      if (isSyntheticFeedbackMessage(messages[i])) {
        continue;
      }
      var rawText = (typeof messages[i]._originalUserContent === 'string') ? messages[i]._originalUserContent : getMessageText(messages[i].content);
      var text = String(rawText || '').trim();
      if (!text || text.startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
        continue;
      }
      promptIndex++;
      if (text.length > 250) {
        text = text.substring(0, 250) + '...';
      }
      prompts.push('Prompt ' + promptIndex + ': "' + text.replace(/\n/g, ' ') + '"');
    }
  }
  return prompts;
}

// Extract assistant thinking/reasoning and response tokens locally
function extractAssistantContent(messages) {
  var thinkingParts = [];
  var assistantResponses = [];
  var finalAssistantResponse = '';

  if (!Array.isArray(messages)) {
    return {
      thinkingSummary: 'No thinking content recorded.',
      responseSummary: 'Completed requested actions.',
      assistantResponses: []
    };
  }

  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (!msg || msg.role !== 'assistant') continue;

    // Check reasoning_content / thinking keys
    var thinking = msg.reasoning_content || msg.thinking || msg.reasoning || '';
    if (thinking && String(thinking).trim()) {
      thinkingParts.push(String(thinking).trim());
    }

    var rawContent = getMessageText(msg.content);
    var content = String(rawContent || '').trim();

    // Remove all thinking tags if embedded in content
    var thinkTagStart = content.indexOf('<think>');
    var thinkTagEnd = content.indexOf('</think>');
    while (thinkTagStart !== -1 && thinkTagEnd !== -1 && thinkTagEnd > thinkTagStart) {
      var embeddedThink = content.substring(thinkTagStart + 7, thinkTagEnd).trim();
      if (embeddedThink && !thinking) {
        thinkingParts.push(embeddedThink);
      }
      content = (content.substring(0, thinkTagStart) + content.substring(thinkTagEnd + 8)).trim();
      thinkTagStart = content.indexOf('<think>');
      thinkTagEnd = content.indexOf('</think>');
    }

    if (content) {
      assistantResponses.push(truncateTextMiddle(content, 1200));
      // The final non-empty assistant output from the model is preserved as the conclusive response (bounded to avoid huge code-block bloat)
      finalAssistantResponse = content;
    }
  }

  var thinkingSummary = thinkingParts.length ? truncateTextMiddle(thinkingParts.join('\n---\n'), 1200) : 'No thinking content recorded.';
  // The final output from the model is the Response Summary (bounded cleanly above 4000 chars)
  var rawResponseSummary = finalAssistantResponse || (assistantResponses.length ? assistantResponses[assistantResponses.length - 1] : 'Completed requested actions.');
  var responseSummary = truncateTextMiddle(rawResponseSummary, 4000);
  if (assistantResponses.length > 8) {
    assistantResponses = assistantResponses.slice(-8);
  }

  return {
    thinkingSummary: thinkingSummary,
    responseSummary: responseSummary,
    assistantResponses: assistantResponses
  };
}

// Build map of tool calls from assistant messages to resolve tool names and args
function extractToolCallMap(messages) {
  var map = {};
  if (!Array.isArray(messages)) return map;
  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (msg && msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
      for (var k = 0; k < msg.tool_calls.length; k++) {
        var tc = msg.tool_calls[k];
        if (tc && tc.id) {
          var tcName = (tc.function && tc.function.name) || tc.name || '';
          var tcArgs = (tc.function && tc.function.arguments) || tc.arguments || {};
          if (typeof tcArgs === 'string') {
            try {
              tcArgs = JSON.parse(tcArgs);
            } catch (_) {
              tcArgs = {};
            }
          }
          map[tc.id] = {
            name: tcName,
            args: tcArgs
          };
        }
      }
    }
  }
  return map;
}

// Extract and compact all tool results
function extractToolLog(messages) {
  var log = [];
  var toolCallMap = extractToolCallMap(messages);

  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (msg.role !== 'tool') continue;

    var contentStr = String(msg.content || '').trim();

    // If already compacted into a clean emoji status string, keep it directly!
    if (contentStr.startsWith('✅') || contentStr.startsWith('❌') || contentStr.startsWith('🕐')) {
      if (contentStr !== '✅ tool successfully' && contentStr !== '❌ tool failed') {
        log.push(contentStr);
        continue;
      }
    }

    var callId = msg.tool_call_id || '';
    var callInfo = (callId && toolCallMap[callId]) || {};
    var toolName = msg.tool_name || callInfo.name || '';

    if (!toolName && contentStr) {
      var toolMatch = contentStr.match(/Tool:\s*([a-zA-Z0-9_-]+)/i);
      if (toolMatch) {
        toolName = toolMatch[1];
      }
    }

    var callArgs = callInfo.args || {};
    var rawResult = msg.result || {};
    var mergedResult = Object.assign({}, callArgs, rawResult);

    if (!mergedResult.file_path && callArgs.file_path) {
      mergedResult.file_path = callArgs.file_path;
    }
    if (!mergedResult.folder_path && (callArgs.folder_path || callArgs.path)) {
      mergedResult.folder_path = callArgs.folder_path || callArgs.path;
    }
    if (!mergedResult.command && callArgs.command) {
      mergedResult.command = callArgs.command;
    }
    if (!mergedResult.pattern && (callArgs.glob_pattern || callArgs.pattern)) {
      mergedResult.pattern = callArgs.glob_pattern || callArgs.pattern;
    }
    if (!mergedResult.query && callArgs.query) {
      mergedResult.query = callArgs.query;
    }

    var syntheticMsg = {
      result: mergedResult,
      content: contentStr
    };

    log.push(compactToolResult(toolName, syntheticMsg));
  }
  return log;
}

// Format checkpoint into markdown content string
function formatCheckpointContent(checkpoint) {
  var lines = [];
  lines.push('## COMPACTED CONTEXT CHECKPOINT (' + checkpoint.turnRange + ')');
  lines.push('');
  lines.push('### User Intent History');
  for (var i = 0; i < checkpoint.userPrompts.length; i++) {
    lines.push('- ' + checkpoint.userPrompts[i]);
  }
  lines.push('');
  lines.push('### Assistant Summary & Reasoning');
  if (checkpoint.thinkingSummary && checkpoint.thinkingSummary !== 'No thinking content recorded.') {
    lines.push('- Key Reasoning: ' + truncateTextMiddle(checkpoint.thinkingSummary, 800));
  }
  if (checkpoint.responseSummary) {
    lines.push('- ' + checkpoint.responseSummary);
  } else if (checkpoint.assistantResponses && checkpoint.assistantResponses.length) {
    for (var a = 0; a < checkpoint.assistantResponses.length; a++) {
      lines.push('- ' + checkpoint.assistantResponses[a]);
    }
  } else {
    lines.push('- ' + (checkpoint.assistantSummary || 'Completed requested actions.'));
  }
  lines.push('');
  lines.push('### Tool Executions Log');
  var logList = checkpoint.toolLog || [];
  var logStart = 0;
  if (logList.length > 40) {
    lines.push('- ... (' + (logList.length - 40) + ' earlier tool executions omitted)');
    logStart = logList.length - 40;
  }
  for (var j = logStart; j < logList.length; j++) {
    lines.push('- ' + logList[j]);
  }
  return lines.join('\n');
}

// Count user turns in messages (ignoring checkpoints and internal runtime feedback nudges)
function countUserTurns(messages) {
  var count = 0;
  if (!Array.isArray(messages)) return count;
  for (var i = 0; i < messages.length; i++) {
    if (messages[i] && messages[i].role === 'user') {
      if (!isSyntheticFeedbackMessage(messages[i])) {
        count++;
      }
    }
  }
  return count;
}

// Check if auto-compaction should trigger
function shouldAutoCompact(messages, checkpoint) {
  if (!Array.isArray(messages)) return false;

  // If messages already contains an in-place compacted checkpoint user message, count uncompacted turns after the last checkpoint
  var lastCpIdx = -1;
  for (var k = messages.length - 1; k >= 0; k--) {
    if (messages[k] && messages[k].role === 'user') {
      var kRaw = getMessageText(messages[k].content);
      if (messages[k]._isCompactedCheckpoint || String(kRaw || '').startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
        lastCpIdx = k;
        break;
      }
    }
  }
  if (lastCpIdx !== -1) {
    var turnsSinceCheckpoint = countUserTurns(messages.slice(lastCpIdx + 1));
    return turnsSinceCheckpoint > COMPACT_TURN_THRESHOLD;
  }

  var totalTurns = countUserTurns(messages);
  var compactedTurns = 0;

  var hasSeqBoundary = Boolean(
    checkpoint &&
    typeof checkpoint.compactedUpToSeq === 'number' &&
    checkpoint.compactedUpToSeq > 0
  );
  if (hasSeqBoundary) {
    var anyMsgHasSeq = false;
    for (var si = 0; si < messages.length; si++) {
      if (messages[si] && typeof messages[si].seq === 'number' && messages[si].seq > 0) {
        anyMsgHasSeq = true;
        break;
      }
    }
    if (anyMsgHasSeq) {
      for (var sj = 0; sj < messages.length; sj++) {
        var sMsg = messages[sj];
        if (!sMsg || typeof sMsg.seq !== 'number' || sMsg.seq > checkpoint.compactedUpToSeq) {
          continue;
        }
        if (sMsg.role === 'user' && !isSyntheticFeedbackMessage(sMsg)) {
          compactedTurns++;
        }
      }
      return (totalTurns - compactedTurns) > COMPACT_TURN_THRESHOLD;
    }
  }

  if (checkpoint && checkpoint.compactedUpTo >= 0) {
    for (var i = 0; i <= checkpoint.compactedUpTo && i < messages.length; i++) {
      if (messages[i] && messages[i].role === 'user') {
        if (!isSyntheticFeedbackMessage(messages[i])) {
          compactedTurns++;
        }
      }
    }
  }

  var uncompactedTurns = totalTurns - compactedTurns;
  return uncompactedTurns > COMPACT_TURN_THRESHOLD;
}

function mergeIncrementalPromptList(prevPrompts, newPrompts) {
  var base = Array.isArray(prevPrompts) ? prevPrompts.slice() : [];
  var nextIndex = base.length;
  var added = Array.isArray(newPrompts) ? newPrompts : [];
  for (var i = 0; i < added.length; i++) {
    nextIndex++;
    var item = String(added[i] || '').replace(/^Prompt\s+\d+\s*:\s*/i, '');
    base.push('Prompt ' + nextIndex + ': ' + item);
  }
  if (base.length > 20) {
    base = base.slice(-20);
  }
  return base;
}

// Build compact checkpoint 100% locally from original messages (0ms)
function buildCompactCheckpoint(messages, checkpointNumber, previousCheckpoint) {
  messages = messages || [];
  checkpointNumber = checkpointNumber || 1;

  var isIncrementalSlice = Boolean(previousCheckpoint && previousCheckpoint._incrementalSlice);
  var prevHasSeq = Boolean(previousCheckpoint && typeof previousCheckpoint.compactedUpToSeq === 'number' && previousCheckpoint.compactedUpToSeq > 0);
  var seqStartIdx = -1;
  if (prevHasSeq && !isIncrementalSlice) {
    for (var psi = 0; psi < messages.length; psi++) {
      if (messages[psi] && typeof messages[psi].seq === 'number' && messages[psi].seq > previousCheckpoint.compactedUpToSeq) {
        seqStartIdx = psi;
        break;
      }
    }
  }
  var prevCp = (isIncrementalSlice || seqStartIdx > 0 || (previousCheckpoint &&
    typeof previousCheckpoint.compactedUpTo === 'number' &&
    previousCheckpoint.compactedUpTo >= 0 &&
    previousCheckpoint.compactedUpTo < messages.length - 1))
    ? previousCheckpoint
    : null;

  var targetMessages = (prevCp && !isIncrementalSlice)
    ? (seqStartIdx > 0 ? messages.slice(seqStartIdx) : messages.slice(prevCp.compactedUpTo + 1))
    : messages;
  var newPrompts = extractUserPrompts(targetMessages);
  var userPrompts = prevCp ? mergeIncrementalPromptList(prevCp.userPrompts, newPrompts) : newPrompts;
  var assistantData = extractAssistantContent(targetMessages);
  var newToolLog = extractToolLog(targetMessages);
  var toolLog = prevCp ? (Array.isArray(prevCp.toolLog) ? prevCp.toolLog.concat(newToolLog) : newToolLog) : newToolLog;
  if (toolLog.length > 60) {
    toolLog = toolLog.slice(-60);
  }

  var mergedThinking = assistantData.thinkingSummary;
  if (prevCp && prevCp.thinkingSummary && prevCp.thinkingSummary !== 'No thinking content recorded.') {
    if (mergedThinking === 'No thinking content recorded.') {
      mergedThinking = prevCp.thinkingSummary;
    } else {
      mergedThinking = truncateTextMiddle(prevCp.thinkingSummary + '\n---\n' + mergedThinking, 1200);
    }
  }

  var mergedResponses = assistantData.assistantResponses || [];
  if (prevCp && Array.isArray(prevCp.assistantResponses) && prevCp.assistantResponses.length) {
    mergedResponses = prevCp.assistantResponses.concat(mergedResponses);
    if (mergedResponses.length > 8) {
      mergedResponses = mergedResponses.slice(-8);
    }
  }

  var firstTurn = 1;
  var lastTurn = countUserTurns(messages);
  if (prevCp && userPrompts.length > lastTurn) {
    lastTurn = userPrompts.length;
  }
  var turnRange = 'Turns ' + firstTurn + ' - ' + (lastTurn || 1);

  var assistantSummary = assistantData.responseSummary || (prevCp && prevCp.assistantSummary) || 'Completed conversation turns.';
  if (assistantData.responseSummary === 'Completed requested actions.' && prevCp && prevCp.responseSummary) {
    assistantSummary = prevCp.responseSummary;
  }

  var compactedUpToSeq = 0;
  for (var sq = messages.length - 1; sq >= 0; sq--) {
    var sqVal = messages[sq] && messages[sq].seq;
    if (typeof sqVal === 'number' && Number.isFinite(sqVal) && sqVal > 0) {
      compactedUpToSeq = Math.floor(sqVal);
      break;
    }
  }
  if (!compactedUpToSeq && prevCp && typeof prevCp.compactedUpToSeq === 'number' && prevCp.compactedUpToSeq > 0) {
    compactedUpToSeq = prevCp.compactedUpToSeq;
  }

  var checkpoint = {
    id: 'cp' + checkpointNumber,
    turnRange: turnRange,
    userPrompts: userPrompts,
    thinkingSummary: mergedThinking,
    responseSummary: assistantSummary,
    assistantSummary: assistantSummary,
    assistantResponses: mergedResponses,
    toolLog: toolLog,
    compactedUpTo: messages.length - 1,
    compactedUpToSeq: compactedUpToSeq,
    content: '',
    createdAt: Date.now()
  };

  checkpoint.content = formatCheckpointContent(checkpoint);
  return checkpoint;
}

export {
  compactToolResult,
  extractUserPrompts,
  extractAssistantContent,
  extractToolLog,
  formatCheckpointContent,
  shouldAutoCompact,
  buildCompactCheckpoint,
  countUserTurns
};
