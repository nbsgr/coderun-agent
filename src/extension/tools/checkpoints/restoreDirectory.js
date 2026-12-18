// ==========================================
// NONDESTRUCTIVE FOLDER RESTORATION
// ==========================================
import * as vt from '../shared/verifyCanonicalTarget.js';
import * as pv from '../shared/publishVerifiedFile.js';
import * as of from '../shared/openVerifiedFile.js';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';

// Only restore absent entries. Never prune unrelated files or follow linked directories.
export async function restoreDirectory(root, entries, decode) {
  await ensureDirectory(root);
  for (var [relative, value] of Object.entries(entries)) {
    var parts = relative.split(/[\\/]/);
    var target = root;
    for (var part of parts) {
      if (!part || part === '.' || part === '..' || part.includes(':')) throw new Error('Unsafe checkpoint path');
      target = pa.join(target, part);
      if (target !== pa.join(root, relative) || value?.directory === true) await ensureDirectory(target);
    }
    if (value?.directory === true) continue;
    var expected = Buffer.from(decode(value));
    try {
      await pv.publishVerifiedFile(target, expected, null);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      var info = await fs.lstat(target);
      if (!info.isFile() || !(await of.readVerifiedFile(target, expected.length, 'undo')).equals(expected)) {
        throw new Error('Undo conflict. Existing path preserved: ' + relative);
      }
    }
  }
}

// Check every path segment against symbolic links before descending into it.
async function ensureDirectory(path) {
  try {
    vt.ensureCanonicalDirectory(path);
    if (!(await fs.lstat(path)).isDirectory()) throw new Error('Unsafe checkpoint directory: ' + path);
  } catch (error) {
    throw new Error('Cannot restore folder: ' + error.message, { cause: error });
  }
}
