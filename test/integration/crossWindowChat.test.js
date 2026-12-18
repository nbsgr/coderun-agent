// ==========================================
// VERIFY CROSS PROCESS CHAT PERSISTENCE
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cp from 'node:child_process';
import * as ut from 'node:util';
import * as ur from 'node:url';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';

async function verifyWriters() {
  var dir = await fs.mkdtemp(pa.join(os.tmpdir(), 'chat-writers-'));
  var script = ur.fileURLToPath(new URL('../helpers/appendConcurrentChat.js', import.meta.url));
  var execute = ut.promisify(cp.execFile);
  try {
    await js.writeFullJsonlConversation(dir, { id: 'shared', messages: [] });
    var runs = await Promise.allSettled([
      execute(process.execPath, [script, dir, 'a'], { timeout: 45000 }),
      execute(process.execPath, [script, dir, 'b'], { timeout: 45000 })
    ]);
    for (var run of runs) if (run.status === 'rejected') throw run.reason;
    var restored = await js.readFullJsonlConversation(dir, 'shared');
    at.equal(restored.revision, 8);
    var prompts = [];
    for (var row of restored.messages) prompts.push(row.content);
    at.deepEqual(prompts.sort(), ['a-0', 'a-1', 'a-2', 'a-3', 'b-0', 'b-1', 'b-2', 'b-3']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
ts.test('independent processes preserve every concurrent prompt after restart', verifyWriters);
