import { appendToolArguments } from '../../tools/shared/appendToolArguments.js';
import * as limits from '../../tools/shared/toolArgumentLimits.js';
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
var INCEPTION_TOOL_OPEN_MARKERS = [
  '<|inc_tool_call_ml|tool_calls>',
  '<|tool_calls|>',
  '<<tool_calls>',
  '<tool_calls>',
  '<|inc_tool_call_ml|invoke'
];
var INCEPTION_TOOL_CLOSE_MARKER = '</|inc_tool_call_ml|tool_calls>';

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

  if (Buffer.byteLength(trimmed) > limits.maxTurnBytes) return null;
  var targetStr = trimmed;
  var fenceMatch = targetStr.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) {
    targetStr = fenceMatch[1].trim();
  }

  var parsedObj = null;
  try {
    limits.validateArguments(targetStr);
    parsedObj = JSON.parse(targetStr);
  } catch (parseErr) {
    console.debug('[AGENT LOOP] Direct JSON tool parse fallback check:', parseErr ? parseErr.message : parseErr);
    var firstBrace = targetStr.indexOf('{');
    var lastBrace = targetStr.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        parsedObj = JSON.parse(limits.validateArguments(targetStr.substring(firstBrace, lastBrace + 1)));
      } catch (catchErr) {
        console.debug('[CODERUN] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
      }
    }
  }

  if (!parsedObj || typeof parsedObj !== 'object') return null;

  var extracted = [];
  if (Array.isArray(parsedObj.tool_calls) && parsedObj.tool_calls.length) {
    if (parsedObj.tool_calls.length > limits.maxCalls) throw new RangeError('Too many fallback tool calls');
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

function isPrefixOfInlineToolOpenMarker(text) {
  for (var i = 0; i < INCEPTION_TOOL_OPEN_MARKERS.length; i++) {
    if (INCEPTION_TOOL_OPEN_MARKERS[i].startsWith(text)) return true;
  }
  return false;
}

// Hold potential inline Mercury tool-call markup until it can be validated or shown as plain text.
export function processInlineToolMarkupChunk(text, state) {
  var currentState = state || {};
  if (!Array.isArray(currentState.blocks)) currentState.blocks = [];
  if (typeof currentState.pending !== 'string') currentState.pending = '';
  if (typeof currentState.buffer !== 'string') currentState.buffer = '';
  currentState.capturing = Boolean(currentState.capturing);

  var input = currentState.pending + String(text || '');
  var visible = '';
  currentState.pending = '';

  while (input) {
    if (currentState.capturing) {
      var closeIndex = input.indexOf(INCEPTION_TOOL_CLOSE_MARKER);
      if (closeIndex === -1) {
        currentState.buffer = appendToolArguments(currentState, currentState.blockBudget ||= {}, currentState.buffer, input);
        input = '';
        break;
      }
      var blockEnd = closeIndex + INCEPTION_TOOL_CLOSE_MARKER.length;
      currentState.buffer = appendToolArguments(currentState, currentState.blockBudget ||= {}, currentState.buffer, input.slice(0, blockEnd));
      if (currentState.blocks.length >= limits.maxCalls) throw new RangeError('Too many inline tool calls');
      currentState.blocks.push(currentState.buffer);
      currentState.blockBudget = null;
      currentState.buffer = '';
      currentState.capturing = false;
      input = input.slice(blockEnd);
      continue;
    }

    var markerIndex = -1;
    var markerLength = 0;
    for (var mi = 0; mi < INCEPTION_TOOL_OPEN_MARKERS.length; mi++) {
      var marker = INCEPTION_TOOL_OPEN_MARKERS[mi];
      var foundIndex = input.indexOf(marker);
      if (foundIndex !== -1 && (markerIndex === -1 || foundIndex < markerIndex)) {
        markerIndex = foundIndex;
        markerLength = marker.length;
      }
    }

    if (markerIndex !== -1) {
      visible += input.slice(0, markerIndex);
      currentState.buffer = input.slice(markerIndex);
      currentState.capturing = true;
      input = currentState.buffer.slice(markerLength);
      currentState.buffer = currentState.buffer.slice(0, markerLength);
      continue;
    }

    var heldLength = 0;
    for (var suffixLength = 1; suffixLength <= input.length; suffixLength++) {
      if (isPrefixOfInlineToolOpenMarker(input.slice(-suffixLength))) {
        heldLength = suffixLength;
      }
    }
    visible += heldLength > 0 ? input.slice(0, -heldLength) : input;
    currentState.pending = heldLength > 0 ? input.slice(-heldLength) : '';
    input = '';
  }

  return { content: visible, state: currentState };
}

function decodeInlineParameterText(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function matchesInlineSchemaType(value, expectedType) {
  if (expectedType === 'string') return typeof value === 'string';
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expectedType === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expectedType === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (expectedType === 'array') return Array.isArray(value);
  return true;
}

function validateInlineToolArguments(toolDef, args, toolName) {
  var schema = toolDef && toolDef.function && toolDef.function.parameters;
  if (!schema || typeof schema !== 'object') return true;
  var required = Array.isArray(schema.required) ? schema.required : [];
  for (var ri = 0; ri < required.length; ri++) {
    if (!Object.prototype.hasOwnProperty.call(args, required[ri])) {
      throw new Error('Inline tool call "' + toolName + '" is missing required parameter "' + required[ri] + '".');
    }
  }
  var properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : null;
  if (schema.additionalProperties === false && properties) {
    for (var key in args) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) {
        throw new Error('Inline tool call "' + toolName + '" has unknown parameter "' + key + '".');
      }
    }
  }
  if (properties) {
    for (var argName in args) {
      var argSchema = properties[argName];
      if (!argSchema || !argSchema.type) continue;
      var value = args[argName];
      if (!matchesInlineSchemaType(value, argSchema.type)) {
        throw new Error('Inline tool call "' + toolName + '" has an invalid value type for parameter "' + argName + '".');
      }
      if (Array.isArray(argSchema.enum) && argSchema.enum.indexOf(value) === -1) {
        throw new Error('Inline tool call "' + toolName + '" has an unsupported value for parameter "' + argName + '".');
      }
    }
  }
  return true;
}

// Convert a complete Mercury inline tool block only when every name and argument matches an active tool.
export function extractInceptionToolCalls(block, activeDefs, iteration) {
  if (typeof block !== 'string' || block.indexOf(INCEPTION_TOOL_CLOSE_MARKER) === -1) {
    throw new Error('Mercury returned an incomplete inline tool-call block.');
  }

  limits.checkBytes(Buffer.byteLength(block), limits.argumentLimit());
  var validDefs = Object.create(null);
  if (Array.isArray(activeDefs)) {
    for (var di = 0; di < activeDefs.length; di++) {
      var def = activeDefs[di];
      var defName = def && def.function && def.function.name;
      if (defName) validDefs[defName] = def;
    }
  }

  var invokePattern = /<\|inc_tool_call_ml\|invoke\b([^>]*)>([\s\S]*?)<\/\|inc_tool_call_ml\|invoke>/g;
  var calls = [];
  var invokeMatch;
  while ((invokeMatch = invokePattern.exec(block)) !== null) {
    var nameMatch = invokeMatch[1].match(/\bname="([^"]+)"/);
    var toolName = nameMatch && nameMatch[1];
    if (!toolName || !Object.prototype.hasOwnProperty.call(validDefs, toolName)) {
      throw new Error('Mercury returned an inline call for an unavailable tool.');
    }

    var args = {};
    var body = invokeMatch[2];
    var parameterPattern = /<\|inc_tool_call_ml\|parameter\b([^>]*)>([\s\S]*?)<\/\|inc_tool_call_ml\|parameter>/g;
    var parameterMatch;
    while ((parameterMatch = parameterPattern.exec(body)) !== null) {
      var parameterNameMatch = parameterMatch[1].match(/\bname="([^"]+)"/);
      var parameterStringMatch = parameterMatch[1].match(/\bstring="(true|false)"/);
      var parameterName = parameterNameMatch && parameterNameMatch[1];
      if (!parameterName || Object.prototype.hasOwnProperty.call(args, parameterName)) {
        throw new Error('Mercury returned an invalid or duplicate parameter for tool "' + toolName + '".');
      }
      var rawValue = decodeInlineParameterText(parameterMatch[2]);
      if (parameterStringMatch && parameterStringMatch[1] === 'true') {
        args[parameterName] = rawValue;
      } else {
        try {
          args[parameterName] = JSON.parse(limits.validateArguments(rawValue, toolName));
        } catch (argErr) {
          throw new Error('Mercury returned invalid JSON for parameter "' + parameterName + '" on tool "' + toolName + '".');
        }
      }
    }

    var remainingMarkup = block.replace(
      /<\|inc_tool_call_ml\|invoke\b[^>]*>[\s\S]*?<\/\|inc_tool_call_ml\|invoke>/g,
      ''
    );
    for (var oi = 0; oi < INCEPTION_TOOL_OPEN_MARKERS.length - 1; oi++) {
      remainingMarkup = remainingMarkup.split(INCEPTION_TOOL_OPEN_MARKERS[oi]).join('');
    }
    remainingMarkup = remainingMarkup.split(INCEPTION_TOOL_CLOSE_MARKER).join('');
    if (remainingMarkup.trim()) {
      throw new Error('Mercury returned malformed inline tool-call markup.');
    }
    if (body.replace(parameterPattern, '').trim()) {
      throw new Error('Mercury returned unrecognized inline arguments for tool "' + toolName + '".');
    }
    validateInlineToolArguments(validDefs[toolName], args, toolName);
    calls.push({
      id: 'call_inline_' + iteration + '_' + calls.length,
      type: 'function',
      function: {
        name: toolName,
        arguments: JSON.stringify(args)
      }
    });
  }

  if (calls.length === 0) {
    throw new Error('Mercury returned inline tool markup without a valid tool invocation.');
  }
  return calls;
}

// Return unfinished marker text as ordinary content, but reject an interrupted tool block.
export function finishInlineToolMarkup(state) {
  var currentState = state || {};
  if (currentState.capturing) {
    throw new Error('Mercury returned an incomplete inline tool-call block; no tool was executed.');
  }
  return currentState.pending || '';
}
