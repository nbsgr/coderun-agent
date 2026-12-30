import * as hp from '../hooks/hookProgress.js';
import * as pl from '../permissions/completedPlan.js';
import * as er from './executionReport.js';
// chatHistoryLoader.js
// Replays persisted user, assistant, thinking, tool, terminal, diff, checkpoint, and plan messages.
// Pure functions, traditional function declarations only.

import * as cb from './chatBubbles.js';
import * as cx from './chatContextState.js';
import * as sw from './slidingWindowController.js';
import * as ck from '../diffs/checkpointRenderer.js';
import * as ud from '../diffs/unifiedDiffCardRenderer.js';
import * as up from '../permissions/unifiedPermissionCardRenderer.js';
import * as tr from '../tools/terminalCardRenderer.js';
import * as tx from '../tools/toolCardRenderer.js';
import * as hsr from '../tools/historyStatusReconciler.js';
import * as tor from '../tools/toolOutputReader.js';

// ==========================================
// CHAT CONVERSATION HISTORY HYDRATION
// ==========================================

function buildTurnToolResponseMap(messages) {
  var map = Object.create(null);
  if (!Array.isArray(messages)) return map;
  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (msg && msg.role === 'tool' && msg.tool_call_id && !map[msg.tool_call_id]) {
      map[msg.tool_call_id] = msg;
    }
  }
  return map;
}

export function findMatchingToolResponse(messages, toolId, assistantMsgIndex, toolCallIndex, responseMap) {
  if (!messages) return null;
  if (toolId) {
    if (responseMap && responseMap[toolId]) {
      return responseMap[toolId];
    }
    for (var i = 0; i < messages.length; i++) {
      if (messages[i].role === 'tool' && messages[i].tool_call_id === toolId) {
        return messages[i];
      }
    }
    // Never attach another execution's response to a known call.
    return null;
  }
  var toolMessageCount = 0;
  for (var i = assistantMsgIndex + 1; i < messages.length; i++) {
    var m = messages[i];
    if (m.role === 'user' || m.role === 'assistant') {
      break;
    }
    if (m.role === 'tool') {
      if (toolMessageCount === toolCallIndex) {
        return m;
      }
      toolMessageCount++;
    }
  }
  return null;
}

// Build the top/bottom Reels-style height spacers and track consumed spacer heights cleanly
function createWindowSpacerEl(className, heightPx) {
  var spacer = cx.mk('div', className);
  spacer.style.height = Math.max(0, Number(heightPx) || 0) + 'px';
  return spacer;
}

function consumeEvictedSpacerHeight(spacerList, messageCountNeeded, fromTailEnd) {
  if (!Array.isArray(spacerList) || spacerList.length === 0 || messageCountNeeded <= 0) return 0;
  var consumedHeight = 0;
  var remainingNeed = messageCountNeeded;
  while (remainingNeed > 0 && spacerList.length > 0) {
    var rec = fromTailEnd ? spacerList[spacerList.length - 1] : spacerList[0];
    if (!rec) break;
    if (rec.count <= remainingNeed) {
      consumedHeight += Number(rec.heightPx) || 0;
      remainingNeed -= rec.count;
      if (fromTailEnd) {
        spacerList.pop();
      } else {
        spacerList.shift();
      }
    } else {
      var ratio = remainingNeed / Math.max(1, rec.count);
      var partialHeight = Math.round((Number(rec.heightPx) || 0) * ratio);
      consumedHeight += partialHeight;
      rec.heightPx = Math.max(0, (Number(rec.heightPx) || 0) - partialHeight);
      rec.count -= remainingNeed;
      remainingNeed = 0;
    }
  }
  return consumedHeight;
}

function buildWindowChunkElement(chatCtx, chunkDesc, sliceOffsetIdx, cpState) {
  var chunkEl = cx.mk('div', 'cr-window-chunk');
  chunkEl.dataset.chunkStartSeq = String(chunkDesc.startSeq || 0);
  chunkEl.dataset.chunkEndSeq = String(chunkDesc.endSeq || 0);
  chunkEl.dataset.chunkCount = String(chunkDesc.count || 0);
  chunkEl.dataset.chunkBytes = String(chunkDesc.bytes || 0);
  renderMessagesSliceIntoContainer(chatCtx, chunkDesc.messages, chunkEl, sliceOffsetIdx, cpState);
  return chunkEl;
}

function collapseNonRunningDetails(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
  var allDetails = rootEl.querySelectorAll('details');
  for (var i = 0; i < allDetails.length; i++) {
    var detEl = allDetails[i];
    if (detEl.classList && (detEl.classList.contains('cr-hook-progress') || detEl.classList.contains('cr-checkpoint-bubble') || detEl.classList.contains('cr-diff-details'))) {
      continue;
    }
    if (detEl.dataset && detEl.dataset.status === 'running') {
      continue;
    }
    detEl.open = false;
    delete detEl.dataset.userOpened;
    delete detEl.dataset.userClosed;
  }
}

// Extract full plain assistant prose across a whole turn so Copy preserves deferred steps too
function extractCombinedAssistantTextForTurn(botMessages) {
  var combined = '';
  if (!Array.isArray(botMessages)) return combined;
  for (var i = 0; i < botMessages.length; i++) {
    var m = botMessages[i];
    if (!m || m.role !== 'assistant' || !m.content) continue;
    var text = String(m.content || '');
    var histOpenTags = ['\uE000', '<think>', '<thought>', '<thinking>', '<reasoning>'];
    var histCloseTags = ['\uE001', '</think>', '</thought>', '</thinking>', '</reasoning>'];
    for (var hti = 0; hti < histOpenTags.length; hti++) {
      var sIdx = text.indexOf(histOpenTags[hti]);
      var eIdx = text.indexOf(histCloseTags[hti]);
      if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
        text = text.substring(0, sIdx) + text.substring(eIdx + histCloseTags[hti].length);
        text = text.replace(/^\n+/, '');
        break;
      } else if (sIdx !== -1 && eIdx === -1) {
        text = text.substring(0, sIdx).replace(/^\n+/, '');
        break;
      }
    }
    if (text && (text.indexOf('"tool_calls"') !== -1 || text.indexOf('"name":') !== -1)) {
      var cleanJson = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
      try {
        var parsedObj = JSON.parse(cleanJson);
        if ((parsedObj && Array.isArray(parsedObj.tool_calls)) || (parsedObj && parsedObj.name && (parsedObj.arguments || parsedObj.parameters))) {
          text = '';
        }
      } catch (jsonSkipErr) {
        if ((cleanJson.charAt(0) === '{' || text.trim().indexOf('```') === 0) && cleanJson.indexOf('"tool_calls"') !== -1) {
          text = '';
        }
      }
    }
    if (text) {
      if (combined) combined += '\n\n';
      combined += text;
    }
  }
  return combined;
}

// Render a contiguous sub-range of turn.botMessages into body without losing tool pairings
function renderBotMessagesSliceIntoBody(chatCtx, body, targetListContainer, botMessages, startIdx, endIdx, turnToolRespMap, matchedToolMsgSet, turnState) {
  for (var mi = startIdx; mi < endIdx; mi++) {
    var m = botMessages[mi];
    if (m && typeof m.seq === 'number' && m.seq > 0) {
      turnState.turnHasSeq = true;
      if (m.seq > turnState.turnMaxSeq) turnState.turnMaxSeq = m.seq;
    }
    if (!m) continue;
    if (m.role === 'assistant') {
      var content = m.content || '';
      var thinking = m.thinking || m.reasoning_content || m.reasoning || m.thought || m.thoughts || m.thinking_content || m.reasoning_text || null;
      if (!thinking && m.reasoning_summary) {
        thinking = typeof m.reasoning_summary === 'string' ? m.reasoning_summary : (m.reasoning_summary.content || '');
      }
      if (!thinking && content) {
        var histOpenTags = ['\uE000', '<think>', '<thought>', '<thinking>', '<reasoning>'];
        var histCloseTags = ['\uE001', '</think>', '</thought>', '</thinking>', '</reasoning>'];
        for (var hti = 0; hti < histOpenTags.length; hti++) {
          var oTag = histOpenTags[hti];
          var cTag = histCloseTags[hti];
          var sIdx = content.indexOf(oTag);
          var eIdx = content.indexOf(cTag);
          if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
            thinking = content.substring(sIdx + oTag.length, eIdx);
            content = content.substring(0, sIdx) + content.substring(eIdx + cTag.length);
            content = content.replace(/^\n+/, '');
            break;
          } else if (sIdx !== -1 && eIdx === -1) {
            thinking = content.substring(sIdx + oTag.length);
            content = content.substring(0, sIdx);
            content = content.replace(/^\n+/, '');
            break;
          }
        }
      }
      if ((!m.tool_calls || !m.tool_calls.length) && content && (content.indexOf('"tool_calls"') !== -1 || content.indexOf('"name":') !== -1)) {
        var cleanJson = content.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
        try {
          var parsedObj = JSON.parse(cleanJson);
          var extractedCalls = null;
          if (parsedObj.tool_calls && Array.isArray(parsedObj.tool_calls)) {
            extractedCalls = parsedObj.tool_calls;
          } else if (parsedObj.name && (parsedObj.arguments || parsedObj.parameters)) {
            extractedCalls = [{
              id: parsedObj.id || ('call_' + Date.now()),
              type: 'function',
              function: {
                name: parsedObj.name,
                arguments: typeof (parsedObj.arguments || parsedObj.parameters) === 'string' ? (parsedObj.arguments || parsedObj.parameters) : JSON.stringify(parsedObj.arguments || parsedObj.parameters)
              }
            }];
          }
          if (extractedCalls && extractedCalls.length) {
            m.tool_calls = extractedCalls;
            content = '';
          }
        } catch (parseCallErr) {
          var trimmedRaw = content.trim();
          if ((cleanJson.charAt(0) === '{' || trimmedRaw.indexOf('```') === 0) && cleanJson.indexOf('"tool_calls"') !== -1) {
            content = '';
          }
          console.debug('[LOAD_HISTORY] Skipping non-JSON tool_calls text fallback:', parseCallErr ? parseCallErr.message : parseCallErr);
        }
      }

      if (thinking && typeof thinking === 'string' && thinking.trim().length > 0) {
        var det = cb.appendThinkBlock(body);
        var pre = det.querySelector('.cr-think-pre');
        if (pre) pre.textContent = thinking;
        var lbl = det.querySelector('.cr-think-label');
        if (lbl) lbl.textContent = 'Thought process';
        det.open = false;
      }
      if (content) {
        var d = cb.appendContentBlock(body);
        d.innerHTML = cx.md(content);
        d.dataset.rawContent = content;
      } else if (m.error) {
        var errDiv = cx.mk('div', 'cr-error-line');
        errDiv.innerHTML = '<span class="cr-error-icon">' + cx.I.err + '</span><span class="cr-error-text">' + cx.esc(m.error) + '</span>';
        body.appendChild(errDiv);
      } else if (!thinking && (!m.tool_calls || !m.tool_calls.length)) {
        var emptyDiv = cx.mk('div', 'cr-error-line');
        emptyDiv.innerHTML = '<span class="cr-error-icon">' + cx.I.err + '</span><span class="cr-error-text">(No response recorded or request failed)</span>';
        body.appendChild(emptyDiv);
      }
      if (m.tool_calls && m.tool_calls.length) {
        for (var tci = 0; tci < m.tool_calls.length; tci++) {
          var tc = m.tool_calls[tci];
          var toolName = (tc.function && tc.function.name) || tc.name || '';
          var toolArgs = {};
          var rawArgs = (tc.function && tc.function.arguments) || tc.arguments || {};
          if (typeof rawArgs === 'string') {
            try {
              toolArgs = JSON.parse(rawArgs);
            } catch (_) {
              // Intentionally fall back to raw arguments string if JSON parsing fails
              toolArgs = { raw: rawArgs };
            }
          } else {
            toolArgs = rawArgs;
          }
          var toolId = tc.id || '';

          var matchingResultMsg = findMatchingToolResponse(botMessages, toolId, mi, tci, turnToolRespMap);
          var status = 'success';
          var resultObj = null;
          if (matchingResultMsg) {
            var matchedIdx = botMessages.indexOf(matchingResultMsg);
            if (matchedIdx !== -1) matchedToolMsgSet[matchedIdx] = true;
            var resContent = matchingResultMsg.content || '';
            if (resContent.indexOf('Permission denied') !== -1 || resContent.indexOf('rejected by user') !== -1) {
              status = 'denied';
            } else if (resContent.indexOf('Stopped by user') !== -1) {
              status = 'stopped';
            } else if (resContent.startsWith('Error:')) {
              status = 'error';
            }
            if (matchingResultMsg.result) {
              resultObj = matchingResultMsg.result;
              var resolvedIdx = matchedIdx !== -1 ? matchedIdx : mi;
              var isActiveChatRun = Boolean(chatCtx && chatCtx.isStreaming);
              status = hsr.resolveHistoryToolStatus(botMessages, resolvedIdx, toolName, toolArgs, resultObj, isActiveChatRun);
            } else {
              if (status === 'success') status = 'unknown';
              resultObj = {
                content: resContent,
                message: resContent,
                outcomeStatus: status,
                error: status === 'error' ? resContent : undefined,
                success: status === 'success'
              };
            }
          } else {
            status = 'error';
            resultObj = { error: 'No result recorded', message: 'No result recorded' };
          }

          var cardKey = 'card_' + toolId + '_' + Date.now();
          if (!Array.isArray(turnState.toolCalls)) turnState.toolCalls = [];
          turnState.toolCalls.push({ name: toolName || 'tool', status: status });
          if (toolName === 'run_terminal') {
            var termCard = tr.appendTerminalCard(chatCtx.S, targetListContainer, body, cardKey, toolName, toolArgs, status, resultObj);
            if (termCard) {
              var termContainer = termCard.querySelector('.cr-terminal-container');
              if (termContainer && resultObj && resultObj.permissionRecord) {
                termCard.dataset.hasPermission = '1';
                up.renderUnifiedPermissionCard(chatCtx, termContainer, resultObj.permissionRecord, { isEmbedded: true });
              }
              termCard.open = status === 'running';
            }
          } else {
            var toolCard = tx.appendToolCard(chatCtx.S, targetListContainer, body, cardKey, toolName, toolArgs, status, resultObj);
            if (toolCard) {
              var toolCardBody = toolCard.querySelector('.cr-tool-card-body');
              var keepToolOpen = status === 'running';

              if (toolCardBody && resultObj && resultObj.permissionRecord) {
                toolCard.dataset.hasPermission = '1';
                up.renderUnifiedPermissionCard(chatCtx, toolCardBody, resultObj.permissionRecord, { isEmbedded: true });
              }

              if (toolCardBody && resultObj && resultObj.diffSnapshot) {
                toolCard.dataset.hasDiff = '1';
                var inputBlock = toolCardBody.querySelector('.cr-tool-card-input-block');
                if (inputBlock) inputBlock.style.display = 'none';
                var argsBlock = toolCardBody.querySelector('.cr-tool-card-args-block');
                if (argsBlock) argsBlock.style.display = 'none';
                var hydratedDiff = Object.assign({}, resultObj.diffSnapshot, {
                  checkpointId: resultObj.checkpoint_id || null,
                  sessionId: chatCtx.convId || '',
                  openDetails: true
                });
                ud.renderUnifiedDiffCard(chatCtx, toolCardBody, hydratedDiff, null);
              } else if (resultObj && resultObj.checkpoint_id) {
                var reloadFilePath = resultObj.file_path || toolArgs.file_path || toolArgs.folder_path || '';
                var cpFallbackLabel = resultObj.message || reloadFilePath || tor.getToolOutputText(resultObj, matchingResultMsg && matchingResultMsg.content);
                ck.appendCheckpointUndoForCard(toolCard, resultObj.checkpoint_id, reloadFilePath, cpFallbackLabel, chatCtx.convId);
              }

              toolCard.open = keepToolOpen;
            }
          }
        }
      }
      pl.appendHistory(body, m.completedPlan);
      er.render(body, m.completionEvidence, turnToolRespMap, { toolCalls: turnState.toolCalls || [] });
    } else if (m.role === 'tool' && m.tool_name === 'subagent_response' && !matchedToolMsgSet[mi]) {
      var standaloneSrRes = m.result || { content: m.content || '', output: m.content || '', success: true };
      var standaloneStatus = standaloneSrRes.outcomeStatus
        ? tx.resolveUiToolOutcomeStatus(standaloneSrRes)
        : (standaloneSrRes.status === 'failed' || standaloneSrRes.success === false ? 'error' : 'success');
      var standaloneArgs = {
        id: standaloneSrRes.subagent_id || standaloneSrRes.agentId || m.tool_call_id || 'subagent',
        name: standaloneSrRes.name || standaloneSrRes.subagentName || '',
        role: standaloneSrRes.role || standaloneSrRes.subagentRole || 'coder'
      };
      var srCardKey = 'card_sr_' + (m.tool_call_id || mi) + '_' + Date.now();
      var srCard = tx.appendToolCard(chatCtx.S, targetListContainer, body, srCardKey, 'subagent_response', standaloneArgs, standaloneStatus, standaloneSrRes);
      if (srCard) srCard.open = false;
    }
    if (turnState.hooks?.length && turnState.anchor === m.msgId) {
      hp.render(body, turnState.hooks);
      turnState.hooks = null;
    }
  }
}

// Group a contiguous message slice into user turns and render them into targetContainer
function renderMessagesSliceIntoContainer(chatCtx, sliceMessages, targetListContainer, sliceStartIdx, cpState) {
  var turns = [];
  var currentTurn = null;
  for (var i = 0; i < sliceMessages.length; i++) {
    var m = sliceMessages[i];
    if (m.role === 'user') {
      if (currentTurn) {
        turns.push(currentTurn);
      }
      currentTurn = { user: m, botMessages: [] };
    } else {
      if (!currentTurn) {
        currentTurn = { user: null, botMessages: [] };
      }
      currentTurn.botMessages.push(m);
    }
  }
  if (currentTurn) {
    turns.push(currentTurn);
  }

  var msgIndexTracker = sliceStartIdx - 1;
  var checkpoint = cpState ? cpState.checkpoint : null;
  var compactedUpToIndex = cpState ? cpState.compactedUpToIndex : -1;
  var compactedUpToSeq = cpState ? cpState.compactedUpToSeq : 0;

  for (var ti = 0; ti < turns.length; ti++) {
    var turn = turns[ti];
    var turnState = { turnMaxSeq: 0, turnHasSeq: false };
    if (turn.user) {
      msgIndexTracker++;
      if (typeof turn.user.seq === 'number' && turn.user.seq > 0) {
        turnState.turnHasSeq = true;
        if (turn.user.seq > turnState.turnMaxSeq) turnState.turnMaxSeq = turn.user.seq;
      }
      var renderUserText = typeof turn.user.content === 'string' ? turn.user.content : '';
      if (renderUserText.trim().startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
        var toolLogIdx = renderUserText.indexOf('### Tool Executions Log');
        var searchFrom = toolLogIdx !== -1 ? toolLogIdx : 0;
        var sepIdx = renderUserText.indexOf('\n\n', searchFrom);
        if (toolLogIdx !== -1 && sepIdx !== -1) {
          renderUserText = renderUserText.slice(sepIdx + 2).trim();
        } else {
          var promptMatch = renderUserText.match(/-\s*Prompt\s*1\s*:\s*"([^"]*)"/i);
          renderUserText = (promptMatch && promptMatch[1]) ? promptMatch[1] : '';
        }
      }
      if (renderUserText || turn.user.image || (turn.user.images && turn.user.images.length)) {
        cb.appendUserBubble(targetListContainer, renderUserText, turn.user.images?.length ? turn.user.images : turn.user.image, turn.user.timestamp || turn.user.createdAt || turn.user.time || null);
      }
    }

    turnState.hooks = hp.rowsFor(turn.user, chatCtx.convId);
    turnState.anchor = turnState.hooks[0]?.afterMessage;
    if (turn.botMessages.length || turnState.hooks.length) {
      msgIndexTracker += turn.botMessages.length;
      for (var smi = 0; smi < turn.botMessages.length; smi++) {
        var seqM = turn.botMessages[smi];
        if (seqM && typeof seqM.seq === 'number' && seqM.seq > 0) {
          turnState.turnHasSeq = true;
          if (seqM.seq > turnState.turnMaxSeq) turnState.turnMaxSeq = seqM.seq;
        }
      }
      var body = cb.appendBotWrapper(targetListContainer);
      hp.bindTurn(body, turn.user, chatCtx.convId);
      if (turnState.hooks.length && !turnState.anchor) {
        hp.render(body, turnState.hooks);
        turnState.hooks = null;
      }
      var combinedBotResponse = extractCombinedAssistantTextForTurn(turn.botMessages);
      var matchedToolMsgSet = {};
      var turnToolRespMap = buildTurnToolResponseMap(turn.botMessages);

      renderBotMessagesSliceIntoBody(
        chatCtx,
        body,
        targetListContainer,
        turn.botMessages,
        0,
        turn.botMessages.length,
        turnToolRespMap,
        matchedToolMsgSet,
        turnState
      );

      hp.render(body, turnState.hooks);
      var tail = turn.botMessages.at(-1);
      if (tail?.turnError && tail.error) {
        cb.appendBotCopyButton(body, combinedBotResponse || tail.error, tail.timestamp);
        if (!chatCtx.S?.isStreaming && !tail.nonRetryable && !chatCtx.conversation?.hasMoreNewer &&
            tail === chatCtx.conversation?.messages?.at(-1)) cb.appendContinueButton(chatCtx, body);
      } else if (combinedBotResponse || body.querySelector('.cr-content-block')) {
        var lastBotMsg = turn.botMessages[turn.botMessages.length - 1];
        var botTimestamp = (lastBotMsg && (lastBotMsg.timestamp || lastBotMsg.createdAt || lastBotMsg.time)) || null;
        cb.appendBotCopyButton(body, combinedBotResponse, botTimestamp);
        if (!chatCtx.S?.isStreaming && !chatCtx.conversation?.hasMoreNewer &&
            tail?.completionEvidence?.taskStatus === 'max_iterations' && tail === chatCtx.conversation?.messages?.at(-1)) {
          cb.appendContinueButton(chatCtx, body);
        }
      }
    }

    if (checkpoint && cpState && !cpState.checkpointRendered) {
      var hitSeqBoundary = Boolean(compactedUpToSeq > 0 && turnState.turnHasSeq && turnState.turnMaxSeq >= compactedUpToSeq);
      var hitIdxBoundary = Boolean((compactedUpToSeq <= 0 || !turnState.turnHasSeq) && compactedUpToIndex >= 0 && msgIndexTracker >= compactedUpToIndex);
      if (hitSeqBoundary || hitIdxBoundary) {
        ck.appendCompactCheckpoint(targetListContainer, checkpoint);
        cpState.checkpointRendered = true;
      }
    }
  }
}

export function loadHistory(chatCtx, msgList, messages) {
  if (!msgList || !messages) return;
  msgList.innerHTML = '';

  var conv = chatCtx && chatCtx.conversation;
  sw.resetSlidingWindowState(chatCtx);
  msgList._hasMoreNewerWindow = Boolean(conv && conv.hasMoreNewer);

  if (messages.length === 0 && !(conv && (conv.hasMoreOlder || conv.hasMoreNewer))) {
    cb.renderWelcomeScreen(chatCtx, msgList);
    msgList.scrollTop = 0;
    return;
  }

  var checkpoint = conv?.v2CompactionCheckpoint || conv?.compactCheckpoint || null;
  var compactedUpToIndex = (checkpoint && checkpoint.compactedUpTo >= 0) ? checkpoint.compactedUpTo : -1;
  var compactedUpToSeq = (checkpoint && typeof checkpoint.compactedUpToSeq === 'number' && checkpoint.compactedUpToSeq > 0) ? checkpoint.compactedUpToSeq : 0;
  var sliceStartIdx = (conv && typeof conv.windowStartIndex === 'number' && conv.windowStartIndex > 0) ? conv.windowStartIndex : 0;
  var useWindowSpacers = Boolean(conv && (conv.isWindowed || conv.hasMoreOlder || conv.hasMoreNewer));

  var targetListContainer = (typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function')
    ? document.createDocumentFragment()
    : msgList;

  if (useWindowSpacers) {
    targetListContainer.appendChild(createWindowSpacerEl('cr-window-top-spacer', 0));
  }

  var cpState = {
    checkpoint: checkpoint,
    compactedUpToIndex: compactedUpToIndex,
    compactedUpToSeq: compactedUpToSeq,
    checkpointRendered: false
  };

  // Show checkpoint summary at top when compaction happened in unloaded earlier turns
  var firstMsgSeq = (messages[0] && typeof messages[0].seq === 'number') ? messages[0].seq : 0;
  var checkpointIsBeforeWindow = Boolean(
    checkpoint &&
    conv &&
    conv.isWindowed &&
    ((compactedUpToSeq > 0 && firstMsgSeq > compactedUpToSeq) ||
     (compactedUpToSeq <= 0 && compactedUpToIndex >= 0 && sliceStartIdx > compactedUpToIndex))
  );
  if (checkpointIsBeforeWindow) {
    var topCpRow = ck.appendCompactCheckpoint(targetListContainer, checkpoint);
    if (topCpRow && topCpRow.classList) {
      topCpRow.classList.add('cr-cp-window-top');
    }
    cpState.checkpointRendered = true;
  }

  if (chatCtx && chatCtx.S) {
    chatCtx.S.isHistoryReplay = true;
  }
  try {
    if (useWindowSpacers) {
      var chunks = sw.partitionMessagesIntoWindowChunks(messages, sw.DEFAULT_SLIDING_CHUNK_SIZE);
      for (var ci = 0; ci < chunks.length; ci++) {
        var ch = chunks[ci];
        targetListContainer.appendChild(buildWindowChunkElement(chatCtx, ch, sliceStartIdx + ch.startIdx, cpState));
      }
    } else {
      renderMessagesSliceIntoContainer(chatCtx, messages, targetListContainer, sliceStartIdx, cpState);
    }
    if (checkpoint && !cpState.checkpointRendered && !(conv && conv.hasMoreNewer)) {
      ck.appendCompactCheckpoint(targetListContainer, checkpoint);
      cpState.checkpointRendered = true;
    }
  } finally {
    if (chatCtx && chatCtx.S) {
      chatCtx.S.isHistoryReplay = false;
    }
  }

  if (useWindowSpacers) {
    targetListContainer.appendChild(createWindowSpacerEl('cr-window-bottom-spacer', 0));
  }

  if (targetListContainer !== msgList) {
    msgList.appendChild(targetListContainer);
  }

  collapseNonRunningDetails(msgList);
  cb.syncContinuationBotRows(msgList);
  if (!(conv && conv.hasMoreNewer)) {
    cx.scrollBottom(msgList, true);
  }
}

// Prepend auto-scrolled older chunks into the active DOM and evict excess tail chunks above 8 MB / 60 steps
export function prependOlderHistoryTurns(conv, uniqueOlder, metaMsg) {
  var chatCtx = (typeof window !== 'undefined' && window._activeChatCtx) ? window._activeChatCtx : null;
  if (!chatCtx || !conv || chatCtx.convId !== conv.id || !chatCtx.msgList) return;
  var ws = sw.ensureSlidingWindowState(chatCtx);
  var msgList = chatCtx.msgList;
  var prevHeight = msgList.scrollHeight || 0;
  var prevTop = msgList.scrollTop || 0;
  var prevSpacerPx = (ws && ws.topSpacerHeightPx) || 0;

  if (!Array.isArray(uniqueOlder) || uniqueOlder.length === 0) {
    if (metaMsg && (!Array.isArray(metaMsg.olderMessages) || metaMsg.olderMessages.length === 0)) {
      conv.hasMoreOlder = false;
    }
    if (ws && (!conv.hasMoreOlder || ws.topSpacers.length === 0)) {
      ws.topSpacers = [];
      ws.topSpacerHeightPx = 0;
      var emptyTopSpacer = msgList.querySelector('.cr-window-top-spacer');
      if (emptyTopSpacer) emptyTopSpacer.style.height = '0px';
      if (prevSpacerPx > 0 && prevTop > 0) {
        msgList.scrollTop = Math.max(0, prevTop - prevSpacerPx);
      }
    }
    return;
  }

  var topCpFallback = msgList.querySelector('.cr-cp-window-top');
  var checkpoint = conv?.v2CompactionCheckpoint || conv?.compactCheckpoint || null;
  var compactedUpToSeq = (checkpoint && typeof checkpoint.compactedUpToSeq === 'number' && checkpoint.compactedUpToSeq > 0) ? checkpoint.compactedUpToSeq : 0;
  var compactedUpToIndex = (checkpoint && checkpoint.compactedUpTo >= 0) ? checkpoint.compactedUpTo : -1;
  var newWindowStartIdx = (metaMsg && typeof metaMsg.windowStartIndex === 'number') ? metaMsg.windowStartIndex : (conv.windowStartIndex || 0);
  var olderLastSeq = (uniqueOlder[uniqueOlder.length - 1] && typeof uniqueOlder[uniqueOlder.length - 1].seq === 'number') ? uniqueOlder[uniqueOlder.length - 1].seq : 0;
  var olderEndIdx = newWindowStartIdx + uniqueOlder.length - 1;
  var cpNowInsideLoaded = Boolean(
    topCpFallback &&
    checkpoint &&
    ((compactedUpToSeq > 0 && olderLastSeq >= compactedUpToSeq) ||
     (compactedUpToSeq <= 0 && compactedUpToIndex >= 0 && olderEndIdx >= compactedUpToIndex))
  );

  if (cpNowInsideLoaded) {
    loadHistory(chatCtx, msgList, conv.messages || []);
    msgList.scrollTop = Math.max(0, prevTop + ((msgList.scrollHeight || 0) - prevHeight));
    return;
  }

  if (ws) {
    if (!conv.hasMoreOlder) {
      ws.topSpacers = [];
      ws.topSpacerHeightPx = 0;
    } else {
      var reducedTop = consumeEvictedSpacerHeight(ws.topSpacers, uniqueOlder.length, true);
      ws.topSpacerHeightPx = ws.topSpacers.length === 0 ? 0 : Math.max(0, ws.topSpacerHeightPx - reducedTop);
    }
    var topSpacerEl = msgList.querySelector('.cr-window-top-spacer');
    if (topSpacerEl) {
      topSpacerEl.style.height = ws.topSpacerHeightPx + 'px';
    }
  }

  var frag = (typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function')
    ? document.createDocumentFragment()
    : null;
  if (!frag) {
    loadHistory(chatCtx, msgList, conv.messages || []);
    return;
  }

  if (chatCtx.S) chatCtx.S.isHistoryReplay = true;
  try {
    var olderChunks = sw.partitionMessagesIntoWindowChunks(uniqueOlder, sw.DEFAULT_SLIDING_CHUNK_SIZE);
    var emptyCp = { checkpoint: null, compactedUpToIndex: -1, compactedUpToSeq: 0, checkpointRendered: true };
    for (var oci = 0; oci < olderChunks.length; oci++) {
      var oCh = olderChunks[oci];
      frag.appendChild(buildWindowChunkElement(chatCtx, oCh, newWindowStartIdx + oCh.startIdx, emptyCp));
    }
  } finally {
    if (chatCtx.S) chatCtx.S.isHistoryReplay = false;
  }

  collapseNonRunningDetails(frag);
  var curTopSpacer = msgList.querySelector('.cr-window-top-spacer');
  var insertAnchor = curTopSpacer ? curTopSpacer.nextSibling : msgList.firstChild;
  msgList.insertBefore(frag, insertAnchor);
  cb.syncContinuationBotRows(msgList);
  msgList.scrollTop = Math.max(0, prevTop + ((msgList.scrollHeight || 0) - prevHeight));

  // Automatically offload opposite-end tail chunks if mounted messages exceed 8 MB / 60 steps
  sw.applyDomWindowEvictionIfNeeded(chatCtx, 'bottom');
  msgList._hasMoreNewerWindow = Boolean(conv.hasMoreNewer);
  cx.handleMsgListScroll(msgList);
  // Continue chaining older slices if viewport is still inside or near the empty top spacer
  if (conv.hasMoreOlder && ws && (msgList.scrollTop || 0) <= ((ws.topSpacerHeightPx || 0) + sw.SCROLL_SENTINEL_PX)) {
    sw.handleSlidingWindowScroll(chatCtx);
  }
}

// Append auto-scrolled newer chunks (or jump back to latest window) and evict excess top chunks cleanly
export function appendNewerHistoryTurns(conv, uniqueNewer, metaMsg) {
  var chatCtx = (typeof window !== 'undefined' && window._activeChatCtx) ? window._activeChatCtx : null;
  if (!chatCtx || !conv || chatCtx.convId !== conv.id || !chatCtx.msgList) return;
  var ws = sw.ensureSlidingWindowState(chatCtx);
  var msgList = chatCtx.msgList;

  if (metaMsg && metaMsg.jumpToLatest) {
    sw.resetSlidingWindowState(chatCtx);
    loadHistory(chatCtx, msgList, conv.messages || []);
    msgList._hasMoreNewerWindow = Boolean(conv.hasMoreNewer);
    cx.scrollBottom(msgList, true);
    return;
  }

  if (ws) {
    if (!conv.hasMoreNewer) {
      ws.bottomSpacers = [];
      ws.bottomSpacerHeightPx = 0;
    } else if (Array.isArray(uniqueNewer) && uniqueNewer.length > 0) {
      var reducedBot = consumeEvictedSpacerHeight(ws.bottomSpacers, uniqueNewer.length, false);
      ws.bottomSpacerHeightPx = ws.bottomSpacers.length === 0 ? 0 : Math.max(0, ws.bottomSpacerHeightPx - reducedBot);
    }
    var botSpacerEl = msgList.querySelector('.cr-window-bottom-spacer');
    if (botSpacerEl) {
      botSpacerEl.style.height = ws.bottomSpacerHeightPx + 'px';
    }
  }

  if (!Array.isArray(uniqueNewer) || uniqueNewer.length === 0) {
    msgList._hasMoreNewerWindow = Boolean(conv.hasMoreNewer);
    cx.handleMsgListScroll(msgList);
    return;
  }

  var frag = (typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function')
    ? document.createDocumentFragment()
    : null;
  if (!frag) {
    loadHistory(chatCtx, msgList, conv.messages || []);
    return;
  }

  var newAppendBaseIdx = Math.max(0, (Number(conv.windowStartIndex) || 0) + (Array.isArray(conv.messages) ? conv.messages.length - uniqueNewer.length : 0));
  if (chatCtx.S) chatCtx.S.isHistoryReplay = true;
  try {
    var newerChunks = sw.partitionMessagesIntoWindowChunks(uniqueNewer, sw.DEFAULT_SLIDING_CHUNK_SIZE);
    var emptyCp = { checkpoint: null, compactedUpToIndex: -1, compactedUpToSeq: 0, checkpointRendered: true };
    for (var nci = 0; nci < newerChunks.length; nci++) {
      var nCh = newerChunks[nci];
      frag.appendChild(buildWindowChunkElement(chatCtx, nCh, newAppendBaseIdx + nCh.startIdx, emptyCp));
    }
  } finally {
    if (chatCtx.S) chatCtx.S.isHistoryReplay = false;
  }

  collapseNonRunningDetails(frag);
  var curBotSpacer = msgList.querySelector('.cr-window-bottom-spacer');
  if (curBotSpacer && curBotSpacer.parentNode === msgList) {
    msgList.insertBefore(frag, curBotSpacer);
  } else {
    msgList.appendChild(frag);
  }

  // Automatically offload opposite-end top chunks if mounted messages exceed 8 MB / 60 steps
  sw.applyDomWindowEvictionIfNeeded(chatCtx, 'top');
  cb.syncContinuationBotRows(msgList);
  msgList._hasMoreNewerWindow = Boolean(conv.hasMoreNewer);
  cx.handleMsgListScroll(msgList);
}
