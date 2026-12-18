// ==========================================
// RECOVER AN INTERRUPTED CHAT GENERATION
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';

export var suffixes = ['.jsonl', '.idx.json', '.head.json', '.json', '.meta.json'];

// Keep the undo marker until every previous file has been restored. Replays are idempotent.
export async function restoreGeneration(directory, stem) {
  var base = pa.join(directory, stem);
  var marker = base + '.pending-generation';
  var record;
  try {
    record = JSON.parse(await fs.readFile(marker, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!/^[a-f0-9-]{36}$/.test(record.generation) || !Array.isArray(record.files)) {
    throw new Error('Invalid conversation recovery marker');
  }
  for (var suffix of suffixes) {
    var target = base + suffix;
    if (!record.files.includes(suffix)) {
      await fs.rm(target, { force: true });
      continue;
    }
    var backup = target + '.undo-' + record.generation;
    var saved = await fs.stat(backup, { bigint: true });
    if (suffix === '.jsonl' && record.length !== undefined) {
      if (saved.size < record.length) throw new Error('Incomplete conversation recovery data');
      if (saved.size > record.length) await fs.truncate(backup, record.length);
    }
    var current = await fs.stat(target, { bigint: true }).catch(missingTarget);
    if (current && current.dev === saved.dev && current.ino === saved.ino) continue;
    var stage = target + '.restore-' + cr.randomUUID();
    await fs.copyFile(backup, stage, fs.constants.COPYFILE_EXCL);
    await fs.rename(stage, target);
  }
  await fs.unlink(marker);
  await discardGeneration(base, record);
}

function missingTarget(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

export async function discardGeneration(base, record) {
  for (var suffix of suffixes) {
    if (!record.files.includes(suffix)) continue;
    try {
      await fs.rm(base + suffix + '.undo-' + record.generation, { force: true });
    } catch (error) {
      console.warn('[STORAGE] Generation cleanup deferred', error.message);
    }
  }
}
