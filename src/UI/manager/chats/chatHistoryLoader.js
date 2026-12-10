// chatHistoryLoader.js
// Replays persisted user, assistant, thinking, tool, terminal, diff, checkpoint, and plan messages.
// Pure functions, traditional function declarations only.

import * as cb from './chatBubbles.js';
import * as cx from './chatContextState.js';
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

function findMatchingToolResponse(messages, toolId, assistantMsgIndex, toolCallIndex, responseMap) {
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

function requestOlderTurnsFromHost(chatCtx, barEl, loadAll) {
  var conv = chatCtx && chatCtx.conversation;
  if (!conv || !conv.id || !window.VSCODE_API) return;
  var buttons = barEl ? barEl.querySelectorAll('button') : [];
  for (var bi = 0; bi < buttons.length; bi++) {
    buttons[bi].disabled = true;
  }
  var labelEl = barEl ? barEl.querySelector('.cr-load-older-btn') : null;
  if (labelEl) {
    labelEl.textContent = loadAll ? 'Loading all turns...' : 'Loading earlier turns...';
  }
  window.VSCODE_API.postMessage({
    type: 'requestOlderConversationTurns',
    conversationId: conv.id,
    beforeSeq: conv.windowStartSeq || 0,
    windowStartIndex: conv.windowStartIndex || 0,
    maxTurns: loadAll ? 0 : 20,
    loadAll: Boolean(loadAll)
  });
}

function buildLoadOlderBar(chatCtx, conv) {
  var loadedCount = (conv && Array.isArray(conv.messages)) ? conv.messages.length : 0;
  var totalCount = (conv && typeof conv.totalMessageCount === 'number' && conv.totalMessageCount > loadedCount)
    ? conv.totalMessageCount
    : loadedCount;
  var bar = cx.mk('div', 'cr-load-older-bar');

  var infoSpan = cx.mk('span', 'cr-load-older-info');
  infoSpan.textContent = 'Showing latest ' + loadedCount + ' of ' + totalCount + ' messages';
  bar.appendChild(infoSpan);

  var actionsWrap = cx.mk('div', 'cr-load-older-actions');
  var loadMoreBtn = cx.mk('button', 'cr-load-older-btn');
  loadMoreBtn.type = 'button';
  loadMoreBtn.textContent = 'Load earlier turns';
  function onLoadOlderClick() {
    requestOlderTurnsFromHost(chatCtx, bar, false);
  }
  loadMoreBtn.addEventListener('click', onLoadOlderClick);
  actionsWrap.appendChild(loadMoreBtn);

  var loadAllBtn = cx.mk('button', 'cr-load-older-all-btn');
  loadAllBtn.type = 'button';
  loadAllBtn.textContent = 'Load all';
  function onLoadAllClick() {
    requestOlderTurnsFromHost(chatCtx, bar, true);
  }
  loadAllBtn.addEventListener('click', onLoadAllClick);
  actionsWrap.appendChild(loadAllBtn);

  bar.appendChild(actionsWrap);
  return bar;
}

function syncLoadOlderBarInList(chatCtx, msgList) {
  if (!msgList) return;
  var conv = chatCtx && chatCtx.conversation;
  var existingBar = msgList.querySelector('.cr-load-older-bar');
  if (!conv || !conv.hasMoreOlder) {
    if (existingBar && existingBar.parentNode) {
      existingBar.parentNode.removeChild(existingBar);
    }
    return;
  }
  var nextBar = buildLoadOlderBar(chatCtx, conv);
  if (existingBar && existingBar.parentNode) {
    existingBar.parentNode.replaceChild(nextBar, existingBar);
  } else {
    msgList.insertBefore(nextBar, msgList.firstChild);
  }
}

function collapseNonRunningDetails(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
  var allDetails = rootEl.querySelectorAll('details');
  for (var i = 0; i < allDetails.length; i++) {
    var detEl = allDetails[i];
    if (detEl.classList && (detEl.classList.contains('cr-checkpoint-bubble') || detEl.classList.contains('cr-diff-details'))) {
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
    var turnMaxSeq = 0;
    var turnHasSeq = false;
    if (turn.user) {
      msgIndexTracker++;
      if (typeof turn.user.seq === 'number' && turn.user.seq > 0) {
        turnHasSeq = true;
        if (turn.user.seq > turnMaxSeq) turnMaxSeq = turn.user.seq;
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
        cb.appendUserBubble(targetListContainer, renderUserText, turn.user.image || (turn.user.images ? turn.user.images[0] : null), turn.user.timestamp || turn.user.createdAt || turn.user.time);
      }
    }

    if (turn.botMessages && turn.botMessages.length) {
      var body = cb.appendBotWrapper(targetListContainer);
      var combinedBotResponse = '';
      var matchedToolMsgSet = {};
      var turnToolRespMap = buildTurnToolResponseMap(turn.botMessages);
      for (var mi = 0; mi < turn.botMessages.length; mi++) {
        msgIndexTracker++;
        var m = turn.botMessages[mi];
        if (m && typeof m.seq === 'number' && m.seq > 0) {
          turnHasSeq = true;
          if (m.seq > turnMaxSeq) turnMaxSeq = m.seq;
        }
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
            if (combinedBotResponse) combinedBotResponse += '\n\n';
            combinedBotResponse += content;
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

              var matchingResultMsg = findMatchingToolResponse(turn.botMessages, toolId, mi, tci, turnToolRespMap);
              var status = 'success';
              var resultObj = null;
              if (matchingResultMsg) {
                var matchedIdx = turn.botMessages.indexOf(matchingResultMsg);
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
                  status = hsr.resolveHistoryToolStatus(turn.botMessages, resolvedIdx, toolName, toolArgs, resultObj, isActiveChatRun);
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
      }
      if (combinedBotResponse || body.querySelector('.cr-content-block')) {
        var lastBotMsg = turn.botMessages[turn.botMessages.length - 1];
        var botTimestamp = (lastBotMsg && (lastBotMsg.timestamp || lastBotMsg.createdAt || lastBotMsg.time)) || (turn.user && (turn.user.timestamp || turn.user.createdAt || turn.user.time)) || Date.now();
        cb.appendBotCopyButton(body, combinedBotResponse, botTimestamp);
      }
    }

    if (checkpoint && cpState && !cpState.checkpointRendered) {
      var hitSeqBoundary = Boolean(compactedUpToSeq > 0 && turnHasSeq && turnMaxSeq >= compactedUpToSeq);
      var hitIdxBoundary = Boolean((compactedUpToSeq <= 0 || !turnHasSeq) && compactedUpToIndex >= 0 && msgIndexTracker >= compactedUpToIndex);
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
  if (messages.length === 0 && !(conv && conv.hasMoreOlder)) {
    cb.renderWelcomeScreen(chatCtx, msgList);
    msgList.scrollTop = 0;
    return;
  }

  var checkpoint = (conv && conv.compactCheckpoint)
    ? conv.compactCheckpoint
    : ((conv && conv.v2CompactionCheckpoint) ? conv.v2CompactionCheckpoint : null);
  var compactedUpToIndex = (checkpoint && checkpoint.compactedUpTo >= 0) ? checkpoint.compactedUpTo : -1;
  var compactedUpToSeq = (checkpoint && typeof checkpoint.compactedUpToSeq === 'number' && checkpoint.compactedUpToSeq > 0) ? checkpoint.compactedUpToSeq : 0;
  var sliceStartIdx = (conv && typeof conv.windowStartIndex === 'number' && conv.windowStartIndex > 0) ? conv.windowStartIndex : 0;

  var targetListContainer = (typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function')
    ? document.createDocumentFragment()
    : msgList;

  if (conv && conv.hasMoreOlder) {
    targetListContainer.appendChild(buildLoadOlderBar(chatCtx, conv));
  }

  var cpState = {
    checkpoint: checkpoint,
    compactedUpToIndex: compactedUpToIndex,
    compactedUpToSeq: compactedUpToSeq,
    checkpointRendered: false
  };

  // Show checkpoint summary right below load-older banner if compaction occurred in unloaded older turns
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
    renderMessagesSliceIntoContainer(chatCtx, messages, targetListContainer, sliceStartIdx, cpState);
    if (checkpoint && !cpState.checkpointRendered) {
      ck.appendCompactCheckpoint(targetListContainer, checkpoint);
      cpState.checkpointRendered = true;
    }
  } finally {
    if (chatCtx && chatCtx.S) {
      chatCtx.S.isHistoryReplay = false;
    }
  }

  if (targetListContainer !== msgList) {
    msgList.appendChild(targetListContainer);
  }

  collapseNonRunningDetails(msgList);
  cx.scrollBottom(msgList, true);
}

// Prepend newly fetched older turns into the active chat DOM without resetting existing cards or scroll offset
export function prependOlderHistoryTurns(conv, uniqueOlder, metaMsg) {
  var chatCtx = (typeof window !== 'undefined' && window._activeChatCtx) ? window._activeChatCtx : null;
  if (!chatCtx || !conv || chatCtx.convId !== conv.id || !chatCtx.msgList) return;
  var msgList = chatCtx.msgList;
  var prevHeight = msgList.scrollHeight || 0;
  var prevTop = msgList.scrollTop || 0;

  if (!Array.isArray(uniqueOlder) || uniqueOlder.length === 0) {
    syncLoadOlderBarInList(chatCtx, msgList);
    return;
  }

  var topCpFallback = msgList.querySelector('.cr-cp-window-top');
  var checkpoint = (conv && conv.compactCheckpoint)
    ? conv.compactCheckpoint
    : ((conv && conv.v2CompactionCheckpoint) ? conv.v2CompactionCheckpoint : null);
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

  syncLoadOlderBarInList(chatCtx, msgList);

  var frag = (typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function')
    ? document.createDocumentFragment()
    : null;
  if (!frag) {
    loadHistory(chatCtx, msgList, conv.messages || []);
    return;
  }

  if (chatCtx.S) chatCtx.S.isHistoryReplay = true;
  try {
    renderMessagesSliceIntoContainer(chatCtx, uniqueOlder, frag, newWindowStartIdx, {
      checkpoint: null,
      compactedUpToIndex: -1,
      compactedUpToSeq: 0,
      checkpointRendered: true
    });
  } finally {
    if (chatCtx.S) chatCtx.S.isHistoryReplay = false;
  }

  collapseNonRunningDetails(frag);
  var barAfterSync = msgList.querySelector('.cr-load-older-bar');
  var insertAnchor = barAfterSync ? barAfterSync.nextSibling : msgList.firstChild;
  msgList.insertBefore(frag, insertAnchor);
  msgList.scrollTop = Math.max(0, prevTop + ((msgList.scrollHeight || 0) - prevHeight));
}
