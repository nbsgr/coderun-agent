// ==========================================
// TOOL COVERAGE & INVOCATION AUDITOR
// ==========================================

// Record a distinct executed tool invocation inside sessionCtx metadata
export function recordToolInvocation(sessionCtx, toolName, success) {
  if (!sessionCtx || !toolName) return;
  if (!sessionCtx.invokedToolsMap || typeof sessionCtx.invokedToolsMap !== 'object') {
    sessionCtx.invokedToolsMap = {};
  }
  var prev = sessionCtx.invokedToolsMap[toolName];
  if (!prev) {
    sessionCtx.invokedToolsMap[toolName] = { count: 1, succeeded: success !== false ? 1 : 0, failed: success === false ? 1 : 0 };
  } else {
    prev.count += 1;
    if (success === false) prev.failed += 1;
    else prev.succeeded += 1;
  }
}

// Compute verified X of Y invoked vs exposed tool coverage for completion reports
export function buildToolCoverageReport(sessionCtx, activeToolDefinitions) {
  var map = (sessionCtx && sessionCtx.invokedToolsMap) ? sessionCtx.invokedToolsMap : {};
  var invokedList = Object.keys(map).sort();
  var availableList = [];
  if (Array.isArray(activeToolDefinitions)) {
    for (var i = 0; i < activeToolDefinitions.length; i++) {
      var def = activeToolDefinitions[i];
      var name = def && def.function ? def.function.name : (def && def.name);
      if (name && availableList.indexOf(name) === -1) {
        availableList.push(name);
      }
    }
  }
  return {
    invokedCount: invokedList.length,
    availableCount: availableList.length > 0 ? availableList.length : invokedList.length,
    invokedTools: invokedList,
    byTool: map
  };
}
