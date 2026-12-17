// ==========================================
// BACK UP SOURCES AND PUBLISH VERIFIED CHILD ARCHIVES
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as oj from '../chats/journal/openTurnJournal.js';
import * as re from '../chats/journal/readTurnEvents.js';

// Verify byte identity before publishing any new archive. Never replace an existing file.
export async function installChildRepair(root, repair) {
  if (!repair.plan.length) return null;
  var backup = pa.join(root, 'repair-backups', 'children-' + cr.randomUUID());
  var checksums = {};
  for (var file of repair.sources) {
    var relative = pa.relative(root, file);
    if (relative.startsWith('..') || pa.isAbsolute(relative)) throw new Error('Invalid backup path');
    var copy = pa.join(backup, 'original', relative);
    await fs.mkdir(pa.dirname(copy), { recursive: true });
    await fs.copyFile(file, copy, fs.constants.COPYFILE_EXCL);
    checksums[relative] = await digest(copy);
    if (await digest(file) !== checksums[relative]) throw new Error('Source changed during backup');
  }
  var context = { globalStorageUri: { fsPath: backup } };
  await fs.mkdir(pa.join(root, 'chats', 'journal'), { recursive: true });
  var staged = [];
  for (var entry of repair.plan) {
    var stream = await oj.openTurnJournal(context, entry.parent, cr.randomUUID(), true);
    try {
      for (var record of entry.records) stream.record(record.type, record.data);
    } finally {
      await stream.close(true);
    }
    var archive = stream.file.slice(0, -6) + '.saved';
    var count = 0;
    for await (var event of re.readTurnEvents(archive)) {
      var expected = entry.records[count++];
      if (event.type !== expected.type || JSON.stringify(event.payload) !== JSON.stringify(expected.data)) throw new Error('Repair replay mismatch');
    }
    if (count !== entry.records.length) throw new Error('Repair record count mismatch');
    staged.push({ name: pa.basename(archive), sha256: await digest(archive), sessionId: entry.sid });
  }
  await fs.writeFile(pa.join(backup, 'manifest.json'), JSON.stringify({ checksums, staged }, null, 2), { flag: 'wx' });
  for (var name of Object.keys(checksums)) {
    if (await digest(pa.join(root, name)) !== checksums[name]) throw new Error('Source changed before publish');
  }
  for (var item of staged) {
    var target = pa.join(root, 'chats', 'journal', item.name);
    var temp = target + '.staging';
    await fs.copyFile(pa.join(backup, 'chats', 'journal', item.name), temp, fs.constants.COPYFILE_EXCL);
    if (await digest(temp) !== item.sha256) throw new Error('Copy verification failed');
    // Publish the verified staging file atomically under its fresh UUID.
    if ((await fs.readdir(pa.dirname(target))).includes(item.name)) throw new Error('Archive already exists');
    await fs.rename(temp, target);
    if (await digest(target) !== item.sha256) throw new Error('Published verification failed');
  }
  return backup;
}

async function digest(file) {
  return cr.createHash('sha256').update(await fs.readFile(file)).digest('hex');
}
