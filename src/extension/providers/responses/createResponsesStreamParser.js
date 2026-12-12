// ==========================================
// PARSE RESPONSES STREAM EVENTS
// Stateful event translator emitting standard CodeRun thinking/content/tool/usage chunks
// ==========================================

// Map OpenAI Responses usage fields to CodeRun standard prompt/completion/reasoning totals
function mapUsageTotals(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return null;
  }
  var promptTokens = Number(rawUsage.input_tokens || 0);
  var completionTokens = Number(rawUsage.output_tokens || 0);
  var totalTokens = Number(rawUsage.total_tokens || (promptTokens + completionTokens));
  var usage = {
    prompt_tokens: Number.isFinite(promptTokens) ? promptTokens : 0,
    completion_tokens: Number.isFinite(completionTokens) ? completionTokens : 0,
    total_tokens: Number.isFinite(totalTokens) ? totalTokens : 0
  };
  var rt = rawUsage.output_tokens_details && rawUsage.output_tokens_details.reasoning_tokens;
  if (typeof rt === 'number' && Number.isFinite(rt) && rt > 0) {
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
  return parts.join('\n').trim();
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

  // Handle function_call and reasoning item addition/completion without duplicating streamed deltas
  function parseOutputItemEvent(event, isDone) {
    var item = event && event.item;
    var outIdx = (typeof event.output_index === 'number') ? event.output_index : 0;
    if (isDone && item && item.type === 'message' && !outputTextStreamedByOutIdx[outIdx]) {
      var completedText = extractCompletedOutputText(item);
      if (completedText) {
        outputTextStreamedByOutIdx[outIdx] = true;
        return { content: completedText };
      }
    }
    if (isDone && item && item.type === 'reasoning' && !reasoningStreamedByOutIdx[outIdx]) {
      var doneReasonText = extractCompletedReasoningText(item);
      if (doneReasonText) {
        reasoningStreamedByOutIdx[outIdx] = true;
        return { thinking: doneReasonText, thinkingKey: 'reasoning' };
      }
      return null;
    }
    if (!item || item.type !== 'function_call') {
      return null;
    }
    var slot = functionCallsByOutputIdx[outIdx];
    if (!slot) {
      slot = {
        index: nextToolIndex,
        id: item.call_id || item.id || ('call_resp_' + nextToolIndex),
        name: item.name || '',
        hasStreamedArgs: false
      };
      nextToolIndex += 1;
      functionCallsByOutputIdx[outIdx] = slot;
    }
    var previousId = slot.id;
    var previousName = slot.name;
    if (item.call_id) slot.id = item.call_id;
    else if (item.id && !slot.id) slot.id = item.id;
    if (item.name) slot.name = item.name;

    var argText = '';
    if (typeof item.arguments === 'string' && item.arguments.length > 0 && !slot.hasStreamedArgs) {
      argText = item.arguments;
      slot.hasStreamedArgs = true;
    }

    var metadataChanged = slot.id !== previousId || slot.name !== previousName;
    if (isDone && !argText && slot.hasStreamedArgs && !metadataChanged) {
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
    if (!event || typeof event !== 'object') {
      return null;
    }
    var evType = event.type || '';

    if (evType === 'response.output_text.delta') {
      if (!event.delta) return null;
      outputTextStreamedByOutIdx[typeof event.output_index === 'number' ? event.output_index : 0] = true;
      return { content: String(event.delta) };
    }

    if (evType === 'response.reasoning_summary_text.delta' || evType === 'response.reasoning_text.delta') {
      var rIdx = (typeof event.output_index === 'number') ? event.output_index : 0;
      if (event.delta) {
        reasoningStreamedByOutIdx[rIdx] = true;
        return { thinking: String(event.delta), thinkingKey: 'reasoning' };
      }
      return null;
    }

    if (evType === 'response.output_item.added') {
      return parseOutputItemEvent(event, false);
    }

    if (evType === 'response.function_call_arguments.delta') {
      var outIdx = (typeof event.output_index === 'number') ? event.output_index : 0;
      var slot = functionCallsByOutputIdx[outIdx];
      if (!slot) {
        slot = {
          index: nextToolIndex,
          id: event.item_id || ('call_resp_' + nextToolIndex),
          name: '',
          hasStreamedArgs: false
        };
        nextToolIndex += 1;
        functionCallsByOutputIdx[outIdx] = slot;
      }
      var deltaArgs = typeof event.delta === 'string' ? event.delta : '';
      if (!deltaArgs) {
        return null;
      }
      slot.hasStreamedArgs = true;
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

    if (evType === 'response.output_item.done') {
      return parseOutputItemEvent(event, true);
    }

    if (evType === 'response.completed' || evType === 'response.incomplete') {
      var mappedUsage = mapUsageTotals(event.response && event.response.usage);
      return mappedUsage ? { usage: mappedUsage } : null;
    }

    if (evType === 'response.failed' || evType === 'response.error') {
      return { error: extractResponsesErrorMessage(event) };
    }

    return null;
  }

  return { parseEvent: parseEvent };
}
