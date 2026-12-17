// ==========================================
// READ CHILD TRACE FILES AND THEIR JOURNALS
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cj from '../../subagents/readChildJournals.js';

// Keep the full container so unrelated siblings survive an additive repair.
export async function* readTraceArchives(root) {
  var context = { globalStorageUri: { fsPath: root } };
  var parents = new Map();
  for (var name of await fs.readdir(pa.join(root, 'traces'))) {
    if (!name.endsWith('.json')) continue;
    var relative = pa.join('traces', name);
    var before = JSON.parse(await fs.readFile(pa.join(root, relative), 'utf8'));
    var after = structuredClone(before);
    var children = [];
    for (var trace of [].concat(after)) {
      if (trace.agentType !== 'subagent' || !trace.parentSessionId) continue;
      var parent = trace.parentSessionId;
      if (!parents.has(parent)) parents.set(parent, await cj.readChildJournals(context, parent));
      children.push({ trace, events: parents.get(parent).get(trace.sessionId) });
    }
    yield { relative, before, after, children };
  }
}
