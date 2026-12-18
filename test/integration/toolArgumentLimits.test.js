import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as te from '../../src/extension/tools/toolExecutor.js';
import * as ac from '../../src/extension/manager/agent/accumulateChunkToolCalls.js';
import * as sp from '../../src/extension/providers/responses/createResponsesStreamParser.js';
import * as tp from '../../src/extension/manager/agent/thinkTagParser.js';
import * as limits from '../../src/extension/tools/shared/toolArgumentLimits.js';

function parserLimits() {
  at.equal(limits.argumentLimit('edit'), limits.argumentLimit('edit_file'));
  var value = { content: '界'.repeat(360000) };
  for (var input of [value, JSON.stringify(value)]) {
    at.match(te.robustParseToolArguments(input, 'echo').argsList[0]._jsonParseError, /byte limit/);
    at.deepEqual(te.robustParseToolArguments(input, 'write_file').argsList[0], value);
  }
  var nested = '['.repeat(65) + ']'.repeat(65);
  at.match(te.robustParseToolArguments(nested, 'echo').argsList[0]._jsonParseError, /nesting/);
  var valid = JSON.stringify({ content: nested });
  at.equal(te.robustParseToolArguments(valid, 'echo').argsList[0].content, nested);
}

function streamLimits() {
  var calls = [];
  var part = 'a'.repeat(limits.argumentLimit('echo'));
  ac.accumulateChunkToolCalls([{ index: 0, function: { name: 'echo', arguments: part } }], calls);
  function overflow() {
    ac.accumulateChunkToolCalls([{ index: 0, function: { arguments: 'b' } }], calls);
  }
  at.throws(overflow, /byte limit/);
  at.equal(calls[0].function.arguments, part);
  var unicode = [];
  var prefix = 'a'.repeat(part.length - 4) + String.fromCharCode(0xd83d);
  ac.accumulateChunkToolCalls([{ index: 0, function: { name: 'echo', arguments: prefix } }], unicode);
  ac.accumulateChunkToolCalls([{ index: 0, function: { arguments: String.fromCharCode(0xde00) } }], unicode);
  at.equal(Buffer.byteLength(unicode[0].function.arguments), part.length);
  var parser = sp.createResponsesStreamParser();
  parser.parseEvent({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', name: 'echo' } });
  parser.parseEvent({ type: 'response.function_call_arguments.delta', output_index: 0, delta: part });
  function complete() {
    parser.parseEvent({ type: 'response.function_call_arguments.done', output_index: 0, arguments: part + 'x' });
  }
  at.throws(complete, /byte limit/);
  function inline() {
    tp.processInlineToolMarkupChunk('a'.repeat(8388609), { capturing: true });
  }
  at.throws(inline, /byte limit/);
}

function turnLimit() {
  var calls = [];
  var part = 'a'.repeat(limits.argumentLimit('write_file'));
  function add() {
    ac.accumulateChunkToolCalls([{ name: 'write_file', arguments: part }], calls);
  }
  add();
  add();
  at.throws(add, /byte limit/);
}
ts.test('direct tool arguments use byte and depth limits for text and objects', parserLimits);
ts.test('streamed arguments reject overflow before appending the fragment', streamLimits);
ts.test('the turn budget includes independent calls', turnLimit);
