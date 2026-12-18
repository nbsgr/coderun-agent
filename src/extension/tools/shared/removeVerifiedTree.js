// ==========================================
// VERIFY CHECKPOINT MEMBERS BEFORE DIRECTORY REMOVAL
// ==========================================
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as vt from './verifyCanonicalTarget.js';
import * as vp from './withVerifiedParent.js';

// Enumerate before mutating. Never hand a mutable path to recursive rm.
export async function removeVerifiedTree(root, expected, checkpoint) {
  var plan = [];
  await inspect(root, expected);
  if (checkpoint && checkpoint.size !== plan.length - 1) throw new Error('Checkpoint member disappeared');
  for (var entry of plan) await vp.withVerifiedParent(entry.path, removeOne);

  async function inspect(path, previous) {
    var current = vt.verifyCanonicalTarget(path, previous);
    if (current.isDirectory()) {
      for (var name of await fs.promises.readdir(path)) {
        var child = pa.join(path, name);
        var saved = checkpoint?.get(child);
        if (checkpoint && !saved) throw new Error('Uncheckpointed directory member');
        await inspect(child, saved);
      }
    } else if (!current.isFile()) {
      throw new Error('Unsupported directory member');
    }
    vt.verifyCanonicalTarget(path, current);
    plan.push({ path, current });
  }

  async function removeOne(destination, recheck) {
    recheck();
    var actual = vt.verifyCanonicalTarget(entry.path);
    if (actual.dev !== entry.current.dev || actual.ino !== entry.current.ino) throw new Error('Checkpoint member replaced');
    if (actual.isDirectory()) {
      // Deleting children changes directory timestamps. rmdir rejects unexpected new entries.
      fs.rmdirSync(destination);
    } else {
      vt.verifyCanonicalTarget(entry.path, entry.current);
      fs.unlinkSync(destination);
    }
  }
}
