// ==========================================
// BACK UP AND VERIFY CHAT AND TRACE SOURCES
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';

// Keep byte-for-byte originals separate from the dry run and the live storage.
export async function backupHistory(root) {
  var backup = pa.join(root, 'repair-backups', 'persistence-' + cr.randomUUID());
  var hashes = {};
  for (var folder of ['chats', 'traces']) {
    var dir = pa.join(root, folder);
    for (var name of await fs.readdir(dir, { recursive: true })) {
      var relative = pa.join(folder, name);
      var file = pa.join(root, relative);
      var stat = await fs.lstat(file);
      if (stat.isDirectory()) continue;
      if (!stat.isFile() || /\.(pending|child)$/.test(name)) throw new Error('Unsettled storage entry ' + relative);
      var target = pa.join(backup, 'original', relative);
      await fs.mkdir(pa.dirname(target), { recursive: true });
      await fs.copyFile(file, target, fs.constants.COPYFILE_EXCL);
      hashes[relative] = await digest(target);
      if (hashes[relative] !== await digest(file)) throw new Error('Backup verification failed ' + relative);
    }
  }
  await fs.writeFile(pa.join(backup, 'sha256.json'), JSON.stringify(hashes, null, 2), { flag: 'wx' });
  return { backup, hashes };
}

export async function digest(file) {
  return cr.createHash('sha256').update(await fs.readFile(file)).digest('hex');
}
