// ==========================================
// PUBLISH VERIFIED OFFLINE REPAIRS
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as ut from 'node:util';
import * as cr from 'node:crypto';
import * as bh from './backupHistory.js';
import * as rc from './readRepairChat.js';
import * as ak from '../resolveConversationKey.js';
import * as ca from '../conversationStorageAdapter.js';

// Check the source immediately before publication and verify again through normal readers.
export async function installHistory(root, backup, changes) {
  for (var change of changes) {
    var prefix = change.id ? pa.join('chats', await ak.resolveConversationKey(change.id, pa.join(root, 'chats')) + '.') : change.relative;
    for (var [file, hash] of Object.entries(backup.hashes)) {
      if (file.startsWith(prefix) && hash !== await bh.digest(pa.join(root, file))) throw new Error('Source changed ' + file);
    }
    if (change.id) {
      var current = await rc.readRepairChat(root, change.id);
      if (!ut.isDeepStrictEqual(current, change.before)) throw new Error('Chat changed before repair');
      var result = await ca.saveConversationFileAtomic(pa.join(root, 'chats'), change.after);
      if (!result.ok) throw new Error('Repair write failed');
      var loaded = await rc.readRepairChat(root, change.id);
      if (!ut.isDeepStrictEqual(loaded, change.after)) throw new Error('Chat verification failed ' + change.id);
    } else {
      var target = pa.join(root, change.relative);
      var temp = target + '.' + cr.randomUUID() + '.tmp';
      var serialized = JSON.stringify(change.after);
      await fs.writeFile(temp, serialized, { flag: 'wx' });
      if (await fs.readFile(temp, 'utf8') !== serialized || await bh.digest(target) !== backup.hashes[change.relative]) {
        throw new Error('Trace changed before repair');
      }
      await fs.rename(temp, target);
      if (await fs.readFile(target, 'utf8') !== serialized) throw new Error('Trace verification failed');
    }
  }
}
