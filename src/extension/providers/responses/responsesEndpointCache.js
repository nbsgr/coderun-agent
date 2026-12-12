// ==========================================
// RESPONSES ENDPOINT MODE CACHE
// Bounded FIFO cache remembering whether (baseUrl, model) requires /v1/responses
// or /v1/chat/completions with reasoning_effort='none'
// ==========================================

var MAX_ENDPOINT_MODE_ENTRIES = 64;
var _endpointModeCache = new Map();

// Build normalized cache key from baseUrl and model ID
function buildEndpointCacheKey(baseUrl, model) {
  var normUrl = String(baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '').toLowerCase();
  var normModel = String(model || '').trim().toLowerCase();
  if (!normModel) {
    return '';
  }
  return normUrl + '|' + normModel;
}

// Look up cached endpoint mode ('responses' | 'chat_no_reasoning' | '')
export function getCachedEndpointMode(baseUrl, model) {
  var key = buildEndpointCacheKey(baseUrl, model);
  if (!key) {
    return '';
  }
  return _endpointModeCache.get(key) || '';
}

// Record endpoint mode in bounded 64-entry Map (evicting oldest entry FIFO when full)
export function setCachedEndpointMode(baseUrl, model, mode) {
  var key = buildEndpointCacheKey(baseUrl, model);
  if (!key || !mode) {
    return;
  }
  if (_endpointModeCache.has(key)) {
    _endpointModeCache.delete(key);
  }
  _endpointModeCache.set(key, mode);
  if (_endpointModeCache.size > MAX_ENDPOINT_MODE_ENTRIES) {
    var oldestKey = _endpointModeCache.keys().next().value;
    _endpointModeCache.delete(oldestKey);
  }
}

// Clear cached endpoint modes (used in unit tests and configuration resets)
export function clearEndpointModeCache() {
  _endpointModeCache.clear();
}
