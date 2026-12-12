// ==========================================
// DOCUMENT SYMBOLS (LSP) TOOL
// ==========================================

import { existsSync } from 'fs';
import { parseSymbols } from '../../context/knowledge/symbolParser.js';
import * as th from '../shared/toolHelpers.js';
import * as lh from '../shared/lspHelpers.js';

// Extract hierarchical symbol tree for a file via VS Code LSP or regex parser
export async function* documentSymbolsTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var filePath = (args && args.file_path) || '';

  yield {
    type: 'action',
    action: 'document_symbols',
    message: 'Extracting symbols from: ' + filePath
  };

  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'document_symbols', success: false, message: 'File not found: ' + filePath };
      return;
    }

    var vs = await lh.getVsCodeModule();
    var symbols = [];

    if (vs && vs.Uri && vs.commands && vs.commands.executeCommand) {
      var uri = vs.Uri.file(target);
      var docSymbols = await vs.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
      if (docSymbols && docSymbols.length) {
        symbols = lh.flattenDocumentSymbols(docSymbols, filePath);
      }
    }

    if (symbols.length === 0) {
      var content = await th.readBoundedUtf8File(target, th.MAX_INSPECT_FILE_BYTES, 'document_symbols');
      var parsed = parseSymbols(content, filePath);
      for (var i = 0; i < parsed.length; i++) {
        symbols.push({
          name: parsed[i].name,
          kind: parsed[i].type || 'symbol',
          container: '',
          line: parsed[i].line,
          end_line: parsed[i].line,
          file_path: filePath
        });
      }
    }

    yield {
      type: 'tool_result',
      tool: 'document_symbols',
      success: true,
      file_path: filePath,
      count: symbols.length,
      symbols: symbols,
      message: 'Found ' + symbols.length + ' symbol(s) in ' + filePath + '.'
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'document_symbols', success: false, message: err.message };
  }
}
