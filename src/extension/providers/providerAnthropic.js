import * as endpoint from './providerEndpoint.js';
import * as mf from './modelDiscoveryFailure.js';
import { handleApiResponseError, safeReadJson } from '../agents/config/utils.js';
import { getProviderTimeout, getProviderStreamIdleTimeout } from './modelClassifier.js';
import { createCompositeTimeoutSignal, iterSseJsonEvents } from './providerUtils.js';

export function applyAnthropicTools(body, tools) {
  if (tools && tools.length) {
    var anthropicTools = [];
    for (var ti = 0; ti < tools.length; ti++) {
      var t = tools[ti];
      anthropicTools.push({
        name: t.function ? t.function.name : t.name,
        description: t.function ? t.function.description : t.description,
        input_schema: t.function ? t.function.parameters : (t.parameters || { type: 'object', properties: {} })
      });
    }
    body.tools = anthropicTools;
  }
}

export async function* chat(config, messages, tools, reqOpts) {
  var baseUrl = endpoint.base(config.baseUrl || 'https://api.anthropic.com/v1');
  var url = baseUrl + '/messages';
  var headers = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01'
  };
  if (config.apiKey) {
    headers['x-api-key'] = config.apiKey;
    if (config.provider !== 'bedrock') headers['Authorization'] = 'Bearer ' + config.apiKey;
  }

  var systemParts = [];
  var chatMessages = [];
  for (var i = 0; i < messages.length; i++) {
    if (messages[i].role === 'system') {
      if (messages[i].content) {
        systemParts.push(typeof messages[i].content === 'string' ? messages[i].content : JSON.stringify(messages[i].content));
      }
    } else {
      chatMessages.push(messages[i]);
    }
  }

  for (var entry of chatMessages) {
    for (var doc of entry.attachments || []) {
      if (doc.file_id) headers['anthropic-beta'] = 'files-api-2025-04-14';
    }
  }
  var body = {
    model: config.model,
    max_tokens: config.maxTokens || 4096,
    messages: convertMessages(chatMessages),
    stream: true
  };
  if (systemParts.length > 0) body.system = systemParts.join('\n\n');
  applyAnthropicTools(body, tools);

  var timeoutMs = getProviderTimeout(config);
  var idleTimeoutMs = getProviderStreamIdleTimeout(config);
  var fetchComposite = createCompositeTimeoutSignal(reqOpts && reqOpts.signal, timeoutMs);
  var response;
  try {
    response = await (reqOpts?.generationFetch || fetch)(url, {
      redirect: config.provider === 'bedrock' ? 'error' : 'follow',
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body),
      signal: fetchComposite.signal
    });
  } finally {
    fetchComposite.cleanup();
  }

  if (!response.ok) {
    throw await handleApiResponseError(response, 'Anthropic');
  }

  if (!response.body) {
    throw new Error('Anthropic API Error: Response body is empty. The server may have returned an incomplete response.');
  }

  var hasStreamedThinking = false;
  var toolState = { nextToolIndex: 0, toolIndexByBlockIndex: {} };
  for await (var sseEvent of iterSseJsonEvents(response, 'Anthropic', idleTimeoutMs, reqOpts && reqOpts.signal)) {
    var data = sseEvent.data;
    if (sseEvent.eventType === 'error' || (data && data.type === 'error')) {
      var streamErrMsg = (data && data.error && (data.error.message || data.error.type)) || (data && data.message) || 'Anthropic stream error';
      throw new Error('Anthropic API Stream Error: ' + streamErrMsg);
    }
    var parsed = parseChunk(data, toolState);
    if (parsed.thinking) {
      if (parsed._isSummary && hasStreamedThinking) {
        delete parsed.thinking;
        delete parsed.thinkingKey;
      } else {
        hasStreamedThinking = true;
      }
    }
    if (parsed.signature || parsed.content || parsed.thinking || parsed.tool_calls || parsed.usage) {
      yield parsed;
    }
  }
}

export async function listModels(config) {
  var defaultModels = [
    'claude-3-5-sonnet-20241022',
    'claude-3-5-haiku-20241022',
    'claude-3-opus-20240229',
    'claude-3-sonnet-20240229',
    'claude-3-haiku-20240307'
  ];

  if (config.provider && config.provider.startsWith('compatible')) {
    var baseUrl = endpoint.base(config.baseUrl || 'https://api.anthropic.com/v1');
    var url = baseUrl + '/models';
    var headers = {
      'anthropic-version': '2023-06-01'
    };
    if (config.apiKey) {
      headers['x-api-key'] = config.apiKey;
      headers['Authorization'] = 'Bearer ' + config.apiKey;
    }
    try {
      var res = await fetch(url, { headers: headers, signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        console.warn('[CODERUN] Anthropic-Compatible /models returned ' + res.status + ', using standard Claude model list');
        return defaultModels;
      }
      var data = await safeReadJson(res, 'Anthropic');
      var models = [];
      var entries = Array.isArray(data) ? data : data.data || data.models || [];
      for (var item of entries) {
        if (typeof item === 'string') models.push(item);
        else if (item?.id || item?.name) models.push({ ...item, id: item.id || item.name, raw: item });
      }
      return models.length ? models : defaultModels;
    } catch (e) {
      console.warn('[CODERUN] Failed to fetch models from Anthropic-Compatible endpoint, falling back to defaults:', mf.modelDiscoveryFailure(e));
      return defaultModels;
    }
  }
  return defaultModels;
}

export async function embeddings(config, texts) {
  throw new Error('Embeddings not supported by Anthropic in this provider');
}

export async function images(config, prompt) {
  throw new Error('Image generation not supported by Anthropic');
}

function toAnthropicBlocks(content) {
  if (Array.isArray(content)) return content;
  if (content === undefined || content === null || content === '') return [];
  return [{ type: 'text', text: String(content) }];
}

function mergeAnthropicContent(existingContent, newContent) {
  return toAnthropicBlocks(existingContent).concat(toAnthropicBlocks(newContent));
}

function mergeAlternatingTurns(items) {
  var merged = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (merged.length > 0 && merged[merged.length - 1].role === item.role) {
      merged[merged.length - 1].content = mergeAnthropicContent(merged[merged.length - 1].content, item.content);
    } else {
      merged.push(item);
    }
  }
  return merged;
}

function extractAnthropicThinkingSignature(msg) {
  if (!msg || msg.role !== 'assistant' || typeof msg.thinking !== 'string' || !msg.thinking.trim()) {
    return '';
  }
  var sigs = msg.signatures;
  if (!sigs || typeof sigs !== 'object') return '';
  if (typeof sigs[0] === 'string' && sigs[0]) return sigs[0];
  if (typeof sigs['0'] === 'string' && sigs['0']) return sigs['0'];
  var keys = Object.keys(sigs);
  for (var ki = 0; ki < keys.length; ki++) {
    if (keys[ki] === 'bedrockResponses') continue;
    var val = sigs[keys[ki]];
    if (typeof val === 'string' && val) return val;
  }
  return '';
}

export function convertMessages(messages) {
  var converted = [];
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    var role = m.role === 'tool' ? 'user' : m.role;
    var rawImages = m.images || (m.image ? [m.image] : null);
    if (rawImages && !Array.isArray(rawImages)) rawImages = [rawImages];

    if (m.role === 'tool') {
      var toolContentVal = (typeof m.content === 'string' || Array.isArray(m.content))
        ? m.content
        : JSON.stringify(m.content !== undefined && m.content !== null ? m.content : '');
      var result = { type: 'tool_result', tool_use_id: m.tool_call_id, content: toolContentVal };
      var previous = converted.at(-1);
      if (previous?.content?.[0]?.type === 'tool_result') previous.content.push(result);
      else converted.push({ role: 'user', content: [result] });
      continue;
    }

    var hasToolCalls = m.role === 'assistant' && m.tool_calls && m.tool_calls.length;
    var thinkingSig = extractAnthropicThinkingSignature(m);
    if ((rawImages && rawImages.length) || hasToolCalls || thinkingSig || m.attachments?.length) {
      var blocks = [];
      for (var file of m.attachments || []) {
        var source = file.file_id ? { type: 'file', file_id: file.file_id } :
          { type: 'base64', media_type: 'application/pdf', data: file.file_data.split(',')[1] };
        blocks.push({ type: 'document', source });
      }
      if (thinkingSig) {
        blocks.push({ type: 'thinking', thinking: m.thinking, signature: thinkingSig });
      }
      if (m.content) {
        blocks.push({ type: 'text', text: m.content });
      }
      if (rawImages && rawImages.length) {
        for (var imgIdx = 0; imgIdx < rawImages.length; imgIdx++) {
          var img = rawImages[imgIdx];
          var cleanB64 = String(img).replace(/^data:[^;]+;base64,/, '');
          var mediaType = 'image/png';
          var match = String(img).match(/^data:([^;]+);base64,/);
          if (match && match[1]) mediaType = match[1];
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: mediaType,
              data: cleanB64
            }
          });
        }
      }
      if (hasToolCalls) {
        for (var tcI = 0; tcI < m.tool_calls.length; tcI++) {
          var tcItem = m.tool_calls[tcI];
          var tcName = (tcItem.function && tcItem.function.name) || tcItem.name || '';
          var rawArgs = (tcItem.function && tcItem.function.arguments) || tcItem.arguments || {};
          var parsedArgs = {};
          if (typeof rawArgs === 'string') {
            try {
              parsedArgs = JSON.parse(rawArgs);
            } catch (parseArgsErr) {
              console.debug('[Anthropic] Could not parse tool_use arguments JSON:', parseArgsErr.message);
              parsedArgs = { raw: rawArgs };
            }
          } else if (rawArgs && typeof rawArgs === 'object') {
            parsedArgs = rawArgs;
          }
          blocks.push({
            type: 'tool_use',
            id: tcItem.id || ('call_' + tcI),
            name: tcName,
            input: parsedArgs
          });
        }
      }
      converted.push({ role: hasToolCalls ? 'assistant' : role, content: blocks });
      continue;
    }

    converted.push({ role: role, content: m.content || '' });
  }
  var alternating = mergeAlternatingTurns(converted);
  if (alternating.length === 0 || alternating[0].role !== 'user') {
    alternating.unshift({ role: 'user', content: 'Continue' });
  }
  return alternating;
}

function parseChunk(data, toolState) {
  var result = {};
  var usage = data.type === 'message_start' ? data.message?.usage : data.type === 'message_delta' ? data.usage : null;
  if (usage) {
    // Anthropic counts uncached input, cache reads and cache creation separately.
    // Stream updates are cumulative and may supply only the fields that changed.
    var counts = toolState.counts ||= {};
    for (var field of ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']) {
      if (Number.isSafeInteger(usage[field]) && usage[field] >= 0) counts[field] = usage[field];
    }
    result.usage = {};
    if (counts.input_tokens !== undefined) {
      result.usage.prompt_tokens = counts.input_tokens + (counts.cache_read_input_tokens || 0) + (counts.cache_creation_input_tokens || 0);
    }
    if (counts.cache_read_input_tokens !== undefined) result.usage.cached_input_tokens = counts.cache_read_input_tokens;
    var antOutputTokens = counts.output_tokens;
    if (antOutputTokens > 0) {
      result.usage.completion_tokens = antOutputTokens;
      if (result.usage.prompt_tokens !== undefined) result.usage.total_tokens = result.usage.prompt_tokens + antOutputTokens;
    } else if (data.type === 'message_delta' && usage.output_tokens === 0) {
      result.usage.completion_tokens = 0;
    }
  }
  if (data.type === 'content_block_delta' && data.delta) {
    if (data.delta.type === 'signature_delta') {
      result.signature = data.delta.signature;
      result.blockIndex = data.index;
    }
    if (data.delta.thinking) {
      result.thinking = data.delta.thinking;
      result.thinkingKey = 'thinking';
    } else if (data.delta.type === 'thinking_delta' && data.delta.text) {
      result.thinking = data.delta.text;
      result.thinkingKey = 'thinking';
    }
    if (data.delta.text && data.delta.type !== 'thinking_delta') result.content = data.delta.text;
    if (data.delta.type === 'input_json_delta' && data.delta.partial_json) {
      var mappedIdx = toolState.toolIndexByBlockIndex[data.index];
      if (mappedIdx === undefined) throw new Error('Anthropic tool arguments arrived without a matching tool start');
      if (toolState.initialInputs?.has(mappedIdx)) throw new Error('Anthropic tool supplied both complete and streamed arguments');
      result.tool_calls = [{
        index: mappedIdx,
        function: {
          arguments: data.delta.partial_json
        }
      }];
    }
  }
  if (data.type === 'content_block_start' && data.content_block && data.content_block.type === 'tool_use') {
    if (!Number.isSafeInteger(data.index) || data.index < 0 || toolState.toolIndexByBlockIndex[data.index] !== undefined) {
      throw new Error('Invalid or repeated Anthropic tool block index');
    }
    var denseIdx = toolState ? toolState.nextToolIndex++ : 0;
    if (toolState && typeof data.index === 'number') {
      toolState.toolIndexByBlockIndex[data.index] = denseIdx;
    }
    var input = data.content_block.input;
    var initial = input && Object.keys(input).length ? JSON.stringify(input) : '';
    if (initial) {
      toolState.initialInputs ||= new Set();
      toolState.initialInputs.add(denseIdx);
    }
    result.tool_calls = [{
      index: denseIdx,
      id: data.content_block.id,
      function: {
        name: data.content_block.name,
        arguments: initial
      }
    }];
  }
  return result;
}
