import * as requests from './toolDetailRequests.js';
import * as tx from './toolCardRenderer.js';
import * as tr from './terminalCardRenderer.js';
import * as up from '../permissions/unifiedPermissionCardRenderer.js';
import * as ud from '../diffs/unifiedDiffCardRenderer.js';
import * as ck from '../diffs/checkpointRenderer.js';
import * as cx from '../chats/chatContextState.js';

function render(entry, parent, headerOnly, data) {
  var state = { conversationId: entry.group.ctx.convId, toolCards: {}, isHistoryReplay: true, headerOnly, detailReplay: true };
  var factory = entry.name === 'run_terminal' ? tr.appendTerminalCard : tx.appendToolCard;
  var card = factory(state, null, parent, entry.key, entry.name, data.args, entry.status, data.result);
  card.dataset.toolCallId = entry.id || '';
  return card;
}

export function mountHeader(entry, parent) {
  var card = render(entry, parent, true, { args: entry.headerArgs });
  card.open = false;
  var sub = card.querySelector('.cr-tool-card-subtitle');
  if (entry.subtitle) {
    if (!sub) {
      sub = cx.mk('span', 'cr-tool-card-subtitle');
      card.querySelector('.cr-tool-card-title-group')?.appendChild(sub);
    }
    sub.textContent = entry.subtitle;
  }
  return card;
}

export function mountUndo(entry) {
  var undo = entry.undo;
  if (undo && entry.card?.parentNode) {
    ck.appendCheckpointUndoForCard(entry.card, undo.id, undo.path, undo.label, undo.session);
  }
}

export function release(card) {
  requests.cancel(card._toolEntry);
  card._detailGeneration = (card._detailGeneration || 0) + 1;
  card.querySelector('.cr-tool-card-body, .cr-terminal-container, .cr-detail-loading')?.remove?.();
  delete card.dataset.blobHash;
  delete card.dataset.blobLoaded;
  delete card.dataset.blobPending;
  delete card._blobMeta;
  delete card._termBuffer;
  card.onclick = null;
}

function restoreExtras(entry, card, body, data) {
  var result = data.result || {};
  var ctx = entry.group.ctx;
  if (result.permissionRecord) {
    up.renderUnifiedPermissionCard(ctx, body, { ...result.permissionRecord, args: data.args }, { isEmbedded: true });
  }
  if (result.diffSnapshot && !entry.approval) {
    for (var block of body.querySelectorAll('.cr-tool-card-args-block, .cr-tool-card-input-block')) block.style.display = 'none';
    for (var snapshot of result.diffSnapshot.files || [result.diffSnapshot]) {
      var diff = Object.assign({}, snapshot, {
        checkpointId: entry.undo ? null : result.checkpoint_id || null, sessionId: snapshot.sessionId || ctx.convId || '', openDetails: true
      });
      ud.renderUnifiedDiffCard(ctx, body, diff, null);
    }
  }
  if (data.terminal && !body.querySelector('.cr-terminal-line')) {
    tr.appendTerminalCardOutput(null, card, data.terminal);
    if (card._termBuffer && !entry.running) {
      tr.appendTerminalCardOutput(null, card, '\n');
    }
  }
  if (data.actions && !result.actionLog?.length) {
    for (var action of data.actions) tx.appendToolAction({ msgList: null }, card, ...action);
  }
}

export async function load(entry) {
  var card = entry.card;
  if (!card?.open || !entry.group.el.open || card.children.length > 1) return;
  var generation = card._detailGeneration || 0;
  var indicator = cx.mk('div', 'cr-detail-loading');
  indicator.textContent = 'Loading details…';
  indicator.hidden = true;
  card.appendChild(indicator);
  function showProgress() { indicator.hidden = false; }
  var progressTimer = setTimeout(showProgress, 180);
  try {
    var data = entry.data || JSON.parse(await entry.archive.text());
    if (entry.ref) {
      var loaded = await requests.request(entry);
      if (!loaded) return;
      var args = loaded.args ?? data.args;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { args = { raw: args }; }
      }
      data = { ...data, args, result: loaded.result || data.result };
    }
    if (!card.open || !entry.group.el.open || card !== entry.card || generation !== (card._detailGeneration || 0)) return;
    if (data.terminal && !entry.running && !data.result?.stdout && !data.result?.output) {
      data = { ...data, result: { ...data.result, stdout: data.terminal } };
    }
    var source = render(entry, document.createDocumentFragment(), false, data);
    var body = source.querySelector('.cr-tool-card-body') || source.querySelector('.cr-terminal-container');
    indicator.remove();
    card.appendChild(body);
    if (source.dataset.hasVisualMedia) card.dataset.hasVisualMedia = '1';
    card.onclick = source.onclick;
    if (source._blobMeta) {
      card._blobMeta = source._blobMeta;
      card.dataset.blobHash = source.dataset.blobHash;
      card.dataset.blobLoaded = '0';
      card.dataset.blobPending = '1';
    }
    card._replaying = true;
    restoreExtras(entry, card, body, data);
  } catch (error) {
    if (!card.open || generation !== (card._detailGeneration || 0)) return;
    var retry = cx.mk('button', 'cr-detail-loading');
    retry.type = 'button';
    retry.textContent = 'Unable to load details. Retry';
    function retryLoad() {
      release(card);
      load(entry);
    }
    retry.addEventListener('click', retryLoad);
    card.querySelector('.cr-tool-card-body, .cr-terminal-container, .cr-detail-loading')?.replaceWith(retry);
    console.warn('[TOOL] Detail rendering failed', error);
  } finally {
    clearTimeout(progressTimer);
    card._replaying = false;
  }
}
