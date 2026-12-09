// ==========================================
// TOOL ACTION LOG COLLECTOR HELPER
// ==========================================

// Record one streamed action event without duplicating consecutive identical lines
function recordActionEntry(entries, event) {
  if (!event || event.type !== 'action') return;
  var msg = String(event.message || event.action || '').trim();
  if (!msg) return;
  var prev = entries.length > 0 ? entries[entries.length - 1] : null;
  if (prev && prev.message === msg) return;
  entries.push({
    action: event.action || '',
    message: msg,
    status: 'started'
  });
}

// Attach accumulated action log entries onto a completed or failed tool result object
function attachCollectedActionLog(entries, resultObj) {
  if (!entries || entries.length === 0 || !resultObj || typeof resultObj !== 'object') {
    return resultObj;
  }
  resultObj.actionLog = entries.slice();
  return resultObj;
}

// Create a per-tool-call action log collector for generator execution and chat persistence
export function createToolActionCollector() {
  var entries = [];
  function record(event) {
    recordActionEntry(entries, event);
  }
  function attachTo(resultObj) {
    return attachCollectedActionLog(entries, resultObj);
  }
  return {
    record: record,
    attachTo: attachTo
  };
}
