// ==========================================
// RESTORE AN INTERRUPTED HISTORY REMOVAL
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';

// Keep backups until all entries are restored so a second interruption is recoverable.
export async function recoverRemoval(directory, committed = false) {
  var stage = pa.join(directory, '.pending-removal');
  if (!committed) {
    var record;
    try {
      record = JSON.parse(await fs.readFile(pa.join(stage, 'manifest'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (var [index, name] of record.files.entries()) {
      if (!/^(?:(?:journal|blobs)[\\/])?[A-Za-z0-9_~-][A-Za-z0-9_.~-]*$/.test(name)) throw new Error('Unsafe removal entry');
      var target = pa.join(directory, name);
      try {
        await fs.copyFile(pa.join(stage, String(index)), target, fs.constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        var original = await fs.readFile(pa.join(stage, String(index)));
        if (!original.equals(await fs.readFile(target))) throw new Error('Removal recovery conflict');
      }
    }
    for (var marker of record.markers) {
      if (!/^\.removed-[a-f0-9]{64}$/.test(marker)) throw new Error('Invalid removal marker');
      await fs.rm(pa.join(directory, marker), { force: true });
    }
  }
  // A single rename commits the batch. Reclamation failures cannot undo the commit.
  var retired = pa.join(directory, '.retired-' + cr.randomUUID());
  await fs.rename(stage, retired);
  try {
    await fs.rm(retired, { recursive: true, force: true });
  } catch (error) {
    console.warn('[STORAGE] Retired backup cleanup deferred', error.message);
  }
}
