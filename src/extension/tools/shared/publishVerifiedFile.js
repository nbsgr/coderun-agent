// ==========================================
// PUBLISH APPROVED CONTENT WITHOUT FOLLOWING LINKS
// ==========================================
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as vt from './verifyCanonicalTarget.js';
import * as vp from './withVerifiedParent.js';

export async function publishVerifiedFile(target, content, expected) {
  vt.ensureCanonicalDirectory(pa.dirname(target));
  await vp.withVerifiedParent(target, publish);

  async function publish(destination, recheck) {
    var temp = pa.join(pa.dirname(destination), '.coderun-' + cr.randomUUID());
    var handle = await fs.promises.open(temp, 'wx', 0o600);
    var published = false;
    try {
      try {
        await handle.writeFile(content);
        if (expected) await handle.chmod(Number(expected.mode & 0o777n));
        await handle.sync();
        var staged = await handle.stat({ bigint: true });
      } finally {
        await handle.close();
      }
      recheck();
      var info = fs.lstatSync(temp, { bigint: true });
      if (!info.isFile() || info.ino !== staged.ino || info.dev !== staged.dev || info.ctimeNs !== staged.ctimeNs) {
        throw new Error('Staged file changed before publication');
      }
      // Never overwrite an unexpected new file. Rename replaces the entry without following it.
      if (expected) {
        vt.verifyCanonicalTarget(target, expected);
        fs.renameSync(temp, destination);
        published = true;
      } else {
        fs.linkSync(temp, destination);
      }
    } finally {
      if (!published) {
        try {
          recheck();
          fs.unlinkSync(temp);
        } catch (error) {
          console.warn('[TOOLS] Staging cleanup skipped', error.message);
        }
      }
    }
  }
}
