// diffController.js
// Pure controller routing diff approval, rejection, and preview IPC messages to diffDecisionService.
// Pure functions, traditional function declarations only.

import * as dd from '../../manager/diffs/diffDecisionService.js';

// ==========================================
// DIFF DECISION CONTROLLER
// ==========================================

export function handleAcceptDiff(message, webview) {
  return dd.acceptDiff(message, webview);
}

export function handleAcceptAllDiffs(message, webview) {
  return dd.acceptAllDiffs(message, webview);
}

export function handleRejectDiff(message, webview) {
  return dd.rejectDiff(message, webview);
}

export function handleRejectAllDiffs(message, webview) {
  return dd.rejectAllDiffs(message, webview);
}

export function handleOpenDiffEditor(message) {
  return dd.openDiffEditor(message);
}
