// ==========================================
// RECONCILE ONE OFFLOADED CHAT UNDER ITS WRITER LOCK
// ==========================================
import * as tp from '../toolProjection.js';
import * as sq from './checkSequence.js';
import * as ut from 'node:util';
import * as js from '../../../repository/chats/jsonlChatStore.js';
import * as ca from '../../../repository/chats/conversationStorageAdapter.js';
import * as ps from '../preserveStoredConversations.js';
import * as cm from '../conversationSchemaMigrator.js';
import * as wc from '../windowConversationMessages.js';
import * as vs from './verifySnapshot.js';

// Read JSONL once. Compare under the same lock as publication and skip exact retries.
export async function saveSnapshot(context, directory, incoming) {
  function reconcile(existing) {
    incoming = tp.restore(existing, incoming);
    if (existing && ut.isDeepStrictEqual(existing, incoming)) return existing;
    var rows = existing ? ps.preserveStoredConversationToolData([existing], [incoming]) : [incoming];
    var next = wc.stripWindowingRuntimeFields(cm.migrateConversationsPayload(rows)[0]);
    if (existing) vs.verifySnapshot(existing, next);
    return next;
  }
  async function publish() {
    var result = await js.transformFullJsonlConversation(directory, incoming.id, reconcile);
    if (!result.skippedMissing) return result;
    // Legacy records still use their original on-disk format and validation path.
    var legacy = await ca.loadSingleOffloadedConversation(context, incoming.id);
    incoming = tp.restore(legacy, incoming);
    var rows = legacy ? ps.preserveStoredConversationToolData([legacy], [incoming]) : [incoming];
    var record = wc.stripWindowingRuntimeFields(cm.migrateConversationsPayload(rows)[0]);
    if (!legacy) {
      var last = 0;
      for (var message of record.messages || []) last = sq.checkSequence(last, message);
    }
    await ca.saveConversationFileAtomic(directory, record);
    return { updated: true, conversation: record };
  }
  return js.enqueueJsonlOperation(incoming.id, publish, directory);
}
