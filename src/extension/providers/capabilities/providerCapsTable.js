// ==========================================
// UNIFIED PROVIDER CAPABILITIES TABLE
// ==========================================

export var CONSERVATIVE_PROVIDER_CAPS = {
  requiresActiveChainReasoning: true,
  usageIncludesCachedTokens: false,
  toolCallIdPattern: 'strict9',
  requiresAlternation: true,
  supportsResponsesApi: true
};

export var KNOWN_PROVIDER_CAPS = {
  ollama: {
    requiresActiveChainReasoning: true,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: false
  },
  openai: {
    requiresActiveChainReasoning: false,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: false,
    supportsResponsesApi: true
  },
  bedrock: {
    requiresActiveChainReasoning: true,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: true,
    supportsResponsesApi: true
  },
  anthropic: {
    requiresActiveChainReasoning: true,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: true
  },
  gemini: {
    requiresActiveChainReasoning: true,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: false
  },
  openrouter: {
    requiresActiveChainReasoning: true,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: false
  },
  xai: {
    requiresActiveChainReasoning: true,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: false
  },
  groq: {
    requiresActiveChainReasoning: true,
    usageIncludesCachedTokens: true,
    toolCallIdPattern: 'alnum40',
    requiresAlternation: false
  },
  compatible: CONSERVATIVE_PROVIDER_CAPS
};

// Apply strict model-family overrides on top of base provider capabilities
function applyModelFamilyOverrides(baseCaps, modelName) {
  var lower = String(modelName || '').toLowerCase();
  if (!lower) return Object.assign({}, baseCaps);
  var merged = Object.assign({}, baseCaps);
  if (lower.indexOf('mistral') !== -1 || lower.indexOf('mixtral') !== -1 || lower.indexOf('devstral') !== -1 || lower.indexOf('codestral') !== -1) {
    merged.toolCallIdPattern = 'strict9';
    merged.requiresAlternation = true;
  }
  if (lower.indexOf('deepseek') !== -1 || lower.indexOf('gemini') !== -1 || lower.indexOf('qwen') !== -1) {
    merged.requiresActiveChainReasoning = true;
  }
  return merged;
}

// Resolve capability flags from unified table with conservative defaults for unknown/custom servers
export function resolveProviderCapabilities(providerName, modelName, config) {
  var rawProv = String(providerName || (config && config.provider) || '').trim().toLowerCase();
  var rawModel = String(modelName || (config && config.model) || '').trim();

  if (!rawProv || rawProv.indexOf('compatible') === 0 || !Object.prototype.hasOwnProperty.call(KNOWN_PROVIDER_CAPS, rawProv)) {
    return applyModelFamilyOverrides(CONSERVATIVE_PROVIDER_CAPS, rawModel);
  }
  return applyModelFamilyOverrides(KNOWN_PROVIDER_CAPS[rawProv], rawModel);
}
