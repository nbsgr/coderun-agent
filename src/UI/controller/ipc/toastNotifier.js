// toastNotifier.js
// Displays non-blocking bottom-right toast notifications inside the webview.
// Pure functions, traditional function declarations only.

// ==========================================
// NON-BLOCKING WEBVIEW TOAST NOTIFIER
// ==========================================

export function showNonBlockingToast(text) {
  if (typeof document === 'undefined' || !document.body) {
    console.warn('[CODERUN UI] Notification:', text);
    return;
  }
  var toastId = 'cr-nonblocking-toast';
  var existing = document.getElementById(toastId);
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
  var toast = document.createElement('div');
  toast.id = toastId;
  toast.setAttribute('role', 'status');
  toast.style.position = 'fixed';
  toast.style.bottom = '16px';
  toast.style.right = '16px';
  toast.style.zIndex = '99999';
  toast.style.maxWidth = '360px';
  toast.style.padding = '10px 14px';
  toast.style.borderRadius = '6px';
  toast.style.background = 'var(--vscode-notifications-background, #252526)';
  toast.style.color = 'var(--vscode-notifications-foreground, #cccccc)';
  toast.style.border = '1px solid var(--vscode-notifications-border, #454545)';
  toast.style.boxShadow = '0 4px 12px rgba(0,0,0,0.35)';
  toast.style.fontSize = '12px';
  toast.textContent = text;
  document.body.appendChild(toast);
  setTimeout(function removeToast() {
    if (toast && toast.parentNode) {
      toast.parentNode.removeChild(toast);
    }
  }, 5000);
}
