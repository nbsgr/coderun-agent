// ==========================================
// LIST SYMBOLS TOOL
// ==========================================

import { existsSync } from 'fs';
import { parseSymbols } from '../../context/knowledge/symbolParser.js';
import * as th from '../shared/toolHelpers.js';
import * as lh from '../shared/lspHelpers.js';

// Extract top-level functions and classes from a workspace source file via LSP with regex fallback
export async function* listSymbolsTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var filePath = (args && args.file_path) || '';
  yield { type: 'action', action: 'list_symbols', message: 'Getting code outline for: ' + filePath };
  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'list_symbols', success: false, message: 'File not found: ' + filePath };
      return;
    }

    var symbols = [];
    var vs = await lh.getVsCodeModule();
    if (vs && vs.Uri && vs.commands && vs.commands.executeCommand) {
      try {
        var uri = vs.Uri.file(target);
        var docSymbols = await vs.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
        if (docSymbols && docSymbols.length) {
          var flatLsp = lh.flattenDocumentSymbols(docSymbols, filePath);
          for (var si = 0; si < flatLsp.length; si++) {
            symbols.push({
              name: flatLsp[si].name,
              type: flatLsp[si].kind || 'symbol',
              line: flatLsp[si].line
            });
          }
        }
      } catch (lspErr) {
        console.debug('[TOOLS:LIST_SYMBOLS] LSP symbol fallback to regex parser:', lspErr ? lspErr.message : lspErr);
      }
    }

    if (symbols.length === 0) {
      var content = await th.readBoundedUtf8File(target, th.MAX_INSPECT_FILE_BYTES, 'list_symbols');
      symbols = parseSymbols(content, filePath);
    }

    yield { type: 'tool_result', tool: 'list_symbols', success: true, file_path: filePath, entries: symbols };
  } catch (err) {
    yield { type: 'tool_result', tool: 'list_symbols', success: false, message: err.message };
  }
}
