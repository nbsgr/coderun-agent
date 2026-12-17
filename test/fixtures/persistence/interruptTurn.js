// ==========================================
// EXIT AFTER A VERIFIED TOOL STREAM WRITE
// ==========================================
import * as cr from 'node:crypto';
import * as oj from '../../../src/extension/repository/chats/journal/openTurnJournal.js';

// End this child process before any tool batch or history snapshot is created.
async function interruptTurn(root) {
  var sessionId = 'restart';
  var writer = await oj.openTurnJournal({ globalStorageUri: { fsPath: root } }, sessionId, cr.randomUUID());
  writer.record('prompt', { role: 'user', kind: 'user', msgId: 'p2', content: '  repeat\n' });
  writer.record('chunk', { sessionId, iteration: 1, chunk: {
    thinking: '  reasoning ', thinkingKey: 'reasoning_content', signature: 'sig',
    tool_calls: [{ index: 0, id: 'same', function: { name: 'read_file', arguments: '{ "file_' } }]
  } });
  writer.record('chunk', { sessionId, iteration: 1, chunk: {
    thinking: 'end', content: '  partial response\n',
    tool_calls: [{ index: 0, id: null, function: { arguments: 'path": "file' } },
      { index: 1, id: 'second', function: { name: 'list_files', arguments: '{}' } }]
  } });
  await writer.flush();
  // Intentional abrupt shutdown in this fixture only. No normal close or recovery.
  process.exit(0);
}
await interruptTurn(process.argv[2]);
