// diffResultHandler.js
// Posts diff accept/reject resolutions and updates diff card UI badges from host results.
// Pure functions, traditional function declarations only.

import { vscode } from '../../controller/vscode-api.js';
import * as ws from '../shared/webviewShared.js';

// ==========================================
// DIFF RESOLUTION DISPATCH & STATUS UPDATES
// ==========================================

export function resolveDiffFromUi(diffId, accepted, sessionId) {
  if (!diffId) return;
  console.log('[CODERUN UI] Resolving diff:', diffId, 'accepted:', accepted);
  if (vscode && typeof vscode.postMessage === 'function') {
    vscode.postMessage({
      type: accepted ? 'acceptDiff' : 'rejectDiff',
      diffId: diffId,
      sessionId: sessionId
    });
  }
}

export function handleDiffResult(message) {
  var diffId = message.diffId;
  var card = document.getElementById('diff_' + diffId) || document.querySelector('.cr-diff-card[data-diff-id="' + diffId + '"]');
  if (card) {
    var actionDiv = card.querySelector('.cr-diff-actions');
    if (actionDiv) {
      if (message.result && message.result.success) {
        actionDiv.innerHTML = message.result.status === 'rejected' ? '<span class="cr-diff-status rejected">✗ Rejected</span>' :
          '<span class="cr-diff-status accepted">✓ ' + (message.result.partial ? 'Selected changes approved' : message.result.status === 'approved' ? 'Approved' : 'Changes Applied') + '</span>';
      } else {
        var errText = (message.result && (message.result.error || message.result.message)) || 'Failed';
        actionDiv.innerHTML = '<span class="cr-diff-status error">✗ ' + ws.sharedEsc(errText) + '</span>';
      }
    }
  }
}
