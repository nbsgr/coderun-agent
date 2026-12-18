// ==========================================
// LOAD A COMPLETE CHAT FOR OFFLINE VERIFICATION
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as ak from '../resolveConversationKey.js';
import * as js from '../jsonlChatStore.js';

// The paged store resolves superseded lines and hydrates large values.
export async function readRepairChat(root, id) {
  var dir = pa.join(root, 'chats');
  if (await js.hasJsonlConversationFiles(dir, id)) return await js.readFullJsonlConversation(dir, id);
  var chat = JSON.parse(await fs.readFile(pa.join(dir, await ak.resolveConversationKey(id, dir) + '.json'), 'utf8'));
  if (chat.id !== id) throw new Error('Chat identity mismatch');
  return chat;
}
