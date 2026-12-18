// ==========================================
// READ FILE LINES TOOL
// ==========================================

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as of from '../shared/openVerifiedFile.js';
import * as th from '../shared/toolHelpers.js';

var STREAM_CHUNK_BYTES = 65536;
var DEFAULT_LINE_WINDOW = 199;
var MAX_LINE_WINDOW = 499;
var BOM_CHAR_CODE = 0xFEFF;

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

function formatLineRangeSlice(selectedLines, startLine, includeNumbers) {
  if (!includeNumbers) {
    return selectedLines.join('\n');
  }
  var numbered = [];
  for (var i = 0; i < selectedLines.length; i++) {
    numbered.push((startLine + i) + ': ' + selectedLines[i]);
  }
  return numbered.join('\n');
}

// Stream UTF-8 chunks with exact normalizeLineBreaks().split('\n') parity while keeping only [startLine, maxWantedEnd]
async function collectLineSliceStream(target, startLine, maxWantedEnd) {
  var handle = await of.openVerifiedFile(target);
  var stream = handle.createReadStream({ autoClose: false, encoding: 'utf8', highWaterMark: STREAM_CHUNK_BYTES });
  var sliceLines = [];
  var lineNumber = 1;
  var currentLine = '';
  var isFirstChunk = true;
  var pendingCR = false;
  var sawAnyChar = false;

  try {
    for await (var rawChunk of stream) {
      var chunk = rawChunk;
      if (isFirstChunk) {
        isFirstChunk = false;
        if (chunk.length > 0 && chunk.charCodeAt(0) === BOM_CHAR_CODE) {
          chunk = chunk.slice(1);
        }
      }
      if (chunk.length === 0) {
        continue;
      }
      sawAnyChar = true;

      var pos = 0;
      if (pendingCR) {
        pendingCR = false;
        if (chunk.charCodeAt(0) === 10) {
          if (lineNumber >= startLine && lineNumber <= maxWantedEnd) {
            sliceLines.push(currentLine);
          }
          currentLine = '';
          lineNumber += 1;
          pos = 1;
        } else if (lineNumber >= startLine && lineNumber <= maxWantedEnd) {
          currentLine += '\r';
        }
      }

      while (pos < chunk.length) {
        if (lineNumber > maxWantedEnd) {
          var fastNl = chunk.indexOf('\n', pos);
          while (fastNl !== -1) {
            lineNumber += 1;
            pos = fastNl + 1;
            fastNl = chunk.indexOf('\n', pos);
          }
          break;
        }

        var nlIdx = chunk.indexOf('\n', pos);
        if (nlIdx === -1) {
          if (chunk.charCodeAt(chunk.length - 1) === 13) {
            pendingCR = true;
            if (lineNumber >= startLine) {
              currentLine += chunk.slice(pos, chunk.length - 1);
            }
          } else if (lineNumber >= startLine) {
            currentLine += chunk.slice(pos);
          }
          break;
        }

        var endPos = (nlIdx > pos && chunk.charCodeAt(nlIdx - 1) === 13) ? nlIdx - 1 : nlIdx;
        if (lineNumber >= startLine) {
          currentLine += chunk.slice(pos, endPos);
          sliceLines.push(currentLine);
          currentLine = '';
        }
        lineNumber += 1;
        pos = nlIdx + 1;
      }
    }

    if (!sawAnyChar) {
      return { isEmpty: true, totalLines: 0, sliceLines: [] };
    }
    if (pendingCR && lineNumber >= startLine && lineNumber <= maxWantedEnd) {
      currentLine += '\r';
    }
    if (lineNumber >= startLine && lineNumber <= maxWantedEnd) {
      sliceLines.push(currentLine);
    }
    return { isEmpty: false, totalLines: lineNumber, sliceLines: sliceLines };
  } finally {
    stream.destroy();
    await handle.close();
  }
}

// Read a 1-based inclusive line slice from a workspace file via streaming (capped at 500 lines)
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
    if (!fs.existsSync(target)) {
      yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: 'File not found: ' + filePath };
      return;
    }
    var fileStat = await fsp.stat(target);
    if (!fileStat.isFile()) {
      yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: 'Path is not a file: ' + filePath };
      return;
    }
    if (fileStat.size === 0) {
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

    var requestedEnd = rawEndLine !== null ? rawEndLine : (startLine + DEFAULT_LINE_WINDOW);
    var maxAllowedEnd = startLine + MAX_LINE_WINDOW;
    var maxWantedEnd = Math.min(requestedEnd, maxAllowedEnd);
    var streamRes = await collectLineSliceStream(target, startLine, maxWantedEnd);

    if (streamRes.isEmpty) {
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

    var totalLines = streamRes.totalLines;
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

    var actualEnd = Math.min(requestedEnd, maxAllowedEnd, totalLines);
    var isTruncated = requestedEnd > maxAllowedEnd && actualEnd < Math.min(requestedEnd, totalLines);
    var slicedContent = formatLineRangeSlice(streamRes.sliceLines, startLine, includeNumbers);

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
    console.error('[TOOL_EXEC] read_file_lines failed:', err ? err.message : err);
    yield { type: 'tool_result', tool: 'read_file_lines', success: false, file_path: filePath, message: err.message };
  }
}
