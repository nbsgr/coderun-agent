// ==========================================
// BUILD RESPONSES API REQUEST BODY
// Assembles OpenAI /v1/responses streaming payload with reasoning & output limits
// ==========================================

import * as pu from '../providerUtils.js';
import * as ri from './convertResponsesInput.js';
import * as nt from './normalizeResponsesTools.js';

var VALID_REASONING_EFFORTS = {
  none: 'none',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
};

// Normalize configured reasoning effort string into supported value or empty auto string
function normalizeReasoningEffort(rawEffort) {
  var clean = rawEffort ? String(rawEffort).trim().toLowerCase() : '';
  return VALID_REASONING_EFFORTS[clean] || '';
}

// Build optional reasoning object preserving server defaults when effort is unset (auto)
function resolveReasoningPayload(config, omitReasoningSummary) {
  var effort = normalizeReasoningEffort(config && (config.reasoningEffort || config.reasoning_effort));
  if (config?.bedrockResponses) {
    if (effort === 'none' && config.model.endsWith('.amazon.ergo-1.0')) return null;
    return effort ? { effort } : null;
  }
  if (effort === 'none') {
    return { effort: 'none' };
  }
  var payload = {};
  if (effort) {
    payload.effort = effort;
  }
  if (!omitReasoningSummary) {
    payload.summary = 'auto';
  }
  return Object.keys(payload).length > 0 ? payload : null;
}

// Assemble full OpenAI /v1/responses request payload from CodeRun messages and active tools
export function buildResponsesRequest(config, messages, tools, options) {
  var opts = options || {};
  var translated = ri.convertMessagesToResponsesInput(messages, config);
  var body = {
    model: config && config.model ? config.model : '',
    input: translated.input,
    stream: true,
    store: false
  };

  if (translated.instructions) {
    body.instructions = translated.instructions;
  }

  var normalizedTools = nt.normalizeResponsesTools(tools);
  if (normalizedTools.length > 0) {
    body.tools = normalizedTools;
  }

  var outputLimit = pu.getConfiguredOutputTokenLimit(config);
  if (outputLimit.limit > 0) {
    body.max_output_tokens = outputLimit.limit;
  }

  var reasoningPayload = resolveReasoningPayload(config, Boolean(opts.omitReasoningSummary));
  if (reasoningPayload) {
    body.reasoning = reasoningPayload;
  }

  return body;
}
