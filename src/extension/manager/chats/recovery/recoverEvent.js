// ==========================================
// RECONSTRUCT VERIFIED TURN EVENTS
// ==========================================
import * as cr from '../commit/checkResponse.js';
import * as ac from '../../agent/accumulateChunkToolCalls.js';
import * as ot from '../../../repository/chats/journal/observeTurn.js';

// Apply one verified event to an isolated session. Recovery never dispatches tools.
export function recoverEvent(state, event) {
  var data = event.payload;
  state.id = event.conversationId;
  state.run = event.runId;
  state.manifest ||= ot.createManifest(state.id);
  ot.observeTurn(state.manifest, event.type, data);
  if (data?.sessionId && data.sessionId !== state.id) return;
  if (event.type === 'hook_run' && data?.promptId && data.row?.executionId) {
    state.hookPromptId = data.promptId;
    state.hooks ||= new Map();
    state.hooks.set(data.row.executionId, data.row);
  }
  if (event.type === 'prompt' && data.msgId) state.messages.set(data.msgId, data);
  if (event.type === 'history') {
    for (var message of data) {
      if (!message.msgId) continue;
      var reserved = message.role === 'assistant' && state.partial.get(message.iteration);
      if (message.role === 'assistant') {
        cr.checkResponse(message, state.manifest.responses.get(message.iteration), true);
        if (reserved?.thinkingKey) message.thinkingKey ||= reserved.thinkingKey;
      }
      if (reserved && reserved.msgId !== message.msgId) {
        var ordered = new Map();
        for (var [key, value] of state.messages) {
          if (key === reserved.msgId) ordered.set(message.msgId, message);
          else ordered.set(key, value);
        }
        state.messages = ordered;
      }
      state.messages.set(message.msgId, message);
      if (message.role === 'assistant') state.partial.delete(message.iteration);
    }
  }
  if (event.type === 'chunk') {
    var chunk = data.chunk;
    var partial = state.partial.get(data.iteration) || {
      role: 'assistant', msgId: state.run + '-partial-' + data.iteration, runId: state.run,
      iteration: data.iteration, timestamp: event.time, status: 'interrupted', content: '', thinking: ''
    };
    if (chunk.tool_calls?.length) {
      partial.tool_calls ||= [];
      ac.accumulateChunkToolCalls(chunk.tool_calls, partial.tool_calls);
    }
    if (chunk.thinkingKey) partial.thinkingKey = chunk.thinkingKey;
    if (chunk.signature) {
      partial.signatures ||= {};
      var index = chunk.blockIndex || 0;
      partial.signatures[index] = (partial.signatures[index] || '') + chunk.signature;
    }
    // Reserve the position at first emission, even when the history snapshot arrives later.
    state.partial.set(data.iteration, partial);
    if (!state.messages.has(partial.msgId)) state.messages.set(partial.msgId, partial);
  }
  if (event.type === 'tool_calls') state.batches.push(data);
  if (event.type === 'turn_error' && data?.error) {
    state.failure = {
      role: 'assistant', kind: 'assistant', turnError: true, status: 'failed', msgId: state.run + '-error',
      runId: state.run, timestamp: event.time, content: '', error: data.error,
      nonRetryable: Boolean(data.nonRetryable)
    };
  }
  if (event.type === 'committed') state.finished = true;
}
