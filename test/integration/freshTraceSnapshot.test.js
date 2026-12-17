// ==========================================
// VERIFY SAME LENGTH TRACE CHANGES AFTER RELOAD
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as et from '../../src/extension/execution/executionTrace.js';

async function checkFreshness() {
  var dir = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-fresh-'));
  var id = 'fresh';
  var options = { disableFallbackDirs: true };
  try {
    et.startRun(id, 'fixture', 'query', {}, 'model', 'provider');
    et.recordToolCall(id, 1, { id: 'a', toolName: 'fixture', rawResult: { content: 'one' } });
    et.finishRun(id, 'completed');
    await et.saveTraceToDisk(dir, id, options);
    var record = et.getTraces(id)[0];
    record.steps[0].toolCalls[0].rawResult.content = 'two';
    var file = await et.saveTraceToDisk(dir, id, options);
    var disk = JSON.parse(await fs.readFile(file, 'utf8'));
    at.equal(disk[0].steps[0].toolCalls[0].rawResult.content, 'two');
  } finally {
    et.clearTraces(id);
    await fs.rm(dir, { recursive: true, force: true });
  }
}
ts.test('trace serialization observes changes with unchanged timing and length', checkFreshness);
