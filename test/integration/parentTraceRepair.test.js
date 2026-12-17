// ==========================================
// CHECK ADDITIVE PARENT TRACE REPAIR AND REDACTION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ep from '../../src/extension/manager/chats/repair/enrichParentTrace.js';

function checkRepair() {
  var tool = { id: 'one', toolName: 'read_file', input: { file_path: 'a' }, output: 'original' };
  var other = { ...tool, input: { file_path: 'b' } };
  var trace = { sessionId: 'session', steps: [{ toolCalls: [tool, other] }] };
  var record = { toolName: tool.toolName, args: tool.input, result: { content: 'data', password: 'private' } };
  var journal = new Map([['session', new Map([['one', record]])]]);
  var report = { parentResults: 0, parentUnavailable: 0 };
  ep.enrichParentTrace(trace, journal, report);
  ep.enrichParentTrace(trace, journal, report);
  at.equal(report.parentResults, 1);
  at.equal(tool.output, 'original');
  at.equal(other.rawResult, undefined);
  at.deepEqual(tool.rawResult, { content: 'data', password: '[REDACTED]' });
  at.equal(record.result.password, 'private');
}
ts.test('repair only matching parent arguments and preserve raw journal credentials privately', checkRepair);
