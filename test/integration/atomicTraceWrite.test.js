// ==========================================
// PRESERVE THE PREVIOUS TRACE WHEN RENAME IS BLOCKED
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as mo from 'node:module';
import * as rf from '../../src/extension/repository/traces/traceFileRepo.js';

// Simulate a failed filesystem rename without changing any real trace storage.
async function verifyBlockedRename(context) {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'trace-rename-'));
  var file = pa.join(root, 'trace_fixture.json');
  var original = '[{"id":"existing","steps":[]}]';
  async function rejectRename() {
    throw Object.assign(new Error('blocked'), { code: 'EXDEV' });
  }
  try {
    await fs.writeFile(file, original);
    context.mock.method(fs.default, 'rename', rejectRename);
    mo.syncBuiltinESMExports();
    await at.rejects(rf.atomicWriteTraceJson(file, '[]'), { code: 'EXDEV' });
    at.equal(await fs.readFile(file, 'utf8'), original);
    at.deepEqual(await fs.readdir(root), ['trace_fixture.json']);
  } finally {
    context.mock.restoreAll();
    mo.syncBuiltinESMExports();
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('blocked replacement leaves the previous trace byte-identical', verifyBlockedRename);
