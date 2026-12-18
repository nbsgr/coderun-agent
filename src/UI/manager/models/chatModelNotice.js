import * as ds from '../dashboard/dashboardState.js';

function openModelList(event) {
  event.stopPropagation();
  var list = document.getElementById('modelDropdownList');
  if (list?.style.display !== 'block') document.getElementById('modelInput')?.click();
  document.getElementById('modelFilterInput')?.focus();
}

// Keep selection feedback outside the transcript so a history refresh cannot erase it.
export function syncChatModel(chat, model, provider, attempted) {
  var modality = ds.blockedChatModality(model, provider);
  var blocked = Boolean(modality);
  if (chat?.input) chat.input.placeholder = ds.getPromptPlaceholder(model, provider);
  var notice = chat?.modelNotice;
  if (!notice) return blocked;
  notice.hidden = !blocked;
  var text = notice.querySelector('.cr-model-notice-text');
  var action = notice.querySelector('.cr-model-notice-action');
  if (action) action.onclick = openModelList;
  if (text) {
    var label = modality === 'embedding' ? 'an embedding' : 'a decision';
    var message = blocked ? model + ' is ' + label + ' model and cannot reply in chat.' : '';
    if (blocked && attempted) message += ' Nothing was sent. Your draft is unchanged.';
    if (text.textContent !== message) text.textContent = message;
  }
  return blocked;
}
