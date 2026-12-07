// ==========================================
// LIST SYMBOLS TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import { parseSymbols } from '../../context/knowledge/symbolParser.js';
import * as th from '../shared/toolHelpers.js';

// Extract top-level functions and classes from a workspace source file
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
    var content = await fs.readFile(target, 'utf-8');
    var symbols = parseSymbols(content, filePath);
    yield { type: 'tool_result', tool: 'list_symbols', success: true, file_path: filePath, entries: symbols };
  } catch (err) {
    yield { type: 'tool_result', tool: 'list_symbols', success: false, message: err.message };
  }
}
