import * as vs from 'vscode';
import * as path from 'node:path';
import * as th from '../shared/toolHelpers.js';
import * as dr from '../shared/diffRequestHelper.js';
import * as lw from '../shared/lockedFileWrite.js';
import * as ins from '../../context/workspace/projectInstructions.js';

var providers = {
  get_implementations: 'executeImplementationProvider', get_type_definition: 'executeTypeDefinitionProvider',
  get_hover_info: 'executeHoverProvider', get_call_hierarchy: 'prepareCallHierarchy',
  get_diagnostics: '', get_code_actions: 'executeCodeActionProvider', rename_symbol: 'executeDocumentRenameProvider',
  format_document: 'executeFormatDocumentProvider', organize_imports: 'executeCodeActionProvider',
  apply_code_action: 'executeCodeActionProvider'
};
var writes = new Set(['rename_symbol','format_document','organize_imports','apply_code_action']);

export function descriptors() {
  var result = [];
  for (var name of Object.keys(providers)) result.push(descriptor(name));
  return result;
}

function descriptor(name) {
  async function* execute(args, ctx) {
    var applied = [];
    var reviews = [];
    function snapshot() {
      if (reviews.length) return { files: reviews };
    }
    try {
      var value = await run(name, args, ctx, applied);
      if (value.plans) yield* apply(value.plans, ctx, applied, reviews);
      var content = JSON.stringify(value.plans ? applied : value);
      if (!content || content === '[]') throw new Error('No applicable provider result. Check language support and position.');
      if (!value.plans && Buffer.byteLength(content) > th.MAX_INSPECT_FILE_BYTES) {
        var bounded = [];
        var bytes = 2;
        for (var row of value.diagnostics || value) {
          bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
          if (bytes > th.MAX_INSPECT_FILE_BYTES) break;
          bounded.push(row);
        }
        content = JSON.stringify({ results: bounded, omitted: (value.diagnostics || value).length - bounded.length });
      }
      yield { type: 'tool_result', tool: name, success: true, content, applied, diffSnapshot: snapshot(), file_path: args.file_path };
    } catch (error) {
      yield { type: 'tool_result', tool: name, success: false, applied, diffSnapshot: snapshot(), message: error.message + (applied.length ? ' Already applied: ' + JSON.stringify(applied) : '') };
    }
  }
  var write = writes.has(name);
  var required = ['file_path'];
  if (name === 'rename_symbol') required.push('new_name');
  if (name === 'apply_code_action') required.push('title');
  return { name, handler: execute, readOnly: !write, mutation: write, dangerous: true, category: 'search',
    description: name.replaceAll('_', ' ') + ' through VS Code language services. Positions are 1-based.' +
      (name === 'apply_code_action' ? ' Provide the exact unique action title. Text edits only.' : ''),
    parameters: { file_path: { type: 'string' }, line: { type: 'integer' }, character: { type: 'integer' },
      new_name: { type: 'string' }, title: { type: 'string' }, direction: { type: 'string' } }, required };
}

function location(root, item) {
  var loc = item.location || item;
  var range = loc.targetSelectionRange || loc.range;
  return { name: item.name, file: path.relative(root, (loc.uri || loc.targetUri).fsPath), line: range.start.line + 1, character: range.start.character + 1 };
}

export function editedText(text, edits) {
  function descending(a, b) { return b.start - a.start || b.end - a.end; }
  var last = text.length;
  for (var edit of edits.slice().sort(descending)) {
    if (edit.start < 0 || edit.end > last || edit.end < edit.start || typeof edit.text !== 'string') throw new Error('Invalid or overlapping provider edits.');
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    last = edit.start;
  }
  return text;
}

async function run(name, args, ctx) {
  var root = th.extractWorkspace(ctx);
  var target = th.resolveToolPath(root, args.file_path);
  var uri = vs.Uri.file(target);
  var doc = await vs.workspace.openTextDocument(uri);
  var version = doc.version;
  var pos = new vs.Position((args.line || 1) - 1, (args.character || 1) - 1);
  if (!doc.validatePosition(pos).isEqual(pos)) throw new Error('Position outside the document.');
  var result = [];
  if (name === 'get_diagnostics') {
    for (var d of vs.languages.getDiagnostics(uri)) result.push({ line: d.range.start.line + 1, severity: d.severity, message: d.message });
    return { diagnostics: result };
  }
  var params = [uri, pos];
  if (name === 'rename_symbol') params.push(args.new_name);
  if (name === 'format_document') {
    var cfg = vs.workspace.getConfiguration('editor', uri);
    params = [uri, { insertSpaces: cfg.get('insertSpaces'), tabSize: cfg.get('tabSize') }];
  }
  var actions = providers[name] === 'executeCodeActionProvider';
  if (actions) params = [uri, new vs.Range(pos, pos), name === 'organize_imports' ? 'source.organizeImports' : undefined];
  var value = await vs.commands.executeCommand('vscode.' + providers[name], ...params);
  if (!value || doc.version !== version) throw new Error('Provider unavailable or source changed during inspection.');
  if (!writes.has(name)) {
    for (var item of value) {
      if (actions) result.push({ title: item.title, textOnly: Boolean(item.edit && !item.command && !item.disabled) });
      else if (name === 'get_hover_info') {
        for (var entry of item.contents) result.push(entry.value || String(entry));
      } else if (name === 'get_call_hierarchy') {
        var incoming = args.direction !== 'outgoing';
        var calls = await vs.commands.executeCommand(incoming ? 'vscode.provideIncomingCalls' : 'vscode.provideOutgoingCalls', item);
        for (var call of calls || []) result.push(location(root, incoming ? call.from : call.to));
      } else result.push(location(root, item));
    }
    return result;
  }
  if (actions) {
    var matching = [];
    for (var action of value) if (name === 'organize_imports' || action.title === args.title) matching.push(action);
    if (matching.length !== 1 || matching[0].command || !matching[0].edit || matching[0].disabled) throw new Error('A unique text-only action is required.');
    value = matching[0].edit;
  }
  var plans = [];
  for (var [file, edits] of name === 'format_document' ? [[uri, value]] : value.entries()) {
    var relative = path.relative(root, file.fsPath);
    if (file.scheme !== 'file' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Refactoring targets must be in this workspace.');
    var absolute = th.resolveToolPath(root, relative);
    var guidance = await ins.beforeChange(root, relative, ctx.instructionSession);
    if (guidance) throw new Error(guidance);
    var source = await vs.workspace.openTextDocument(file);
    var text = await th.readBoundedUtf8File(absolute, th.MAX_MUTABLE_TEXT_BYTES, name);
    if (source.isDirty || source.getText() !== text) throw new Error('Save changes before refactoring ' + relative);
    var changes = [];
    for (var e of edits) {
      if (!source.validateRange(e.range).isEqual(e.range)) throw new Error('Provider returned an invalid range.');
      changes.push({ start: source.offsetAt(e.range.start), end: source.offsetAt(e.range.end), text: e.newText });
    }
    var next = editedText(text, changes);
    if (Buffer.byteLength(next) > th.MAX_MUTABLE_TEXT_BYTES) throw new Error('Refactoring exceeds the file edit limit.');
    if (next !== text) plans.push({ source, version: source.version, target: absolute, originalContent: text, newContent: next, filePath: relative });
  }
  return { plans };
}

async function* apply(plans, ctx, applied, reviews) {
  if (!plans.length) throw new Error('No text changes proposed.');
  for (var plan of plans) {
    var decision = yield* dr.requestAndAwaitDiffApproval({ ...plan, tool: 'edit_file', sessionId: ctx.sessionId, context: ctx });
    if (decision.diffSnapshot) reviews.push(decision.diffSnapshot);
    if (!decision.accepted) throw new Error(decision.message || 'Refactoring rejected.');
    plan.newContent = decision.approvedContent ?? plan.newContent;
    if (Buffer.byteLength(plan.newContent) > th.MAX_MUTABLE_TEXT_BYTES) throw new Error('Selected changes exceed the file edit limit.');
    plan.partial = decision.partial;
  }
  for (var candidate of plans) {
    if (candidate.source.isDirty || candidate.source.version !== candidate.version) throw new Error('Documents changed during approval. Request a fresh refactoring.');
  }
  for (var change of plans) {
    if (change.source.isDirty || change.source.version !== change.version || ctx.signal?.aborted || ctx.signal?.stopped) throw new Error('Refactoring cancelled or stale.');
    var result = await lw.commitLockedFileWrite({ ...change, sessionId: ctx.sessionId, workspace: th.extractWorkspace(ctx),
      agentId: ctx.agentId, originalHash: th.computeSha256(change.originalContent), existed: true, checkpointLabel: 'Refactor ' + change.filePath });
    if (!result.success) throw new Error(result.message);
    ctx.instructionSession?.modifiedTargets?.add(change.filePath);
    applied.push({ file: change.filePath, checkpoint: result.checkpointId, partial: change.partial, diagnostics: vs.languages.getDiagnostics(change.source.uri).length });
  }
}
