// ==========================================
// LOSSLESS ASSISTANT TOOL CALLS MERGER
// ==========================================
// Merges incoming tool_calls per ID so wire compaction or UI saves never drop thoughtSignature or provider metadata.

function cloneToolCallSafely(tc) {
  if (!tc || typeof tc !== 'object') return tc;
  var copy = Object.assign({}, tc);
  if (tc.function && typeof tc.function === 'object') {
    copy.function = Object.assign({}, tc.function);
  }
  return copy;
}

function isTrimmedArgsValue(rawArgs) {
  return typeof rawArgs === 'string' && rawArgs.indexOf('"_omitted_chars"') !== -1;
}

function mergeMatchedToolCallPair(oldTc, newTc, canonicalId) {
  var merged = Object.assign({}, cloneToolCallSafely(oldTc), cloneToolCallSafely(newTc));
  if (canonicalId) {
    merged.id = canonicalId;
  } else if (!merged.id && oldTc.id) {
    merged.id = oldTc.id;
  }
  if (!merged.thoughtSignature && oldTc.thoughtSignature) {
    merged.thoughtSignature = oldTc.thoughtSignature;
  }
  if (!merged.extra_content && oldTc.extra_content) {
    merged.extra_content = oldTc.extra_content;
  }

  var oldFn = (oldTc.function && typeof oldTc.function === 'object') ? oldTc.function : null;
  var newFn = (newTc.function && typeof newTc.function === 'object') ? newTc.function : null;
  if (oldFn || newFn) {
    var mergedFn = Object.assign({}, oldFn || {}, newFn || {});
    var newArgs = newFn ? newFn.arguments : undefined;
    var oldArgs = oldFn ? oldFn.arguments : undefined;
    if (typeof oldArgs === 'string' && oldArgs.length > 0 && !isTrimmedArgsValue(oldArgs)) {
      if (isTrimmedArgsValue(newArgs) || !newArgs) {
        mergedFn.arguments = oldArgs;
      }
    }
    if (!mergedFn.name && oldFn && oldFn.name) {
      mergedFn.name = oldFn.name;
    }
    merged.function = mergedFn;
  }

  return merged;
}

// Merge stored tool_calls with incoming tool_calls by ID without losing provider signatures or metadata.
export function mergePreservedToolCalls(existingCalls, incomingCalls, wireToOrig) {
  if (!Array.isArray(existingCalls) || existingCalls.length === 0) {
    return Array.isArray(incomingCalls) ? incomingCalls.map(cloneToolCallSafely) : incomingCalls;
  }
  if (!Array.isArray(incomingCalls) || incomingCalls.length === 0) {
    return existingCalls.map(cloneToolCallSafely);
  }

  var oldById = Object.create(null);
  for (var oi = 0; oi < existingCalls.length; oi++) {
    var oldEntry = existingCalls[oi];
    if (oldEntry && oldEntry.id) {
      oldById[oldEntry.id] = oldEntry;
    }
  }

  var usedOldIds = Object.create(null);
  var mergedCalls = [];
  for (var ii = 0; ii < incomingCalls.length; ii++) {
    var newTc = incomingCalls[ii];
    if (!newTc || typeof newTc !== 'object') {
      mergedCalls.push(newTc);
      continue;
    }
    var rawId = newTc.id ? String(newTc.id) : '';
    var canonicalId = (wireToOrig && rawId && wireToOrig[rawId]) ? wireToOrig[rawId] : rawId;
    var oldTc = canonicalId ? oldById[canonicalId] : null;
    if (!oldTc && !rawId && existingCalls[ii] && !existingCalls[ii].id) {
      oldTc = existingCalls[ii];
    }
    if (oldTc) {
      if (oldTc.id) {
        usedOldIds[oldTc.id] = true;
      }
      mergedCalls.push(mergeMatchedToolCallPair(oldTc, newTc, canonicalId || oldTc.id));
    } else {
      mergedCalls.push(cloneToolCallSafely(newTc));
    }
  }

  if (existingCalls.length > incomingCalls.length) {
    for (var ti = 0; ti < existingCalls.length; ti++) {
      var trailing = existingCalls[ti];
      if (!trailing) continue;
      if (trailing.id && usedOldIds[trailing.id]) continue;
      mergedCalls.push(cloneToolCallSafely(trailing));
    }
  }

  return mergedCalls;
}
