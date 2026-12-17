// ==========================================
// MERGE HOST TURN EVENTS WITHOUT REPLACING UNLOADED HISTORY
// ==========================================

import * as cv from '../dashboard/conversationStore.js';
import * as hl from './chatHistoryLoader.js';
import * as cx from './chatContextState.js';

// Sync host turn deltas into the store and optionally refresh mounted DOM transcript
export function applyTurnDelta(chat, event, opts) {
  if (!event || !event.conversationId) return;
  var targetConv = chat && chat.conversation ? chat.conversation : null;
  if (targetConv && targetConv.id !== event.conversationId) return;
  var merged = cv.applyHostTurnDeltaToStore(event.conversationId, event, targetConv);
  if (!merged.updated || !opts || !opts.renderDom || !chat || !chat.msgList || !chat.conversation) {
    return;
  }
  if (chat.S && chat.S.isStreaming) return;
  var list = chat.msgList;
  var position = list.scrollTop;
  var following = list.scrollHeight - position - list.clientHeight < 40;
  hl.loadHistory(chat, list, chat.conversation.messages);
  if (following) cx.scrollBottom(list, true);
  else list.scrollTop = position;
}
