// ==========================================
// ENSURE FAILED STREAMS DO NOT DUPLICATE CONTENT
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as gm from '../../src/extension/providers/providerGemini.js';

// Simulate a provider failure after a valid stream prefix.
async function verifyFallback() {
  var original = globalThis.fetch;
  var requests = 0;
  async function fakeFetch() {
    requests++;
    var data = { choices: [{ delta: { content: 'Hello' } }] };
    var error = { error: { message: 'dropped' } };
    return new Response('data: ' + JSON.stringify(data) + '\n\ndata: ' + JSON.stringify(error) + '\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  }
  globalThis.fetch = fakeFetch;
  try {
    var stream = gm.chat({ model: 'fixture', apiKey: 'fixture' }, [{ role: 'user', content: 'hi' }], []);
    at.equal((await stream.next()).value.content, 'Hello');
    await at.rejects(stream.next(), /dropped/);
    at.equal(requests, 1);
  } finally {
    globalThis.fetch = original;
  }
}
ts.test('Gemini preserves a partial response without fallback duplication', verifyFallback);
