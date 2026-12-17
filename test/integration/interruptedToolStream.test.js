// ==========================================
// RESTART WITH INCOMPLETE STREAMED TOOL ARGUMENTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as cp from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as ur from 'node:url';
import * as rs from '../../src/extension/manager/chats/recoverTurnJournals.js';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';

// Reopen a separate writer's journal and verify both persisted history and the UI projection.
async function verifyInterruptedToolStream() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-stream-crash-'));
  var dir = pa.join(root, 'chats');
  var values = { coderun_conversations_storage_index: { mode: 'file_offloaded', version: 2 } };
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  var context = { globalStorageUri: { fsPath: root }, globalState: { get, update } };
  try {
    await js.writeFullJsonlConversation(dir, { id: 'restart', schemaVersion: 4, messages: [
      { role: 'user', kind: 'user', seq: 1, msgId: 'p1', content: '  repeat\n' },
      { role: 'assistant', seq: 2, msgId: 'a1', content: '', tool_calls: [
        { id: 'same', function: { name: 'read_file', arguments: '{}' } }
      ] },
      { role: 'tool', seq: 3, msgId: 't1', tool_call_id: 'same', tool_name: 'read_file', content: 'previous output' }
    ] });
    var fixture = ur.fileURLToPath(new URL('../fixtures/persistence/interruptTurn.js', import.meta.url));
    cp.execFileSync(process.execPath, [fixture, root], { windowsHide: true, timeout: 20000 });
    await rs.recoverTurnJournals(context, cs.saveConversationDeltaOnHost);
    await rs.recoverTurnJournals(context, cs.saveConversationDeltaOnHost);
    var disk = await js.readFullJsonlConversation(dir, 'restart');
    var projected = cs.normalizeConversationsListForWebview(null, context, [disk])[0];
    for (var records of [disk.messages, projected.messages]) {
      at.equal(records.length, 7);
      at.equal(records[2].content, 'previous output');
      at.equal(records[3].content, '  repeat\n');
      at.equal(records[4].thinking, '  reasoning end');
      at.equal(records[4].thinkingKey, 'reasoning_content');
      at.equal(records[4].signatures[0], 'sig');
      at.equal(records[4].content, '  partial response\n');
      var calls = records[4].tool_calls;
      at.equal(calls[0].providerCallId, 'same');
      at.notEqual(calls[0].id, 'same');
      at.equal(calls[0].originalArguments, '{ "file_path": "file');
      at.equal(calls[1].providerCallId, 'second');
      for (var index of [0, 1]) {
        at.equal(records[index + 5].tool_call_id, calls[index].id);
        at.equal(records[index + 5].tool_name, calls[index].function.name);
        at.equal(records[index + 5].result.status, 'interrupted');
      }
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('process exit before tool dispatch retains fragmented calls without execution', verifyInterruptedToolStream);
