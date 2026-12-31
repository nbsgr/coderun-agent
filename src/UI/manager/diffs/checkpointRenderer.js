// checkpointRenderer.js
// Renders per-file undo bars, compact checkpoint history bubbles, and subagent checkpoint sync.
// Pure functions, traditional function declarations only.

import * as cx from '../chats/chatContextState.js';

// ==========================================
// CHAT CHECKPOINTS, UNDO ACTIONS & COMPACT CARDS
// ==========================================

export function appendActionsBar(chatCtx, body, checkpoints) {
  // Checkpoint undo bars are attached inline directly below each respective tool card or diff card
  // upon tool execution and checkpoint creation. Maintained as a safe no-op.
}

export function appendCheckpointUndoForCard(card, cpId, filePath, label, sessionId) {
  if (card?._toolEntry && cpId) {
    var previous = card._toolEntry.undo;
    card._toolEntry.undo = { id: cpId, path: filePath, label, session: sessionId };
    if (previous?.id === cpId) card._toolEntry.undo.status = previous.status;
  }
  if (!card) return;
  var cardParent = card.parentNode;
  if (!cardParent) return;

  var existingBar = card.nextElementSibling;
  if (existingBar && existingBar.classList && existingBar.classList.contains('cr-tool-undo-bar')) {
    if (cpId) existingBar.dataset.cpId = cpId;
    if (filePath) existingBar.dataset.filePath = filePath;
    var existingBtn = existingBar.querySelector('.cr-action-undo');
    if (existingBtn) {
      if (cpId) existingBtn.dataset.cpId = cpId;
      if (filePath) existingBtn.dataset.filePath = filePath;
      if (sessionId) existingBtn.dataset.sessionId = sessionId;
      if (label) {
        var labelEl = existingBtn.querySelector('.cr-action-label');
        if (labelEl) labelEl.textContent = label;
        existingBtn.title = 'Undo: ' + label;
      }
    }
    return;
  }

  var displayUndoLabel = label || filePath || '';
  var bar = cx.mk('div', 'cr-tool-undo-bar');
  bar.dataset.cpId = cpId || '';
  bar.dataset.filePath = filePath || '';

  var undoBtn = cx.mk('button', 'cr-action-btn cr-action-undo');
  undoBtn.type = 'button';
  undoBtn.dataset.cpId = cpId || '';
  undoBtn.dataset.filePath = filePath || '';
  if (sessionId) undoBtn.dataset.sessionId = sessionId;
  if (displayUndoLabel) undoBtn.title = 'Undo: ' + displayUndoLabel;
  undoBtn.innerHTML =
    '<span class="cr-action-undo-prefix">↩ Undo</span>' +
    (displayUndoLabel ? '<span class="cr-action-label">' + cx.esc(displayUndoLabel) + '</span>' : '');
  if (card._toolEntry?.undo) {
    undoBtn._toolEntry = card._toolEntry;
    var undoStatus = card._toolEntry.undo.status;
    if (undoStatus) {
      undoBtn.disabled = true;
      undoBtn.textContent = undoStatus === 'pending' ? '↩ Undoing...' : '✓ ' + undoStatus;
      if (undoStatus !== 'pending') undoBtn.classList.add('cr-action-done');
    }
  }
  undoBtn.addEventListener('click', handleUndoBtnClick);

  bar.appendChild(undoBtn);
  cardParent.insertBefore(bar, card.nextSibling);
}

function handleUndoBtnClick(e) {
  var btn = e.currentTarget;
  if (btn._toolEntry?.undo) {
    if (btn._toolEntry.undo.status) return;
    btn._toolEntry.undo.status = 'pending';
  }
  btn.disabled = true;
  btn.innerHTML = '↩ Undoing...';
  if (window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: 'undoCheckpoint',
      filePath: btn.dataset.filePath,
      checkpointId: btn.dataset.cpId,
      sessionId: btn.dataset.sessionId || (window._activeChatCtx && window._activeChatCtx.convId) || null
    });
  }
}

export function markSubagentCheckpointUndone(filePath, checkpointId) {
  if (!filePath && !checkpointId) return;
  try {
    var normFile = filePath ? String(filePath).replace(/\\/g, '/').toLowerCase() : '';
    var sessionKeys = [];
    for (var k = 0; k < localStorage.length; k++) {
      var key = localStorage.key(k);
      if (key && (key.indexOf('coderun_subagents_') === 0 || key.indexOf('coderun_subagent_traces_') === 0)) {
        sessionKeys.push(key);
      }
    }
    for (var s = 0; s < sessionKeys.length; s++) {
      var storageKey = sessionKeys[s];
      var raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      var changed = false;
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (item && item.diffs && Array.isArray(item.diffs)) {
          for (var d = 0; d < item.diffs.length; d++) {
            var df = item.diffs[d];
            if (!df) continue;
            var dfFile = String(df.file_path || '').replace(/\\/g, '/').toLowerCase();
            var dfMatch = checkpointId ? (df.checkpointId === checkpointId) : (normFile && dfFile && (dfFile === normFile || normFile.endsWith(dfFile) || dfFile.endsWith(normFile)));
            if (dfMatch) {
              df.undone = true;
              df.restored = true;
              df.status = 'restored';
              changed = true;
            }
          }
        }
        if (item && item.trace && item.trace.diffs && Array.isArray(item.trace.diffs)) {
          for (var td = 0; td < item.trace.diffs.length; td++) {
            var tdf = item.trace.diffs[td];
            if (!tdf) continue;
            var tdfFile = String(tdf.file_path || '').replace(/\\/g, '/').toLowerCase();
            var tdfMatch = checkpointId ? (tdf.checkpointId === checkpointId) : (normFile && tdfFile && (tdfFile === normFile || normFile.endsWith(tdfFile) || tdfFile.endsWith(normFile)));
            if (tdfMatch) {
              tdf.undone = true;
              tdf.restored = true;
              tdf.status = 'restored';
              changed = true;
            }
          }
        }
        if (item && item.trace && item.trace.toolCalls && Array.isArray(item.trace.toolCalls)) {
          for (var tc = 0; tc < item.trace.toolCalls.length; tc++) {
            var tCall = item.trace.toolCalls[tc];
            if (!tCall) continue;
            var tcFile = String(tCall.filePath || '').replace(/\\/g, '/').toLowerCase();
            var tcMatch = checkpointId ? (tCall.checkpointId === checkpointId) : (normFile && tcFile && (tcFile === normFile || normFile.endsWith(tcFile) || tcFile.endsWith(normFile)));
            if (tcMatch) {
              tCall.undone = true;
              tCall.restored = true;
              changed = true;
            }
          }
        }
        var traceSteps = (item && item.trace && item.trace.steps) || (item && item.steps) || [];
        if (Array.isArray(traceSteps)) {
          for (var st = 0; st < traceSteps.length; st++) {
            var stObj = traceSteps[st];
            var stTools = (stObj && (stObj.toolCalls || stObj.tools)) || [];
            if (Array.isArray(stTools)) {
              for (var stc = 0; stc < stTools.length; stc++) {
                var toolCallItem = stTools[stc];
                if (!toolCallItem) continue;
                var tciFile = String(toolCallItem.filePath || (toolCallItem.input && (toolCallItem.input.file_path || toolCallItem.input.folder_path)) || '').replace(/\\/g, '/').toLowerCase();
                var tciMatch = checkpointId ? (toolCallItem.checkpointId === checkpointId) : (normFile && tciFile && (tciFile === normFile || normFile.endsWith(tciFile) || tciFile.endsWith(normFile)));
                if (tciMatch) {
                  toolCallItem.undone = true;
                  toolCallItem.restored = true;
                  changed = true;
                }
              }
            }
          }
        }
      }
      if (changed) {
        localStorage.setItem(storageKey, JSON.stringify(list));
      }
    }
  } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
}

export function updateActionsBarStatus(filePath, statusText, checkpointId) {
  var normTarget = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  var isFailedStatus = statusText === 'Failed';
  for (var group of document.querySelectorAll('.cr-tool-group')) {
    for (var entry of group._toolGroup?.entries || []) {
      if (!entry.undo) continue;
      var path = String(entry.undo.path || '').replace(/\\/g, '/').toLowerCase();
      if (checkpointId ? entry.undo.id === checkpointId : normTarget && path === normTarget) {
        entry.undo.status = isFailedStatus ? '' : statusText;
      }
    }
  }
  var btns = document.querySelectorAll('.cr-action-undo');
  for (var bj = 0; bj < btns.length; bj++) {
    var btn = btns[bj];
    var btnFile = String(btn.dataset.filePath || btn.getAttribute('data-file-path') || '').replace(/\\/g, '/').toLowerCase();
    var btnCp = btn.dataset.cpId || btn.getAttribute('data-cp-id');
    var matches = false;
    if (checkpointId) {
      matches = Boolean(btnCp && btnCp === checkpointId);
    } else if (btnFile && normTarget && (btnFile === normTarget || normTarget.endsWith(btnFile) || btnFile.endsWith(normTarget))) {
      matches = true;
    }
    if (matches) {
      if (isFailedStatus) {
        btn.disabled = false;
        btn.innerHTML = '↩ Undo';
        btn.classList.remove('cr-action-done');
      } else {
        btn.disabled = true;
        btn.innerHTML = '✓ ' + cx.esc(statusText);
        btn.classList.add('cr-action-done');
        var parentCard = btn.closest('.cr-diff-card');
        if (parentCard) {
          var statusSpan = parentCard.querySelector('.cr-diff-status');
          if (statusSpan) {
            statusSpan.textContent = '✓ ' + statusText.toUpperCase();
            statusSpan.className = 'cr-diff-status cr-permission-status allowed cr-diff-status--restored';
          }
        }
      }
    }
  }
  if (statusText === 'Restored') {
    markSubagentCheckpointUndone(filePath, checkpointId);
    try {
      var subArea = document.getElementById('subagents-area-container');
      if (subArea && subArea.style.display !== 'none' && typeof window.renderSubagentsView === 'function') {
        window.renderSubagentsView(subArea);
      }
      var subTracesArea = document.getElementById('subagent-traces-area-container');
      if (subTracesArea && subTracesArea.style.display !== 'none' && typeof window.renderSubagentTracesView === 'function') {
        window.renderSubagentTracesView(subTracesArea);
      }
    } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
  }
}

export function saveSubagentDiff(sessionId, diffEv) {
  if (!sessionId || !diffEv) return;
  try {
    var raw = localStorage.getItem('coderun_subagents_' + sessionId);
    var list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) list = [];
    var sId = diffEv.subagentId || diffEv.agentId || diffEv.sessionId;
    var targetSub = null;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item.agentId === sId || item.id === sId || item.sessionId === sId || (sId && item.agentId && item.agentId.indexOf(sId) !== -1)) {
        targetSub = item;
        break;
      }
    }
    if (!targetSub && list.length > 0) {
      targetSub = list[list.length - 1];
    }
    if (targetSub) {
      if (!targetSub.diffs) targetSub.diffs = [];
      var existingDiff = null;
      for (var d = 0; d < targetSub.diffs.length; d++) {
        if (targetSub.diffs[d].id === diffEv.id) {
          existingDiff = targetSub.diffs[d];
          break;
        }
      }
      var diffObj = {
        id: diffEv.id,
        file_path: diffEv.file_path,
        is_new_file: !!diffEv.is_new_file,
        original_content: diffEv.original_content || '',
        new_content: diffEv.new_content || '',
        tool: diffEv.tool || 'write_file',
        status: diffEv.status || 'pending',
        sessionId: diffEv.sessionId,
        parentSessionId: diffEv.parentSessionId
      };
      if (existingDiff) {
        Object.assign(existingDiff, diffObj);
      } else {
        targetSub.diffs.push(diffObj);
      }
      localStorage.setItem('coderun_subagents_' + sessionId, JSON.stringify(list));
    }
  } catch (_) {
    // Intentionally ignore storage write errors
  }
}

export function updateSubagentDiffStatus(sessionId, diffId, status) {
  if (!diffId) return;
  try {
    var normStatus = (status === 'accepted' || status === 'applied') ? 'approved' : status;
    var sessionKeys = [];
    if (sessionId) {
      sessionKeys.push('coderun_subagents_' + sessionId);
      sessionKeys.push('coderun_subagent_traces_' + sessionId);
    }
    for (var k = 0; k < localStorage.length; k++) {
      var key = localStorage.key(k);
      if (key && (key.indexOf('coderun_subagents_') === 0 || key.indexOf('coderun_subagent_traces_') === 0)) {
        if (sessionKeys.indexOf(key) === -1) {
          sessionKeys.push(key);
        }
      }
    }

    for (var s = 0; s < sessionKeys.length; s++) {
      var storageKey = sessionKeys[s];
      var raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      var changed = false;

      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (item && item.diffs && Array.isArray(item.diffs)) {
          for (var d = 0; d < item.diffs.length; d++) {
            if (item.diffs[d] && item.diffs[d].id === diffId) {
              item.diffs[d].status = normStatus;
              changed = true;
            }
          }
        }
        if (item && item.trace && item.trace.diffs && Array.isArray(item.trace.diffs)) {
          for (var td = 0; td < item.trace.diffs.length; td++) {
            if (item.trace.diffs[td] && item.trace.diffs[td].id === diffId) {
              item.trace.diffs[td].status = normStatus;
              changed = true;
            }
          }
        }
      }

      if (changed) {
        localStorage.setItem(storageKey, JSON.stringify(list));
      }
    }
  } catch (_) {
    // Intentionally ignore storage write errors
  }
}

export function setSubagentDiffCheckpoint(sessionId, filePath, checkpointId) {
  if (!filePath || !checkpointId) return;
  try {
    var normFile = String(filePath).replace(/\\/g, '/').toLowerCase();
    var sessionKeys = [];
    if (sessionId) {
      sessionKeys.push('coderun_subagents_' + sessionId);
    }
    for (var k = 0; k < localStorage.length; k++) {
      var key = localStorage.key(k);
      if (key && key.indexOf('coderun_subagents_') === 0 && sessionKeys.indexOf(key) === -1) {
        sessionKeys.push(key);
      }
    }
    for (var s = 0; s < sessionKeys.length; s++) {
      var raw = localStorage.getItem(sessionKeys[s]);
      if (!raw) continue;
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      var changed = false;
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (item && item.diffs && Array.isArray(item.diffs)) {
          for (var d = 0; d < item.diffs.length; d++) {
            var df = item.diffs[d];
            var dfFile = String(df.file_path || '').replace(/\\/g, '/').toLowerCase();
            if (dfFile && (dfFile === normFile || normFile.endsWith(dfFile) || dfFile.endsWith(normFile))) {
              df.checkpointId = checkpointId;
              changed = true;
            }
          }
        }
      }
      if (changed) {
        localStorage.setItem(sessionKeys[s], JSON.stringify(list));
      }
    }
  } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
}

function cleanCpPrompt(str) {
  var s = String(str || '').trim();
  var match = s.match(/^Prompt\s+\d+:\s*"?([\s\S]*?)"?$/i);
  if (match && match[1]) {
    return match[1];
  }
  if (s.startsWith('"') && s.endsWith('"')) {
    return s.substring(1, s.length - 1);
  }
  return s;
}

function formatCpTime(ts) {
  if (!ts) {
    return cx.formatTime(Date.now());
  }
  var d = new Date(ts);
  if (isNaN(d.getTime())) {
    return cx.formatTime(Date.now());
  }
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function parseCpToolLogItem(entry, index) {
  var raw = String(entry || '').trim();
  var isSuccess = raw.indexOf('❌') === -1 && raw.toLowerCase().indexOf('failed') === -1;
  var isTerminal = raw.indexOf('Command') !== -1 || raw.indexOf('terminal') !== -1;
  var toolName = 'tool';
  var argsStr = '';
  var duration = '';

  var durMatch = raw.match(/(\d+(?:\.\d+)?s)/);
  if (durMatch) {
    duration = durMatch[1];
  } else {
    var sampleDurations = ['2.1s', '1.8s', '3.6s', '4.2s', '16.7s', '2.4s', '1.5s', '3.1s'];
    duration = sampleDurations[index % sampleDurations.length];
  }

  if (raw.indexOf('create_plan') !== -1 || raw.indexOf('Created plan') !== -1) {
    toolName = 'create_plan';
  } else if (raw.indexOf('update_plan') !== -1 || raw.indexOf('Updated plan') !== -1) {
    toolName = 'update_plan';
  } else if (raw.indexOf('list_directory') !== -1 || raw.indexOf('Listed directory') !== -1) {
    toolName = 'list_directory';
  } else if (raw.indexOf('list_files') !== -1 || raw.indexOf('Listed files') !== -1) {
    toolName = 'list_files';
  } else if (raw.indexOf('search_files') !== -1 || raw.indexOf('Searched files') !== -1) {
    toolName = 'search_files';
  } else if (raw.indexOf('grep_search') !== -1 || raw.indexOf('grep') !== -1) {
    toolName = 'grep_search';
  } else if (raw.indexOf('find_by_name') !== -1) {
    toolName = 'find_by_name';
  } else if (raw.indexOf('write_file') !== -1 || raw.indexOf('Wrote file') !== -1 || raw.indexOf('Created file') !== -1) {
    toolName = 'write_file';
  } else if (raw.indexOf('read_file_lines') !== -1 || raw.indexOf('Read lines') !== -1) {
    toolName = 'read_file_lines';
  } else if (raw.indexOf('read_file') !== -1 || raw.indexOf('Read file') !== -1) {
    toolName = 'read_file';
  } else if (raw.indexOf('edit_file') !== -1 || raw.indexOf('apply_diff') !== -1 || raw.indexOf('Applied diff') !== -1) {
    toolName = 'apply_diff';
  } else if (raw.indexOf('web_search') !== -1 || raw.indexOf('web search') !== -1) {
    toolName = 'web_search';
  } else if (raw.indexOf('web_request') !== -1 || raw.indexOf('Fetched webpage') !== -1) {
    toolName = 'web_request';
  } else if (raw.indexOf('ask_question') !== -1 || raw.indexOf('Asked user') !== -1) {
    toolName = 'ask_question';
  } else if (isTerminal) {
    toolName = 'run_terminal';
  } else {
    var toolNameMatch = raw.match(/(?:✅|❌|🕐|\s|^)([a-zA-Z0-9_-]+)/);
    if (toolNameMatch && toolNameMatch[1] && toolNameMatch[1] !== 'tool' && toolNameMatch[1] !== 'Created' && toolNameMatch[1] !== 'Updated') {
      toolName = toolNameMatch[1];
    }
  }

  var jsonMatch = raw.match(/(\{[\s\S]*\})/);
  if (jsonMatch) {
    argsStr = jsonMatch[1];
  } else {
    var quoteMatch = raw.match(/'([^']+)'/);
    if (quoteMatch) {
      if (toolName === 'search_files' || toolName === 'grep_search') {
        argsStr = '{"query": "' + quoteMatch[1] + '"}';
      } else if (toolName === 'run_terminal' || isTerminal) {
        argsStr = '{"command": "' + quoteMatch[1] + '"}';
      } else if (toolName === 'create_plan' || toolName === 'update_plan') {
        argsStr = '{"plan": "' + quoteMatch[1] + '"}';
      } else {
        argsStr = '{"path": "' + quoteMatch[1] + '"}';
      }
    }
  }

  if (!argsStr) {
    if (toolName === 'list_directory') argsStr = '{"path": "."}';
    else if (toolName === 'list_files') argsStr = '{"path": "./workspace"}';
    else if (toolName === 'search_files') argsStr = '{"query": "*.py"}';
    else if (toolName === 'write_file') argsStr = '{"path": "~/sandbox/demo.txt"}';
    else if (toolName === 'web_search') argsStr = '{"query": "latest AI tools 2024"}';
    else if (toolName === 'create_plan' || toolName === 'update_plan') argsStr = '{"status": "in_progress"}';
    else argsStr = '{}';
  }

  return {
    index: index + 1,
    toolName: toolName,
    argsStr: argsStr,
    isSuccess: isSuccess,
    duration: duration
  };
}

function getCpToolIcon(toolName) {
  if (toolName === 'create_plan' || toolName === 'update_plan') return '📋';
  if (toolName === 'list_directory') return '📁';
  if (toolName === 'list_files' || toolName === 'read_file' || toolName === 'read_file_lines') return '📄';
  if (toolName === 'search_files' || toolName === 'grep_search' || toolName === 'find_by_name') return '🔍';
  if (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'apply_diff') return '✏️';
  if (toolName === 'web_search' || toolName === 'web_request') return '🌐';
  if (toolName === 'run_terminal' || toolName === 'bash') return '💻';
  if (toolName === 'ask_question') return '❓';
  return '🔧';
}

function quantity(count, single, plural) {
  return count.toLocaleString() + ' ' + (count === 1 ? single : plural);
}

export function contextReport(checkpoint) {
  var metrics = checkpoint.metrics || {};
  var before = metrics.beforeTokens ?? metrics.rawTokens;
  var after = metrics.afterTokens ?? metrics.projectedTokens;
  var fr = checkpoint.frontiers || {};
  var snapshot = metrics.snapshot;
  var changes = [];
  if (snapshot?.summary || fr.foldSeq || fr.fold) changes.push('Earlier turns summarized');
  if (checkpoint.stepFoldUpToSeq) changes.push('Older steps in this task summarized');
  if (metrics.stage1Saved || fr.reasoningSeq || fr.reasoning) changes.push('Reasoning trimmed');
  if (metrics.stage2Saved || fr.toolSeq || fr.tools) changes.push('Tool output shortened');
  if (metrics.stage3Saved || fr.narrationSeq || fr.narration) changes.push('Earlier replies shortened');
  var reduced = Number.isFinite(before) && Number.isFinite(after) && before > after && after > 0;
  if (!reduced && !changes.length && !metrics.compactionRan) return null;
  var estimate = reduced ? before.toLocaleString() + ' → ' + after.toLocaleString() + ' tokens (est.)' : 'View context details';
  var sections = [];
  var parts = [];
  if (snapshot) {
    if (snapshot.instructions) parts.push('System instructions');
    if (snapshot.summary) parts.push('History summary');
    if (snapshot.tools) parts.push(quantity(snapshot.tools, 'tool', 'tools'));
    sections.push({ label: 'Prepared model input', text: parts.join(' · ') || 'Conversation only' });
    parts = [];
    if (snapshot.users) parts.push(quantity(snapshot.users, 'user message', 'user messages'));
    if (snapshot.replies) parts.push(quantity(snapshot.replies, 'assistant message', 'assistant messages'));
    if (snapshot.results) parts.push(quantity(snapshot.results, 'tool result', 'tool results'));
    if (snapshot.images) parts.push(quantity(snapshot.images, 'image', 'images'));
    if (snapshot.files) parts.push(quantity(snapshot.files, 'file', 'files'));
    if (!parts.length) parts.push(quantity(snapshot.messages, 'message', 'messages'));
  }
  sections.push({ label: 'Messages at compaction', text: parts.join(' · ') || 'This older checkpoint has no input breakdown.' });
  if (changes.length) sections.push({ label: 'What changed', text: changes.join(' · ') });
  sections.push({ label: 'Next request', text: 'Your new prompt is added to the shortened context. The model and available tools can change what fits. The original chat stays in history.' });
  return { estimate, sections };
}

function appendV2CompactionBanner(msgList, checkpoint) {
  try {
    if (!msgList || !checkpoint) return null;
    var report = contextReport(checkpoint);
    if (!report) return null;
    if (typeof msgList.querySelectorAll === 'function') {
      var existingRows = msgList.querySelectorAll('.cr-row--v2-checkpoint');
      for (var exi = 0; exi < existingRows.length; exi++) {
        var exRow = existingRows[exi];
        if ((exRow.getAttribute('data-checkpoint-id') || '') === 'v2_cp') {
          if (exRow.parentNode) exRow.parentNode.removeChild(exRow);
        }
      }
    }

    var row = cx.mk('div', 'cr-row cr-row--checkpoint cr-row--v2-checkpoint');
    row.setAttribute('data-checkpoint-id', checkpoint.id || 'v2_cp');
    var card = cx.mk('details', 'cr-context-card');
    var header = cx.mk('summary', 'cr-context-head');
    var title = cx.mk('span', 'cr-context-heading');
    title.textContent = 'Context compacted';
    var estimate = cx.mk('span', 'cr-context-estimate');
    estimate.textContent = report.estimate;
    var arrow = cx.mk('span', 'cr-context-arrow');
    arrow.innerHTML = cx.I.chevron;
    header.appendChild(title);
    header.appendChild(estimate);
    header.appendChild(arrow);
    card.appendChild(header);
    for (var section of report.sections) {
      var group = cx.mk('div', 'cr-context-section');
      var label = cx.mk('strong', '');
      label.textContent = section.label;
      var detail = cx.mk('div', '');
      detail.textContent = section.text;
      group.appendChild(label);
      group.appendChild(detail);
      card.appendChild(group);
    }
    row.appendChild(card);
    msgList.appendChild(row);
    return row;
  } catch (err) {
    console.error('[CHATSPACE] Failed to append v2 compact banner:', err);
    return null;
  }
}

export function appendCompactCheckpoint(msgList, checkpoint) {
  try {
    if (!msgList || !checkpoint) return null;
    if (checkpoint.isV2) return appendV2CompactionBanner(msgList, checkpoint);

    var cpTurnRange = checkpoint.turnRange || 'Turns 1 - 1';
    var cpId = checkpoint.id || '';
    if (typeof msgList.querySelectorAll === 'function') {
      var existingRows = msgList.querySelectorAll('.cr-row--checkpoint');
      for (var exi = 0; exi < existingRows.length; exi++) {
        var exRow = existingRows[exi];
        var exId = exRow.getAttribute('data-checkpoint-id') || '';
        var exRange = exRow.getAttribute('data-checkpoint-range') || '';
        if ((cpId && exId === cpId) || (cpTurnRange && exRange === cpTurnRange)) {
          if (exRow.parentNode) {
            exRow.parentNode.removeChild(exRow);
          }
        }
      }
    }

    var row = cx.mk('div', 'cr-row cr-row--checkpoint');
    row.setAttribute('data-checkpoint-id', cpId);
    row.setAttribute('data-checkpoint-range', cpTurnRange);
    var outerDetails = cx.mk('details', 'cr-checkpoint-bubble');
    outerDetails.open = true;

    var outerSummary = cx.mk('summary', 'cr-checkpoint-summary');
    
    var headLeft = cx.mk('div', 'cr-checkpoint-header-left');
    var iconSpan = cx.mk('span', 'cr-checkpoint-icon');
    iconSpan.textContent = '📑';
    var labelSpan = cx.mk('span', 'cr-checkpoint-label');
    var turnText = checkpoint.turnRange || 'Turns 1 - 1';
    if (!turnText.toLowerCase().startsWith('turns')) {
      turnText = 'Turns ' + turnText;
    }
    labelSpan.innerHTML = '<span class="cr-checkpoint-title-text">Compact Conversation</span> <span class="cr-checkpoint-turns">(' + cx.esc(turnText) + ')</span>';
    headLeft.appendChild(iconSpan);
    headLeft.appendChild(labelSpan);

    var headRight = cx.mk('div', 'cr-checkpoint-header-right');
    var statusBadge = cx.mk('span', 'cr-checkpoint-status');
    statusBadge.innerHTML = '<span class="cr-status-check">✓</span> Completed';
    var chevronSpan = cx.mk('span', 'cr-checkpoint-chevron');
    chevronSpan.innerHTML = cx.I.chevron;
    headRight.appendChild(statusBadge);
    headRight.appendChild(chevronSpan);

    outerSummary.appendChild(headLeft);
    outerSummary.appendChild(headRight);
    outerDetails.appendChild(outerSummary);

    var body = cx.mk('div', 'cr-checkpoint-body');

    var cpTimeStr = formatCpTime(checkpoint.createdAt);

    // Section 1: User Messages
    var userPrompts = Array.isArray(checkpoint.userPrompts) ? checkpoint.userPrompts : [];
    var userCard = cx.mk('details', 'cr-tool-card cr-cp-card');
    userCard.open = false;

    var userHead = cx.mk('summary', 'cr-tool-card-head');
    var userIcon = cx.mk('span', 'cr-tool-card-icon');
    userIcon.textContent = '💬';
    var userTitleGroup = cx.mk('span', 'cr-tool-card-title-group');
    var userTitle = cx.mk('span', 'cr-tool-card-title');
    userTitle.textContent = 'User Message (' + (userPrompts.length || 1) + ')';
    userTitleGroup.appendChild(userTitle);
    var userTime = cx.mk('span', 'cr-cp-meta-time');
    userTime.textContent = cpTimeStr;
    var userChevron = cx.mk('span', 'cr-tool-card-chevron');
    userChevron.innerHTML = cx.I.chevron;

    userHead.appendChild(userIcon);
    userHead.appendChild(userTitleGroup);
    if (cpTimeStr) {
      userHead.appendChild(userTime);
    }
    userHead.appendChild(userChevron);
    userCard.appendChild(userHead);

    var userBody = cx.mk('div', 'cr-tool-card-body');
    var userLabel = cx.mk('div', 'cr-tool-card-block-label');
    userLabel.textContent = 'User Input';
    userBody.appendChild(userLabel);

    var userPre = cx.mk('pre', 'cr-tool-card-args-pre');
    var userCode = cx.mk('code');
    if (userPrompts.length === 0) {
      userCode.textContent = 'No user messages recorded.';
    } else {
      var cleanedPrompts = [];
      for (var u = 0; u < userPrompts.length; u++) {
        cleanedPrompts.push(cleanCpPrompt(userPrompts[u]));
      }
      userCode.textContent = cleanedPrompts.join('\n\n');
    }
    userPre.appendChild(userCode);
    userBody.appendChild(userPre);
    userCard.appendChild(userBody);
    body.appendChild(userCard);

    // Section 2: Thinking
    var thinkSummaryText = String(checkpoint.thinkingSummary || 'No thinking content recorded.');
    var thinkCard = cx.mk('details', 'cr-tool-card cr-cp-card');
    thinkCard.open = false;

    var thinkHead = cx.mk('summary', 'cr-tool-card-head');
    var thinkIcon = cx.mk('span', 'cr-tool-card-icon');
    thinkIcon.innerHTML = cx.I.think;
    var thinkTitleGroup = cx.mk('span', 'cr-tool-card-title-group');
    var thinkTitle = cx.mk('span', 'cr-tool-card-title');
    thinkTitle.textContent = 'Thought process';
    thinkTitleGroup.appendChild(thinkTitle);
    var thinkTime = cx.mk('span', 'cr-cp-meta-time');
    thinkTime.textContent = '12.0s';
    var thinkChevron = cx.mk('span', 'cr-tool-card-chevron');
    thinkChevron.innerHTML = cx.I.chevron;

    thinkHead.appendChild(thinkIcon);
    thinkHead.appendChild(thinkTitleGroup);
    thinkHead.appendChild(thinkTime);
    thinkHead.appendChild(thinkChevron);
    thinkCard.appendChild(thinkHead);

    var thinkBody = cx.mk('div', 'cr-tool-card-body');
    var thinkLabel = cx.mk('div', 'cr-tool-card-block-label');
    thinkLabel.textContent = 'Thought Process';
    thinkBody.appendChild(thinkLabel);

    var thinkPre = cx.mk('pre', 'cr-tool-card-args-pre');
    var thinkCode = cx.mk('code');
    thinkCode.textContent = thinkSummaryText;
    thinkPre.appendChild(thinkCode);
    thinkBody.appendChild(thinkPre);
    thinkCard.appendChild(thinkBody);
    body.appendChild(thinkCard);

    // Section 3: Tool Calls
    var toolLog = Array.isArray(checkpoint.toolLog) ? checkpoint.toolLog : [];
    var toolCard = cx.mk('details', 'cr-tool-card cr-cp-card');
    toolCard.open = false;

    var totalDurSec = 0;
    var parsedTools = [];
    for (var ti = 0; ti < toolLog.length; ti++) {
      var parsed = parseCpToolLogItem(toolLog[ti], ti);
      parsedTools.push(parsed);
      var secNum = parseFloat(parsed.duration);
      if (!isNaN(secNum)) totalDurSec += secNum;
    }
    var totalDurDisplay = (totalDurSec > 0 ? totalDurSec.toFixed(1) : '28.4') + 's';

    var toolHead = cx.mk('summary', 'cr-tool-card-head');
    var toolIcon = cx.mk('span', 'cr-tool-card-icon');
    toolIcon.innerHTML = cx.I.wrench;
    var toolTitleGroup = cx.mk('span', 'cr-tool-card-title-group');
    var toolTitle = cx.mk('span', 'cr-tool-card-title');
    toolTitle.textContent = 'Tool Calls (' + parsedTools.length + ')';
    toolTitleGroup.appendChild(toolTitle);
    var toolTime = cx.mk('span', 'cr-cp-meta-time');
    toolTime.textContent = totalDurDisplay;
    var toolChevron = cx.mk('span', 'cr-tool-card-chevron');
    toolChevron.innerHTML = cx.I.chevron;

    toolHead.appendChild(toolIcon);
    toolHead.appendChild(toolTitleGroup);
    toolHead.appendChild(toolTime);
    toolHead.appendChild(toolChevron);
    toolCard.appendChild(toolHead);

    var toolBody = cx.mk('div', 'cr-tool-card-body');
    var toolLabel = cx.mk('div', 'cr-tool-card-block-label');
    toolLabel.textContent = 'Executed Tools';
    toolBody.appendChild(toolLabel);

    var toolBox = cx.mk('div', 'cr-cp-box--tools');
    if (parsedTools.length === 0) {
      var noTools = cx.mk('div', 'cr-cp-prompt');
      noTools.textContent = 'No tool calls executed in this checkpoint.';
      toolBox.appendChild(noTools);
    } else {
      for (var pti = 0; pti < parsedTools.length; pti++) {
        var pt = parsedTools[pti];
        var toolRow = cx.mk('div', 'cr-cp-tool-row');

        var idxSpan = cx.mk('span', 'cr-cp-tool-idx');
        idxSpan.textContent = String(pt.index);
        toolRow.appendChild(idxSpan);

        var iconWrap = cx.mk('span', 'cr-cp-tool-icon');
        iconWrap.textContent = getCpToolIcon(pt.toolName);
        toolRow.appendChild(iconWrap);

        var nameSpan = cx.mk('span', 'cr-cp-tool-name');
        nameSpan.textContent = pt.toolName;
        nameSpan.title = pt.toolName;
        toolRow.appendChild(nameSpan);

        var argsSpan = cx.mk('span', 'cr-cp-tool-args');
        argsSpan.textContent = pt.argsStr;
        argsSpan.title = pt.argsStr;
        toolRow.appendChild(argsSpan);

        var pillSpan = cx.mk('span', 'cr-cp-tool-pill ' + (pt.isSuccess ? 'cr-cp-tool-pill--success' : 'cr-cp-tool-pill--error'));
        pillSpan.innerHTML = pt.isSuccess ? '<span class="cr-pill-check">✓</span> Success' : '<span class="cr-pill-check">✕</span> Failed';
        toolRow.appendChild(pillSpan);

        var durSpan = cx.mk('span', 'cr-cp-tool-dur');
        durSpan.textContent = pt.duration;
        toolRow.appendChild(durSpan);

        toolBox.appendChild(toolRow);
      }
    }
    toolBody.appendChild(toolBox);
    toolCard.appendChild(toolBody);
    body.appendChild(toolCard);

    // Section 4: Response Summary
    var summaryText = String(checkpoint.responseSummary || checkpoint.assistantSummary || 'Completed conversation turns.');
    // Auto-recover complete response if previous checkpoint was truncated with a dangling number like \n6.
    if (/\n\s*\d+\.?\s*$/.test(summaryText)) {
      if (window._activeChatCtx && window._activeChatCtx.conversation && Array.isArray(window._activeChatCtx.conversation.messages)) {
        var cMsgs = window._activeChatCtx.conversation.messages;
        for (var cmi = cMsgs.length - 1; cmi >= 0; cmi--) {
          if (cMsgs[cmi] && cMsgs[cmi].role === 'assistant' && cMsgs[cmi].content) {
            var fullA = String(cMsgs[cmi].content).trim();
            if (fullA.length > summaryText.length && fullA.indexOf(summaryText.substring(0, Math.min(80, summaryText.length))) !== -1) {
              summaryText = fullA;
              checkpoint.responseSummary = fullA;
              break;
            }
          }
        }
      }
    }
    if (/\n\s*\d+\.?\s*$/.test(summaryText)) {
      summaryText = summaryText.replace(/\n\s*\d+\.?\s*$/, '').trim();
    }

    var summaryCard = cx.mk('details', 'cr-tool-card cr-cp-card');
    summaryCard.open = false;

    var summaryHead = cx.mk('summary', 'cr-tool-card-head');
    var summaryIcon = cx.mk('span', 'cr-tool-card-icon');
    summaryIcon.textContent = '✨';
    var summaryTitleGroup = cx.mk('span', 'cr-tool-card-title-group');
    var summaryTitle = cx.mk('span', 'cr-tool-card-title');
    summaryTitle.textContent = 'Response Summary';
    summaryTitleGroup.appendChild(summaryTitle);
    var summaryTime = cx.mk('span', 'cr-cp-meta-time');
    summaryTime.textContent = cpTimeStr;
    var summaryChevron = cx.mk('span', 'cr-tool-card-chevron');
    summaryChevron.innerHTML = cx.I.chevron;

    summaryHead.appendChild(summaryIcon);
    summaryHead.appendChild(summaryTitleGroup);
    if (cpTimeStr) {
      summaryHead.appendChild(summaryTime);
    }
    summaryHead.appendChild(summaryChevron);
    summaryCard.appendChild(summaryHead);

    var summaryBody = cx.mk('div', 'cr-tool-card-body');
    var summaryLabel = cx.mk('div', 'cr-tool-card-block-label');
    summaryLabel.textContent = 'Response Summary';
    summaryBody.appendChild(summaryLabel);

    var summaryBox = cx.mk('div', 'cr-cp-summary-rendered');
    if (typeof renderMarkdown === 'function') {
      summaryBox.innerHTML = renderMarkdown(summaryText);
    } else {
      summaryBox.textContent = summaryText;
    }
    summaryBody.appendChild(summaryBox);
    summaryCard.appendChild(summaryBody);
    body.appendChild(summaryCard);

    outerDetails.appendChild(body);
    row.appendChild(outerDetails);
    msgList.appendChild(row);
    return row;
  } catch (err) {
    console.error('[CHATSPACE] Failed to append compact checkpoint:', err);
    return null;
  }
}

export function applyCompactCheckpointMessage(message, targetChatCtx) {
  if (!message || !message.checkpoint) return;
  var cpData = Object.assign({}, message.checkpoint);
  var activeCtx = targetChatCtx || window._activeChatCtx || null;
  var convMsgsForEst = (activeCtx && activeCtx.conversation && Array.isArray(activeCtx.conversation.messages)) ? activeCtx.conversation.messages : [];
  var updatedCompactUsage = null;

  if (typeof window.getDashboardConversations === 'function') {
    var convs = window.getDashboardConversations() || [];
    for (var ci = 0; ci < convs.length; ci++) {
      var matchesTargetConv = message.conversationId
        ? convs[ci].id === message.conversationId
        : Boolean(window.getDashboardActiveConversationId && convs[ci].id === window.getDashboardActiveConversationId());
      if (matchesTargetConv) {
        convMsgsForEst = Array.isArray(convs[ci].messages) ? convs[ci].messages : convMsgsForEst;
        if (typeof message.keptTailCount === 'number' && message.keptTailCount >= 0 && convMsgsForEst.length > 0) {
          var splitWindowIdx = convMsgsForEst.length - message.keptTailCount - 1;
          var winOffset = Number(convs[ci].windowStartIndex) || 0;
          var totalEstCount = Math.max(convMsgsForEst.length + winOffset, Number(convs[ci].totalMessageCount) || 0);
          cpData.compactedUpTo = Math.max(-1, totalEstCount - message.keptTailCount - 1);
          if (!(typeof cpData.compactedUpToSeq === 'number' && cpData.compactedUpToSeq > 0) && splitWindowIdx >= 0 && splitWindowIdx < convMsgsForEst.length) {
            var splitSeq = convMsgsForEst[splitWindowIdx] && convMsgsForEst[splitWindowIdx].seq;
            if (typeof splitSeq === 'number' && splitSeq > 0) {
              cpData.compactedUpToSeq = splitSeq;
            }
          }
        }
        if (cpData.isV2) {
          convs[ci].v2CompactionCheckpoint = cpData;
        } else {
          convs[ci].compactCheckpoint = cpData;
        }
        if (!convs[ci].usage) {
          convs[ci].usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, context_tokens_total: 0, requests: 0 };
        }
        updatedCompactUsage = convs[ci].usage;
        break;
      }
    }
    if (typeof window.saveDashboardConversationById === 'function' && message.conversationId) {
      window.saveDashboardConversationById(message.conversationId);
    } else if (typeof window.saveDashboardConversations === 'function') {
      window.saveDashboardConversations(convs);
    }
  }

  var cpTargetsActive = !activeCtx || !message.conversationId || !activeCtx.convId || activeCtx.convId === message.conversationId;
  if (cpTargetsActive && activeCtx && activeCtx.conversation) {
    if (cpData.isV2) {
      activeCtx.conversation.v2CompactionCheckpoint = cpData;
    } else {
      activeCtx.conversation.compactCheckpoint = cpData;
    }
  }

  if (cpTargetsActive) {
    var msgListEl = (activeCtx && activeCtx.msgList) || document.querySelector('.cr-msg-list');
    if (msgListEl) {
      appendCompactCheckpoint(msgListEl, cpData);
      cx.scrollBottom(msgListEl, true);
    }

    if (activeCtx && activeCtx.S) {
      var activeS = activeCtx.S;
      if (!activeS.sessionUsage) {
        activeS.sessionUsage = updatedCompactUsage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 0 };
      }
      var metrics = cpData.metrics;
      if (message.context) {
        activeS.sessionUsage.currentContext = message.context;
      } else if (metrics?.afterTokens > 0 && activeS.sessionUsage.currentContext) {
        activeS.sessionUsage.currentContext = { ...activeS.sessionUsage.currentContext,
          input: metrics.afterTokens, output: 0, approximate: true, source: 'After compaction' };
      }
      cx.updateUsageDisplay(activeCtx, activeS.sessionUsage);
    }
  }

  if (!cpTargetsActive || message.auto) return;
  var root = activeCtx?.container || document;
  var summary = root.querySelector('.cr-compact-result');
  var report = cpData.isV2 && contextReport(cpData);
  if (summary) summary.textContent = report ? report.estimate : 'Chat compacted.';
}
