// ==========================================
// CANONICAL TOOL OUTPUT READER (WEBVIEW UI)
// ==========================================
// Resolves tool card text consistently across legacy multi-field records and deduplicated v4 records.

// Read primary textual output from a UI tool result object with outer message fallback
export function getToolOutputText(result, fallbackOuterContent) {
  if (typeof result === 'string') {
    return result;
  }
  if (result && typeof result === 'object') {
    if (result.content != null) {
      return typeof result.content === 'string' ? result.content : String(result.content);
    }
    if (result.output != null) {
      return typeof result.output === 'string' ? result.output : String(result.output);
    }
    if (result.message != null) {
      return typeof result.message === 'string' ? result.message : String(result.message);
    }
    if (result.result != null) {
      if (typeof result.result === 'string') {
        return result.result;
      }
      try {
        return JSON.stringify(result.result, null, 2);
      } catch (err) {
        console.debug('[UI TOOL READER] Result serialize fallback:', err ? err.message : err);
        return String(result.result);
      }
    }
  }
  return typeof fallbackOuterContent === 'string' ? fallbackOuterContent : '';
}

// Read displayable error or diagnostic text from a UI tool result object
export function getToolErrorText(result, fallbackText) {
  if (result && typeof result === 'object') {
    var rawErr = result.message || result.error || result.content;
    if (rawErr != null) {
      if (typeof rawErr === 'object') {
        return rawErr.message || rawErr.error || JSON.stringify(rawErr);
      }
      return String(rawErr);
    }
  }
  return fallbackText ? String(fallbackText) : 'Error';
}
