// ==========================================
// COMPACT TOOL SCHEMA SERIALIZER
// ==========================================

var MAX_MCP_TOOL_DESC_CHARS = 320;
var MAX_MCP_PARAM_DESC_CHARS = 180;

// Collapse redundant whitespace and bound overly verbose MCP descriptions
function normalizeSchemaDescription(text, maxChars) {
  var normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!maxChars || normalized.length <= maxChars) return normalized;
  return normalized.slice(0, Math.max(0, maxChars - 3)).trim() + '...';
}

// Clone parameter definitions while stripping redundant JSON-schema metadata bloat
function compactSchemaProperties(props, isMcpTool) {
  if (!props || typeof props !== 'object') return {};
  var compacted = {};
  var keys = Object.keys(props);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var rawProp = props[key];
    if (!rawProp || typeof rawProp !== 'object') {
      compacted[key] = rawProp;
      continue;
    }
    var cleanProp = Object.assign({}, rawProp);
    delete cleanProp.$schema;
    delete cleanProp.examples;
    if (typeof cleanProp.title === 'string' && cleanProp.title.toLowerCase() === key.toLowerCase()) {
      delete cleanProp.title;
    }
    if (typeof cleanProp.description === 'string') {
      cleanProp.description = normalizeSchemaDescription(
        cleanProp.description,
        isMcpTool ? MAX_MCP_PARAM_DESC_CHARS : 0
      );
    }
    compacted[key] = cleanProp;
  }
  return compacted;
}

// Build a compact OpenAI-style function tool definition from a registered tool descriptor
export function buildCompactToolDefinition(tool) {
  var isMcpTool = Boolean(tool && tool.metadata && tool.metadata.category === 'mcp');
  var rawProps = (tool && tool.parameters) || {};
  var compactedProps = compactSchemaProperties(rawProps, isMcpTool);
  var rawRequired = (tool && tool.required) || [];
  var validRequired = [];
  for (var i = 0; i < rawRequired.length; i++) {
    var reqKey = rawRequired[i];
    if (compactedProps[reqKey]) {
      validRequired.push(reqKey);
    }
  }

  var paramsSchema = {
    type: 'object',
    properties: compactedProps
  };
  if (validRequired.length > 0) {
    paramsSchema.required = validRequired;
  }

  return {
    type: 'function',
    function: {
      name: tool.name,
      description: normalizeSchemaDescription(
        tool.description || '',
        isMcpTool ? MAX_MCP_TOOL_DESC_CHARS : 0
      ),
      parameters: paramsSchema
    }
  };
}
