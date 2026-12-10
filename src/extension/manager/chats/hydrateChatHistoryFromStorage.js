// ==========================================
// HOST CHAT HISTORY STORAGE HYDRATOR
// ==========================================

import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as ps from './preserveStoredConversations.js';

// Merge a single authoritative stored conversation onto outgoing history safely
function applyStoredConversationToHistory(targetConv, conversationId, rawHistory) {
  if (!targetConv || !Array.isArray(targetConv.messages) || targetConv.messages.length === 0) {
    return rawHistory;
  }
  var protectedList = ps.preserveStoredConversationToolData([targetConv], [{
    id: conversationId,
    messages: rawHistory
  }]);
  if (Array.isArray(protectedList) && protectedList[0] && Array.isArray(protectedList[0].messages)) {
    return protectedList[0].messages;
  }
  return rawHistory;
}

// Hydrate outgoing agent history from authoritative VS Code globalState records
export function hydrateHistoryFromStorage(extensionContext, conversationId, rawHistory) {
  if (!extensionContext || !conversationId || !Array.isArray(rawHistory) || rawHistory.length === 0) {
    return rawHistory;
  }

  try {
    var storedRaw = cs.loadStoredConversations(extensionContext);
    var storedList = typeof storedRaw === 'string' ? JSON.parse(storedRaw || '[]') : storedRaw;
    if (!Array.isArray(storedList) || storedList.length === 0) {
      return rawHistory;
    }

    var targetConv = null;
    for (var i = 0; i < storedList.length; i++) {
      if (storedList[i] && storedList[i].id === conversationId) {
        targetConv = storedList[i];
        break;
      }
    }
    return applyStoredConversationToHistory(targetConv, conversationId, rawHistory);
  } catch (hydrateErr) {
    console.debug('[CHAT] Host history hydration skipped:', hydrateErr ? hydrateErr.message : hydrateErr);
  }
  return rawHistory;
}

// Hydrate outgoing agent history asynchronously from per-chat offloaded storage or inline globalState
export async function hydrateHistoryFromStorageAsync(extensionContext, conversationId, rawHistory) {
  if (!extensionContext || !conversationId || !Array.isArray(rawHistory) || rawHistory.length === 0) {
    return rawHistory;
  }
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var offloadedConv = await csa.loadSingleOffloadedConversation(extensionContext, conversationId);
      if (offloadedConv) {
        return applyStoredConversationToHistory(offloadedConv, conversationId, rawHistory);
      }
    }
  } catch (asyncErr) {
    console.debug('[CHAT] Offloaded host history hydration fallback:', asyncErr ? asyncErr.message : asyncErr);
  }
  return hydrateHistoryFromStorage(extensionContext, conversationId, rawHistory);
}
