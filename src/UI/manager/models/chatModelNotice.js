import * as intelligence from './intelligencePage.js';
import * as bu from '../chats/baseUsage.js';
import * as ca from '../chats/composerAttachments.js';
import * as ru from '../chats/requestUsage.js';
import * as ds from '../dashboard/dashboardState.js';

function openModelList(event) {
  event.stopPropagation();
  var list = document.getElementById('modelDropdownList');
  if (list?.style.display !== 'block') document.getElementById('modelInput')?.click();
  document.getElementById('modelFilterInput')?.focus();
}

// Keep selection feedback outside the transcript so a history refresh cannot erase it.
export function syncChatModel(chat, model, provider, attempted) {
  intelligence.sync();
  ca.refreshAttachments(chat, model, provider);
  var modality = ds.blockedChatModality(model, provider);
  var planning = chat?.workPicker?.value === 'plan';
  var media = planning && ['image', 'video'].includes(ds.getPromptModality(model, provider));
  var blocked = Boolean(modality || media);
  if (chat?.input) chat.input.placeholder = planning ? 'What would you like to plan?' : ds.getPromptPlaceholder(model, provider);
  var cache = chat?.container?.querySelector?.('.cr-cache-hit');
  if (cache && chat.S) {
    var selected = provider || ds.getDashboardProvider() || chat.conversation?.provider || '';
    if (chat.S.latestRequest?.provider !== selected) chat.S.latestRequest = null;
    chat.usageProvider = selected;
    cache.hidden = ['image', 'video'].includes(ds.getPromptModality(model, provider));
    bu.requestBase(chat, cache.hidden || blocked);
    ru.displayCache(chat);
  }
  var notice = chat?.modelNotice;
  if (!notice) return blocked;
  notice.hidden = !blocked;
  var text = notice.querySelector('.cr-model-notice-text');
  var action = notice.querySelector('.cr-model-notice-action');
  if (action) action.onclick = openModelList;
  if (text) {
    var label = modality === 'embedding' ? 'an embedding' : 'a decision';
    var message = blocked ? model + ' is ' + label + ' model and cannot reply in chat.' : '';
    if (media) message = 'Plan needs a chat model. Switch to Act to generate media.';
    if (blocked && attempted) message += ' Nothing was sent. Your draft is unchanged.';
    if (text.textContent !== message) text.textContent = message;
  }
  return blocked;
}
