// ==========================================
// GET DEFINITION (LSP) TOOL
// ==========================================

import { existsSync } from 'fs';
import * as path from 'path';
import { parseSymbols } from '../../context/knowledge/symbolParser.js';
import * as th from '../shared/toolHelpers.js';
import * as lh from '../shared/lspHelpers.js';

// Jump to symbol definition using VS Code LSP with regex symbol fallback
export async function* getDefinitionTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var filePath = (args && args.file_path) || '';
  var lineNum = Number(args && args.line) || 1;
  var charNum = Number(args && args.character) || 1;

  yield {
    type: 'action',
    action: 'get_definition',
    message: 'Finding definition in ' + filePath + ' at line ' + lineNum + ':' + charNum
  };

  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'get_definition', success: false, message: 'File not found: ' + filePath };
      return;
    }

    var vs = await lh.getVsCodeModule();
    var definitions = [];

    if (vs && vs.Uri && vs.commands && vs.commands.executeCommand) {
      var uri = vs.Uri.file(target);
      var position = new vs.Position(Math.max(0, lineNum - 1), Math.max(0, charNum - 1));
      var locResults = await vs.commands.executeCommand('vscode.executeDefinitionProvider', uri, position);

      if (locResults && locResults.length) {
        for (var i = 0; i < locResults.length; i++) {
          var item = locResults[i];
          var targetUri = item.uri || (item.targetUri ? item.targetUri : null);
          var range = item.range || (item.targetRange ? item.targetRange : null);
          if (!targetUri) continue;

          var defFsPath = targetUri.fsPath || targetUri.path || '';
          var relPath = workspace ? path.relative(workspace, defFsPath) : defFsPath;
          var defLine = range ? (range.start.line + 1) : 1;
          var defCol = range ? (range.start.character + 1) : 1;

          var preview = '';
          try {
            if (existsSync(defFsPath)) {
              var defContent = await th.readBoundedUtf8File(defFsPath, th.MAX_INSPECT_FILE_BYTES, 'get_definition');
              preview = lh.getLineSnippet(defContent.split('\n'), defLine);
            }
          } catch (readErr) {
            console.debug('[TOOLS:DEF] Preview fallback:', readErr ? readErr.message : readErr);
          }

          definitions.push({
            file_path: relPath.replace(/\\/g, '/'),
            line: defLine,
            character: defCol,
            preview: preview
          });
        }
      }
    }

    if (definitions.length === 0) {
      var sourceContent = await th.readBoundedUtf8File(target, th.MAX_INSPECT_FILE_BYTES, 'get_definition');
      var sourceLines = sourceContent.split('\n');
      var lineIdx = lineNum - 1;
      var curLine = (lineIdx >= 0 && lineIdx < sourceLines.length) ? sourceLines[lineIdx] : '';
      var token = '';
      if (curLine) {
        var colIdx = Math.max(0, charNum - 1);
        var before = curLine.slice(0, colIdx);
        var after = curLine.slice(colIdx);
        var mBefore = before.match(/[a-zA-Z0-9_$]+$/);
        var mAfter = after.match(/^[a-zA-Z0-9_$]+/);
        token = (mBefore ? mBefore[0] : '') + (mAfter ? mAfter[0] : '');
      }

      if (token) {
        var localSymbols = parseSymbols(sourceContent, filePath);
        for (var si = 0; si < localSymbols.length; si++) {
          if (localSymbols[si].name === token) {
            definitions.push({
              file_path: filePath,
              line: localSymbols[si].line,
              character: 1,
              preview: lh.getLineSnippet(sourceLines, localSymbols[si].line)
            });
            break;
          }
        }
      }
    }

    yield {
      type: 'tool_result',
      tool: 'get_definition',
      success: true,
      file_path: filePath,
      line: lineNum,
      character: charNum,
      definitions: definitions,
      found: definitions.length > 0,
      message: definitions.length > 0
        ? 'Found ' + definitions.length + ' definition(s).'
        : 'No definition found at specified position.'
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'get_definition', success: false, message: err.message };
  }
}
