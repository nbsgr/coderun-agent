// Shared fallback only. An endpoint can expose a smaller window for the same model.
var EXTENSION_MODEL_INPUT_LIMIT_RULES = [
  { tokens: ['anthropic.claude-sonnet-5-6', 'anthropic.claude-opus-5-6', 'anthropic.claude-fable-5-2', 'amazon.ergo-1.0', 'moonshotai.kimi-k3.1'], limit: 1000000 },
  { tokens: ['gpt-6'], limit: 1047576 },
  { tokens: ['gpt-5'], limit: 272000 },
  { tokens: ['gpt-4.1'], limit: 1047576 },
  { tokens: ['o4-mini', 'o3', 'o1'], limit: 200000 },
  { tokens: ['gpt-4o', 'gpt-4-turbo', 'chatgpt-4o'], limit: 128000 },
  { tokens: ['claude-4', 'claude-3-7', 'claude-3.7', 'claude-3-5', 'claude-3.5', 'claude-3'], limit: 200000 },
  { tokens: ['gemini-2.5', 'gemini-2.0', 'gemini-1.5'], limit: 1000000 },
  { tokens: ['llama-3.1', 'llama-3.2', 'llama-3.3', 'llama3.1', 'llama3.2', 'llama3.3'], limit: 128000 },
  { tokens: ['deepseek', 'qwen3', 'qwen2.5', 'qwen-2.5', 'mistral-large', 'phi-3', 'phi-4'], limit: 131072 },
  { tokens: ['mistral', 'codestral', 'mixtral'], limit: 32768 },
  { tokens: ['gpt-3.5'], limit: 16384 },
  { tokens: ['llama-3', 'llama3', 'gpt-4'], limit: 8192 }
];

export function familyLimit(model) {
  var name = String(model || '').toLowerCase().trim();
  if (!name) return 131072;
  for (var rule of EXTENSION_MODEL_INPUT_LIMIT_RULES) {
    for (var token of rule.tokens) {
      if (name.includes(token)) return rule.limit;
    }
  }
  return 0;
}

export function fallback(model) {
  return familyLimit(model) || 32768;
}
