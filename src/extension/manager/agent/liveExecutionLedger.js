// ==========================================
// LIVE EXECUTION LEDGER CONTEXT FORMATTER
// ==========================================

import * as sel from './sideEffectLedger.js';

// Format authoritative tool invocation counts and persisted side effects for system context injection
export function formatLiveExecutionLedger(sessionCtx) {
  if (!sessionCtx || !sessionCtx.invokedToolsMap) return '';
  var map = sessionCtx.invokedToolsMap;
  var names = Object.keys(map).sort();
  if (names.length === 0) return '';

  var totalCalls = 0;
  var totalSucceeded = 0;
  var totalFailed = 0;
  var mcpCalls = 0;
  var breakdown = [];
  for (var i = 0; i < names.length; i++) {
    var tName = names[i];
    var entry = map[tName];
    var count = (entry && entry.count) || 0;
    var okCount = (entry && typeof entry.succeeded === 'number') ? entry.succeeded : count;
    var failCount = (entry && typeof entry.failed === 'number') ? entry.failed : 0;
    totalCalls += count;
    totalSucceeded += okCount;
    totalFailed += failCount;
    if (tName.indexOf('mcp__') === 0) mcpCalls += count;
    breakdown.push(tName + '=' + count);
  }

  var sideEffects = sel.summarizePersistedSideEffects(sessionCtx);
  var lines = [
    '## LIVE EXECUTION LEDGER (AUTHORITATIVE SERVER COUNTS)',
    '- Total tool calls executed: ' + totalCalls + ' across ' + names.length + ' distinct tools.',
    '- Outcome breakdown: succeeded=' + totalSucceeded + ', failed_or_interrupted=' + totalFailed + ', mcp_calls=' + mcpCalls,
    '- Per-tool invocation counts: ' + breakdown.join(', '),
    '- ALWAYS cite these exact server-computed counts if reporting tool or outcome totals; do NOT estimate or recompute counts manually.'
  ];
  if (sideEffects.persistedFiles.length > 0) {
    lines.push('- Persisted files created (not yet deleted): ' + sideEffects.persistedFiles.join(', '));
  }
  if (sideEffects.persistedMcpEntities.length > 0) {
    lines.push('- Persisted MCP memory entities still present: ' + sideEffects.persistedMcpEntities.join(', '));
  }
  if (sideEffects.persistedMediaFiles.length > 0) {
    lines.push('- Persisted screenshots/media in extension storage: ' + sideEffects.persistedMediaFiles.join(', '));
  }
  return lines.join('\n');
}
