// ==========================================
// CHECK PROMPT AND TOOL EVIDENCE GUARDS
// ==========================================
import * as at from 'node:assert/strict';
import * as ts from 'node:test';
import * as cd from '../../src/extension/manager/chats/conversationDeltaSync.js';
import * as et from '../../src/extension/manager/chats/repair/enrichToolRecords.js';

function checkEvidence() {
  var prompt = { role: 'user', seq: 1, msgId: 'u', content: 'original' };
  var tool = { role: 'tool', seq: 3, msgId: 't', tool_name: 'lookup', tool_call_id: 'call', result: { message: 'value' } };
  var chat = { id: 'c', messages: [prompt, { role: 'assistant', seq: 2, msgId: 'a',
    tool_calls: [{ id: 'call', function: { name: 'lookup' } }] }, tool] };
  var evidence = new Map([['call', { toolName: 'lookup', args: { query: 'q' }, result: { value: 42 } }]]);
  at.equal(et.enrichToolRecords(chat, evidence), 1);
  at.equal(et.enrichToolRecords(chat, evidence), 0);
  at.equal(tool.rawResult.value, 42);
  for (var patch of [{ ...prompt, content: 'overwrite' }, { ...tool, rawResult: null },
    { ...tool, executionArguments: {} }, { ...tool, result: { message: '' } }]) {
    var result = cd.applyConversationDeltaToRecord(chat, { upsertMessages: [patch] });
    at.equal(result.conflicts.length, 1);
    at.equal(result.conversation.messages[0].content, 'original');
    at.deepEqual(result.conversation.messages[2].executionArguments, { query: 'q' });
  }
}
ts.test('repair is idempotent and incomplete deltas cannot erase evidence', checkEvidence);
