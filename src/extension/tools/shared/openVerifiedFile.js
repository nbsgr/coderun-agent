// ==========================================
// BOUND READS TO A VERIFIED OPEN FILE
// ==========================================
import * as fs from 'node:fs';
import * as vt from './verifyCanonicalTarget.js';

export async function openVerifiedFile(target, limit, label) {
  var expected = vt.verifyCanonicalTarget(target);
  if (!expected.isFile()) throw new Error('Path is not a file: ' + target);
  var flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  var handle = await fs.promises.open(target, flags);
  try {
    var actual = await handle.stat({ bigint: true });
    vt.verifyCanonicalTarget(target, expected);
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error('File replaced before read');
    if (limit && actual.size > limit) {
      throw new Error('File too large for ' + label + ' (' + actual.size + ' bytes exceeds ' + limit + ' byte limit).');
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readVerifiedFile(target, limit, label, encoding) {
  var handle = await openVerifiedFile(target, limit, label);
  try {
    var result = await handle.readFile(encoding);
    vt.verifyCanonicalTarget(target, await handle.stat({ bigint: true }));
    return result;
  } finally {
    await handle.close();
  }
}
