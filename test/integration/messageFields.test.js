// ==========================================
// LARGE STRUCTURED MESSAGE ROUND TRIP
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';

// Rebuild the index from disk before comparing the actual rehydrated messages.
async function verifyLargeFields() {
  var dir = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-fields-'));
  try {
    var long = '  text\n\u03bb'.repeat(12000);
    var calls = [{ id: 'c', type: 'function', thoughtSignature: 'sig', function: { name: 'search', arguments: JSON.stringify({ long }) } }];
    var messages = [
      { role: 'user', seq: 1, msgId: 'u', content: long, images: [long] },
      { role: 'assistant', seq: 2, msgId: 'a', content: long, thinking: long, thinkingKey: 'reasoning_content', reasoning_content: long, tool_calls: calls },
      { role: 'tool', seq: 3, msgId: 't', content: 'ok', tool_call_id: 'c', tool_name: 'search', result: { output: long, nested: { screenshot: long, diff: long }, value: false, code: 0 } }
    ];
    await js.writeFullJsonlConversation(dir, { id: 'roundtrip', messages });
    var disk = await fs.readFile(pa.join(dir, 'roundtrip.jsonl'), 'utf8');
    at.ok(disk.length < 8192);
    at.ok(JSON.parse(disk.trim().split('\n')[2]).fieldRefs.result.hash);
    await js.rebuildJsonlIndexFromDisk(dir, 'roundtrip');
    var restored = await js.readFullJsonlConversation(dir, 'roundtrip');
    at.deepEqual(restored.messages, messages);
    var windowed = await js.readJsonlWindow(dir, 'roundtrip', {});
    at.deepEqual(windowed.conversation.messages, messages);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
ts.test('large prompt, response, reasoning, image and tool data', verifyLargeFields);
