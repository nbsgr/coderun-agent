import * as pl from './completedPlan.js';
// ==========================================
// CHAT WORKFLOW AND APPROVED REVISION HANDOFF
// ==========================================
import * as wm from './workMenu.js';
export { picker } from './workMenu.js';

export function card() {
  return '<div class="cr-work-card" hidden>' +
    '<button type="button" class="cr-dismiss-plan" aria-label="Dismiss completed plan" title="Dismiss completed plan" hidden>×</button>' +
    '<details><summary>Review plan</summary><pre></pre></details>' +
    '<div><button type="button" class="cr-revise">Request changes</button><button type="button" class="cr-start-act">Start Act</button></div></div>';
}

export function lock(chat, locked) {
  if (!chat.workPicker) return;
  if (locked) chat.closeWorkMenu();
  chat.workPicker.disabled = locked;
  for (var button of chat.planReview.querySelectorAll('button:not(.cr-dismiss-plan)')) button.disabled = locked;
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
    if (window._activeChatCtx !== chat || chat.input.isConnected === false || chat.modePending || chat.modeLocked || chat.S?.isStreaming) return;
    if (chat.modelNotice?.hidden === false) {
      chat.modelNotice.querySelector('.cr-model-notice-action')?.click();
      return;
    }
    if (chat.input.value.trim() || chat.files?.length || chat.pendingImage) {
      window.webviewAlert?.('Send or clear your draft before starting the approved plan.');
      return;
    }
    if (chat.workPicker.value === 'act') launch(chat, chat.planRevision);
    else request('act', chat.planRevision);
  }
  function close() {
    pl.dismiss(chat, true);
    chat.input.focus();
  }
  review.querySelector('.cr-dismiss-plan').onclick = close;
  review.querySelector('.cr-revise').onclick = revise;
  review.querySelector('.cr-start-act').onclick = start;
}

function launch(chat, revision) {
  if (window._activeChatCtx !== chat || chat.input.isConnected === false || chat.input.value.trim() || chat.files?.length || chat.pendingImage) return;
  chat.input.value = 'Implement approved plan revision ' + revision + ' and verify the results.';
  chat.input.dispatchEvent(new Event('input'));
  chat.launchRevision = revision;
  try {
    chat.sendBtn.click();
  } finally {
    delete chat.launchRevision;
  }
}

export function render(chat, data) {
  if (!chat?.workPicker) return;
  var plan = data.workMode === 'plan';
  var review = chat.planReview;
  wm.display(chat.workPicker, plan ? 'plan' : 'act');
  if (chat.planRevision !== data.revision || (data.completed && !chat.completedRevision)) review.querySelector('details').open = false;
  chat.planRevision = data.revision;
  review.hidden = !(plan ? data.draft : data.approved);
  review.querySelector('summary').textContent = (plan ? 'Review plan' : data.completed ? 'Completed plan' : 'Approved plan') + ' · revision ' + data.revision;
  review.querySelector('pre').textContent = (plan ? data.draft : data.approved) || '';
  var resumable = !plan && data.approved && !data.completed && !data.locked && !chat.S.isStreaming;
  review.querySelector('div').hidden = !plan && !resumable;
  review.querySelector('.cr-revise').hidden = !plan;
  review.querySelector('.cr-start-act').textContent = plan ? 'Start Act' : 'Resume Act';
  pl.render(chat, data);
  var requested = chat.startRevision;
  chat.startRevision = null;
  if (requested && data.approvedRevision === requested && resumable) launch(chat, requested);
}
