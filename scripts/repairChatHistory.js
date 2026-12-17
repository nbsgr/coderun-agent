// ==========================================
// VERIFY AND REPAIR OFFLINE CHAT HISTORY
// ==========================================
import * as pa from 'node:path';
import * as bh from '../src/extension/repository/chats/repair/backupHistory.js';
import * as ih from '../src/extension/repository/chats/repair/installHistory.js';
import * as ph from '../src/extension/manager/chats/repair/planHistoryRepair.js';

// Back up every source before any operation that could rebuild a JSONL index.
if (!process.argv[2]) throw new Error('Specify the CodeRun storage directory');
var root = pa.resolve(process.argv[2]);
var apply = process.argv[3] === '--apply';
var backup = apply ? await bh.backupHistory(root) : null;
if (backup) console.log('[HISTORY] Verified backup', backup.backup);
var plan = await ph.planHistoryRepair(root);
console.log('[HISTORY] Plan', plan.report);
if (apply) {
  await ih.installHistory(root, backup, plan.changes);
  var verified = await ph.planHistoryRepair(root);
  if (verified.changes.length) throw new Error('Repair did not converge');
  console.log('[HISTORY] Verified after reload', verified.report);
}
