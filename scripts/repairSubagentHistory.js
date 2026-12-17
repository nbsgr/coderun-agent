// ==========================================
// INSPECT OR INSTALL VERIFIED SUBAGENT HISTORY
// ==========================================
import * as pa from 'node:path';
import * as pr from '../src/extension/manager/subagents/planChildRepair.js';
import * as ir from '../src/extension/repository/subagents/installChildRepair.js';

// Preview by default. Only explicit application may create backups and new journals.
if (!process.argv[2]) throw new Error('Specify the CodeRun storage directory');
var root = pa.resolve(process.argv[2]);
var repair = await pr.planChildRepair(root);
var counts = { sessions: repair.total, pending: repair.plan.length, sources: repair.sources.size, journals: 0, tools: 0, contexts: 0 };
for (var item of repair.plan) {
  if (item.events) counts.journals++;
  if (item.context) counts.contexts++;
  counts.tools += item.tools;
}
console.log('[CHILD REPAIR]', counts);
if (process.argv[3] === '--apply') {
  var backup = await ir.installChildRepair(root, repair);
  console.log('[CHILD REPAIR] Verified backup', backup);
}
