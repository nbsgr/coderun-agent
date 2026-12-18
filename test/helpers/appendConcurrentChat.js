// ==========================================
// SIMULATE A SEPARATE CHAT WRITER
// ==========================================
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ds from '../../src/extension/manager/chats/conversationDeltaSync.js';

var directory = process.argv[2];
var writer = process.argv[3];
for (var index = 0; index < 4; index++) {
  var id = writer + '-' + index;
  var delta = {
    baseRevision: 0,
    mutationId: id,
    upsertMessages: [{ msgId: id, role: 'user', content: id }]
  };
  await js.applyDeltaToJsonlConversation(directory, 'shared', delta, ds.applyConversationDeltaToRecord);
}
