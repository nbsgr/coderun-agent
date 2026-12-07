// ==========================================
// KEYBINDINGS PERSISTENCE REPOSITORY
// ==========================================

var KEYBINDINGS_KEY = 'coderun_keybindings';

// Read persisted keybindings payload from VS Code globalState
export function readStoredKeybindings(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return null;
  }
  try {
    return context.globalState.get(KEYBINDINGS_KEY, null);
  } catch (err) {
    console.warn('[REPO:KEYBINDINGS] Failed to read globalState keybindings:', err ? err.message : err);
    return null;
  }
}

// Write normalized keybindings payload to VS Code globalState
export async function writeStoredKeybindings(context, payload) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function') {
    return false;
  }
  await context.globalState.update(KEYBINDINGS_KEY, payload);
  return true;
}
