// ==========================================
// LOSSLESS TOOL RESULT METADATA MERGER
// ==========================================
// Preserves full stored tool outputs, statuses, diffs, permissions, and media when empty/compacted stubs arrive.

var PRESERVED_RESULT_KEYS = [
  'success',
  'outcomeStatus',
  'error',
  'exitCode',
  'timedOut',
  'stopped',
  'cancelled',
  'diffSnapshot',
  'permissionRecord',
  'checkpoint_id',
  'entries',
  'matches',
  'results',
  'media',
  'mediaList',
  'stdout',
  'stderr',
  'output',
  'info',
  'symbols',
  'definitions',
  'references',
  'plan'
];

var PRESERVED_STRING_KEYS = ['content', 'stdout', 'stderr', 'output'];

function isCompactedCheck(checkFn, text) {
  return typeof checkFn === 'function' ? Boolean(checkFn(text)) : false;
}

// Merge nested tool result objects while preserving full text and execution metadata against empty stubs.
export function mergePreservedToolResult(nextMsg, oldMsg, isCompactedTextFn) {
  var oldRes = (oldMsg && oldMsg.result && typeof oldMsg.result === 'object') ? oldMsg.result : null;
  var nextRes = (nextMsg && nextMsg.result && typeof nextMsg.result === 'object') ? nextMsg.result : null;

  if (!nextRes && oldRes) {
    return Object.assign({}, oldRes);
  }
  if (!nextRes) {
    return nextMsg ? nextMsg.result : undefined;
  }
  if (!oldRes) {
    return Object.assign({}, nextRes);
  }

  var mergedRes = Object.assign({}, oldRes, nextRes);
  for (var ki = 0; ki < PRESERVED_RESULT_KEYS.length; ki++) {
    var key = PRESERVED_RESULT_KEYS[ki];
    if (mergedRes[key] === undefined && oldRes[key] !== undefined) {
      mergedRes[key] = oldRes[key];
    }
  }

  if (mergedRes._explicitClear !== true) {
    for (var si = 0; si < PRESERVED_STRING_KEYS.length; si++) {
      var strKey = PRESERVED_STRING_KEYS[si];
      var oldVal = oldRes[strKey];
      var newVal = mergedRes[strKey];
      var oldRich = typeof oldVal === 'string' && oldVal.length > 0 && !isCompactedCheck(isCompactedTextFn, oldVal);
      if (oldRich && (newVal === undefined || newVal === '' || isCompactedCheck(isCompactedTextFn, newVal))) {
        mergedRes[strKey] = oldVal;
      }
    }
  }

  return mergedRes;
}
