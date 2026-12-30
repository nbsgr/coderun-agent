// ==========================================
// VERIFY SIDEBAR WEBVIEW OPTIONS ORDER AND DOCUMENT POLICY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as av from '../../src/extension/main/agentview-manager.js';

// Exercise the real view provider with a mock document sink, without activating VS Code.
function checkPolicy() {
  var documents = [];
  var optionsSetCount = 0;
  function recordDocument(html) {
    // Options must already be applied before assigning HTML to avoid double-load races.
    at.equal(optionsSetCount, 1);
    documents.push(html);
  }
  function enableScripts(options) {
    optionsSetCount += 1;
    at.ok(options.enableScripts);
    at.ok(Array.isArray(options.localResourceRoots));
    at.equal(documents.length, 0);
  }
  function asWebviewUri(uri) {
    return uri;
  }
  function registerListener(listener) {
    at.equal(typeof listener, 'function');
  }
  var webview = { asWebviewUri, cspSource: 'https://example.invalid', onDidReceiveMessage: registerListener };
  Object.defineProperties(webview, { html: { set: recordDocument }, options: { set: enableScripts } });
  var provider = av.createAgentViewProvider({ extensionUri: { fsPath: process.cwd() } });
  provider.resolveWebviewView({ webview, onDidDispose: registerListener });
  at.equal(optionsSetCount, 1);
  at.equal(documents.length, 1);
  var html = documents[0];
  at.match(html, /<head>[\s\S]*?<meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
  var nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(html)[1];
  var scripts = html.match(/<script[^>]*>/g);
  at.equal(scripts.length, 2);
  for (var script of scripts) at.ok(script.includes('nonce="' + nonce + '"'));
}
ts.test('sidebar applies webview options before assigning a single restrictive CSP document', checkPolicy);
