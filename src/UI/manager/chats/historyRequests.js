// Match each reply to the exact chat window that requested it.
import * as pu from '../dashboard/pendingMutations.js';

var requests = new WeakMap();

function release(request) {
  clearTimeout(request.timer);
  request.slots[request.key] = null;
  request.state[request.key] = false;
}

// A jump supersedes ordinary forward paging. Retire the previous token before posting.
export function requestHistory(chat, state, payload, resume) {
  var conv = chat.conversation;
  var key = payload.type === 'requestOlderConversationTurns' ? 'pendingOlder' : 'pendingNewer';
  var slots = requests.get(conv) || {};
  requests.set(conv, slots);
  var previous = slots[key];
  if (previous?.resume && previous.state === state && payload.jumpToLatest && !resume) return false;
  if (previous && previous.state === state && !payload.jumpToLatest) return false;
  if (previous) release(previous);
  if (payload.jumpToLatest && slots.pendingOlder) release(slots.pendingOlder);
  if (slots.pendingNewer?.payload.jumpToLatest) return false;
  payload.requestId = globalThis.crypto.randomUUID();
  var request = { slots, key, state, payload, chat, resume, messages: conv.messages, count: conv.messages?.length, revision: Number(conv.revision) || 0 };
  slots[key] = request;
  state[key] = true;
  function fail() {
    if (slots[key] !== request) return;
    release(request);
    if (chat._slidingWin === state && window._activeChatCtx === chat) {
      window.webviewAlert?.('History could not be loaded. Please retry.');
    }
  }
  request.timer = setTimeout(fail, 30000);
  request.timer.unref?.();
  try {
    window.VSCODE_API.postMessage(payload);
    return true;
  } catch (error) {
    fail();
    console.error('[CHAT] History request failed', error);
    return false;
  }
}

// Retire only the matching request. Never let an old reply clear a newer request.
export function acceptHistory(conv, message, key) {
  var request = requests.get(conv)?.[key];
  if (!request || request.payload.requestId !== message.requestId) return null;
  release(request);
  var chat = request.chat;
  if (chat._slidingWin !== request.state || conv.isSummaryOnly || chat.conversation !== conv ||
      (window._activeChatCtx && window._activeChatCtx !== chat)) return null;
  var older = key === 'pendingOlder';
  var boundary = older ? conv.windowStartSeq : conv.windowEndSeq;
  var expected = older ? request.payload.beforeSeq : request.payload.afterSeq;
  var revision = Number(conv.revision) || 0;
  if (message.error || request.messages !== conv.messages || request.count !== conv.messages?.length || pu.hasDraft(conv.id) || chat.S?.isStreaming ||
      !Number.isInteger(message.revision) || message.revision < revision || revision !== request.revision ||
      (boundary || 0) !== expected || Boolean(message.jumpToLatest) !== Boolean(request.payload.jumpToLatest) ||
      !Array.isArray(older ? message.olderMessages : message.newerMessages) ||
      (message.jumpToLatest && (message.hasMoreNewer || !message.newerMessages.length))) {
    if (message.error || request.resume) window.webviewAlert?.(message.error || 'History changed. Retry after saving or reloading.');
    return null;
  }
  conv.revision = message.revision;
  return request;
}
