// ==========================================
// PUBLISH APPROVED CONTENT WITHOUT FOLLOWING LINKS
// ==========================================
import * as ef from './createExclusiveFile.js';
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
    recheck();
    var handle = await fs.promises.open(temp, 'wx', 0o600);
    var published = false;
    try {
      try {
        recheck();
        var opened = await handle.stat({ bigint: true });
        var created = fs.lstatSync(temp, { bigint: true });
        if (created.dev !== opened.dev || created.ino !== opened.ino) throw new Error('Staging path replaced');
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
        try {
          fs.linkSync(temp, destination);
        } catch (error) {
          if (!['EPERM', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(error.code)) throw error;
          await ef.createExclusiveFile(destination, content, recheck);
        }
      }
    } finally {
      if (!published) {
        try {
          recheck();
          var remaining = fs.lstatSync(temp, { bigint: true });
          if (opened && opened.dev === remaining.dev && opened.ino === remaining.ino) fs.unlinkSync(temp);
        } catch (error) {
          console.warn('[TOOLS] Staging cleanup skipped', error.message);
        }
      }
    }
  }
}
