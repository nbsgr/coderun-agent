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
  hl.loadHistory(chat, chat.msgList, chat.conversation.messages);
  cx.scrollBottom(chat.msgList, true);
}
