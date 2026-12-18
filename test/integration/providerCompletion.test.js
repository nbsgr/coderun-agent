// ==========================================
// RECOVER PARTIAL RESPONSES WITHOUT DUPLICATING DELTAS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as sp from '../../src/extension/providers/responses/createResponsesStreamParser.js';

function verifyCompletion() {
  var parser = sp.createResponsesStreamParser();
  parser.parseEvent({ type: 'response.output_text.delta', output_index: 0, delta: 'hel' });
  parser.parseEvent({ type: 'response.reasoning_text.delta', output_index: 1, delta: ' why' });
  parser.parseEvent({ type: 'response.function_call_arguments.delta', output_index: 2, delta: '{"x":' });
  var output = [
    { type: 'message', content: [{ type: 'output_text', text: 'hello there' }] },
    { type: 'reasoning', summary: [{ text: ' why now ' }] },
    { type: 'function_call', call_id: 'call', name: 'read_file', arguments: '{"x":1}' }
  ];
  var event = { type: 'response.completed', response: { output } };
  var recovered = parser.parseEvent(event);
  at.equal(recovered.content, 'lo there');
  at.equal(recovered.thinking, ' now ');
  at.equal(recovered.tool_calls[0].id, 'call');
  at.deepEqual(recovered.tool_calls[0].function, { name: 'read_file', arguments: '1}' });
  at.equal(parser.parseEvent(event), null);
  at.equal(parser.parseEvent({ type: 'response.incomplete', response: {
    incomplete_details: { reason: 'max_output_tokens' }
  } }).incompleteReason, 'max_output_tokens');
}
ts.test('partial content, reasoning, tool arguments and termination survive provider completion', verifyCompletion);

function verifyFinalParts() {
  var parser = sp.createResponsesStreamParser();
  parser.parseEvent({ type: 'response.output_text.delta', delta: 'hel' });
  var done = { type: 'response.output_text.done', text: 'hello' };
  at.equal(parser.parseEvent(done).content, 'lo');
  at.equal(parser.parseEvent(done), null);
  at.equal(parser.parseEvent({ ...done, content_index: 1, text: ' world' }).content, ' world');
  var summary = { type: 'response.reasoning_summary_text.done', output_index: 1, text: 'first' };
  at.equal(parser.parseEvent(summary).thinking, 'first');
  at.equal(parser.parseEvent({ ...summary, summary_index: 1, text: 'next' }).thinking, '\nnext');
  at.equal(parser.parseEvent({ type: 'response.completed', response: { output: [
    { type: 'message', content: [{ type: 'output_text', text: 'hello world' }] },
    { type: 'reasoning', summary: [{ text: 'first' }, { text: 'next' }] }
  ] } }), null);
}
ts.test('part completion restores missing text exactly once before final snapshots', verifyFinalParts);
