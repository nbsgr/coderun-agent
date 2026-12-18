// ==========================================
// COORDINATE CHAT OPERATIONS WITH CLEAR AND BLOB COLLECTION
// ==========================================
import * as cr from 'node:crypto';
import * as wl from './withConversationLock.js';

// Independent chats can proceed in parallel. Maintenance acquires every lane in order.
export function withChatLane(directory, key, operation) {
  var lane = cr.createHash('sha256').update(key).digest()[0] % 16;
  return wl.withConversationLock(directory, '~lane-' + lane, operation);
}

export function withExclusiveStorage(directory, operation) {
  var lane = 0;
  function acquireNext() {
    if (lane === 16) return operation();
    return wl.withConversationLock(directory, '~lane-' + lane++, acquireNext);
  }
  return acquireNext();
}
