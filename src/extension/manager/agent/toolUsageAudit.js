// ==========================================
// TOOL COVERAGE & INVOCATION AUDITOR
// ==========================================

// Record a distinct executed tool invocation inside sessionCtx metadata
export function recordToolInvocation(sessionCtx, toolName, success, outcomeStatus) {
  if (!sessionCtx || !toolName) return;
  if (!sessionCtx.invokedToolsMap || typeof sessionCtx.invokedToolsMap !== 'object') {
    sessionCtx.invokedToolsMap = {};
  }
  var isSucceeded = outcomeStatus ? outcomeStatus === 'succeeded' : success !== false;
  var prev = sessionCtx.invokedToolsMap[toolName];
  if (!prev) {
    sessionCtx.invokedToolsMap[toolName] = { count: 1, succeeded: isSucceeded ? 1 : 0, failed: isSucceeded ? 0 : 1 };
  } else {
    prev.count += 1;
    if (isSucceeded) prev.succeeded += 1;
    else prev.failed += 1;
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
