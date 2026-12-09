// ==========================================
// UTF-16 SAFE HEAD-TAIL TEXT SNIPPET FORMATTER
// ==========================================

// Prevent cutting inside a UTF-16 surrogate pair by moving head cut backward off any high surrogate
function clampSurrogateSafeEnd(text, idx) {
  if (idx <= 0 || idx >= text.length) return idx;
  var prevCode = text.charCodeAt(idx - 1);
  if (prevCode >= 0xD800 && prevCode <= 0xDBFF) {
    return idx - 1;
  }
  return idx;
}

// Prevent starting the tail inside a UTF-16 surrogate pair by stepping past any leading low surrogate
function clampSurrogateSafeStart(text, idx) {
  if (idx <= 0 || idx >= text.length) return idx;
  var curCode = text.charCodeAt(idx);
  if (curCode >= 0xDC00 && curCode <= 0xDFFF) {
    return idx + 1;
  }
  return idx;
}

// Snap cut index to a nearby newline within a small window to keep traces and diffs readable
function snapToLineBoundary(text, idx, direction, maxWindow) {
  if (direction === 'backward') {
    var minStop = Math.max(1, idx - maxWindow);
    for (var b = idx; b >= minStop; b--) {
      if (text.charCodeAt(b - 1) === 10) {
        return b;
      }
    }
    return idx;
  }

  var maxStop = Math.min(text.length - 1, idx + maxWindow);
  for (var f = idx; f < maxStop; f++) {
    if (text.charCodeAt(f) === 10) {
      return f + 1;
    }
  }
  return idx;
}

// Format oversized text into head + omission marker + tail while staying strictly within maxChars
export function formatHeadTailSnippet(text, maxChars, label) {
  var raw = text == null ? '' : String(text);
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars) || maxChars <= 0 || raw.length <= maxChars) {
    return raw;
  }

  var safeLabel = label ? (' (' + String(label) + ')') : '';
  var markerProbe = '\n[... ' + raw.length + ' chars trimmed' + safeLabel + ' ...]\n';
  if (maxChars <= markerProbe.length + 4) {
    var tinyEnd = clampSurrogateSafeEnd(raw, maxChars);
    return raw.slice(0, tinyEnd);
  }

  // Reserve space for marker and split remaining budget cleanly between head (~60%) and tail (~40%)
  var contentBudget = maxChars - markerProbe.length;
  var headBudget = Math.floor(contentBudget * 0.6);
  var tailBudget = contentBudget - headBudget;

  var rawHeadEnd = headBudget;
  var rawTailStart = Math.max(rawHeadEnd + 1, raw.length - tailBudget);

  // Prefer newline boundaries when available inside a bounded window without exceeding budget
  var snappedHead = snapToLineBoundary(raw, rawHeadEnd, 'backward', 160);
  if (snappedHead > 0 && snappedHead <= rawHeadEnd) {
    rawHeadEnd = snappedHead;
  }
  var snappedTail = snapToLineBoundary(raw, rawTailStart, 'forward', 160);
  if (snappedTail > rawHeadEnd && snappedTail < raw.length) {
    var newTailLen = raw.length - snappedTail;
    if (rawHeadEnd + newTailLen <= contentBudget) {
      rawTailStart = snappedTail;
    }
  }

  // Enforce UTF-16 surrogate pair safety strictly after newline alignment
  var safeHeadEnd = clampSurrogateSafeEnd(raw, rawHeadEnd);
  var safeTailStart = clampSurrogateSafeStart(raw, rawTailStart);
  if (safeTailStart <= safeHeadEnd) {
    safeTailStart = Math.min(raw.length, safeHeadEnd + 1);
    safeTailStart = clampSurrogateSafeStart(raw, safeTailStart);
  }

  var omittedCount = safeTailStart - safeHeadEnd;
  if (omittedCount <= 0) {
    return raw.slice(0, clampSurrogateSafeEnd(raw, maxChars));
  }

  var marker = '\n[... ' + omittedCount + ' chars trimmed' + safeLabel + ' ...]\n';
  var result = raw.slice(0, safeHeadEnd) + marker + raw.slice(safeTailStart);

  // Guarantee final string never exceeds maxChars even if surrogate adjustments shifted bounds
  while (result.length > maxChars && safeHeadEnd > 0) {
    safeHeadEnd = clampSurrogateSafeEnd(raw, safeHeadEnd - 1);
    omittedCount = safeTailStart - safeHeadEnd;
    marker = '\n[... ' + omittedCount + ' chars trimmed' + safeLabel + ' ...]\n';
    result = raw.slice(0, safeHeadEnd) + marker + raw.slice(safeTailStart);
  }

  return result;
}
