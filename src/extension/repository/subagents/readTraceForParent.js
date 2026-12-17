// ==========================================
// CACHE TRACE OWNERSHIP BY FILE REVISION
// ==========================================
import * as fs from 'node:fs/promises';

var owners = new Map();

// Remember ownership only. Avoid retaining other conversations or re-reading unrelated JSON.
export async function readTraceForParent(file, parent) {
  var stat = await fs.stat(file);
  var revision = stat.size + ':' + stat.mtimeMs + ':' + stat.ctimeMs;
  var cached = owners.get(file);
  if (cached?.revision === revision && !cached.parents.has(parent)) return [];
  var rows = [].concat(JSON.parse(await fs.readFile(file, 'utf8')));
  var parents = new Set();
  for (var row of rows) {
    if (row?.parentSessionId) parents.add(row.parentSessionId);
  }
  if (owners.size >= 8192) owners.clear();
  owners.set(file, { revision, parents });
  return rows;
}
