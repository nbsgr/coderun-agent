// ==========================================
// CHECK TRACE PUBLICATION ACROSS INDEPENDENT PROCESSES
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cp from 'node:child_process';
import * as ur from 'node:url';
import * as ut from 'node:util';
import * as cr from 'node:crypto';
import * as et from '../../src/extension/execution/executionTrace.js';

async function verifyWriters() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'trace-process-'));
  var session = cr.randomUUID();
  var script = ur.fileURLToPath(new URL('../helpers/publishTrace.js', import.meta.url));
  var run = ut.promisify(cp.execFile);
  try {
    var pending = [];
    for (var id of ['one', 'two', 'three']) pending.push(run(process.execPath, [script, root, session, id], { timeout: 30000 }));
    await Promise.all(pending);
    var restored = await et.loadTracesFromDisk(root, session);
    var ids = [];
    for (var trace of restored) ids.push(trace.id);
    at.deepEqual(ids.sort(), ['one', 'three', 'two']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('concurrent trace publishers preserve all completed runs', verifyWriters);
