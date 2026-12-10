// ==========================================
// CANONICAL TOOL OUTPUT READER (HOST)
// ==========================================
// Resolves tool output text consistently across legacy multi-field records and deduplicated v4 records.

// Extract string output from a tool result object with optional outer message fallback
export function extractToolResultText(result, fallbackOuterContent) {
  if (typeof result === 'string') {
    return result;
  }
  if (result && typeof result === 'object') {
    if (typeof result.content === 'string') {
      return result.content;
    }
    if (typeof result.output === 'string') {
      return result.output;
    }
    if (typeof result.stdout === 'string' && result.stdout.length > 0) {
      return result.stdout;
    }
    if (typeof result.message === 'string') {
      return result.message;
    }
    if (typeof result.result === 'string') {
      return result.result;
    }
    if (typeof result.error === 'string') {
      return result.error;
    }
    if (result.result !== undefined && result.result !== null) {
      try {
        return JSON.stringify(result.result, null, 2);
      } catch (err) {
        console.debug('[TOOL READER] Result serialize fallback:', err ? err.message : err);
        return String(result.result);
      }
    }
  }
  return typeof fallbackOuterContent === 'string' ? fallbackOuterContent : '';
}

// Resolve canonical tool output text from a role=tool conversation message
export function getCanonicalToolOutputText(toolMessage) {
  if (!toolMessage || typeof toolMessage !== 'object') {
    return '';
  }
  return extractToolResultText(toolMessage.result, toolMessage.content);
}
