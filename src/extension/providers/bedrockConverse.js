import * as catalog from './bedrockCatalog.js';
import * as utils from './providerUtils.js';
import * as limits from './modelClassifier.js';

function messageBlocks(message) {
  var blocks = [];
  if (message.role === 'tool') {
    var output = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');
    return [{ toolResult: { toolUseId: message.tool_call_id, content: [{ text: output || ' ' }] } }];
  }
  if (message.role === 'assistant' && message.thinking && message.signatures?.[0]) {
    blocks.push({ reasoningContent: { reasoningText: { text: message.thinking, signature: message.signatures[0] } } });
  }
  if (message.content) {
    if (typeof message.content === 'string') blocks.push({ text: message.content });
    else {
      for (var part of message.content) {
        if (part.text) blocks.push({ text: part.text });
      }
    }
  }
  for (var image of message.images || (message.image ? [message.image] : [])) {
    var match = /^data:image\/(png|jpeg|webp);base64,/.exec(image);
    var bytes = Buffer.from(match ? image.slice(match[0].length) : image, 'base64');
    blocks.push({ image: { format: match?.[1] || 'png', source: { bytes } } });
  }
  for (var file of message.attachments || []) {
    var data = Buffer.from(file.file_data.split(',')[1], 'base64');
    blocks.push({ document: { name: 'Document ' + blocks.length, format: 'pdf', source: { bytes: data } } });
  }
  for (var call of message.tool_calls || []) {
    var fn = call.function || call;
    var args = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments || '{}') : fn.arguments || {};
    blocks.push({ toolUse: { toolUseId: call.id, name: fn.name, input: args } });
  }
  return blocks;
}

export function buildRequest(config, messages, tools) {
  var body = { modelId: config.model, messages: [] };
  var system = [];
  for (var message of messages) {
    if (message.role === 'system') {
      if (message.content) system.push({ text: String(message.content) });
      continue;
    }
    var role = message.role === 'assistant' ? 'assistant' : 'user';
    var blocks = messageBlocks(message);
    if (!blocks.length) continue;
    var previous = body.messages.at(-1);
    if (previous?.role === role) previous.content.push(...blocks);
    else body.messages.push({ role, content: blocks });
  }
  if (system.length) body.system = system;
  if (tools?.length) {
    var specs = [];
    for (var tool of tools) {
      var fn = tool.function || tool;
      specs.push({ toolSpec: {
        name: fn.name, description: fn.description || fn.name,
        inputSchema: { json: fn.parameters || { type: 'object', properties: {} } }
      } });
    }
    body.toolConfig = { tools: specs };
  }
  var limit = utils.getConfiguredOutputTokenLimit(config);
  if (limit.limit > 0) body.inferenceConfig = { maxTokens: limit.limit };
  return body;
}

function usageChunk(usage) {
  var input = usage.inputTokens + (usage.cacheReadInputTokens || 0) + (usage.cacheWriteInputTokens || 0);
  var result = { prompt_tokens: input, completion_tokens: usage.outputTokens, total_tokens: input + usage.outputTokens };
  if (Number.isFinite(usage.cacheReadInputTokens)) result.cached_input_tokens = usage.cacheReadInputTokens;
  return { usage: result };
}

function toolChunk(index, tool, args) {
  var fn = { arguments: args };
  var call = { index, function: fn };
  if (tool) {
    call.id = tool.toolUseId;
    fn.name = tool.name;
  }
  return { tool_calls: [call] };
}

export async function* parseStream(stream) {
  var indices = new Map();
  var complete = false;
  for await (var event of stream) {
    for (var key of Object.keys(event)) {
      if (key.endsWith('Exception')) throw new Error(event[key].message || key);
    }
    var start = event.contentBlockStart;
    var delta = event.contentBlockDelta;
    if (start?.start?.toolUse) {
      var index = indices.size;
      indices.set(start.contentBlockIndex, index);
      yield toolChunk(index, start.start.toolUse, '');
    }
    var reasoning = delta?.delta?.reasoningContent;
    if (reasoning?.text) yield { thinking: reasoning.text, thinkingKey: 'thinking' };
    if (reasoning?.signature) yield { signature: reasoning.signature };
    if (delta?.delta?.text) yield { content: delta.delta.text };
    if (delta?.delta?.toolUse) {
      var position = indices.get(delta.contentBlockIndex);
      if (position === undefined) throw new Error('Bedrock returned tool arguments without a tool ID.');
      yield toolChunk(position, null, delta.delta.toolUse.input);
    }
    if (event.messageStop) {
      checkStop(event.messageStop.stopReason);
      complete = true;
    }
    if (event.metadata?.usage) yield usageChunk(event.metadata.usage);
  }
  if (!complete) throw new Error('Bedrock stream ended before messageStop.');
}

function checkStop(reason) {
  if (reason && !['end_turn', 'stop_sequence', 'tool_use'].includes(reason)) {
    throw new Error('Bedrock stopped generation: ' + reason);
  }
}

export async function* chat(config, messages, tools, opts) {
  var sdk = await import('@aws-sdk/client-bedrock-runtime');
  var options = await catalog.clientOptions(config);
  var client = new sdk.BedrockRuntimeClient(options);
  var timeout = utils.createCompositeTimeoutSignal(opts?.signal, limits.getProviderTimeout(config));
  try {
    var body = buildRequest(config, messages, tools);
    var response;
    try {
      timeout.signal.throwIfAborted();
      if (config.streaming !== false) {
        response = await client.send(new sdk.ConverseStreamCommand(body), { abortSignal: timeout.signal });
        // An empty successful response may already have incurred usage. Never submit it twice.
        if (!response?.stream) throw new Error('Bedrock ConverseStream returned no stream.');
      }
    } catch (error) {
      if (error.name !== 'ValidationException' || !/doesn.t support .*stream|streaming.*not supported|does not support .*stream/i.test(error.message)) throw error;
    }
    if (response?.stream) {
      timeout.cleanup();
      var stream = utils.withStreamTimeout(response.stream, limits.getProviderTimeout(config),
        limits.getProviderStreamIdleTimeout(config), opts?.signal);
      yield* parseStream(stream);
      return;
    }
    timeout.signal.throwIfAborted();
    var result = await client.send(new sdk.ConverseCommand(body), { abortSignal: timeout.signal });
    if (!result?.output?.message?.content?.length) throw new Error('Bedrock Converse returned no content.');
    checkStop(result.stopReason);
    var index = 0;
    for (var block of result.output.message.content) {
      var reasoning = block.reasoningContent?.reasoningText;
      if (reasoning) yield { thinking: reasoning.text, signature: reasoning.signature, thinkingKey: 'thinking' };
      if (block.text) yield { content: block.text };
      if (block.toolUse) yield toolChunk(index++, block.toolUse, JSON.stringify(block.toolUse.input));
    }
    if (result.usage) yield usageChunk(result.usage);
  } finally {
    timeout.cleanup();
    client.destroy();
  }
}
