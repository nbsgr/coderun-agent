import * as tr from '../../manager/agent/taskRecord.js';
import * as pc from '../../providers/recovery/projectContinuation.js';

// decisionEngine.js — Decision engine for LLM conclusions and final outcomes
// Extracted from agentLoop.js. Handles concluding stream requests when tool execution completes.

/**
 * When the last conversation message was a tool result and the model did not output text,
 * forces a concluding response from the LLM confirming task completion.
 *
 * Returns { content, thinking } — empty strings on failure or if aborted.
 */
export async function forceConclusion(provider, config, messages, sessionCtx, signal, sendEvent) {
  if (!messages || messages.length === 0) {
    return { content: '', thinking: '' };
  }
  var lastMsg = messages[messages.length - 1];
  if (!lastMsg || lastMsg.role !== 'tool') {
    return { content: '', thinking: '' };
  }

  console.log('[DECISION ENGINE] Forcing a concluding response from LLM...');
  var concludingThinking = '';
  var concludingContent = '';

  try {
    var concludingMessages = tr.projectRequest(messages, sessionCtx);
    if (sessionCtx?.switchIteration) {
      concludingMessages = pc.project(concludingMessages, sessionCtx.switchIteration, sessionCtx.previousProviderMessages);
    }
    var concludingChatSignal = (signal && signal.signal) ? signal.signal : signal;
    var stream = provider.chat(config, concludingMessages, [], { signal: concludingChatSignal });

    var inThink = false;
    for await (var chunk of stream) {
      if (signal && (signal.stopped || signal.aborted)) {
        break;
      }
      if (chunk.content) {
        var text = String(chunk.content);
        if (!inThink && text.indexOf('<think>') !== -1) {
          var startIdx = text.indexOf('<think>');
          var before = text.substring(0, startIdx);
          if (before) {
            concludingContent += before;
            if (typeof sendEvent === 'function') sendEvent({ message: { role: 'assistant', content: before } });
          }
          var rest = text.substring(startIdx + 7);
          var endIdx = rest.indexOf('</think>');
          if (endIdx !== -1) {
            concludingThinking += rest.substring(0, endIdx);
            var after = rest.substring(endIdx + 8);
            if (after) {
              concludingContent += after;
              if (typeof sendEvent === 'function') sendEvent({ message: { role: 'assistant', content: after } });
            }
          } else {
            inThink = true;
            concludingThinking += rest;
          }
        } else if (inThink) {
          var closeIdx = text.indexOf('</think>');
          if (closeIdx !== -1) {
            concludingThinking += text.substring(0, closeIdx);
            inThink = false;
            var rem = text.substring(closeIdx + 8);
            if (rem) {
              concludingContent += rem;
              if (typeof sendEvent === 'function') sendEvent({ message: { role: 'assistant', content: rem } });
            }
          } else {
            concludingThinking += text;
          }
        } else {
          concludingContent += text;
          if (typeof sendEvent === 'function') {
            sendEvent({ message: { role: 'assistant', content: text } });
          }
        }
      }
      if (chunk.thinking) {
        concludingThinking += chunk.thinking;
      }
    }
  } catch (e) {
    console.error('[DECISION ENGINE] Failed to generate concluding response:', e);
  }

  return { content: concludingContent, thinking: concludingThinking };
}
