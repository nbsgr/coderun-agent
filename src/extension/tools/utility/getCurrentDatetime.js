// ==========================================
// GET CURRENT DATETIME TOOL
// ==========================================

// Return current ISO-8601 timestamp
export async function* getCurrentDatetimeTool() {
  yield { type: 'action', action: 'get_current_datetime', message: 'Getting current date and time' };
  try {
    var now = new Date().toISOString();
    yield { type: 'tool_result', tool: 'get_current_datetime', success: true, datetime: now };
  } catch (err) {
    yield { type: 'tool_result', tool: 'get_current_datetime', success: false, message: err.message };
  }
}
