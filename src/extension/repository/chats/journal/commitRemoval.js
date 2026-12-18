// ==========================================
// PUBLISH DELETIONS AND TOMBSTONES AS ONE BATCH
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as rr from './recoverRemoval.js';

// The caller owns every writer lane. Prepare all undo data before touching live files.
export async function commitRemoval(directory, files, markers, update) {
  var stage = pa.join(directory, '.prepare-' + cr.randomUUID());
  await fs.mkdir(stage);
  var record = { files: [], markers };
  try {
    for (var file of files) {
      var backup = pa.join(stage, String(record.files.length));
      try {
        await fs.link(file, backup);
      } catch (error) {
        if (!['EPERM', 'ENOTSUP', 'EXDEV', 'EMLINK', 'EACCES'].includes(error.code)) throw error;
        await fs.copyFile(file, backup, fs.constants.COPYFILE_EXCL);
      }
      record.files.push(pa.relative(directory, file));
    }
    await fs.writeFile(pa.join(stage, 'manifest'), JSON.stringify(record), { flush: true });
    await fs.rename(stage, pa.join(directory, '.pending-removal'));
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true });
    throw error;
  }
  try {
    for (var marker of markers) await fs.writeFile(pa.join(directory, marker), '', { flag: 'wx', flush: true });
    for (var target of files) await fs.unlink(target);
    await update();
    await rr.recoverRemoval(directory, true);
  } catch (error) {
    await rr.recoverRemoval(directory);
    throw error;
  }
}
