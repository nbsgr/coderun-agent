// ==========================================
// LSP AND SYMBOL FORMATTING HELPERS
// ==========================================

// Dynamically import VS Code API when running inside Extension Host
export async function getVsCodeModule() {
  try {
    var mod = await import('vscode');
    if (mod && (mod.commands || (mod.default && mod.default.commands))) {
      return mod.default || mod;
    }
  } catch (err) {
    console.debug('[TOOLS:LSP] VS Code module unavailable:', err ? err.message : err);
  }
  return null;
}

// Extract trimmed preview text for a 1-based line number
export function getLineSnippet(lines, line1Based) {
  var idx = line1Based - 1;
  if (idx >= 0 && idx < lines.length) {
    return lines[idx].trim();
  }
  return '';
}

function formatSymbolKind(kindNumber) {
  var kinds = [
    'File', 'Module', 'Namespace', 'Package', 'Class', 'Method', 'Property',
    'Field', 'Constructor', 'Enum', 'Interface', 'Function', 'Variable',
    'Constant', 'String', 'Number', 'Boolean', 'Array', 'Object', 'Key',
    'Null', 'EnumMember', 'Struct', 'Event', 'Operator', 'TypeParameter'
  ];
  if (typeof kindNumber === 'number' && kindNumber >= 0 && kindNumber < kinds.length) {
    return kinds[kindNumber];
  }
  return 'Symbol';
}

// Flatten hierarchical VS Code DocumentSymbol trees into flat symbol rows
export function flattenDocumentSymbols(docSymbols, targetFilePath) {
  var flat = [];
  function walk(items, parentName) {
    if (!items || !items.length) return;
    for (var i = 0; i < items.length; i++) {
      var s = items[i];
      var name = s.name || '';
      var kind = formatSymbolKind(s.kind);
      var line = s.range ? (s.range.start.line + 1) : 1;
      var endLine = s.range ? (s.range.end.line + 1) : line;
      flat.push({
        name: name,
        kind: kind,
        container: parentName || '',
        line: line,
        end_line: endLine,
        file_path: targetFilePath
      });
      if (s.children && s.children.length) {
        walk(s.children, name);
      }
    }
  }
  walk(docSymbols, '');
  return flat;
}
