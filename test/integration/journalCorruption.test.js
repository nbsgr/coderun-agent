// ==========================================
// DAMAGED JOURNAL ISOLATION AND TOOL RECOVERY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cr from 'node:crypto';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as rj from '../../src/extension/manager/chats/recoverTurnJournals.js';

// Corrupt the first file in directory order so a fail-fast loop cannot pass.
async function verifyIsolatedRecovery() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'journal-test-'));
  var context = { globalStorageUri: { fsPath: root } };
  var saved = new Map();
  async function save(message) {
    saved.set(message.conversationId, message.delta.upsertMessages);
    return { ok: true };
  }
  try {
    var files = [];
    for (var sessionId of ['alpha', 'beta']) {
      var writer = await oj.openTurnJournal(context, sessionId, cr.randomUUID());
      files.push(writer.file);
      writer.record('prompt', { msgId: 'p', role: 'user', content: sessionId });
      writer.record('chunk', { sessionId, iteration: 1, chunk: { thinking: 'reason', signature: 'sig' } });
      writer.record('tool_calls', { sessionId, iteration: 1, calls: [{ id: 't', function: { name: 'read', arguments: ' {} ' } }] });
      writer.record('permission', { sessionId, tcId: 't', approved: true });
      writer.record('tool_result', { sessionId, tcId: 't', toolName: 'read', result: { content: 'original output' } });
      writer.record('child_prompt', { sessionId: sessionId + '-child', task: 'inspect' });
      writer.record('child_result', { sessionId: sessionId + '-child', status: 'completed' });
      await writer.close(false);
    }
    var broken = files.sort()[0];
    await fs.appendFile(broken, 'partial');
    await at.rejects(rj.recoverTurnJournals(context, save), /verified prefix/);
    at.equal(saved.size, 2);
    for (var records of saved.values()) {
      at.equal(records.length, 3);
      at.equal(records[1].tool_calls[0].function.arguments, ' {} ');
      at.equal(records[1].signatures[0], 'sig');
      at.equal(records[1].permissions[0].approved, true);
      at.equal(records[1].childTurns[0].status, 'completed');
      at.equal(records[2].content, 'original output');
    }
    at.ok((await fs.readFile(broken.replace('.pending', '.damaged'), 'utf8')).endsWith('partial'));
    saved.clear();
    await rj.recoverTurnJournals(context, save);
    at.equal(saved.size, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('verified recovery continues past damaged journals', verifyIsolatedRecovery);
