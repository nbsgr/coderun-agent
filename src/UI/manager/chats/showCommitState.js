// ==========================================
// CONVERSATION WRITE STATUS
// ==========================================

// Update only the active view. A background chat can share the same outer container.
export function showCommitState(chat, state) {
  if (!chat || !chat.S) return;
  chat.S.commitState = state || '';
  if (typeof window === 'undefined' || window._activeChatCtx !== chat) return;
  var container = chat.container;
  var label = container && typeof container.querySelector === 'function'
    ? container.querySelector('.cr-commit-state')
    : null;
  if (label) label.textContent = chat.S.commitState;
}
