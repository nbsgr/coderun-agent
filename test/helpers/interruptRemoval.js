// ==========================================
// SIMULATE PROCESS EXIT DURING CLEAR ALL
// ==========================================
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';

// The update is reached after unlinking all payloads and before committing the batch.
function get(key, fallback) { return fallback; }
function update() { process.exit(73); }
await ca.clearAllOffloadedConversationFiles({
  globalStorageUri: { fsPath: process.argv[2] }, globalState: { get, update }
});
