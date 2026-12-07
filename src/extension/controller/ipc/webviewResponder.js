// webviewResponder.js
// Safe IPC response helper for posting payloads to the active VS Code webview.
// Pure functions, traditional function declarations only.

// ==========================================
// SAFE WEBVIEW POST MESSAGE
// ==========================================

export function postWebviewMessage(webview, payload, logTag) {
  if (!webview || typeof webview.postMessage !== 'function') {
    return false;
  }
  try {
    webview.postMessage(payload);
    return true;
  } catch (postErr) {
    console.debug((logTag || '[IPC]') + ' PostMessage skipped:', postErr ? postErr.message : postErr);
    return false;
  }
}
