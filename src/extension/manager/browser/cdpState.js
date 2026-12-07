// cdpState.js
// Holds shared CDP browser runtime state, URL validation, JSON parsing, and active page queries.
// Pure functions, traditional function declarations only.

// ==========================================
// CDP BROWSER RUNTIME STATE & QUERIES
// ==========================================

var cdpState = {
  browserProc: null,
  browserPort: 0,
  tempUserDir: null,
  pages: {},
  activePageId: null
};

export function getCdpState() {
  return cdpState;
}

export function sleep(ms) {
  function sleepPromise(resolve) {
    function onTimer() {
      resolve();
    }
    setTimeout(onTimer, ms);
  }
  return new Promise(sleepPromise);
}

export function safeJsonParse(rawStr, fallback) {
  if (!rawStr || typeof rawStr !== 'string') return fallback;
  try {
    return JSON.parse(rawStr);
  } catch (err) {
    console.debug('[CDP BROWSER] JSON parse fallback:', err ? err.message : err);
    return fallback;
  }
}

export function isAllowedBrowserUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  var trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed === 'about:blank') return true;
  var lower = trimmed.toLowerCase();
  return lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('file://');
}

export function getActivePageId() {
  return cdpState.activePageId;
}

export function getCurrentUrl() {
  if (cdpState.activePageId && cdpState.pages[cdpState.activePageId]) {
    return cdpState.pages[cdpState.activePageId].url || '';
  }
  return '';
}

export function isBrowserOpen() {
  return Boolean(cdpState.activePageId && cdpState.pages[cdpState.activePageId] && cdpState.browserProc);
}

export function getPageStateOrThrow(pageId) {
  var targetId = pageId || cdpState.activePageId;
  if (!targetId || !cdpState.pages[targetId]) {
    throw new Error('No active browser page. Call openBrowserPage first.');
  }
  return cdpState.pages[targetId];
}
