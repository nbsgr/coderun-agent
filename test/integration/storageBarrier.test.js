// ==========================================
// CLEAR WAITS FOR ACTIVE WRITERS WITHOUT SERIALIZING UNRELATED CHATS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as tm from 'node:timers/promises';

async function checkBarrier() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'barrier-'));
  var dir = pa.join(root, 'chats');
  var entered = 0;
  var release;
  function reserve(resolve) { release = resolve; }
  var gate = new Promise(reserve);
  async function hold() {
    entered++;
    await gate;
  }
  var first = js.enqueueJsonlOperation('one', hold, dir);
  var second = js.enqueueJsonlOperation('two', hold, dir);
  var clear;
  try {
    for (var attempt = 0; attempt < 100 && entered !== 2; attempt++) await tm.setTimeout(20);
    at.equal(entered, 2);
    var finished = false;
    function completed() { finished = true; }
    clear = ca.clearAllOffloadedConversationFiles({ globalStorageUri: { fsPath: root } }).then(completed);
    await tm.setTimeout(100);
    at.equal(finished, false);
  } finally {
    release();
    await Promise.all([first, second, clear]);
    await fs.rm(root, { recursive: true, force: true });
  }
  at.equal(finished, true);
}
ts.test('clear waits for independent writers on separate lanes', checkBarrier);
