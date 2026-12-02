// webview-shared.js — Shared utilities for the webview context
// Uses window exports because the webview loads this as a classic script.
// Dashboard.js and ChatSpace.js reference these instead of duplicating.
// The canonical implementations live in utils.js (extension host context);
// this file mirrors the subset needed in the sandboxed webview.

function initializeWebviewShared() {
  'use strict';

  /**
   * HTML-escape a string.
   */
  function sharedEsc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Truncate a string to n characters with ellipsis.
   */
  function sharedTruncate(s, n) {
    var str = s == null ? '' : String(s);
    if (typeof n !== 'number' || !isFinite(n) || n < 0) return str;
    return str.length > n ? str.substring(0, n) + '\u2026' : str;
  }

  /**
   * Convert a value to a flat string representation.
   */
  function sharedFlatStr(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v); } catch (_) { return String(v); }
  }

  /**
   * Format a timestamp to a localized time string.
   */
  function sharedFormatTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  /**
   * Strip ANSI escape sequences, shell integration markers, and control
   * characters from terminal output. Keeps only human-readable text.
   * This is the canonical client-side implementation.
   */
  function sharedStripAnsi(text) {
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

  /**
   * Generate a unique identifier for conversations and messages.
   */
  function sharedGenId() {
    return 'cr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
  }

  /**
   * Safely parse JSON with a fallback value.
   */
  function sharedSafeJsonParse(str, fallback) {
    try { return JSON.parse(str); } catch (_) { return fallback; }
  }

  window.sharedEsc = sharedEsc;
  window.sharedTruncate = sharedTruncate;
  window.sharedFlatStr = sharedFlatStr;
  window.sharedFormatTime = sharedFormatTime;
  window.sharedStripAnsi = sharedStripAnsi;
  window.sharedGenId = sharedGenId;
  window.sharedSafeJsonParse = sharedSafeJsonParse;

  console.log('[WEBVIEW SHARED] Utilities loaded');
}

initializeWebviewShared();
