// ==========================================
// CHECK NESTED DIRECTORY IDENTITY BEFORE REMOVAL
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as vt from '../../src/extension/tools/shared/verifyCanonicalTarget.js';
import * as rt from '../../src/extension/tools/shared/removeVerifiedTarget.js';

async function verifyDescendants() {
  var dir = await fs.realpath(await fs.mkdtemp(pa.join(os.tmpdir(), 'descendants-')));
  var child = pa.join(dir, 'sub');
  var file = pa.join(child, 'nested');
  try {
    await fs.mkdir(child);
    await fs.writeFile(file, 'before');
    var expected = vt.verifyCanonicalTarget(dir);
    var records = new Map([[child, vt.verifyCanonicalTarget(child)], [file, vt.verifyCanonicalTarget(file)]]);
    await fs.writeFile(file, 'after checkpoint');
    await at.rejects(rt.removeVerifiedTarget(dir, expected, true, records), /changed/);
    at.equal(await fs.readFile(file, 'utf8'), 'after checkpoint');
    records.set(file, vt.verifyCanonicalTarget(file));
    await rt.removeVerifiedTarget(dir, expected, true, records);
    await at.rejects(fs.stat(dir), { code: 'ENOENT' });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
ts.test('nested checkpoint changes prevent recursive removal', verifyDescendants);
