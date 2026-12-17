// healthCache.js
// Manages provider connectivity health check cache keys, TTL, and coalescing state.
// Pure functions, traditional function declarations only.

import * as crypto from 'node:crypto';

// ==========================================
// HEALTH CHECK CACHE & IN-FLIGHT COALESCING
// ==========================================

export var HEALTH_CACHE_TTL_MS = 30000;

var healthCacheByKey = {};
var inFlightHealthByKey = {};
var activeRefreshPromise = null;

function hashApiKey(apiKey) {
  if (!apiKey) {
    return 'none';
  }
  return crypto.createHash('sha256').update(String(apiKey)).digest('hex').slice(0, 12);
}

export function buildHealthCacheKey(cfg) {
  var prov = String((cfg && cfg.provider) || '');
  var url = String((cfg && cfg.baseUrl) || '').replace(/\/+$/, '');
  var apiType = String((cfg && cfg.apiType) || '');
  var keyHash = hashApiKey(cfg && cfg.apiKey);
  return prov + '|' + url + '|' + apiType + '|' + keyHash + '|' + JSON.stringify(cfg?.model || '');
}

export function getCachedHealth(cacheKey) {
  var cached = healthCacheByKey[cacheKey];
  if (cached && (Date.now() - cached.timestamp) < HEALTH_CACHE_TTL_MS) {
    return cached.result;
  }
  return null;
}

export function setCachedHealth(cacheKey, result) {
  healthCacheByKey[cacheKey] = {
    timestamp: Date.now(),
    result: result
  };
}

export function deleteCachedHealth(cacheKey) {
  delete healthCacheByKey[cacheKey];
}

export function getInFlightHealth(cacheKey) {
  return inFlightHealthByKey[cacheKey] || null;
}

export function setInFlightHealth(cacheKey, promise) {
  inFlightHealthByKey[cacheKey] = promise;
}

export function clearInFlightHealth(cacheKey) {
  delete inFlightHealthByKey[cacheKey];
}

export function getActiveRefreshPromise() {
  return activeRefreshPromise;
}

export function setActiveRefreshPromise(promise) {
  activeRefreshPromise = promise;
}

export function invalidateHealthCache(providerName) {
  // Invalidate ownership too, so stale responses cannot repopulate cleared entries.
  for (var key of Object.keys(inFlightHealthByKey)) {
    if (!providerName || key.startsWith(providerName + '|')) delete inFlightHealthByKey[key];
  }
  if (!providerName) {
    healthCacheByKey = {};
    return;
  }
  var keys = Object.keys(healthCacheByKey);
  var prefix = String(providerName) + '|';
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf(prefix) === 0) {
      delete healthCacheByKey[keys[i]];
    }
  }
}
