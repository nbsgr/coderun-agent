// ==========================================
// PARALLEL PERMISSIONS AND TRANSPORT ISOLATION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as pm from '../../src/extension/tools/permissions.js';
import * as ps from '../../src/extension/mcp/transport/parseStreamableHttpResponse.js';
import * as pu from '../../src/extension/providers/providerUtils.js';

// Repeated provider IDs must never resolve a sibling chat's request.
async function verifyPermissions() {
  var one = pm.requestPermission('test', {}, 'same', null, 'one');
  var two = pm.requestPermission('test', {}, 'same', null, 'two');
  try {
    at.equal(pm.resolvePermission('same', true, {}, 'one'), true);
    at.equal(pm.resolvePermission('same', false, {}, 'two'), true);
    at.deepEqual(await Promise.all([one, two]), [true, false]);
  } finally {
    pm.cancelAllPending();
  }
}

// Missing response IDs cannot satisfy either HTTP format.
function verifyRpc() {
  var raw = JSON.stringify({ id: 9, result: 'other' });
  at.equal(ps.extractJsonRpcFromHttpResponse(raw, 'application/json', 7), null);
  at.equal(ps.extractJsonRpcFromHttpResponse('data: ' + raw + '\n\n', 'text/event-stream', 7), null);
}

// A blocked iterator must not delay the timeout exception during cleanup.
async function verifyTimeout() {
  var completed = false;
  async function* slowStream() {
    function wait(resolve) { setTimeout(resolve, 250); }
    await new Promise(wait);
    completed = true;
    yield 'late';
  }
  await at.rejects(pu.withStreamTimeout(slowStream(), 10, 10).next(), { code: 'ETIMEDOUT' });
  at.equal(completed, false);
}

ts.test('session scoped permission IDs', verifyPermissions);
ts.test('request identity enforced for HTTP and SSE', verifyRpc);
ts.test('stream timeout reaches caller before iterator cleanup', verifyTimeout);
