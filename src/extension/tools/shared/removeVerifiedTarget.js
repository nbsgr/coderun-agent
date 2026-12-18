// ==========================================
// REMOVE ONLY THE CHECKPOINTED TARGET
// ==========================================
import * as fs from 'node:fs';
import * as vt from './verifyCanonicalTarget.js';
import * as rt from './removeVerifiedTree.js';
import * as vp from './withVerifiedParent.js';

export async function removeVerifiedTarget(target, expected, recursive, checkpoint) {
  if (recursive && expected.isDirectory()) return rt.removeVerifiedTree(target, expected, checkpoint);
  await vp.withVerifiedParent(target, removeEntry);

  async function removeEntry(destination, recheck) {
    recheck();
    var current = vt.verifyCanonicalTarget(target, expected);
    if (!current.isDirectory()) {
      fs.unlinkSync(destination);
      return;
    }
    fs.rmdirSync(destination);
  }
}
