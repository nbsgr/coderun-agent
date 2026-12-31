import * as vs from 'vscode';
import * as modes from '../../tools/permissionModes.js';

function local(uri) {
  var root = vs.workspace.getWorkspaceFolder(uri);
  return root && uri.scheme === 'file' && modes.ordinaryPath(root.uri.fsPath, uri.fsPath, false);
}

function enclosing(symbols, position) {
  for (var symbol of symbols || []) {
    var range = symbol.range || symbol.location?.range;
    if (!range?.contains(position)) continue;
    return enclosing(symbol.children, position) || symbol;
  }
}

async function lookup(provider, uri, position) {
  try {
    var args = position ? [uri, position] : [uri];
    return await vs.commands.executeCommand('vscode.' + provider, ...args) || [];
  } catch { return []; }
}

// Find callers even when the change was inside a parameter list or method body.
export async function related(origin) {
  var symbols = await lookup('executeDocumentSymbolProvider', origin.uri);
  var owner = enclosing(symbols, origin.position);
  var points = [origin.position];
  if (owner?.selectionRange && !owner.selectionRange.contains(origin.position)) points.push(owner.selectionRange.start);
  var unique = new Map();
  for (var point of points) {
    for (var provider of ['executeDefinitionProvider', 'executeImplementationProvider', 'executeReferenceProvider']) {
      for (var item of await lookup(provider, origin.uri, point)) {
        var uri = item.uri || item.targetUri;
        var range = item.range || item.targetSelectionRange || item.targetRange;
        if (!uri || !range || !local(uri) || uri.toString() === origin.uri.toString() && range.contains(origin.position)) continue;
        var id = JSON.stringify([uri.toString(), range.start]);
        if (unique.has(id)) continue;
        var kind = provider === 'executeReferenceProvider' ? 'Reference' : provider === 'executeDefinitionProvider' ? 'Definition' : 'Implementation';
        unique.set(id, { uri, range, kind, symbol: point === origin.position ? '' : owner.name });
      }
    }
  }
  return { owner: owner?.name, locations: Array.from(unique.values()) };
}

// Only preview single, plain text edits on the chosen document. Never run provider commands.
export async function quickFixes(doc, range) {
  var version = doc.version;
  var result = [];
  var actions = await vs.commands.executeCommand('vscode.executeCodeActionProvider', doc.uri, range, 'quickfix');
  if (version !== doc.version) return [];
  for (var action of actions || []) {
    if (action.command || !action.edit || action.disabled) continue;
    var entries = action.edit.entries();
    if (entries.length !== 1 || entries[0][0].toString() !== doc.uri.toString() || entries[0][1].length !== 1) continue;
    var edit = entries[0][1][0];
    if (typeof edit.newText !== 'string' || !doc.validateRange(edit.range).isEqual(edit.range)) continue;
    if (edit.newText === doc.getText(edit.range)) continue;
    result.push({ label: action.title, description: 'Language service', range: edit.range, replacement: edit.newText, version });
  }
  return result;
}
