// ==========================================
// PLAN ADDITIVE CHAT AND CHILD TRACE REPAIRS
// ==========================================
import * as ep from './enrichParentTrace.js';
import * as ut from 'node:util';
import * as ra from '../../../repository/chats/repair/readArchivedExecutions.js';
import * as rc from '../../../repository/chats/repair/readRepairChat.js';
import * as rt from '../../../repository/chats/repair/readTraceArchives.js';
import * as et from './enrichToolRecords.js';
import * as ec from '../../subagents/enrichChildTrace.js';

// Finish validation for all sources before changing a single conversation.
export async function planHistoryRepair(root) {
  var changes = [];
  var report = { parentResults: 0, parentUnavailable: 0, chats: 0, executions: 0, traceFiles: 0, childResults: 0, sharedArguments: 0, unavailable: 0 };
  var archives = await ra.readArchivedExecutions(root);
  for (var [id, evidence] of archives) {
    var before = await rc.readRepairChat(root, id);
    var after = structuredClone(before);
    var count = et.enrichToolRecords(after, evidence);
    if (!count) continue;
    report.executions += count;
    report.chats++;
    changes.push({ id, before, after });
  }
  for await (var file of rt.readTraceArchives(root)) {
    for (var trace of [].concat(file.after)) {
      if (trace.agentType !== 'subagent') ep.enrichParentTrace(trace, archives, report);
    }
    for (var child of file.children) ec.enrichChildTrace(child.trace, child.events, report);
    if (ut.isDeepStrictEqual(file.before, file.after)) continue;
    changes.push({ relative: file.relative, after: file.after });
    report.traceFiles++;
  }
  return { changes, report };
}
