// browserToolsController.js
// Routes incoming VS Code browser tool UI messages to chatBrowserManager.
// Pure functions, traditional function declarations only.

import * as bm from '../../manager/browser/chatBrowserManager.js';

// ==========================================
// BROWSER TOOLS MESSAGE CONTROLLER
// ==========================================

export function handleVscodeBrowserMessage(message) {
  if (!message) return;
  bm.handleBrowserEvent(message);
}
