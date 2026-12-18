import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as tools from '../../src/extension/tools/tools.js';
import * as te from '../../src/extension/tools/toolExecutor.js';
import * as dm from '../../src/extension/tools/diffManager.js';
import * as ac from '../../src/extension/manager/agent/accumulateChunkToolCalls.js';

// Include JSON framing and multibyte source characters in the exact byte budget.
function sourceRequest(bytes, suffix) {
  var args = { file_path: 'module.js', content: 'export const label = "世界";\n//' + suffix };
  args.content += 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(args)));
  return JSON.stringify(args);
}

async function largeWrite() {
  tools.registerAllTools();
  var workspace = fs.realpathSync.native(fs.mkdtempSync(pa.join(os.tmpdir(), 'source-write-')));
  var file = pa.join(workspace, 'module.js');
  var approvals = 0;
  var reviews = 0;
  var review;
  function approve() {
    approvals++;
    return true;
  }
  function receive(event) {
    if (event.type === 'request_diff') {
      reviews++;
      review = dm.applyPatch(event.id, workspace, 'source-test');
    }
  }
  async function execute(name, raw) {
    var result = await te.executeSingleToolCall(workspace, 'source-test', 1, receive, approve,
      '', [], { config: { confirmDangerous: true } }, { id: 'write' + approvals, function: { name, arguments: raw } }, 0);
    if (review) at.equal((await review).success, true);
    if (Buffer.byteLength(raw) <= 8388608) at.equal(result.result.success, true, result.result.message);
    return result;
  }
  try {
    var limit = 8 * 1024 * 1024;
    var raw = sourceRequest(limit, 'first');
    var calls = [];
    for (var offset = 0; offset < raw.length; offset += 65536) {
      ac.accumulateChunkToolCalls([{ index: 0, function: { name: 'write_file', arguments: raw.slice(offset, offset + 65536) } }], calls);
    }
    await execute('write_file', calls[0].function.arguments);
    at.equal(fs.readFileSync(file, 'utf8'), JSON.parse(raw).content);
    var excessive = sourceRequest(limit + 1, 'blocked');
    await execute('write_file', excessive);
    at.equal(approvals, 1);
    at.equal(reviews, 1);
    at.equal(fs.readFileSync(file, 'utf8'), JSON.parse(raw).content);
    var updated = sourceRequest(2 * 1024 * 1024, 'replacement');
    await execute('write', updated);
    at.equal(approvals, 2);
    at.equal(reviews, 2);
    at.equal(fs.readFileSync(file, 'utf8') === JSON.parse(updated).content, true);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

ts.test('stream, approve, write and replace a full source file at the serialized limit', largeWrite);
