// browserController.js
// Pure controller routing integrated VS Code browser open and state requests.
// Pure functions, traditional function declarations only.

import * as bm from '../../manager/vscodeBrowserToolsManager.js';

// ==========================================
// INTEGRATED BROWSER CONTROLLER
// ==========================================

export async function handleOpenBrowser(message, postMessageFn) {
  var url = message && message.url ? String(message.url).trim() : 'about:blank';
  try {
    var res = await bm.openPage(url);
    if (typeof postMessageFn === 'function') {
      postMessageFn({
        type: 'vscodeBrowserState',
        success: true,
        url: res.url,
        title: res.title
      });
    }
  } catch (err) {
    if (typeof postMessageFn === 'function') {
      postMessageFn({
        type: 'vscodeBrowserState',
        success: false,
        error: err.message || String(err)
      });
    }
  }
}

export async function handleGetBrowserState(message, postMessageFn) {
  if (typeof postMessageFn === 'function') {
    postMessageFn({
      type: 'vscodeBrowserState',
      isOpen: bm.isBrowserOpen(),
      url: bm.getCurrentUrl()
    });
  }
}
