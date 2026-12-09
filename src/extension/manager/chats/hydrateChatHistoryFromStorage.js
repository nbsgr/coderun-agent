// ==========================================
// HOST CHAT HISTORY STORAGE HYDRATOR
// ==========================================

import * as cs from '../../repository/chats/conversationStore.js';
import * as ps from './preserveStoredConversations.js';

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
  } catch (hydrateErr) {
    console.debug('[CHAT] Host history hydration skipped:', hydrateErr ? hydrateErr.message : hydrateErr);
  }
  return rawHistory;
}
