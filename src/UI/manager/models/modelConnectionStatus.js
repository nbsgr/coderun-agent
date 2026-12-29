// ==========================================
// SELECTED PROVIDER CONNECTION STATUS
// ==========================================
import * as ds from '../dashboard/dashboardState.js';

// Health checks for other providers can finish after the selected one.
export function updateModelStatus() {
  var provider = ds.state.selectedProvider || ds.state.provider || 'ollama';
  var status = ds.state.providerHealth[provider] || 'Connecting';
  var detail = status === 'Offline' ? ds.state.providerErrors?.[provider] : '';
  if (provider === 'bedrock' && status === 'Online') {
    for (var item of ds.state.bedrockHidden || []) {
      if (item.id === ds.state.selectedModel) {
        status = item.status === 'unavailable' ? 'Unavailable' : 'Unverified';
        detail = item.reason;
        break;
      }
    }
  }
  var dot = document.getElementById('status-dot');
  var text = document.getElementById('status-text');
  var input = document.getElementById('modelInput');
  ds.state.isOnline = ds.state.providerHealth[provider] === 'Online';
  if (dot) {
    dot.className = status === 'Online' ? 'cr-status-dot' : 'cr-status-dot ' + status.toLowerCase();
    dot.title = detail || status;
  }
  if (text) {
    if (text.textContent !== status) text.textContent = status;
    text.title = detail || status;
  }
  if (input) input.title = [ds.state.selectedModel, status, detail].filter(Boolean).join(' - ');
}
