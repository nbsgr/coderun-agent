// ==========================================
// VERIFY CANONICAL PATH AND FILE IDENTITY
// ==========================================
import * as fs from 'node:fs';
import * as pa from 'node:path';

// Targets are canonical when approved. Recheck after each asynchronous boundary.
export function verifyCanonicalTarget(target, previous) {
  var actual = fs.realpathSync.native(target);
  if (pa.relative(target, actual) || fs.lstatSync(target).isSymbolicLink()) {
    throw new Error('Unsafe path changed after validation: ' + target);
  }
  var current = fs.statSync(target, { bigint: true });
  if (previous && (current.dev !== previous.dev || current.ino !== previous.ino ||
      current.ctimeNs !== previous.ctimeNs || current.size !== previous.size)) {
    throw new Error('Conflict: file changed during operation: ' + target);
  }
  return current;
}

// Reject dangling links and create missing parents one checked component at a time.
export function ensureCanonicalDirectory(directory) {
  var missing = [];
  var ancestor = directory;
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) {
    missing.push(ancestor);
    var parent = pa.dirname(ancestor);
    if (parent === ancestor) throw new Error('Missing filesystem root');
    ancestor = parent;
  }
  verifyCanonicalTarget(ancestor);
  for (var path of missing.reverse()) {
    try {
      fs.mkdirSync(path);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    verifyCanonicalTarget(path);
  }
}
