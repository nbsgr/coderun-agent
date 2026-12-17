// ==========================================
// TRANSIENT UI MUTATION RECEIPTS
// ==========================================
// Keep live request IDs out of webview snapshots and canonical history.
export var pending = new Map();
