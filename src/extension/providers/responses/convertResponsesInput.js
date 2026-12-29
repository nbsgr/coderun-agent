import * as bedrock from './bedrockReasoning.js';
// ==========================================
// CONVERT CHAT MESSAGES TO RESPONSES INPUT
// Translates internal wire messages to OpenAI Responses API input & instructions
// ==========================================

// Safe string serialization for tool outputs and non-string contents
function stringifySafeValue(val) {
  if (val === undefined || val === null) {
    return '';
  }
  if (typeof val === 'string') {
    return val;
  }
  try {
    return JSON.stringify(val);
  } catch (serErr) {
    console.debug('[PROVIDER] Responses input stringify fallback:', serErr ? serErr.message : serErr);
    return String(val);
  }
}

// Convert user text and attached images into Responses multimodal content parts
function convertUserMessageContent(msg) {
  var rawImages = msg.images || (msg.image ? [msg.image] : null);
  if (rawImages && !Array.isArray(rawImages)) {
    rawImages = [rawImages];
  }
  var hasRawImages = Boolean(rawImages && rawImages.length > 0);
  var isArrayContent = Array.isArray(msg.content);

  var files = Array.isArray(msg.attachments) ? msg.attachments : [];
  if (!hasRawImages && !isArrayContent && !files.length) {
    return stringifySafeValue(msg.content);
  }

  var parts = [];
  if (isArrayContent) {
    for (var pi = 0; pi < msg.content.length; pi++) {
      var part = msg.content[pi];
      if (!part) continue;
      if (part.type === 'text' && part.text !== undefined) {
        parts.push({ type: 'input_text', text: String(part.text) });
      } else if (part.type === 'image_url' && part.image_url && part.image_url.url) {
        parts.push({ type: 'input_image', image_url: String(part.image_url.url) });
      } else if (part.type === 'input_text' || part.type === 'input_image') {
        parts.push(part);
      }
    }
  } else {
    var textBody = stringifySafeValue(msg.content);
    if (textBody) {
      parts.push({ type: 'input_text', text: textBody });
    }
  }

  if (hasRawImages) {
    for (var ii = 0; ii < rawImages.length; ii++) {
      var img = rawImages[ii];
      if (!img) continue;
      var rawStr = String(img);
      var dataUri = rawStr.startsWith('data:') || rawStr.startsWith('http://') || rawStr.startsWith('https://')
        ? rawStr
        : ('data:image/png;base64,' + rawStr);
      parts.push({ type: 'input_image', image_url: dataUri });
    }
  }

  for (var file of files) {
    if (file.file_id) {
      parts.push({ type: 'input_file', file_id: file.file_id });
    } else if (file.file_data) {
      parts.push({ type: 'input_file', filename: file.filename, file_data: file.file_data });
    }
  }
  return parts.length > 0 ? parts : '';
}

// Emit assistant text and function_call items for an assistant turn
function appendAssistantInputItems(msg, inputItems, turnIdx, config) {
  var assistantText = typeof msg.content === 'string'
    ? msg.content
    : (Array.isArray(msg.content) ? stringifySafeValue(msg.content) : '');

  if (assistantText && assistantText.trim() !== '') {
    inputItems.push({
      type: 'message',
      role: 'assistant',
      content: assistantText
    });
  }

  if (!Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) {
    return;
  }

  var groups = bedrock.readGroups(config, msg);
  for (var ti = 0; ti < msg.tool_calls.length; ti++) {
    var tc = msg.tool_calls[ti];
    if (!tc) continue;
    var fnName = (tc.function && tc.function.name) || tc.name || 'unknown_tool';
    var rawArgs = (tc.function && tc.function.arguments !== undefined) ? tc.function.arguments : (tc.arguments !== undefined ? tc.arguments : {});
    var argsText = typeof rawArgs === 'string' ? rawArgs : stringifySafeValue(rawArgs);
    if (!argsText) {
      argsText = '{}';
    }
    var callId = tc.id || ('call_' + turnIdx + '_' + ti);
    var groupId = tc.providerCallId || callId;
    if (groups.has(groupId)) {
      for (var reasoning of groups.get(groupId)) inputItems.push(reasoning);
      groups.delete(groupId);
    }
    inputItems.push({
      type: 'function_call',
      call_id: String(callId),
      name: String(fnName),
      arguments: argsText
    });
  }
}

// Convert Chat Completions style message array into OpenAI Responses instructions + input items
export function convertMessagesToResponsesInput(messages, config) {
  var list = Array.isArray(messages) ? messages : [];
  var instructionParts = [];
  var inputItems = [];
  var seenNonSystem = false;

  for (var i = 0; i < list.length; i++) {
    var msg = list[i];
    if (!msg) continue;
    var role = msg.role || 'user';

    if (role === 'system') {
      var sysText = stringifySafeValue(msg.content);
      if (sysText) {
        if (!seenNonSystem) {
          instructionParts.push(sysText);
        } else {
          inputItems.push({ type: 'message', role: 'developer', content: sysText });
        }
      }
      continue;
    }

    seenNonSystem = true;

    if (role === 'tool') {
      inputItems.push({
        type: 'function_call_output',
        call_id: String(msg.tool_call_id || ('call_missing_' + i)),
        output: stringifySafeValue(msg.content)
      });
      continue;
    }

    if (role === 'assistant') {
      appendAssistantInputItems(msg, inputItems, i, config);
      continue;
    }

    inputItems.push({
      type: 'message',
      role: 'user',
      content: convertUserMessageContent(msg)
    });
  }

  return {
    instructions: instructionParts.join('\n\n'),
    input: inputItems
  };
}
