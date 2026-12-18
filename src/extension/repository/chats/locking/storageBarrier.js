// ==========================================
// COORDINATE CHAT OPERATIONS WITH CLEAR AND BLOB COLLECTION
// ==========================================
import * as cr from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as rr from '../journal/recoverRemoval.js';
import * as wl from './withConversationLock.js';

// Independent chats can proceed in parallel. Maintenance acquires every lane in order.
export async function withChatLane(directory, key, operation) {
  var lane = cr.createHash('sha256').update(key).digest()[0] % 16;
  var retry = Symbol();
  async function inspectBatch() {
    try {
      await fs.access(pa.join(directory, '.pending-removal'));
    } catch (error) {
      if (error.code === 'ENOENT') return operation();
      throw error;
    }
    return retry;
  }
  // Release the lane before requesting exclusive recovery.
  var result = await wl.withConversationLock(directory, '~lane-' + lane, inspectBatch);
  if (result !== retry) return result;
  await withExclusiveStorage(directory, recoveryComplete);
  return withChatLane(directory, key, operation);
}

export function withExclusiveStorage(directory, operation) {
  var lane = 0;
  async function acquireNext() {
    if (lane === 16) {
      await rr.recoverRemoval(directory);
      return operation();
    }
    return wl.withConversationLock(directory, '~lane-' + lane++, acquireNext);
  }
  return acquireNext();
}

function recoveryComplete() { return true; }
