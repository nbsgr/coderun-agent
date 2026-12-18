// ==========================================
// REMOVE ONLY THE CHECKPOINTED TARGET
// ==========================================
import * as fs from 'node:fs';
import * as vt from './verifyCanonicalTarget.js';
import * as vp from './withVerifiedParent.js';

export async function removeVerifiedTarget(target, expected, recursive) {
  await vp.withVerifiedParent(target, removeEntry);

  async function removeEntry(destination, recheck) {
    recheck();
    var current = vt.verifyCanonicalTarget(target, expected);
    if (!current.isDirectory()) {
      fs.unlinkSync(destination);
      return;
    }
    if (!recursive) {
      fs.rmdirSync(destination);
      return;
    }
    await fs.promises.rm(destination, { recursive: true, force: false });
  }
}
