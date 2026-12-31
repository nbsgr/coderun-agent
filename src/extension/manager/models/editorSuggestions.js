import * as vs from 'vscode';
import { minimatch } from 'minimatch';
import * as modes from '../../tools/permissionModes.js';
import * as ollama from '../../providers/providerOllama.js';
import * as semantic from './relatedEdits.js';
import * as roles from './roles.js';
import * as pm from '../../providers/providerManager.js';
import * as te from '../agent/tokenEstimator.js';
import * as runs from '../chats/chatAgentRunner.js';
import * as budgets from '../subagents/sharedExecutionBudget.js';

export function clean(raw, suffix) {
  var text = raw.replace(/^```[^\n]*\n/, '').replace(/\n```\s*$/, '');
  if (!text.trim() || suffix.startsWith(text)) return '';
  var tail = suffix.split(/\r?\n/)[0];
  if (tail && text.endsWith(tail)) text = text.slice(0, -tail.length);
  if (text.includes('<cursor>') || text.includes('\u0000') || text.includes('```')) return '';
  return text;
}

export function describeChange(previous, current) {
  if (/^\s*(import\b|from\b|.*\brequire\s*\()/.test(current)) return 'Import changed';
  if (previous && previous !== current) {
    var before = previous.match(/[\w$]+|[^\w\s]/g) || [];
    var after = current.match(/[\w$]+|[^\w\s]/g) || [];
    var changed = [];
    for (var i = 0; i < before.length; i++) if (before[i] !== after[i]) changed.push(i);
    var index = changed[0];
    if (before.length === after.length && changed.length === 1 && /^[a-z_$][\w$]*$/i.test(before[index]) &&
        /^[a-z_$][\w$]*$/i.test(after[index])) return 'Possible rename ' + before[index] + ' to ' + after[index];
  }
  if (/\b(?:def|function|fn|func)\s+\w+\s*\(|\)\s*(?:=>|\{)/.test(current)) return 'Possible signature change';
  return 'Local edit';
}

export function prompt(document, point, cfg, role, parts) {
  var offset = document.offsetAt(point);
  var limit = te.resolveUnifiedCompactionBudget(cfg, { suppressWarning: true }).availableInputBudget;
  var radius = limit;
  while (radius > 0) {
    var before = document.getText(new vs.Range(document.positionAt(Math.max(0, offset - radius)), point));
    var after = document.getText(new vs.Range(point, document.positionAt(offset + radius)));
    if (!before && !after) return [];
    var instruction = role === 'prediction' ? 'Return only the replacement for the first line after <cursor> for the related change. Return an empty response if no edit is warranted.' :
      'Return only the missing insertion at <cursor>. Do not repeat the suffix or use code fences.';
    var messages = [{ role: 'system', content: instruction }, { role: 'user', content: document.languageId + '\n' + before + '<cursor>' + after }];
    if (te.estimatePromptTokens(messages) <= limit) {
      if (parts) Object.assign(parts, { before, after });
      return messages;
    }
    radius = Math.floor(radius / 2);
  }
  return [];
}

function eligible(doc) {
  var settings = vs.workspace.getConfiguration('coderun');
  var languages = settings.get('inlineLanguages', []);
  var folder = vs.workspace.getWorkspaceFolder(doc.uri);
  if (!folder || doc.uri.scheme !== 'file' || !modes.ordinaryPath(folder.uri.fsPath, doc.uri.fsPath, false)) return false;
  for (var pattern of settings.get('inlineExcludedFiles', [])) {
    if (minimatch(vs.workspace.asRelativePath(doc.uri, false).replaceAll('\\', '/'), pattern, { dot: true, nocase: true })) return false;
  }
  return vs.workspace.isTrusted && doc.uri.scheme === 'file' && vs.workspace.getWorkspaceFolder(doc.uri) &&
    !/(?:^|[\\/])(?:\.env(?:\..*)?|id_rsa|id_ed25519|.*\.(?:pem|key|pfx))$/i.test(doc.uri.fsPath) &&
    (!languages.length || languages.includes(doc.languageId));
}

function identity(item) {
  return JSON.stringify([item.source, item.code?.value ?? item.code, item.severity, item.message, item.range.start, item.range.end]);
}

function stillPresent(selection) {
  if (!selection.diagnostic) return true;
  for (var item of vs.languages.getDiagnostics(selection.uri)) if (identity(item) === selection.diagnostic) return true;
  return false;
}

export function register(context) {
  var active;
  var cache;
  var allowances = new Map();
  var prior;
  function remember(editor) {
    if (!editor || editor.document.uri.scheme !== 'file') return;
    var line = editor.selection.active.line;
    if (prior?.doc === editor.document && prior.line === line && prior.version === editor.document.version) return;
    if (!eligible(editor.document)) { prior = undefined; return; }
    prior = { doc: editor.document, line, text: editor.document.lineAt(line).text, version: editor.document.version };
  }
  function selected(event) { remember(event.textEditor); }
  var latest;
  var manual = false;
  function cancel() {
    active?.abort();
    active = undefined;
    cache = undefined;
  }
  function changed(event) {
    if (!event.contentChanges.length) return;
    cancel();
    if (vs.window.activeTextEditor?.document !== event.document || !eligible(event.document)) { latest = undefined; return; }
    var doc = event.document;
    var position = doc.validatePosition(event.contentChanges[0].range.start);
    var current = doc.lineAt(position.line).text;
    var previous = prior?.doc === doc && prior.line === position.line && prior.version === doc.version - 1 ? prior.text : '';
    var baseline = new Set();
    for (var issue of vs.languages.getDiagnostics(doc.uri)) baseline.add(identity(issue));
    latest = { uri: doc.uri, position, summary: describeChange(previous, current), baseline };
    prior = { doc, line: position.line, text: current, version: doc.version };
  }
  function reset(event) {
    if (event.affectsConfiguration('coderun')) cancel();
  }
  async function request(document, point, role, token, delay, diagnostic) {
    var target = roles.configured(role);
    if (!target || !eligible(document) || token?.isCancellationRequested || runs.pendingRuns().length) return '';
    var settings = vs.workspace.getConfiguration('coderun');
    var version = document.version;
    var key = JSON.stringify([target, role, document.uri.toString(), version, point, diagnostic]);
    if (cache?.key === key) return cache.text;
    cancel();
    var controller = new AbortController();
    active = controller;
    function abort() { controller.abort(); }
    var subscription = token?.onCancellationRequested(abort);
    var release;
    var used;
    try {
      if (delay) {
        function wait(resolve) { setTimeout(resolve, delay); }
        await new Promise(wait);
      }
      if (controller.signal.aborted || runs.pendingRuns().length) return '';
      var cfg = await roles.resolve(context, role, { enableTools: false }, target);
      cfg.maxTokens = settings.get('inlineOutputTokens', 128);
      var parts = {};
      var messages = prompt(document, point, cfg, role, parts);
      if (!messages.length || controller.signal.aborted || runs.pendingRuns().length) return '';
      if (diagnostic) messages[0].content += '\nRelated change: ' + diagnostic;
      var estimate = te.estimatePromptTokens(messages);
      if (estimate > te.resolveUnifiedCompactionBudget(cfg, { suppressWarning: true }).availableInputBudget) return '';
      var policy = JSON.stringify([cfg.requestBudget, cfg.tokenBudget, cfg.providerConcurrency]);
      var keyPolicy = JSON.stringify([role, policy]);
      if (!allowances.has(keyPolicy)) allowances.set(keyPolicy, budgets.create({ ...cfg, taskTimeLimitSeconds: 0 }));
      var budget = allowances.get(keyPolicy);
      release = await budget.acquire(cfg, estimate + cfg.maxTokens, false, controller.signal);
      if (controller.signal.aborted || runs.pendingRuns().length) return '';
      var text = '';
      var suffixMode = role === 'completion' && cfg.provider === 'ollama' && settings.get('inlineOllamaSuffix', false);
      var output = suffixMode ? ollama.completeSuffix(cfg, parts.before, parts.after, controller.signal) :
        pm.createProvider(cfg).chat(cfg, messages, [], { signal: controller.signal });
      for await (var chunk of output) {
        if (controller.signal.aborted || runs.pendingRuns().length || version !== document.version) return '';
        if (chunk.content) text += chunk.content;
        if (chunk.usage?.total_tokens) used = chunk.usage.total_tokens;
      }
      if (controller.signal.aborted || version !== document.version) return '';
      text = clean(text, role === 'prediction' ? '' : parts.after);
      if (role === 'prediction' && /[\r\n]/.test(text.trimEnd())) return '';
      if (role === 'prediction') text = text.trimEnd();
      var completed = true;
      cache = { key, text };
      return text;
    } finally {
      release?.(used, completed === true);
      subscription?.dispose();
      if (active === controller) active = undefined;
    }
  }
  async function provideInlineCompletionItems(document, point, trigger, token) {
    var settings = vs.workspace.getConfiguration('coderun');
    var mode = settings.get('inlineCompletion', 'disabled');
    var explicit = manual || trigger.triggerKind === vs.InlineCompletionTriggerKind.Invoke;
    if (mode === 'disabled' || mode === 'manual' && !explicit || trigger.selectedCompletionInfo) return [];
    try {
      var text = await request(document, point, 'completion', token, explicit ? 0 : settings.get('inlineDelayMs', 500));
      return text ? [{ insertText: text, range: new vs.Range(point, point) }] : [];
    } catch (error) {
      if (explicit && !token.isCancellationRequested) vs.window.showWarningMessage(error.message);
      return [];
    }
  }
  async function trigger() {
    if (!roles.configured('completion') || vs.workspace.getConfiguration('coderun').get('inlineCompletion') === 'disabled') {
      return vs.window.showInformationMessage('Assign the completion model role and enable manual or automatic inline completion first.');
    }
    manual = true;
    try { await vs.commands.executeCommand('editor.action.inlineSuggest.trigger'); }
    finally { manual = false; }
  }
  async function nextEdit() {
    var editor = vs.window.activeTextEditor;
    if (!editor || !eligible(editor.document)) return;
    var origin = latest || { uri: editor.document.uri, position: editor.selection.active };
    var evidence = await semantic.related(origin);
    var refs = evidence.locations;
    var summary = [origin.summary, evidence.owner].filter(Boolean).join(' · ');
    var paths = new Set([origin.uri.toString()]);
    for (var ref of refs || []) paths.add(ref.uri.toString());
    var choices = [];
    var introduced = [];
    for (var [uri, list] of vs.languages.getDiagnostics()) {
      if (!paths.has(uri.toString())) continue;
      for (var item of list) {
        var key = identity(item);
        var fresh = origin.baseline && uri.toString() === origin.uri.toString() && !origin.baseline.has(key);
        var destination = fresh ? introduced : choices;
        destination.push({ label: item.message, description: (fresh ? 'New · ' : '') + vs.workspace.asRelativePath(uri) + ':' + (item.range.start.line + 1),
          uri, range: item.range, diagnostic: key });
      }
    }
    for (var loc of refs || []) if (vs.workspace.getWorkspaceFolder(loc.uri)) choices.push({ label: loc.kind + ' · ' + vs.workspace.asRelativePath(loc.uri), description: 'Line ' + (loc.range.start.line + 1), uri: loc.uri, range: loc.range });
    choices = introduced.concat(choices);
    if (!choices.length) return vs.window.showInformationMessage('No related references or diagnostics found.');
    var selection = await vs.window.showQuickPick(choices, { title: (summary || 'Next related edit') + ' · select a location' });
    if (!selection || latest && latest !== origin || !stillPresent(selection)) return;
    var next = await vs.window.showTextDocument(selection.uri, { selection: selection.range });
    if (!eligible(next.document) || !stillPresent(selection)) return;
    var line = next.document.lineAt(selection.range.start.line);
    var version = next.document.version;
    var fixes = selection.diagnostic ? await semantic.quickFixes(next.document, selection.range) : [];
    if (roles.configured('prediction')) fixes.push({ label: 'Predict one related edit', description: 'Assigned prediction model', model: true });
    if (!fixes.length || next.document.version !== version) return;
    var fix = await vs.window.showQuickPick(fixes, { title: 'Preview a related change' });
    if (!fix || version !== next.document.version || !stillPresent(selection) || latest && latest !== origin) return;
    var range = fix.model ? line.range : fix.range;
    var before = next.document.getText(range);
    var replacement = fix.model ? await request(next.document, line.range.start, 'prediction', null, 0,
      (summary || 'Related edit') + ' · ' + selection.label) : fix.replacement;
    if (fix.model && !replacement || next.document.version !== version || replacement === before) return;
    var answer = await vs.window.showInformationMessage('Apply this edit at line ' + (range.start.line + 1) + '?',
      { modal: true, detail: before + '\n→\n' + replacement }, 'Apply');
    if (answer !== 'Apply' || version !== next.document.version || vs.window.activeTextEditor !== next ||
        latest && latest !== origin || !stillPresent(selection) || !eligible(next.document)) return;
    function apply(builder) { builder.replace(range, replacement); }
    if (!await next.edit(apply)) vs.window.showWarningMessage('Document changed. Request the edit again.');
  }
  context.subscriptions.push(vs.commands.registerCommand('coderun.assignModelRole', roles.choose),
    vs.commands.registerCommand('coderun.suggestInline', trigger), vs.commands.registerCommand('coderun.nextEdit', nextEdit));
  if (!vs.languages?.registerInlineCompletionItemProvider) return;
  remember(vs.window.activeTextEditor);
  context.subscriptions.push(vs.window.onDidChangeTextEditorSelection(selected), vs.workspace.onDidChangeTextDocument(changed), vs.workspace.onDidChangeConfiguration(reset),
    vs.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, { provideInlineCompletionItems }), { dispose: cancel });
}