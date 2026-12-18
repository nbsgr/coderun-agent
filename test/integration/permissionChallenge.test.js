// ==========================================
// MATCH APPROVALS TO INDIVIDUAL REQUESTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as pm from '../../src/extension/tools/permissions.js';
import * as pc from '../../src/extension/manager/permissions/permissionCoordinator.js';
import * as ui from '../../src/UI/manager/permissions/permissionCardRenderer.js';

async function verifyChallenge() {
  var events = [];
  function postMessage(message) {
    events.push(message.event);
    return Promise.resolve(true);
  }
  var view = { postMessage };
  var previous = globalThis.window;
  try {
    var first = pc.handleAskPermission(view, 'read_file', { path: 'a' }, 'same', 'one');
    var replacement = pc.handleAskPermission(view, 'read_file', { path: 'b' }, 'same', 'one');
    var sibling = pc.handleAskPermission(view, 'read_file', { path: 'c' }, 'same', 'two');
    at.equal(await first, false);
    at.notEqual(events[0].requestId, events[1].requestId);
    at.equal(pm.resolvePermission('same', true, { requestId: events[0].requestId }, 'one'), false);
    at.equal(pm.resolvePermission('same', true, { requestId: events[1].requestId }, 'two'), false);
    var chat = { convId: 'parent', permissionQueue: [] };
    for (var event of events) {
      ui.appendPermissionRequestBlock(chat, null, event.tool, event.arguments, event.id, event.sessionId, event.requestId);
    }
    at.equal(chat.permissionQueue.length, 2);
    globalThis.window = { VSCODE_API: { postMessage: respond } };
    function respond(message) { pc.resolvePermissionDecision(message); }
    ui.resolvePermissionItem(chat, events[2].requestId, 'deny');
    ui.resolvePermissionItem(chat, events[1].requestId, 'allow');
    at.deepEqual(await Promise.all([replacement, sibling]), [true, false]);
  } finally {
    globalThis.window = previous;
    pm.cancelAllPending();
  }
}
ts.test('replacement prompts and sibling cards require their own challenge', { timeout: 5000 }, verifyChallenge);
