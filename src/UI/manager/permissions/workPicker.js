import * as cp from '../diffs/checkpointRenderer.js';
// ==========================================
// CHAT WORKFLOW AND APPROVED REVISION HANDOFF
// ==========================================
import * as wm from './workMenu.js';
export { picker } from './workMenu.js';

export function card() {
  return '<div class="cr-work-card" hidden><details><summary>Review plan</summary><pre></pre></details>' +
    '<div><button type="button" class="cr-revise">Request changes</button><button type="button" class="cr-start-act">Start Act</button></div></div>' +
    '<details class="cr-hook-progress" hidden><summary></summary><pre></pre></details>';
}

export function lock(chat, locked) {
  if (!chat.workPicker) return;
  if (locked) chat.closeWorkMenu();
  chat.workPicker.disabled = locked;
  for (var button of chat.planReview.querySelectorAll('button')) button.disabled = locked;
}

export function mount(chat, sync) {
  var select = chat.container.querySelector('.cr-work-mode');
  if (!select) return;
  var review = chat.container.querySelector('.cr-work-card');
  if (!review?.querySelector || !review.querySelector('.cr-revise') || !review.querySelector('.cr-start-act')) return;
  chat.workPicker = select;
  chat.planReview = review;
  function request(workMode, approveRevision) {
    if (chat.modePending || chat.modeLocked || chat.S?.isStreaming) return;
    chat.modePending = true;
    chat.startRevision = approveRevision;
    sync(chat);
    window.VSCODE_API.postMessage({ type: 'permissionMode', conversationId: chat.convId, workMode, approveRevision });
  }
  chat.closeWorkMenu = wm.mount(select, request);
  function revise() {
    chat.input.focus();
    var previous = chat.input.placeholder;
    function restore() {
      chat.input.removeEventListener('blur', restore);
      chat.input.removeEventListener('input', restore);
      if (chat.input.placeholder === 'Describe the changes to the plan…') chat.input.placeholder = previous;
    }
    chat.input.addEventListener('input', restore, { once: true });
    chat.input.addEventListener('blur', restore, { once: true });
    chat.input.placeholder = 'Describe the changes to the plan…';
  }
  function start() {
    if (chat.modelNotice?.hidden === false) {
      chat.modelNotice.querySelector('.cr-model-notice-action')?.click();
      return;
    }
    if (chat.input.value.trim() || chat.files?.length || chat.pendingImage) {
      window.webviewAlert?.('Send or clear your draft before starting the approved plan.');
      return;
    }
    request('act', chat.planRevision);
  }
  review.querySelector('.cr-revise').onclick = revise;
  review.querySelector('.cr-start-act').onclick = start;
}

export function render(chat, data) {
  if (!chat?.workPicker) return;
  var plan = data.workMode === 'plan';
  var review = chat.planReview;
  wm.display(chat.workPicker, plan ? 'plan' : 'act');
  chat.planRevision = data.revision;
  review.hidden = !(plan ? data.draft : data.approved);
  review.querySelector('summary').textContent = (plan ? 'Review plan' : data.completed ? 'Completed plan' : 'Approved plan') + ' · revision ' + data.revision;
  review.querySelector('pre').textContent = (plan ? data.draft : data.approved) || '';
  review.querySelector('div').hidden = !plan;
  var requested = chat.startRevision;
  chat.startRevision = null;
  if (requested && data.approvedRevision === requested && !plan && !data.locked && !chat.S.isStreaming) {
    if (chat.input.value.trim() || chat.files?.length || chat.pendingImage || window._activeChatCtx !== chat) return;
    chat.input.value = 'Implement approved plan revision ' + requested + ' and verify the results.';
    chat.input.dispatchEvent(new Event('input'));
    chat.sendBtn.click();
  }
}

export function status(chat, hook) {
  var panel = chat.container?.querySelector('.cr-hook-progress');
  if (!panel || !hook) return;
  panel.hidden = false;
  if (hook.checkpointId) cp.appendCheckpointUndoForCard(panel, hook.checkpointId, hook.filePath, hook.name + ' · ' + hook.filePath, hook.sessionId);
  panel.querySelector('summary').textContent = '⚡ ' + hook.name + ' · ' + hook.status;
  panel.querySelector('pre').textContent = [hook.event, hook.durationMs && hook.durationMs + ' ms', hook.output].filter(Boolean).join('\n');
}
