// ==========================================
// VERIFY REAL CHILD LOOP AND JOURNAL FINALIZATION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as sm from '../../src/extension/agents/subagents/subagentManager.js';
import * as ar from '../../src/extension/agents/orchestration/agent.js';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as re from '../../src/extension/repository/chats/journal/readTurnEvents.js';

// Supply only the model response. The child loop, trace state and journal are real.
async function checkLoopCompletion() {
  var parent = 'offline-parent';
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'child-run-'));
  var previous = globalThis.fetch;
  var journal = await oj.openTurnJournal({ globalStorageUri: { fsPath: root } }, parent, 'offline-child');
  var completions = 0;
  var finalTraces = 0;
  var record;
  async function provider() {
    var delta = { content: 'child answer', reasoning_content: 'child reasoning' };
    var chunk = JSON.stringify({ choices: [{ index: 0, delta }] });
    return new Response('data: ' + chunk + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  function sendEvent(event) {
    if (event.type === 'subagent_completed') completions++;
    if (event.type === 'trace_updated' && event.trace.completedAt) finalTraces++;
  }
  var home = process.env.HOME;
  var profile = process.env.USERPROFILE;
  process.env.HOME = root;
  process.env.USERPROFILE = root;
  globalThis.fetch = provider;
  try {
    record = sm.spawnSubagent({ id: 'worker', task: 'Offline review', parentSessionId: parent }, {
      agentRunner: ar.runAgent, workspace: root, journal, sendEvent,
      config: { provider: 'ollama', model: 'fixture', baseUrl: 'https://offline.invalid', contextWindow: 32768 }
    });
    var result = await record.promise;
    at.equal(result.status, 'completed', result.failure?.message);
    at.equal(result.content, 'child answer');
    at.equal(completions, 1);
    at.equal(finalTraces, 1);
    at.equal(record.trace.status, 'completed');
    var transitions = 0;
    for (var change of record.trace.transitions) {
      if (change.to === 'completed') transitions++;
    }
    at.equal(transitions, 1);
    await journal.flush();
    var results = 0;
    for await (var event of re.readTurnEvents(journal.file)) {
      if (event.type !== 'child_result') continue;
      results++;
      at.equal(event.payload.sessionId, record.sessionId);
      at.equal(event.payload.loopResult.content, 'child answer');
      at.equal(event.payload.loopResult.thinking, 'child reasoning');
    }
    at.equal(results, 1);
  } finally {
    globalThis.fetch = previous;
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    if (profile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = profile;
    sm.disposeSubagents(parent);
    await journal.close(false);
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('real child loop publishes one terminal transition, trace, event and journal result', checkLoopCompletion);
