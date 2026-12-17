// ==========================================
// VERIFY PROVIDER HEALTH LOG PRIVACY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as hs from '../../src/extension/manager/models/healthService.js';

async function checkHealthLogging() {
  var logs = [];
  var previous = { fetch: globalThis.fetch, log: console.log, error: console.error, debug: console.debug, warn: console.warn };
  function captureLog(...parts) {
    logs.push(parts.join(' '));
  }
  async function offlineRequest() {
    throw new Error('Connection to https://example.invalid/accounts/private-id?key=private-key failed');
  }
  try {
    console.debug = captureLog;
    console.warn = captureLog;
    console.log = captureLog;
    console.error = captureLog;
    globalThis.fetch = offlineRequest;
    var result = await hs.checkProviderHealth(null, {
      provider: 'ollama', baseUrl: 'https://example.invalid/accounts/private-id', apiKey: 'private-key'
    }, null, null, { force: true });
    at.equal(result.webviewPayload.online, false);
    at.match(logs.join(' '), /Provider health check failed/);
    at.doesNotMatch(logs.join(' '), /private-id|private-key|Checking health for provider/);
  } finally {
    globalThis.fetch = previous.fetch;
    console.debug = previous.debug;
    console.warn = previous.warn;
    console.log = previous.log;
    console.error = previous.error;
  }
}
ts.test('health checks avoid logging endpoints and raw SDK errors', checkHealthLogging);
