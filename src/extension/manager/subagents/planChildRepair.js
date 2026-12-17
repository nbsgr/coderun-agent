// ==========================================
// BUILD ADDITIVE CHILD RECOVERY JOURNALS
// ==========================================
import * as le from '../../repository/subagents/readLegacyChildren.js';
import * as cj from '../../repository/subagents/readChildJournals.js';
import * as rs from './restoreChildSession.js';

// Match by immutable child session, or by a unique launch in the exact parent for old context.
export async function planChildRepair(root) {
  var evidence = await le.readLegacyChildren(root);
  var context = { globalStorageUri: { fsPath: root } };
  var known = new Map();
  var plan = [];
  for (var [sid, item] of evidence.sessions) {
    var trace = item.trace;
    var parent = trace.parentSessionId;
    if (!known.has(parent)) known.set(parent, await cj.readChildJournals(context, parent));
    var existing = known.get(parent).get(sid);
    var launch = null;
    for (var result of evidence.parents.get(parent)) {
      if (!result || result.agentId !== trace.agentId || result.task !== trace.task) continue;
      if (launch) {
        launch = null;
        break;
      }
      launch = result;
    }
    if (existing) {
      // Only enrich verified historical archives. Never replace a live execution.
      if (existing[1]?.type !== 'child_snapshot' || existing[0].data.context || !launch?.args?.context) continue;
      existing[0].data.context = launch.args.context;
      plan.push({ parent, sid, records: existing, tools: 0, context: true, events: existing.length });
      continue;
    }
    var data = { sessionId: sid, parentSessionId: parent, agentId: trace.agentId,
      role: trace.role, name: trace.name, task: trace.task || trace.user?.query, context: launch?.args?.context,
      startedAt: trace.startedAt, model: trace.model, provider: trace.provider };
    var records = [{ type: 'child_prompt', data }, { type: 'child_snapshot', data: { sessionId: sid, trace } }];
    for (var event of item.events) {
      if (event.data?.sessionId !== sid) throw new Error('Child session mismatch ' + sid);
      if (event.type === 'child_prompt') Object.assign(data, event.data);
      else records.push(event);
    }
    var restored = rs.restoreChildSession(parent, sid, records);
    if (restored.trace.steps.length < trace.steps.length || restored.task !== data.task) throw new Error('Incomplete replay ' + sid);
    plan.push({ parent, sid, records, tools: restored.toolsExecuted, context: Boolean(data.context), events: item.events.length });
  }
  return { plan, sources: evidence.sources, total: evidence.sessions.size };
}
