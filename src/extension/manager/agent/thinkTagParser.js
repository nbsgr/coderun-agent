// thinkTagParser.js
// Parses streaming inline think/reasoning tags and extracts JSON-embedded fallback tool calls.
// Pure functions, traditional function declarations only.

// ==========================================
// THINK TAGS & FALLBACK TOOL CALL EXTRACTION
// ==========================================

var THINK_TAG_PAIRS = [
  { open: '\uE000', close: '\uE001' },
  { open: '<think>', close: '</think>' },
  { open: '<thought>', close: '</thought>' },
  { open: '<thinking>', close: '</thinking>' },
  { open: '<reasoning>', close: '</reasoning>' }
];

export function processThinkTags(text, inThinkTag, buffer) {
  var contentPart = '';
  var thinkingPart = '';
  buffer += text;

  while (true) {
    if (!inThinkTag) {
      var startIdx = -1;
      var matchedPair = null;
      for (var pi = 0; pi < THINK_TAG_PAIRS.length; pi++) {
        var pair = THINK_TAG_PAIRS[pi];
        var idx = buffer.indexOf(pair.open);
        if (idx !== -1 && (startIdx === -1 || idx < startIdx)) {
          startIdx = idx;
          matchedPair = pair;
        }
      }
      if (startIdx !== -1 && matchedPair) {
        contentPart += buffer.substring(0, startIdx);
        inThinkTag = matchedPair.close;
        buffer = buffer.substring(startIdx + matchedPair.open.length);
      } else {
        var partialLen = 0;
        for (var i = 1; i <= Math.min(buffer.length, 11); i++) {
          var tail = buffer.slice(-i);
          var hasMatch = false;
          for (var p2 = 0; p2 < THINK_TAG_PAIRS.length; p2++) {
            if (THINK_TAG_PAIRS[p2].open.startsWith(tail)) {
              hasMatch = true;
              break;
            }
          }
          if (hasMatch) {
            partialLen = i;
            break;
          }
        }
        contentPart += buffer.substring(0, buffer.length - partialLen);
        buffer = buffer.substring(buffer.length - partialLen);
        break;
      }
    } else {
      var closeTag = (typeof inThinkTag === 'string') ? inThinkTag : '</think>';
      var endIdx = buffer.indexOf(closeTag);
      var closeLen = closeTag.length;
      if (endIdx === -1) {
        for (var cpi = 0; cpi < THINK_TAG_PAIRS.length; cpi++) {
          var cPair = THINK_TAG_PAIRS[cpi];
          var altIdx = buffer.indexOf(cPair.close);
          if (altIdx !== -1 && (endIdx === -1 || altIdx < endIdx)) {
            endIdx = altIdx;
            closeLen = cPair.close.length;
          }
        }
      }
      if (endIdx !== -1) {
        thinkingPart += buffer.substring(0, endIdx);
        inThinkTag = false;
        buffer = buffer.substring(endIdx + closeLen);
      } else {
        var partialLen2 = 0;
        for (var k = 1; k <= Math.min(buffer.length, 12); k++) {
          var tail2 = buffer.slice(-k);
          var hasCloseMatch = false;
          if (closeTag.startsWith(tail2)) {
            hasCloseMatch = true;
          } else {
            for (var cpi2 = 0; cpi2 < THINK_TAG_PAIRS.length; cpi2++) {
              if (THINK_TAG_PAIRS[cpi2].close.startsWith(tail2)) {
                hasCloseMatch = true;
                break;
              }
            }
          }
          if (hasCloseMatch) {
            partialLen2 = k;
            break;
          }
        }
        thinkingPart += buffer.substring(0, buffer.length - partialLen2);
        buffer = buffer.substring(buffer.length - partialLen2);
        break;
      }
    }
  }

  return { content: contentPart, thinking: thinkingPart, inThinkTag: inThinkTag, buffer: buffer };
}

export function extractFallbackToolCalls(content, activeDefs, iteration) {
  if (!content || typeof content !== 'string') return null;
  var trimmed = content.trim();
  if (trimmed.indexOf('{') === -1) return null;

  var validNames = {};
  if (activeDefs && activeDefs.length) {
    for (var d = 0; d < activeDefs.length; d++) {
      var def = activeDefs[d];
      var name = (def.function && def.function.name) || def.name;
      if (name) validNames[name] = true;
    }
  }

  var targetStr = trimmed;
  var fenceMatch = targetStr.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) {
    targetStr = fenceMatch[1].trim();
  }

  var parsedObj = null;
  try {
    parsedObj = JSON.parse(targetStr);
  } catch (parseErr) {
    console.debug('[AGENT LOOP] Direct JSON tool parse fallback check:', parseErr ? parseErr.message : parseErr);
    var firstBrace = targetStr.indexOf('{');
    var lastBrace = targetStr.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        parsedObj = JSON.parse(targetStr.substring(firstBrace, lastBrace + 1));
      } catch (catchErr) {
        console.debug('[CODERUN] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
      }
    }
  }

  if (!parsedObj || typeof parsedObj !== 'object') return null;

  var extracted = [];
  if (Array.isArray(parsedObj.tool_calls) && parsedObj.tool_calls.length) {
    for (var i = 0; i < parsedObj.tool_calls.length; i++) {
      var tc = parsedObj.tool_calls[i];
      var tcName = (tc.function && tc.function.name) || tc.name;
      if (tcName && (!validNames || Object.keys(validNames).length === 0 || validNames[tcName])) {
        var tcArgs = (tc.function && tc.function.arguments) || tc.arguments || {};
        extracted.push({
          id: tc.id || ('call_' + iteration + '_' + i),
          type: 'function',
          function: {
            name: tcName,
            arguments: typeof tcArgs === 'string' ? tcArgs : JSON.stringify(tcArgs)
          }
        });
      }
    }
  } else if (parsedObj.name && (parsedObj.arguments || parsedObj.parameters)) {
    var singleName = parsedObj.name;
    if (!validNames || Object.keys(validNames).length === 0 || validNames[singleName]) {
      var sArgs = parsedObj.arguments || parsedObj.parameters || {};
      extracted.push({
        id: parsedObj.id || ('call_' + iteration + '_0'),
        type: 'function',
        function: {
          name: singleName,
          arguments: typeof sArgs === 'string' ? sArgs : JSON.stringify(sArgs)
        }
      });
    }
  }

  if (extracted.length > 0) {
    return {
      toolCalls: extracted,
      cleanedContent: fenceMatch ? content.replace(fenceMatch[0], '').trim() : ''
    };
  }
  return null;
}
