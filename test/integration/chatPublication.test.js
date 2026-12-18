// ==========================================
// FAILED ATOMIC CHAT PUBLICATION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';

async function verifyPublication() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'publication-'));
  var directory = pa.join(root, 'chats');
  var target = pa.join(directory, 'saved.json');
  var staged = target + '.tmp.' + process.pid + '.1';
  var original = fs.default.rename;
  async function lockedRename(from, to) {
    if (to !== target) return await original(from, to);
    throw Object.assign(new Error('locked'), { code: 'EBUSY' });
  }
  try {
    await fs.mkdir(directory);
    await fs.writeFile(target, 'committed');
    await fs.writeFile(staged, 'candidate');
    await ca.sweepStaleChatTempFiles({ fsPath: root });
    fs.default.rename = lockedRename;
    await at.rejects(js.renameAtomicWithRetry(staged, target), { code: 'EBUSY' });
    at.equal(await fs.readFile(target, 'utf8'), 'committed');
    at.equal(await fs.readFile(staged, 'utf8'), 'candidate');
  } finally {
    fs.default.rename = original;
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('exhausted rename retries cannot damage committed chat bytes', verifyPublication);
