// ==========================================
// SIMULATE PROCESS EXIT BETWEEN CHAT PUBLICATION STEPS
// ==========================================
import * as fs from 'node:fs/promises';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ds from '../../src/extension/manager/chats/conversationDeltaSync.js';

var directory = process.argv[2];
var stopAfter = process.argv[3];
var rename = fs.default.rename;
async function crashAtBoundary(from, to) {
  await rename(from, to);
  if (to.endsWith(stopAfter)) process.exit(73);
}
fs.default.rename = crashAtBoundary;
var chat = await js.readFullJsonlConversation(directory, 'replay');
var row = { role: 'user', msgId: 'new', content: 'uncommitted' };
if (process.argv[4] === 'append') {
  await js.applyDeltaToJsonlConversation(directory, chat.id, { upsertMessages: [row] }, ds.applyConversationDeltaToRecord);
} else {
  chat.messages.push(row);
  await js.writeFullJsonlConversation(directory, chat);
}
