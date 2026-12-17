// ==========================================
// STREAMED PROVIDER TOOL CALL ASSEMBLY
// ==========================================
// Share argument reconstruction between live streams and interrupted journal replay.
export function accumulateChunkToolCalls(chunkToolCalls, toolCalls) {
  for (var tc of chunkToolCalls) {
    var tcIndex = (typeof tc.index === 'number') ? tc.index : toolCalls.length;
    if (!toolCalls[tcIndex]) {
      toolCalls[tcIndex] = {
        index: tcIndex,
        id: tc.id,
        type: tc.type || 'function',
        function: {
          name: (tc.function && tc.function.name) || tc.name || '',
          arguments: ''
        }
      };
    }
    var slot = toolCalls[tcIndex];
    // Retain provider metadata even if it arrives after the argument fragments.
    for (var field of Object.keys(tc)) {
      if (field !== 'function' && field !== 'arguments' && field !== 'id' && field !== 'type' && tc[field] !== undefined) slot[field] = tc[field];
    }
    if (tc.id) slot.id = tc.id;
    if (tc.type) slot.type = tc.type;
    if (tc.function) {
      if (tc.function.name) slot.function.name = tc.function.name;
      if (typeof tc.function.arguments === 'string') {
        slot.function.arguments += tc.function.arguments;
      } else if (tc.function.arguments != null) {
        try {
          slot.function.arguments += JSON.stringify(tc.function.arguments);
        } catch (serErr) {
          console.debug('[AGENT LOOP] Non-JSON tool arg serialized as string:', serErr ? serErr.message : serErr);
          slot.function.arguments += String(tc.function.arguments);
        }
      }
    } else if (tc.name) {
      slot.function.name = slot.function.name || tc.name;
      if (typeof tc.arguments === 'string') {
        slot.function.arguments += tc.arguments;
      } else if (tc.arguments != null) {
        try {
          slot.function.arguments += JSON.stringify(tc.arguments);
        } catch (serErr2) {
          console.debug('[AGENT LOOP] Non-JSON tool arg serialized as string:', serErr2 ? serErr2.message : serErr2);
          slot.function.arguments += String(tc.arguments);
        }
      }
    }
  }

  var streamingView = [];
  for (var svIndex = 0; svIndex < toolCalls.length; svIndex++) {
    var tElement = toolCalls[svIndex];
    if (tElement) {
      streamingView.push({
        ...tElement,
        index: tElement.index,
        id: tElement.id,
        type: tElement.type,
        function: { name: tElement.function.name, arguments: tElement.function.arguments }
      });
    }
  }
  return streamingView;
}
