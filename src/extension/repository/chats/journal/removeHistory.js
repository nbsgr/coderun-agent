// ==========================================
// COORDINATE CHAT FILES AND INLINE HISTORY REMOVAL
// ==========================================
import * as cl from './clearStorage.js';
import * as gb from '../locking/storageBarrier.js';
import * as cs from '../conversationStore.js';

// Keep the inline deletion receipts even after switching to offloaded storage.
export async function removeHistory(context, directory, id) {
  var state = context.globalState;
  async function removeLocked() {
    var original = JSON.parse(cs.loadStoredConversations(context));
    var remaining = [];
    var removed = new Set(state?.get?.('coderun_deleted_chats', []) || []);
    var ids = [];
    for (var chat of original) {
      if (id && chat.id !== id) remaining.push(chat);
      else {
        ids.push(chat.id);
        removed.add(chat.id);
      }
    }
    if (id && state?.get?.('coderun_conversations_storage_index')?.mode !== 'file_offloaded') removed.add(id);
    var checkpoints = id ? Object.assign({}, state?.get?.('coderun_compaction_checkpoints')) : {};
    if (id) delete checkpoints[id];
    var updates = { coderun_compaction_checkpoints: checkpoints };
    if (ids.length || !id) updates.coderun_conversations = JSON.stringify(remaining);
    if (removed.size) updates.coderun_deleted_chats = Array.from(removed);
    var previous = new Map();
    async function update() {
      if (!state?.update) return;
      for (var key of Object.keys(updates)) {
        previous.set(key, state.get(key));
        await state.update(key, updates[key]);
      }
    }
    try {
      if (directory) await cl.clearStorage(directory, context, id, update, ids);
      else await update();
    } catch (error) {
      for (var [key, value] of Array.from(previous).reverse()) {
        try {
          await state.update(key, value);
        } catch (restoreError) {
          console.error('[STORAGE] Inline recovery failed', key, restoreError.message);
        }
      }
      throw error;
    }
    return { ok: true };
  }
  return directory ? gb.withExclusiveStorage(directory, removeLocked) : removeLocked();
}
