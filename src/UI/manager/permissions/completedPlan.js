// ==========================================
// TEMPORARY PLAN NOTICE AND PERMANENT CHAT COPY
// ==========================================
export function dismiss(chat, manual) {
  var revision = chat.completedRevision;
  if (!revision) return;
  clearTimeout(chat.planTimer);
  chat.completedRevision = null;
  chat.dismissedRevision = revision;
  chat.planReview.hidden = true;
  chat.planReview.querySelector('details').open = false;
  if (manual) window.VSCODE_API?.postMessage({ type: 'permissionMode', conversationId: chat.convId, dismissRevision: revision });
}

export function render(chat, data) {
  clearTimeout(chat.planTimer);
  var revision = data.completed && data.approved && data.approvedRevision;
  chat.completedRevision = revision;
  var close = chat.planReview.querySelector('.cr-dismiss-plan');
  if (close) close.hidden = !revision;
  if (!revision) return;
  // Replaying the same workflow state must never restart the countdown.
  var remaining = Math.min(10000, Number(data.completedAt) + 10000 - Date.now());
  if (data.dismissed || chat.dismissedRevision === revision || !(remaining > 0)) {
    dismiss(chat);
    return;
  }
  function expire() {
    if (chat.completedRevision === revision) dismiss(chat);
  }
  chat.planTimer = setTimeout(expire, remaining);
}

export function appendHistory(body, plan) {
  if (!body || !Number.isInteger(plan?.revision) || !plan.text) return;
  if (body.querySelector('.cr-completed-plan[data-revision="' + plan.revision + '"]')) return;
  var details = document.createElement('details');
  details.className = 'cr-completed-plan';
  details.dataset.revision = plan.revision;
  var summary = document.createElement('summary');
  summary.textContent = 'Completed plan · revision ' + plan.revision;
  var text = document.createElement('pre');
  text.textContent = plan.text;
  details.append(summary, text);
  body.appendChild(details);
}
