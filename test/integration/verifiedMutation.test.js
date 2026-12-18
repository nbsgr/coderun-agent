// ==========================================
// PATH REPLACEMENT DURING APPROVAL
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as vt from '../../src/extension/tools/shared/verifyCanonicalTarget.js';
import * as pv from '../../src/extension/tools/shared/publishVerifiedFile.js';
import * as rt from '../../src/extension/tools/shared/removeVerifiedTarget.js';
import * as of from '../../src/extension/tools/shared/openVerifiedFile.js';

async function verifyMutation() {
  var root = await fs.realpath(await fs.mkdtemp(pa.join(os.tmpdir(), 'mutation-')));
  var parent = pa.join(root, 'approved');
  var outside = pa.join(root, 'other');
  var file = pa.join(parent, 'file');
  try {
    await fs.mkdir(parent);
    await fs.mkdir(outside);
    await pv.publishVerifiedFile(file, 'first', null);
    await pv.publishVerifiedFile(file, 'second', vt.verifyCanonicalTarget(file));
    var expected = vt.verifyCanonicalTarget(file);
    await fs.writeFile(pa.join(outside, 'file'), 'protected');
    await fs.rename(parent, pa.join(root, 'previous'));
    await fs.symlink(outside, parent, 'junction');
    await at.rejects(pv.publishVerifiedFile(file, 'bad', expected), /Unsafe path/);
    await at.rejects(rt.removeVerifiedTarget(file, expected, false), /Unsafe path/);
    await at.rejects(of.readVerifiedFile(file, 500, 'fixture'), /Unsafe path/);
    at.equal(await fs.readFile(pa.join(outside, 'file'), 'utf8'), 'protected');
    at.equal(await fs.readFile(pa.join(root, 'previous', 'file'), 'utf8'), 'second');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('read, write and delete reject switched parent links', verifyMutation);
