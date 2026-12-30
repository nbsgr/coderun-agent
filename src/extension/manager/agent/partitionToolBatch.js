// ==========================================
// CONTIGUOUS READ/WRITE TOOL BATCH PARTITIONER
// ==========================================

import * as tc from '../../agents/prompt/toolContextBuilder.js';

// Partition ordered tool calls into parallel read-only runs and sequential stateful barriers
export function partitionToolCallBatch(completedToolCalls, sequential) {
  var list = Array.isArray(completedToolCalls) ? completedToolCalls : [];
  if (list.length === 0) return [];

  var partitions = [];
  var readRun = [];

  // Flush any accumulated read-only run before inserting a serialized barrier or finishing
  function flushReadRun() {
    if (readRun.length === 0) return;
    partitions.push({
      parallel: readRun.length > 1,
      items: readRun
    });
    readRun = [];
  }

  for (var i = 0; i < list.length; i++) {
    var call = list[i];
    var fnName = (call && call.function && call.function.name) || '';
    if (!sequential && tc.isReadOnlyTool(fnName)) {
      readRun.push({ call: call, index: i });
    } else {
      flushReadRun();
      partitions.push({
        parallel: false,
        items: [{ call: call, index: i }]
      });
    }
  }

  flushReadRun();
  return partitions;
}
