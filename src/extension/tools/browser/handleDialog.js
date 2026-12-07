// ==========================================
// HANDLE BROWSER DIALOG TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';

// Accept or dismiss an active browser alert/confirm/prompt dialog
export async function* handleDialogTool(args) {
  var action = args && args.action ? String(args.action).trim() : 'accept';
  var promptText = args && args.promptText ? String(args.promptText) : '';

  yield { type: 'action', action: 'Handling browser dialog: ' + action };

  try {
    var result = await browserHandleDialog(action, promptText, args && args.pageId);
    yield {
      type: 'result',
      result: result.message
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to handle dialog: ' + err.message };
  }
}

async function browserHandleDialog(action, promptText, pageId) {
  return await bm.handleDialogAction(action, promptText, pageId);
}
