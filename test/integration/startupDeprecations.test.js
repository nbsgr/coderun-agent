// ==========================================
// CHECK STARTUP IMPORTS AND PROVIDER URL HANDLING
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as tm from 'node:timers/promises';

// Observe native warnings in this test process without muting Node diagnostics.
async function checkStartupDeprecations() {
  var warnings = [];
  var previous = globalThis.fetch;
  var requests = 0;
  function collectWarning(warning) {
    if (warning.code === 'DEP0040' || warning.code === 'DEP0169') warnings.push(warning.stack);
  }
  async function offlineModels() {
    requests++;
    return Response.json({ data: [{ id: 'fixture' }], models: [{ name: 'fixture', context_length: 32768 }] });
  }
  process.on('warning', collectWarning);
  globalThis.fetch = offlineModels;
  try {
    // Load the entry point against the VS Code mock. Never invoke activate().
    await import('../../src/extension/main/extension.js');
    var hs = await import('../../src/extension/manager/models/healthService.js');
    for (var provider of ['openai', 'ollama']) {
      var result = await hs.checkProviderHealth(null, {
        provider, baseUrl: 'https://offline.invalid', apiKey: 'fixture'
      }, null, null, { force: true });
      at.equal(result.webviewPayload.online, true, result.webviewPayload.error);
      at.equal(result.webviewPayload.models[0].id, 'fixture');
    }
    at.ok(requests >= 2);
    // Deprecation warnings are delivered on the next turn of the event loop.
    await tm.setImmediate();
    at.deepEqual(warnings, []);
  } finally {
    process.off('warning', collectWarning);
    globalThis.fetch = previous;
  }
}

ts.test('startup imports and provider discovery avoid legacy Node URL APIs', checkStartupDeprecations);
