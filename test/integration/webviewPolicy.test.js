// ==========================================
// VERIFY THE FIRST AND FINAL SIDEBAR DOCUMENT POLICIES
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as av from '../../src/extension/main/agentview-manager.js';

// Exercise the real view provider with a mock document sink, without activating VS Code.
function checkPolicy() {
  var documents = [];
  function recordDocument(html) {
    documents.push(html);
  }
  function enableScripts(options) {
    at.ok(options.enableScripts);
    at.equal(documents.length, 1);
    at.doesNotMatch(documents[0], /<script/);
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
  at.equal(documents.length, 2);
  for (var html of documents) at.match(html, /<head>[\s\S]*?<meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
  var nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(documents[1])[1];
  var scripts = documents[1].match(/<script[^>]*>/g);
  at.equal(scripts.length, 2);
  for (var script of scripts) at.ok(script.includes('nonce="' + nonce + '"'));
}
ts.test('sidebar initializes with a restrictive policy before scripts are enabled', checkPolicy);
