// ==========================================
// PROTECT MULTI FILE CHAT PUBLICATION
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as ah from 'node:async_hooks';
import * as rg from './restoreGeneration.js';

var active = new ah.AsyncLocalStorage();

// Immutable index pages remain available until the replacement manifest commits.
export function deferPageCleanup(cleanup) {
  var transaction = active.getStore();
  if (!transaction?.live) return false;
  transaction.cleanup = cleanup;
  return true;
}

export async function withGeneration(directory, stem, operation) {
  var base = pa.join(directory, stem);
  if (active.getStore()?.live && active.getStore().base === base) return operation();
  await fs.mkdir(directory, { recursive: true });
  var marker = base + '.pending-generation';
  var record = { generation: cr.randomUUID(), files: [] };
  var stage = marker + '.stage-' + record.generation;
  var transaction = { base, live: true };
  try {
    for (var suffix of rg.suffixes) {
      var file = base + suffix;
      var backup = file + '.undo-' + record.generation;
      try {
        await preserveFile(file, backup);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      record.files.push(suffix);
      if (suffix === '.jsonl') record.length = (await fs.stat(backup)).size;
    }
    await fs.writeFile(stage, JSON.stringify(record), { flag: 'wx', flush: true });
    await fs.rename(stage, marker);
  } catch (error) {
    await rg.discardGeneration(base, record);
    throw error;
  }
  var result;
  try {
    result = await active.run(transaction, operation);
    await fs.unlink(marker);
  } catch (error) {
    await rg.restoreGeneration(directory, stem);
    throw error;
  } finally {
    transaction.live = false;
  }
  await rg.discardGeneration(base, record);
  if (transaction.cleanup) {
    try {
      await transaction.cleanup();
    } catch (error) {
      console.warn('[STORAGE] Deferred page cleanup after commit', error.message);
    }
  }
  return result;
}

async function preserveFile(file, backup) {
  try {
    await fs.link(file, backup);
  } catch (error) {
    if (!['EPERM', 'ENOTSUP', 'EXDEV', 'EMLINK', 'EACCES'].includes(error.code)) throw error;
    await fs.copyFile(file, backup, fs.constants.COPYFILE_EXCL);
  }
}
