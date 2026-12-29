// providerUtils.js — Shared streaming timeouts, SSE JSON framing, thinking extraction, and OpenAI message conversion
// Pure module functions, traditional function declarations only.

export function createCompositeTimeoutSignal(callerSignal, timeoutMs) {
  var controller = new AbortController();
  var timer = null;

  function onCallerAbort() {
    controller.abort(callerSignal && callerSignal.reason);
  }

  if (callerSignal) {
    if (callerSignal.aborted || callerSignal.stopped) {
      controller.abort();
    } else if (typeof callerSignal.addEventListener === 'function') {
      callerSignal.addEventListener('abort', onCallerAbort);
    }
  }

  if (typeof timeoutMs === 'number' && timeoutMs > 0) {
    timer = setTimeout(function onCompositeTimeout() {
      var err = new Error('Request timed out after ' + Math.round(timeoutMs / 1000) + 's');
      err.code = 'ETIMEDOUT';
      controller.abort(err);
    }, timeoutMs);
  }

  function cleanup() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (callerSignal && typeof callerSignal.removeEventListener === 'function') {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }

  return {
    signal: controller.signal,
    cleanup: cleanup
  };
}

export async function* withStreamTimeout(stream, initialTimeoutMs, idleTimeoutMs, signal) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    return;
  }
  var iterator = stream[Symbol.asyncIterator]();
  var isFirst = true;
  var interrupted = false;

  function isCancelled() {
    return Boolean(signal && (signal.aborted || signal.stopped));
  }

  try {
    while (true) {
      if (isCancelled()) {
        break;
      }

      var timeoutLimit = isFirst ? initialTimeoutMs : idleTimeoutMs;
      var timerId = null;
      var stopPollId = null;
      var abortHandler = null;

      function raceExecutor(resolve, reject) {
        function onTimeout() {
          var timeoutErr = new Error(isFirst
            ? ('Connection timed out: No initial response received from model within ' + Math.round(initialTimeoutMs / 1000) + 's.')
            : ('Stream stalled: Connection remained idle with no data for ' + Math.round(idleTimeoutMs / 1000) + 's.'));
          timeoutErr.code = 'ETIMEDOUT';
          reject(timeoutErr);
        }
        timerId = setTimeout(onTimeout, timeoutLimit);

        abortHandler = function onSignalAbort() {
          var abortErr = new Error('Stream aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        };

        if (signal) {
          if (isCancelled()) {
            abortHandler();
            return;
          }
          if (typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', abortHandler);
          } else {
            stopPollId = setInterval(function pollSignalStopped() {
              if (isCancelled()) {
                abortHandler();
              }
            }, 100);
          }
        }
      }

      var guardPromise = new Promise(raceExecutor);
      try {
        var nextResult = await Promise.race([
          iterator.next(),
          guardPromise
        ]);
        if (timerId) clearTimeout(timerId);
        if (stopPollId) clearInterval(stopPollId);
        if (signal && abortHandler && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', abortHandler);
        }

        if (!nextResult || nextResult.done) {
          break;
        }
        isFirst = false;
        yield nextResult.value;
      } catch (raceErr) {
        interrupted = true;
        if (timerId) clearTimeout(timerId);
        if (stopPollId) clearInterval(stopPollId);
        if (signal && abortHandler && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', abortHandler);
        }
        if (raceErr && raceErr.name === 'AbortError' && isCancelled()) {
          break;
        }
        throw raceErr;
      }
    }
  } finally {
    if (typeof iterator.return === 'function') {
      try {
        // Async generators queue return behind an outstanding read. Do not block timeout delivery.
        if (interrupted && stream.controller && typeof stream.controller.abort === 'function') stream.controller.abort();
        var cleanup = Promise.resolve(iterator.return());
        function reportCleanup(error) {
          console.debug('[PROVIDER] Deferred iterator cleanup:', error.message);
        }
        if (interrupted) cleanup.catch(reportCleanup);
        else await cleanup;
      } catch (retErr) {
        console.debug('[PROVIDER] Stream iterator return cleanup:', retErr ? retErr.message : retErr);
      }
    }
  }
}

export async function* iterSseJsonEvents(response, logTag, idleTimeoutMs, callerSignal) {
  if (!response || !response.body || typeof response.body.getReader !== 'function') {
    return;
  }
  var reader = response.body.getReader();
  var decoder = new TextDecoder('utf-8');
  var buffer = '';
  var timeoutMs = (typeof idleTimeoutMs === 'number' && idleTimeoutMs > 0) ? idleTimeoutMs : 60000;

  function parseFrame(rawFrame) {
    var lines = String(rawFrame || '').split(/\r?\n/);
    var eventType = 'message';
    var dataLines = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line || line.charAt(0) === ':') continue;
      if (line.indexOf('event:') === 0) {
        eventType = line.slice(6).trim() || 'message';
      } else if (line.indexOf('data:') === 0) {
        var val = line.slice(5);
        if (val.charAt(0) === ' ') val = val.slice(1);
        dataLines.push(val);
      }
    }
    if (dataLines.length === 0) return null;
    var payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') return null;
    try {
      return { eventType: eventType, data: JSON.parse(payload) };
    } catch (parseErr) {
      console.warn('[' + (logTag || 'SSE') + '] Failed to parse SSE JSON frame:', parseErr ? parseErr.message : parseErr);
      return null;
    }
  }

  function findNextDelimiter(buf) {
    var crlfIdx = buf.indexOf('\r\n\r\n');
    var lfIdx = buf.indexOf('\n\n');
    if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
      return { index: crlfIdx, len: 4 };
    }
    if (lfIdx !== -1) {
      return { index: lfIdx, len: 2 };
    }
    return null;
  }

  try {
    while (true) {
      if (callerSignal && (callerSignal.aborted || callerSignal.stopped)) {
        break;
      }

      var readTimer = null;
      var readTimeoutPromise = new Promise(function sseReadTimeoutExec(_, reject) {
        readTimer = setTimeout(function onSseReadTimeout() {
          var tErr = new Error((logTag || 'Provider') + ' stream stalled with no data for ' + Math.round(timeoutMs / 1000) + 's.');
          tErr.code = 'ETIMEDOUT';
          reject(tErr);
        }, timeoutMs);
      });

      var step;
      try {
        step = await Promise.race([reader.read(), readTimeoutPromise]);
      } finally {
        if (readTimer) clearTimeout(readTimer);
      }

      if (step.done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(step.value, { stream: true });

      while (true) {
        var delim = findNextDelimiter(buffer);
        if (!delim) break;
        var frame = buffer.slice(0, delim.index);
        buffer = buffer.slice(delim.index + delim.len);
        var parsedFrame = parseFrame(frame);
        if (parsedFrame) {
          yield parsedFrame;
        }
      }
    }

    if (buffer && buffer.trim()) {
      var tailFrame = parseFrame(buffer);
      if (tailFrame) {
        yield tailFrame;
      }
    }
  } finally {
    if (typeof reader.cancel === 'function') {
      try {
        await reader.cancel();
      } catch (cancelErr) {
        console.debug('[' + (logTag || 'SSE') + '] Reader cancel cleanup:', cancelErr ? cancelErr.message : cancelErr);
      }
    }
    if (typeof reader.releaseLock === 'function') {
      try {
        reader.releaseLock();
      } catch (relErr) {
        console.debug('[' + (logTag || 'SSE') + '] Reader releaseLock cleanup:', relErr ? relErr.message : relErr);
      }
    }
  }
}

export function extractThinkingValue(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object') {
    if (typeof val.content === 'string') return val.content;
    if (typeof val.text === 'string') return val.text;
    if (Array.isArray(val)) {
      var parts = [];
      for (var i = 0; i < val.length; i++) {
        var part = val[i];
        if (typeof part === 'string') parts.push(part);
        else if (part && typeof part.text === 'string') parts.push(part.text);
      }
      return parts.join('');
    }
  }
  return '';
}

function detectThinkingKey(obj) {
  if (!obj || typeof obj !== 'object') return 'thought';
  if (obj.reasoning_content) return 'reasoning_content';
  if (obj.reasoning) return 'reasoning';
  if (obj.thinking) return 'thinking';
  return 'thought';
}

export function getConfiguredOutputTokenLimit(config) {
  if (!config || typeof config !== 'object') {
    return { limit: 0, parameter: '' };
  }
  var completionLimit = Math.floor(Number(config.max_completion_tokens || config.maxCompletionTokens || 0));
  if (Number.isFinite(completionLimit) && completionLimit > 0) {
    return { limit: completionLimit, parameter: 'max_completion_tokens' };
  }
  var outputLimit = Math.floor(Number(config.max_output_tokens || config.maxOutputTokens || config.maxTokens || 0));
  if (Number.isFinite(outputLimit) && outputLimit > 0) {
    return { limit: outputLimit, parameter: 'max_tokens' };
  }
  return { limit: 0, parameter: '' };
}

export function applyConfiguredOutputTokenLimit(body, config) {
  var outputLimit = getConfiguredOutputTokenLimit(config);
  if (outputLimit.parameter) {
    body[outputLimit.parameter] = outputLimit.limit;
  }
  return outputLimit.limit;
}

// Return a shallow config copy with explicit output token fields clamped to maxAllowedTokens
export function cloneConfigWithClampedOutputLimit(config, maxAllowedTokens) {
  var cfg = config && typeof config === 'object' ? Object.assign({}, config) : {};
  var cap = Math.floor(Number(maxAllowedTokens) || 0);
  if (cap <= 0) return cfg;
  if (cfg.max_completion_tokens) cfg.max_completion_tokens = Math.min(Number(cfg.max_completion_tokens) || cap, cap);
  if (cfg.maxCompletionTokens) cfg.maxCompletionTokens = Math.min(Number(cfg.maxCompletionTokens) || cap, cap);
  if (cfg.max_output_tokens) cfg.max_output_tokens = Math.min(Number(cfg.max_output_tokens) || cap, cap);
  if (cfg.maxOutputTokens) cfg.maxOutputTokens = Math.min(Number(cfg.maxOutputTokens) || cap, cap);
  if (cfg.maxTokens) cfg.maxTokens = Math.min(Number(cfg.maxTokens) || cap, cap);
  return cfg;
}

export function extractOpenAIStyleChunk(data) {
  var result = {};
  if (data && data.usage && typeof data.usage === 'object') {
    var pt = (typeof data.usage.prompt_tokens === 'number' && Number.isFinite(data.usage.prompt_tokens))
      ? data.usage.prompt_tokens
      : ((typeof data.usage.input_tokens === 'number' && Number.isFinite(data.usage.input_tokens)) ? data.usage.input_tokens : null);
    var ct = (typeof data.usage.completion_tokens === 'number' && Number.isFinite(data.usage.completion_tokens))
      ? data.usage.completion_tokens
      : ((typeof data.usage.output_tokens === 'number' && Number.isFinite(data.usage.output_tokens)) ? data.usage.output_tokens : null);
    var tt = (typeof data.usage.total_tokens === 'number' && Number.isFinite(data.usage.total_tokens))
      ? data.usage.total_tokens
      : (pt !== null && ct !== null ? (pt + ct) : null);
    var rt = (data.usage.completion_tokens_details && typeof data.usage.completion_tokens_details.reasoning_tokens === 'number' && Number.isFinite(data.usage.completion_tokens_details.reasoning_tokens))
      ? data.usage.completion_tokens_details.reasoning_tokens
      : ((typeof data.usage.reasoning_tokens === 'number' && Number.isFinite(data.usage.reasoning_tokens)) ? data.usage.reasoning_tokens : null);
    var cachedTok = (data.usage.prompt_tokens_details && typeof data.usage.prompt_tokens_details.cached_tokens === 'number' && Number.isFinite(data.usage.prompt_tokens_details.cached_tokens))
      ? data.usage.prompt_tokens_details.cached_tokens
      : ((data.usage.input_tokens_details && typeof data.usage.input_tokens_details.cached_tokens === 'number' && Number.isFinite(data.usage.input_tokens_details.cached_tokens))
        ? data.usage.input_tokens_details.cached_tokens
        : ((typeof data.usage.cached_input_tokens === 'number' && Number.isFinite(data.usage.cached_input_tokens))
          ? data.usage.cached_input_tokens
          : ((typeof data.usage.cache_read_input_tokens === 'number' && Number.isFinite(data.usage.cache_read_input_tokens)) ? data.usage.cache_read_input_tokens : null)));

    if (pt !== null || ct !== null || tt !== null || cachedTok !== null) {
      result.usage = {};
      if (pt !== null) result.usage.prompt_tokens = pt;
      if (ct !== null) result.usage.completion_tokens = ct;
      if (tt !== null) result.usage.total_tokens = tt;
      if (cachedTok !== null) result.usage.cached_input_tokens = cachedTok;
      if (rt !== null && rt > 0) result.usage.reasoning_tokens = rt;
    }
  }

  var choice = data && data.choices && data.choices[0];
  var delta = choice ? (choice.delta || choice.message) : null;

  if (delta) {
    if (delta.content) result.content = delta.content;

    if (delta.reasoning) {
      result.thinking = extractThinkingValue(delta.reasoning);
      result.thinkingKey = 'reasoning';
    } else if (delta.reasoning_content) {
      result.thinking = extractThinkingValue(delta.reasoning_content);
      result.thinkingKey = 'reasoning_content';
    } else if (delta.thinking) {
      result.thinking = extractThinkingValue(delta.thinking);
      result.thinkingKey = 'thinking';
    } else if (delta.thought) {
      result.thinking = extractThinkingValue(delta.thought);
      result.thinkingKey = 'thought';
    }

    if (delta.tool_calls) {
      result.tool_calls = delta.tool_calls;
    }
  }

  if (!result.thinking) {
    var topSource = null;
    if (data && (data.reasoning_content || data.reasoning || data.thinking || data.thought)) {
      topSource = data;
    } else if (choice && (choice.reasoning_content || choice.reasoning || choice.thinking || choice.thought)) {
      topSource = choice;
    }
    if (topSource) {
      var topVal = topSource.reasoning_content || topSource.reasoning || topSource.thinking || topSource.thought;
      var topText = extractThinkingValue(topVal);
      if (topText) {
        result.thinking = topText;
        result.thinkingKey = detectThinkingKey(topSource);
      }
    } else {
      var topSummary = (data && data.reasoning_summary) || (choice && choice.reasoning_summary) || (delta && delta.reasoning_summary);
      if (topSummary) {
        var summaryText = extractThinkingValue(topSummary);
        if (summaryText) {
          result.thinking = summaryText;
          result.thinkingKey = 'reasoning_content';
          result._isSummary = true;
        }
      }
    }
  }

  return result;
}

export function convertOpenAIStyleMessages(messages, options) {
  var opts = options || {};
  var strictOpenAI = Boolean(opts.strictOpenAI);
  var includeToolName = Boolean(opts.includeToolName);
  var preserveThoughtSignature = Boolean(opts.preserveThoughtSignature);

  var converted = [];
  for (var i = 0; i < (messages || []).length; i++) {
    var m = messages[i];
    if (!m) continue;
    var msg = { role: m.role, content: (m.content !== undefined && m.content !== null) ? m.content : '' };

    if (m.role === 'tool' && typeof msg.content !== 'string') {
      try {
        msg.content = JSON.stringify(msg.content);
      } catch (_) {
        msg.content = String(msg.content);
      }
    }
    if (includeToolName && m.role === 'tool') {
      msg.name = m.tool_name || m.name || '';
    }

    if (m.tool_calls && m.tool_calls.length) {
      if (!msg.content) {
        msg.content = null;
      }
      var convertedToolCalls = [];
      for (var tcIndex = 0; tcIndex < m.tool_calls.length; tcIndex++) {
        var tc = m.tool_calls[tcIndex];
        var args = (tc.function && tc.function.arguments) || tc.arguments || {};
        if (typeof args !== 'string') {
          try {
            args = JSON.stringify(args);
          } catch (_) {
            args = '{}';
          }
        }
        var tcOut = {
          id: tc.id,
          type: tc.type || 'function',
          function: {
            name: (tc.function && tc.function.name) || tc.name || '',
            arguments: args
          }
        };
        if (preserveThoughtSignature && tc.thoughtSignature) {
          tcOut.extra_content = { google: { thought_signature: tc.thoughtSignature } };
        } else if (preserveThoughtSignature && tc.extra_content) {
          tcOut.extra_content = tc.extra_content;
        }
        convertedToolCalls.push(tcOut);
      }
      msg.tool_calls = convertedToolCalls;
    }

    if (m.tool_call_id) {
      msg.tool_call_id = m.tool_call_id;
    }

    if (!strictOpenAI) {
      if (m.thinking) {
        var tKey = m.thinkingKey || 'reasoning_content';
        msg[tKey] = m.thinking;
      }
      if (m.reasoning) msg.reasoning = m.reasoning;
      if (m.reasoning_content) msg.reasoning_content = m.reasoning_content;
      if (m.thought) msg.thought = m.thought;
    }

    if (m.role !== 'tool') {
      var rawImages = m.images || (m.image ? [m.image] : null);
      if (rawImages && !Array.isArray(rawImages)) rawImages = [rawImages];
      if (rawImages && rawImages.length) {
        var parts = [];
        if (m.content) parts.push({ type: 'text', text: m.content });
        for (var imgIdx = 0; imgIdx < rawImages.length; imgIdx++) {
          var img = rawImages[imgIdx];
          var dataUri = String(img).startsWith('data:') ? img : 'data:image/png;base64,' + img;
          parts.push({ type: 'image_url', image_url: { url: dataUri } });
        }
        msg.content = parts;
      }
    }

    converted.push(msg);
  }
  return converted;
}
