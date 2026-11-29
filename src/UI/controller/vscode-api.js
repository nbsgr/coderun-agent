// vscode-api.js (UI side)
// Singleton acquisition and export of VS Code Webview API
// Strict traditional function declarations only

var vscode = (typeof window !== 'undefined' && (window.VSCODE_API || window.vscode))
  ? (window.VSCODE_API || window.vscode)
  : (typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null);

if (typeof window !== 'undefined' && vscode) {
  window.VSCODE_API = vscode;
  window.vscode = vscode;
}

export { vscode };
