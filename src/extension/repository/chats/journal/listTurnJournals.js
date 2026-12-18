// ==========================================
// SCOPED JOURNAL ENUMERATION AND RETENTION
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as ca from '../conversationStorageAdapter.js';
import * as oj from './openTurnJournal.js';

// Resolve only files created by the journal writer in this storage scope.
export async function listTurnJournals(context, conversationId, remove) {
  var root = ca.resolveChatsDir(context && context.globalStorageUri);
  if (!root) return [];
  var dir = pa.join(root, 'journal');
  var prefix = conversationId ? cr.createHash('sha256').update(conversationId).digest('hex') + '.' : '';
  var pending = [];
  var removals = [];
  try {
    for (var name of await fs.readdir(dir)) {
      if (!name.startsWith(prefix) || !/^[a-f0-9]{64}\.(?:[0-9]+\.)?[a-f0-9-]{36}\.(pending|events|recovered|damaged|child|saved)$/.test(name)) continue;
      var file = pa.join(dir, name);
      var owner = Number(name.split('.')[1]);
      var busy = oj.active.has(file);
      if ((name.endsWith('.pending') || (remove && name.endsWith('.child'))) && owner && owner !== process.pid) {
        try {
          process.kill(owner, 0);
          busy = true;
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      if (busy) {
        if (remove) throw new Error('Stop the running chat before deleting its history');
        continue;
      }
      if (remove) removals.push(file);
      else if (name.endsWith('.pending')) pending.push(file);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (remove === 'plan') return removals;
  for (var target of removals) await fs.unlink(target);
  return pending;
}

// Keep the original evidence available after successful idempotent replay.
export async function markRecovered(file, damaged) {
  await fs.rename(file, file.slice(0, -8) + (damaged ? '.damaged' : '.recovered'));
}
