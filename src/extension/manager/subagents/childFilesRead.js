// ==========================================
// COLLECT SUCCESSFUL READS FROM LIVE OR RESTORED CHILD STEPS
// ==========================================
import * as et from '../../execution/executionTrace.js';

export function childFilesRead(child) {
  var files = new Set(child.result?.files_read || []);
  var trace = child.trace || et.getActiveTrace(child.sessionId);
  for (var step of trace?.steps || []) {
    for (var tool of step.toolCalls || []) {
      if (!['read_file', 'read_file_lines'].includes(tool.toolName) || tool.success === false || tool.rawResult?.success === false) continue;
      var path = tool.input?.file_path || tool.rawResult?.file_path || tool.filePath;
      if (path) files.add(path);
    }
  }
  return Array.from(files);
}
