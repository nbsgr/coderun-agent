// ==========================================
// NORMALIZE RESPONSES FUNCTION TOOLS
// Converts Chat Completions tool definitions to OpenAI Responses API format
// ==========================================

// Ensure parameters object has valid JSON Schema object shape
function sanitizeParametersSchema(rawParams) {
  if (!rawParams || typeof rawParams !== 'object') {
    return { type: 'object', properties: {}, required: [] };
  }
  return rawParams;
}

// Translate Chat Completions { type: 'function', function: {...} } tool list to Responses API tools
export function normalizeResponsesTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) {
    return [];
  }
  var normalized = [];
  for (var i = 0; i < tools.length; i++) {
    var t = tools[i];
    if (!t) continue;
    var fn = (t.function && typeof t.function === 'object') ? t.function : t;
    var name = fn.name ? String(fn.name).trim() : '';
    if (!name) continue;
    // Set strict: false so CodeRun tools with optional parameters do not fail strict schema validation
    normalized.push({
      type: 'function',
      name: name,
      description: fn.description ? String(fn.description) : '',
      parameters: sanitizeParametersSchema(fn.parameters),
      strict: false
    });
  }
  return normalized;
}
