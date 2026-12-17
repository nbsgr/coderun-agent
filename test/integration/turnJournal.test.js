// ==========================================
// HOST JOURNAL COMMIT AND INTERRUPTION TESTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as lj from '../../src/extension/repository/chats/journal/listTurnJournals.js';
import * as rj from '../../src/extension/manager/chats/recoverTurnJournals.js';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';

// Verify idempotent recovery of exact original text after a simulated stopped process.
async function verifyInterruptedTurn() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-journal-'));
  var values = {};
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  var context = { globalStorageUri: { fsPath: root }, globalState: { get, update } };
  var writer = await oj.openTurnJournal(context, 'one', cr.randomUUID());
  try {
    var original = '  [SYSTEM RUNTIME NOTICE: user text]\n\u03bb  ';
    writer.record('prompt', { role: 'user', kind: 'user', msgId: 'p', content: original });
    writer.record('chunk', { iteration: 1, sessionId: 'one', chunk: { thinking: 'think ', thinkingKey: 'reasoning_content' } });
    writer.record('chunk', { iteration: 1, sessionId: 'one', chunk: { content: 'text\n' } });
    await writer.flush();
    at.equal((await lj.listTurnJournals(context)).length, 0);
    await writer.close(false);
    at.equal((await lj.listTurnJournals(context)).length, 1);
    var receipt = await rj.recoverTurnJournals(context, cs.saveConversationDeltaOnHost, writer.file);
    at.equal(receipt.revision, JSON.parse(values.coderun_conversations)[0].revision);
    at.ok(receipt.revision > 0);
    at.equal(receipt.totalMessageCount, 2);
    await rj.recoverTurnJournals(context, cs.saveConversationDeltaOnHost);
    var messages = JSON.parse(values.coderun_conversations)[0].messages;
    at.equal(messages.length, 2);
    at.equal(messages[0].content, original);
    at.equal(messages[1].thinking, 'think ');
    at.equal(messages[1].content, 'text\n');
    at.equal(messages[1].status, 'interrupted');
    await cs.deleteConversationOnHost(context, 'one');
    at.deepEqual(await fs.readdir(pa.join(root, 'chats', 'journal')), []);
  } finally {
    await writer.close(false);
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('durable prompt and partial assistant replay', verifyInterruptedTurn);
