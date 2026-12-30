import * as cu from '../cacheRead.js';
import { appendToolArguments } from '../../tools/shared/appendToolArguments.js';
import * as limits from '../../tools/shared/toolArgumentLimits.js';
// ==========================================
// PARSE RESPONSES STREAM EVENTS
// Stateful event translator emitting standard CodeRun thinking/content/tool/usage chunks
// ==========================================

import * as rp from './readTextPart.js';
import * as rc from './completeResponse.js';

// Never splice incompatible snapshots into already emitted provider data.
function missingSuffix(previous, complete) {
  if (!complete || previous.startsWith(complete)) return '';
  if (!complete.startsWith(previous)) throw new Error('Conflicting provider output during stream recovery');
  return complete.slice(previous.length);
}

// Map OpenAI Responses usage fields to CodeRun standard prompt/completion/reasoning totals
function mapUsageTotals(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return null;
  }
  var usage = {};
  var input = rawUsage.input_tokens ?? rawUsage.prompt_tokens;
  var output = rawUsage.output_tokens ?? rawUsage.completion_tokens;
  if (Number.isFinite(input)) usage.prompt_tokens = input;
  if (Number.isFinite(output)) usage.completion_tokens = output;
  if (Number.isFinite(rawUsage.total_tokens)) usage.total_tokens = rawUsage.total_tokens;
  else if (Number.isFinite(usage.prompt_tokens) && Number.isFinite(usage.completion_tokens)) {
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
  }
  var cached = cu.tokens(rawUsage);
  if (Number.isFinite(cached) && cached >= 0) usage.cached_input_tokens = cached;
  var rt = rawUsage.output_tokens_details && rawUsage.output_tokens_details.reasoning_tokens;
  if (typeof rt === 'number' && Number.isFinite(rt) && rt >= 0) {
    usage.reasoning_tokens = rt;
  }
  return usage;
}

// Extract structured failure message from failed or error SSE events
function extractResponsesErrorMessage(event) {
  var errObj = (event && event.error) || (event && event.response && event.response.error) || null;
  if (errObj && errObj.message) {
    return String(errObj.message);
  }
  if (event && event.message) {
    return String(event.message);
  }
  return 'Responses stream failed.';
}

// Extract fallback reasoning summary/content text when a gateway emits reasoning only on output_item.done.
function extractCompletedReasoningText(item) {
  if (!item || item.type !== 'reasoning') return '';
  var parts = [];
  if (Array.isArray(item.summary)) {
    for (var si = 0; si < item.summary.length; si++) {
      if (item.summary[si] && item.summary[si].text) {
        parts.push(String(item.summary[si].text));
      }
    }
  }
  if (parts.length === 0 && Array.isArray(item.content)) {
    for (var ci = 0; ci < item.content.length; ci++) {
      if (item.content[ci] && item.content[ci].text) {
        parts.push(String(item.content[ci].text));
      }
    }
  }
  return parts.join('\n');
}

// Recover completed output text when a gateway omits output_text.delta events.
function extractCompletedOutputText(item) {
  if (!item || item.type !== 'message' || !Array.isArray(item.content)) return '';
  var parts = [];
  for (var i = 0; i < item.content.length; i++) {
    var part = item.content[i];
    if (part && part.type === 'output_text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join('');
}

// Create a per-stream parser converting Responses SSE events to CodeRun stream chunks.
export function createResponsesStreamParser() {
  var functionCallsByOutputIdx = {};
  var reasoningStreamedByOutIdx = {};
  var outputTextStreamedByOutIdx = {};
  var nextToolIndex = 0;
  var textParts = new Map();
  var reasoningParts = new Map();

  // Handle function_call and reasoning item addition/completion without duplicating streamed deltas
  function parseOutputItemEvent(event, isDone) {
    var item = event && event.item;
    var outIdx = (typeof event.output_index === 'number') ? event.output_index : 0;
    if (isDone && item?.type === 'message') {
      var tail = missingSuffix(outputTextStreamedByOutIdx[outIdx] || '', extractCompletedOutputText(item));
      if (!tail) return null;
      outputTextStreamedByOutIdx[outIdx] = (outputTextStreamedByOutIdx[outIdx] || '') + tail;
      return { content: tail };
    }
    if (isDone && item?.type === 'reasoning') {
      var thought = missingSuffix(reasoningStreamedByOutIdx[outIdx] || '', extractCompletedReasoningText(item));
      if (!thought) return null;
      reasoningStreamedByOutIdx[outIdx] = (reasoningStreamedByOutIdx[outIdx] || '') + thought;
      return { thinking: thought, thinkingKey: 'reasoning' };
    }
    if (!item || item.type !== 'function_call') {
      return null;
    }
    var slot = functionCallsByOutputIdx[outIdx];
    var known = Boolean(slot);
    if (!slot) {
      if (nextToolIndex >= limits.maxCalls) throw new RangeError('Too many tool calls');
      slot = {
        index: nextToolIndex,
        id: item.call_id || item.id || ('call_resp_' + nextToolIndex),
        name: item.name || '',
        args: ''
      };
      nextToolIndex += 1;
      functionCallsByOutputIdx[outIdx] = slot;
    }
    var previousId = slot.id;
    var previousName = slot.name;
    if (item.call_id) slot.id = item.call_id;
    else if (item.id && !slot.id) slot.id = item.id;
    if (item.name) slot.name = item.name;

    var argText = missingSuffix(slot.args, item.arguments || '');
    slot.args = appendToolArguments(functionCallsByOutputIdx, slot, slot.args, argText, slot.name);
    var metadataChanged = slot.id !== previousId || slot.name !== previousName;
    if (isDone && known && !argText && !metadataChanged) {
      return null;
    }

    return {
      tool_calls: [{
        index: slot.index,
        id: slot.id,
        type: 'function',
        function: {
          name: slot.name,
          arguments: argText
        }
      }]
    };
  }

  // Parse one raw Responses API SSE event into a CodeRun chunk object or null
  function parseEvent(event) {
    var chunk = parsePayload(event);
    if (!event || chunk?.error || chunk?.usage) return chunk;
    var usage = mapUsageTotals(event.response?.usage || event.usage);
    // Ignore empty initialization snapshots. Preserve content delivered with usage.
    if (!usage || !(usage.prompt_tokens > 0 || usage.completion_tokens > 0 ||
        usage.cached_input_tokens > 0 || (usage.cached_input_tokens === 0 && usage.prompt_tokens === undefined))) return chunk;
    return { ...chunk, usage };
  }

  function parsePayload(event) {
    if (!event || typeof event !== 'object') {
      return null;
    }
    var evType = event.type || '';

    if (evType === 'response.output_text.delta' || evType === 'response.output_text.done') {
      var text = rp.readTextPart(textParts, event, false);
      if (!text) return null;
      var index = event.output_index ?? 0;
      outputTextStreamedByOutIdx[index] = (outputTextStreamedByOutIdx[index] || '') + text;
      return { content: text };
    }

    if (/^response\.reasoning(?:(?:_summary)?_text)?\.(delta|done)$/.test(evType)) {
      var thought = rp.readTextPart(reasoningParts, event, true);
      if (!thought) return null;
      var rIdx = event.output_index ?? 0;
      reasoningStreamedByOutIdx[rIdx] = (reasoningStreamedByOutIdx[rIdx] || '') + thought;
      return { thinking: thought, thinkingKey: 'reasoning' };
    }

    if (evType === 'response.output_item.added') {
      return parseOutputItemEvent(event, false);
    }

    if (evType === 'response.function_call_arguments.delta') {
      var outIdx = (typeof event.output_index === 'number') ? event.output_index : 0;
      var slot = functionCallsByOutputIdx[outIdx];
      if (!slot) {
        if (nextToolIndex >= limits.maxCalls) throw new RangeError('Too many tool calls');
        slot = {
          index: nextToolIndex,
          id: event.item_id || ('call_resp_' + nextToolIndex),
          name: '',
          args: ''
        };
        nextToolIndex += 1;
        functionCallsByOutputIdx[outIdx] = slot;
      }
      var deltaArgs = typeof event.delta === 'string' ? event.delta : '';
      if (!deltaArgs) {
        return null;
      }
      slot.args = appendToolArguments(functionCallsByOutputIdx, slot, slot.args, deltaArgs, slot.name);
      return {
        tool_calls: [{
          index: slot.index,
          id: slot.id,
          type: 'function',
          function: {
            name: '',
            arguments: deltaArgs
          }
        }]
      };
    }

    if (evType === 'response.function_call_arguments.done') {
      return parseOutputItemEvent({ output_index: event.output_index, item: {
        type: 'function_call', arguments: event.arguments, name: event.name, id: event.item_id, call_id: event.call_id
      } }, true);
    }
    if (evType === 'response.output_item.done') {
      return parseOutputItemEvent(event, true);
    }

    if (evType === 'response.completed' || evType === 'response.incomplete') {
      var mappedUsage = mapUsageTotals(event.response?.usage || event.usage);
      return rc.completeResponse(event, parseOutputItemEvent, mappedUsage);
    }

    if (evType === 'error' || evType === 'response.failed' || evType === 'response.error') {
      return { error: extractResponsesErrorMessage(event) };
    }

    return null;
  }

  return { parseEvent: parseEvent };
}
