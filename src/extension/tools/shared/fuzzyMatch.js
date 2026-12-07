// ==========================================
// FUZZY LINE MATCHING AND TEXT REPLACEMENT
// ==========================================

import * as th from './toolHelpers.js';

// Normalize CRLF line endings to LF
export function normalizeLineBreaks(str) {
  return String(str || '').replace(/\r\n/g, '\n');
}

// Locate a unique multi-line fuzzy match in normalized file content
export function findFuzzyLineMatch(content, targetSnippet, minThreshold) {
  if (!content || !targetSnippet) return null;
  var threshold = minThreshold || 0.85;

  var normContent = normalizeLineBreaks(content);
  var normTarget = normalizeLineBreaks(targetSnippet);

  var exactIdx = normContent.indexOf(normTarget);
  if (exactIdx !== -1) {
    var nextIdx = normContent.indexOf(normTarget, exactIdx + 1);
    if (nextIdx === -1) {
      return {
        matchedText: normContent.substring(exactIdx, exactIdx + normTarget.length),
        score: 1.0,
        startIndex: exactIdx,
        endIndex: exactIdx + normTarget.length
      };
    }
  }

  var fileLines = normContent.split('\n');
  var targetLines = normTarget.split('\n');

  if (targetLines.length > 1 && targetLines[targetLines.length - 1].trim() === '') {
    targetLines.pop();
  }

  var targetLen = targetLines.length;
  if (targetLen === 0 || fileLines.length < targetLen) return null;

  var bestScore = 0;
  var bestStart = -1;
  var ties = 0;

  for (var i = 0; i <= fileLines.length - targetLen; i++) {
    var matches = 0;
    for (var j = 0; j < targetLen; j++) {
      var fLine = fileLines[i + j].trim();
      var tLine = targetLines[j].trim();
      if (fLine === tLine) {
        matches++;
      } else if (fLine.replace(/['"]/g, '"').replace(/[;,]$/, '') === tLine.replace(/['"]/g, '"').replace(/[;,]$/, '')) {
        matches += 0.9;
      }
    }
    var score = matches / targetLen;
    if (score > bestScore) {
      bestScore = score;
      bestStart = i;
      ties = 0;
    } else if (score === bestScore && score >= threshold) {
      ties++;
    }
  }

  if (bestScore >= threshold && ties === 0 && bestStart !== -1) {
    var lineStartIdx = 0;
    for (var k = 0; k < bestStart; k++) {
      lineStartIdx += fileLines[k].length + 1;
    }
    var matchedLength = 0;
    for (var m = 0; m < targetLen; m++) {
      matchedLength += fileLines[bestStart + m].length + (m < targetLen - 1 ? 1 : 0);
    }
    return {
      matchedText: normContent.substring(lineStartIdx, lineStartIdx + matchedLength),
      score: bestScore,
      startIndex: lineStartIdx,
      endIndex: lineStartIdx + matchedLength
    };
  }

  return null;
}

// Replace a unique search block using exact, fuzzy-line, then whitespace-collapsed matching
export function replaceUniqueBlock(content, searchStr, replaceStr, preserveOriginalCrlf) {
  var normContent = normalizeLineBreaks(content);
  var normSearch = normalizeLineBreaks(searchStr);
  var normReplace = normalizeLineBreaks(replaceStr);

  // Tier 1: Exact normalized substring match
  var idx = normContent.indexOf(normSearch);
  if (idx !== -1) {
    var exactResult = normContent.substring(0, idx) + normReplace + normContent.substring(idx + normSearch.length);
    if (preserveOriginalCrlf) {
      exactResult = exactResult.replace(/\n/g, '\r\n');
    }
    return { ok: true, content: exactResult };
  }

  // Tier 2: Fuzzy line-by-line similarity match
  var fuzzyMatch = findFuzzyLineMatch(normContent, normSearch, 0.85);
  if (fuzzyMatch) {
    var fuzzyResult = normContent.substring(0, fuzzyMatch.startIndex) + normReplace + normContent.substring(fuzzyMatch.endIndex);
    if (preserveOriginalCrlf) {
      fuzzyResult = fuzzyResult.replace(/\n/g, '\r\n');
    }
    return { ok: true, content: fuzzyResult };
  }

  // Tier 3: Whitespace-tokenized regex match
  var tokens = String(searchStr || '').trim().split(/\s+/);
  if (tokens.length === 0 || (tokens.length === 1 && tokens[0] === '')) {
    return { ok: false, reason: 'empty' };
  }

  var regexParts = [];
  for (var ti = 0; ti < tokens.length; ti++) {
    regexParts.push(th.escapeStringForRegExp(tokens[ti]));
  }
  var regex = new RegExp(regexParts.join('\\s+'), 'g');

  var matches = [];
  var matchObj;
  while ((matchObj = regex.exec(content)) !== null) {
    matches.push(matchObj);
  }
  if (matches.length === 0) {
    return { ok: false, reason: 'not_found' };
  }
  if (matches.length > 1) {
    return { ok: false, reason: 'ambiguous' };
  }

  var match = matches[0];
  var wsResult = content.substring(0, match.index) + replaceStr + content.substring(match.index + match[0].length);
  return { ok: true, content: wsResult };
}
