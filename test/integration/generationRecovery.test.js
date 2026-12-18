// ==========================================
// RECOVER PRIOR GENERATIONS AFTER FORCED PROCESS EXIT
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cp from 'node:child_process';
import * as ur from 'node:url';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';

async function checkRestart() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'recovery-'));
  var dir = pa.join(root, 'chats');
  var script = ur.fileURLToPath(new URL('../helpers/interruptPublication.js', import.meta.url));
  var messages = [
    { role: 'user', msgId: 'a', content: 'original' },
    { role: 'assistant', msgId: 'b', thinking: 'emitted', content: 'answer', tool_calls: [{ id: 'tool', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', msgId: 'c', tool_call_id: 'tool', tool_name: 'read', content: 'x'.repeat(80000) }
  ];
  try {
    await js.writeFullJsonlConversation(dir, { id: 'replay', messages });
    for (var suffix of ['.jsonl', '.idx.json', '.head.json', '.meta.json']) {
      var mode = suffix === '.head.json' ? 'append' : 'full';
      var child = cp.spawnSync(process.execPath, [script, dir, suffix, mode], { encoding: 'utf8', timeout: 20000 });
      at.equal(child.status, 73, child.stderr || child.error?.message);
      await ca.reconcileChatDirectoryMeta({ fsPath: root });
      var restored = await js.readFullJsonlConversation(dir, 'replay');
      at.deepEqual(restored.messages, messages);
    }
  } finally {
    await fs.rm(root, { force: true, recursive: true });
  }
}
ts.test('recover full and append publications after abrupt exit', checkRestart);
