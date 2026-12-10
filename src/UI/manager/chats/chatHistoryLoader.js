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

export function loadHistory(chatCtx, msgList, messages) {
  if (!msgList || !messages) return;
  msgList.innerHTML = '';

  if (messages.length === 0) {
    cb.renderWelcomeScreen(chatCtx, msgList);
    msgList.scrollTop = 0;
    return;
  }

  var checkpoint = (chatCtx && chatCtx.conversation && chatCtx.conversation.compactCheckpoint)
    ? chatCtx.conversation.compactCheckpoint
    : ((chatCtx && chatCtx.conversation && chatCtx.conversation.v2CompactionCheckpoint) ? chatCtx.conversation.v2CompactionCheckpoint : null);
  var checkpointRendered = false;
  var compactedUpToIndex = (checkpoint && checkpoint.compactedUpTo >= 0) ? checkpoint.compactedUpTo : -1;

  var turns = [];
  var currentTurn = null;

  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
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

  var targetListContainer = (typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function')
    ? document.createDocumentFragment()
    : msgList;

  var msgIndexTracker = -1;
  if (chatCtx && chatCtx.S) {
    chatCtx.S.isHistoryReplay = true;
  }
  try {
    for (var ti = 0; ti < turns.length; ti++) {
    var turn = turns[ti];
    if (turn.user) {
      msgIndexTracker++;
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

    if (checkpoint && !checkpointRendered && msgIndexTracker >= compactedUpToIndex) {
      ck.appendCompactCheckpoint(targetListContainer, checkpoint);
      checkpointRendered = true;
    }
  }

  if (checkpoint && !checkpointRendered) {
    ck.appendCompactCheckpoint(targetListContainer, checkpoint);
    checkpointRendered = true;
  }
  } finally {
    if (chatCtx && chatCtx.S) {
      chatCtx.S.isHistoryReplay = false;
    }
  }

  if (targetListContainer !== msgList) {
    msgList.appendChild(targetListContainer);
  }

  var allHistoryDetails = msgList.querySelectorAll('details');
  for (var ahd = 0; ahd < allHistoryDetails.length; ahd++) {
    var detEl = allHistoryDetails[ahd];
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

  cx.scrollBottom(msgList, true);
}
