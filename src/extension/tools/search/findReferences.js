// ==========================================
// FIND REFERENCES (LSP) TOOL
// ==========================================

import { existsSync } from 'fs';
import * as path from 'path';
import * as th from '../shared/toolHelpers.js';
import * as lh from '../shared/lspHelpers.js';

// Find all references and call-sites for a symbol position using VS Code LSP
export async function* findReferencesTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var filePath = (args && args.file_path) || '';
  var lineNum = Number(args && args.line) || 1;
  var charNum = Number(args && args.character) || 1;

  yield {
    type: 'action',
    action: 'find_references',
    message: 'Finding references in ' + filePath + ' at line ' + lineNum + ':' + charNum
  };

  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'find_references', success: false, message: 'File not found: ' + filePath };
      return;
    }

    var vs = await lh.getVsCodeModule();
    var references = [];

    if (vs && vs.Uri && vs.commands && vs.commands.executeCommand) {
      var uri = vs.Uri.file(target);
      var position = new vs.Position(Math.max(0, lineNum - 1), Math.max(0, charNum - 1));
      var refResults = await vs.commands.executeCommand('vscode.executeReferenceProvider', uri, position);

      if (refResults && refResults.length) {
        var fileCache = {};
        for (var i = 0; i < Math.min(refResults.length, 50); i++) {
          var ref = refResults[i];
          var refFsPath = ref.uri ? (ref.uri.fsPath || ref.uri.path) : '';
          if (!refFsPath) continue;
          var relPath = workspace ? path.relative(workspace, refFsPath) : refFsPath;
          var rLine = ref.range ? (ref.range.start.line + 1) : 1;
          var rCol = ref.range ? (ref.range.start.character + 1) : 1;

          var preview = '';
          try {
            if (!fileCache[refFsPath] && existsSync(refFsPath)) {
              fileCache[refFsPath] = (await th.readBoundedUtf8File(refFsPath, th.MAX_INSPECT_FILE_BYTES, 'find_references')).split('\n');
            }
            if (fileCache[refFsPath]) {
              preview = lh.getLineSnippet(fileCache[refFsPath], rLine);
            }
          } catch (readErr) {
            console.debug('[TOOLS:REFS] Preview fallback:', readErr ? readErr.message : readErr);
          }

          references.push({
            file_path: relPath.replace(/\\/g, '/'),
            line: rLine,
            character: rCol,
            preview: preview
          });
        }
      }
    }

    yield {
      type: 'tool_result',
      tool: 'find_references',
      success: true,
      file_path: filePath,
      line: lineNum,
      character: charNum,
      count: references.length,
      references: references,
      message: references.length > 0
        ? 'Found ' + references.length + ' reference(s).'
        : 'No references found at specified position.'
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'find_references', success: false, message: err.message };
  }
}
