import * as crypto from 'node:crypto';

// A checkpoint can still be saving when another projection starts for this chat.
export function createProgress(sessionId, sendEvent) {
  var id;
  var began = false;
  function started() {
    return began;
  }
  function start() {
    if (id || !sessionId || !sendEvent) return;
    began = true;
    id = crypto.randomUUID();
    sendEvent({ type: 'compactionProgress', conversationId: sessionId, operationId: id, active: true });
  }
  function finish() {
    if (!id) return;
    sendEvent({ type: 'compactionProgress', conversationId: sessionId, operationId: id, active: false });
    id = null;
  }
  return { start, finish, started };
}
