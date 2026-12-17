// ==========================================
// RESTORE VERIFIED PARENT EXECUTIONS WITHOUT REPLACING DISPLAY TEXT
// ==========================================
import * as ut from 'node:util';
import * as tr from '../../traces/traceRedactor.js';

// Require a unique journal execution within this session, matching both the name and arguments.
export function enrichParentTrace(trace, archives, report) {
  var calls = archives.get(trace.sessionId);
  for (var step of trace.steps || []) {
    for (var tool of step.toolCalls || []) {
      if (tool.rawResult != null) continue;
      var data = calls?.get(tool.id);
      if (!data || data.result == null || data.toolName !== tool.toolName ||
          !ut.isDeepStrictEqual(tr.redactSensitiveData(data.args), tool.input)) {
        report.parentUnavailable++;
        continue;
      }
      // Apply the same credential filtering as normal trace writes.
      tool.rawResult = tr.redactSensitiveData(data.result);
      report.parentResults++;
    }
  }
}
