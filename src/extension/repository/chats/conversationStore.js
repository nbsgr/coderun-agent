// ==========================================
// CONVERSATION STATE REPOSITORY
// ==========================================

var CONVERSATIONS_KEY = 'coderun_conversations';

// Read serialized conversation history from VS Code globalState
export function loadStoredConversations(context) {
  // Return empty JSON list when extension context is unavailable
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return '[]';
  }
  return context.globalState.get(CONVERSATIONS_KEY, '[]') || '[]';
}

// Persist serialized conversation history to VS Code globalState
export async function saveStoredConversations(context, conversations) {
  // Skip write when context or payload is missing
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !conversations) {
    return false;
  }
  await context.globalState.update(CONVERSATIONS_KEY, conversations);
  return true;
}
