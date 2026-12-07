// ==========================================
// BROWSER TOOL SNAPSHOT RESULT HELPER
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';

var MAX_BROWSER_TOOL_OUTPUT_CHARS = 35000;

// Cap browser tool output text within context limits
export function capBrowserResult(text) {
  return bm.capBrowserSnapshotText(String(text || ''), MAX_BROWSER_TOOL_OUTPUT_CHARS);
}
