// undoController.js
// Pure controller routing undoFile and undoCheckpoint IPC messages to checkpointRestoreService.
// Pure functions, traditional function declarations only.

import * as cr from '../../manager/checkpoints/checkpointRestoreService.js';

// ==========================================
// CHECKPOINT UNDO CONTROLLER
// ==========================================

export function handleUndoFile(message, webview) {
  return cr.undoFile(message, webview);
}

export function handleUndoCheckpoint(message, webview) {
  return cr.undoCheckpoint(message, webview);
}
