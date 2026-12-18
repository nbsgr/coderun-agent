// ==========================================
// PIN MUTATION PARENT AND RECHECK BEFORE COMMIT
// ==========================================
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as vt from './verifyCanonicalTarget.js';

export async function withVerifiedParent(target, operation) {
  var parent = pa.dirname(target);
  if (parent === target) throw new Error('Refusing to mutate a filesystem root');
  var expected = vt.verifyCanonicalTarget(parent);
  var handle;
  var base = parent;
  try {
    // Linux can resolve child operations through a pinned directory descriptor.
    if (process.platform === 'linux') {
      handle = await fs.promises.open(parent, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      var info = await handle.stat({ bigint: true });
      if (info.dev !== expected.dev || info.ino !== expected.ino) throw new Error('Parent directory replaced');
      base = '/proc/self/fd/' + handle.fd;
    }
    recheck();
    return await operation(pa.join(base, pa.basename(target)), recheck);
  } finally {
    if (handle) await handle.close();
  }

  function recheck() {
    var current = vt.verifyCanonicalTarget(parent);
    if (current.dev !== expected.dev || current.ino !== expected.ino) throw new Error('Parent directory changed');
  }
}
