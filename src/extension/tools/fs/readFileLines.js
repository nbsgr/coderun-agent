// ==========================================
// READ FILE LINES TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';
import * as fm from '../shared/fuzzyMatch.js';

function parseLineIntegerArg(val) {
  if (typeof val === 'number') {
    return Number.isInteger(val) ? val : null;
  }
  if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) {
    var parsed = Number(val.trim());
    return Number.isInteger(parsed) ? parsed : null;
  }
  return null;
}

function formatLineRangeSlice(lines, startLine, endLine, includeNumbers) {
  var selected = lines.slice(startLine - 1, endLine);
  if (!includeNumbers) {
    return selected.join('\n');
  }
  var numbered = [];
  for (var i = 0; i < selected.length; i++) {
    numbered.push((startLine + i) + ': ' + selected[i]);
  }
  return numbered.join('\n');
}

// Read a 1-based inclusive line slice from a workspace file (capped at 500 lines)
export async function* readFileLinesTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var filePath = (args && args.file_path) || '';
  var startLine = parseLineIntegerArg(args && args.start_line);
  var hasEndArg = Boolean(args && args.end_line !== undefined && args.end_line !== null && args.end_line !== '');
  var rawEndLine = hasEndArg ? parseLineIntegerArg(args.end_line) : null;
  var includeNumbers = !(args && args.include_line_numbers === false);

  yield { type: 'action', action: 'read_file_lines', message: 'Reading lines from ' + filePath };

  if (!filePath) {
    yield { type: 'tool_result', tool: 'read_file_lines', success: false, message: 'Missing required parameter: file_path' };
    return;
  }
  if (startLine === null || startLine < 1) {
    yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: 'Invalid start_line: expected an integer >= 1' };
    return;
  }
  if (hasEndArg && (rawEndLine === null || rawEndLine < 1)) {
    yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: 'Invalid end_line: expected an integer >= 1' };
    return;
  }
  if (rawEndLine !== null && rawEndLine < startLine) {
    yield {
      type: 'tool_result',
      tool: 'read_file_lines',
      success: false,
      file_path: filePath,
      message: 'Invalid line range: end_line (' + rawEndLine + ') cannot be less than start_line (' + startLine + ')'
    };
    return;
  }

  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: 'File not found: ' + filePath };
      return;
    }
    var fileStat = await fs.stat(target);
    if (!fileStat.isFile()) {
      yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: 'Path is not a file: ' + filePath };
      return;
    }

    var rawContent = await fs.readFile(target, 'utf-8');
    if (rawContent.length === 0) {
      yield {
        type: 'tool_result',
        tool: 'read_file_lines',
        success: true,
        file_path: filePath,
        start_line: 0,
        end_line: 0,
        total_lines: 0,
        truncated: false,
        content: '',
        message: 'File is empty (0 lines): ' + filePath
      };
      return;
    }

    var lines = fm.normalizeLineBreaks(rawContent).split('\n');
    var totalLines = lines.length;
    if (startLine > totalLines) {
      yield {
        type: 'tool_result',
        tool: 'read_file_lines',
        success: false,
        file_path: filePath,
        total_lines: totalLines,
        message: 'Start line ' + startLine + ' exceeds total lines (' + totalLines + ') in ' + filePath
      };
      return;
    }

    var requestedEnd = rawEndLine !== null ? rawEndLine : (startLine + 199);
    var maxAllowedEnd = startLine + 499;
    var actualEnd = Math.min(requestedEnd, maxAllowedEnd, totalLines);
    var isTruncated = requestedEnd > maxAllowedEnd && actualEnd < Math.min(requestedEnd, totalLines);
    var slicedContent = formatLineRangeSlice(lines, startLine, actualEnd, includeNumbers);

    yield {
      type: 'tool_result',
      tool: 'read_file_lines',
      success: true,
      file_path: filePath,
      start_line: startLine,
      end_line: actualEnd,
      total_lines: totalLines,
      truncated: isTruncated,
      content: slicedContent,
      message: 'Showing lines ' + startLine + '-' + actualEnd + ' of ' + totalLines + (isTruncated ? ' (capped at 500 lines)' : '')
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: err.message };
  }
}
