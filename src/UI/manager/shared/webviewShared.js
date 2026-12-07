// webviewShared.js
// Shared string escaping, formatting, ANSI stripping, and JSON utilities for the webview context.
// Pure functions, traditional function declarations only.

// ==========================================
// WEBVIEW SHARED FORMATTING UTILITIES
// ==========================================

export function sharedEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function sharedTruncate(s, n) {
  var str = s == null ? '' : String(s);
  if (typeof n !== 'number' || !isFinite(n) || n < 0) return str;
  return str.length > n ? str.substring(0, n) + '\u2026' : str;
}

export function sharedFlatStr(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch (err) {
    console.debug('[WEBVIEW SHARED] Stringify notice:', err ? err.message : err);
    return String(v);
  }
}

export function sharedFormatTime(ts) {
  if (!ts) return '';
  var d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function sharedStripAnsi(text) {
  if (!text) return '';
  return String(text)
    .replace(/\x1B\]\d+(?:;[^\x1B]*)*(?:\x1B\\)/g, '')
    .replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1B\][^\x1B]*[\x07\x1B]/g, '')
    .replace(/\x07/g, '')
    .replace(/\x1B[\x5D\x5B][^\x1B]*[\x07\x5C]/g, '')
    .replace(/\x1B[\[\]()][0-9;]*[~A-Za-z]/g, '')
    .replace(/\x1B[\[\]()]/g, '')
    .replace(/\x1B[^\[\]()\s]/g, '')
    .replace(/\]633;/g, '')
    .replace(/\]133;/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export function sharedGenId() {
  return 'cr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
}

export function sharedSafeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch (err) {
    console.debug('[WEBVIEW SHARED] Parse notice:', err ? err.message : err);
    return fallback;
  }
}

export function registerWebviewSharedGlobals() {
  if (typeof window !== 'undefined') {
    window.sharedEsc = sharedEsc;
    window.sharedTruncate = sharedTruncate;
    window.sharedFlatStr = sharedFlatStr;
    window.sharedFormatTime = sharedFormatTime;
    window.sharedStripAnsi = sharedStripAnsi;
    window.sharedGenId = sharedGenId;
    window.sharedSafeJsonParse = sharedSafeJsonParse;
  }
  console.log('[WEBVIEW SHARED] Utilities loaded');
}

registerWebviewSharedGlobals();
