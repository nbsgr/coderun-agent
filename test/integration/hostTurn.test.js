// ==========================================
// OFFLINE AGENT RUN WITHOUT WEBVIEW STORAGE
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as ad from '../../src/UI/manager/chats/applyTurnDelta.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as pm from '../../src/extension/tools/permissions.js';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as ar from '../../src/extension/manager/chats/chatAgentRunner.js';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';

// The registry is shared by both turns in this test process.
tl.registerAllTools();

// Supply deterministic provider chunks and capture only outbound IPC events.
async function runOfflineTurn(suffix, echo, failureModel, missingCheck) {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-offline-'));
  var previous = globalThis.fetch;
  var values = {};
  var events = [];
  var calls = 0;
  var rawArgs = '{ "file_path": "fixture.txt" }';
  await fs.writeFile(pa.join(root, 'fixture.txt'), 'fixture data');
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  async function postMessage(message) {
    if (message.event) events.push(message.event);
    if (message.type === 'recoveredTurn') events.push(message);
    if (message.event?.type === 'requestPermission') {
      function acceptFixtureRead() {
        pm.resolvePermission(message.event.id, true, { requestId: message.event.requestId }, 'offline');
      }
      queueMicrotask(acceptFixtureRead);
    }
    return true;
  }
  async function provider() {
    if (failureModel) {
      calls++;
      var label = failureModel === 'opaque-vector' ? 'an embedding' : 'a decision';
      return Response.json({ error: { message: 'This is ' + label + ' model, not a language model.', type: 'invalid_request_error' } }, { status: 400 });
    }
    var body = '';
    var chunks = [{ reasoning_content: 'first ' }, { reasoning_content: 'second' }, { content: 'answer' }];
    if (suffix) chunks.push({ reasoning_content: suffix, content: suffix });
    if (!calls++) {
      chunks = [{ reasoning_content: 'read' }, { tool_calls: [{ index: 0, id: 'read1', type: 'function',
        thoughtSignature: 'original', function: { name: 'read_file', arguments: rawArgs } }] }];
    }
    if (echo && calls === 2) {
      // An older webview posts its local transcript when a background worker finishes.
      var stale = { id: 'offline', revision: 0, messages: [
        { role: 'user', msgId: 'prompt-1', content: '  hi\n' },
        { role: 'tool', tool_name: 'subagent_response', tool_call_id: 'local', content: 'local copy' }
      ] };
      cs.scheduleHostSaveConversations({ partialConversations: [stale] }, context, 60000, { postMessage });
    }
    for (var delta of chunks) {
      body += 'data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\n';
    }
    return new Response(body + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  var context = { globalStorageUri: { fsPath: root }, globalState: { get, update } };
  if (echo) values.coderun_conversations_storage_index = { mode: 'file_offloaded' };
  globalThis.fetch = provider;
  try {
    await ar.startChatSession({ conversationId: 'offline', promptId: 'prompt-1', provider: 'ollama',
      workspaceFolder: root, model: failureModel || 'fixture', contextWindow: 32768, history: [], message: missingCheck ? 'Run unit tests.' : '  hi\n' }, { postMessage }, context);
    var end = events.at(-1);
    if (failureModel) {
      var expected = failureModel === 'opaque-vector' || failureModel === 'alibaba/qwen3-embedding-0.6b' ? 'embedding' : 'decision';
      if (failureModel === 'subquadratic/subq-snap-1.3' || failureModel === 'alibaba/qwen3-embedding-0.6b') {
        at.equal(end.blockedModality, expected);
        at.equal(calls, 0);
        at.equal(end.type, 'stream_error');
        at.equal(end.nonRetryable, true);
        return;
      }
      at.equal(calls, 1);
      at.equal(end.type, 'stream_error');
      at.equal(end.blockedModel, failureModel);
      at.equal(end.blockedModality, expected);
      at.equal(end.nonRetryable, true);
      var recovery = events.at(-2);
      at.equal(recovery.type, 'recoveredTurn');
      var transcript = (await ca.loadSingleOffloadedConversation(context, 'offline')).messages;
      at.equal(transcript.length, 2);
      at.equal(transcript[0].content, '  hi\n');
      at.equal(transcript[1].turnError, true);
      at.ok(transcript[1].error.includes(expected + ' model'));
      at.equal(transcript[1].nonRetryable, true);
      var recovered = { conversation: { id: 'offline', messages: [transcript[0]] } };
      ad.applyTurnDelta(recovered, recovery);
      ad.applyTurnDelta(recovered, recovery);
      at.equal(recovered.conversation.messages.length, 2);
      at.equal(recovered.conversation.messages[1].error, transcript[1].error);
      await cs.deleteConversationOnHost(context, 'offline');
      return;
    }
    at.equal(end?.type, 'stream_end', end?.error);
    at.equal(end.sessionId, 'offline');
    at.equal(end.committed, true);
    var records = echo ? (await ca.loadSingleOffloadedConversation(context, 'offline')).messages
      : JSON.parse(values.coderun_conversations)[0].messages;
    if (echo) {
      at.equal((await cs.flushDirtyConversations(context)).flushed, 0);
      var journals = await fs.readdir(pa.join(root, 'chats', 'journal'));
      at.ok(journals.some(function committed(name) { return name.endsWith('.events'); }));
    }
    if (missingCheck) {
      at.equal(calls, 2);
      at.equal(records.length, 4);
      at.equal(records[3].iteration, 2);
      at.equal(records[3].content, 'answer');
      at.equal(records[3].completionEvidence.taskStatus, 'partial');
      at.ok(records[3].completionEvidence.missing.length);
      at.equal(records[3].completionEvidence.verified, false);
      await cs.deleteConversationOnHost(context, 'offline');
      return;
    }
    at.equal(records.length, 4);
    at.equal(records[0].content, '  hi\n');
    at.equal(records[1].iteration, 1);
    at.equal(records[1].thinking, 'read');
    at.equal(records[1].tool_calls[0].thoughtSignature, 'original');
    at.equal(records[1].tool_calls[0].originalArguments, rawArgs);
    at.equal(records[2].tool_call_id, 'read1');
    at.equal(records[2].tool_name, 'read_file');
    at.match(JSON.stringify(records[2]), /fixture data/);
    at.match(JSON.stringify(records[2].rawResult), /fixture data/);
    at.ok(records[2].executionArguments);
    at.equal(records[3].content, 'answer' + suffix);
    at.equal(records[3].thinking, 'first second' + suffix);
    var chat = { conversation: { id: 'offline', messages: [records[0]] } };
    for (var event of events) {
      if (event.hostDelta) {
        ad.applyTurnDelta(chat, event);
        ad.applyTurnDelta(chat, event);
      }
    }
    at.equal(chat.conversation.messages.length, 4);
    at.deepEqual(chat.conversation.messages[1].tool_calls, records[1].tool_calls);
    at.equal(chat.conversation.messages[2].result.content, records[2].result.content);
    at.equal(chat.conversation.messages[3].content, records[3].content);
    await cs.deleteConversationOnHost(context, 'offline');
  } finally {
    globalThis.fetch = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
}

// Exercise ordinary completion and emergency compaction with the same assertions.
async function checkNormalTurn() {
  await runOfflineTurn('');
}

async function checkLargeTurn() {
  await runOfflineTurn('Z'.repeat(70000));
}

ts.test('extension manager commits provider text with no UI echo', checkNormalTurn);
async function checkMissingVerification() {
  await runOfflineTurn('', false, null, true);
}
ts.test('missing verification is saved without generating another assistant response', checkMissingVerification);
ts.test('compaction cannot replace the saved answer with a shortened wire message', checkLargeTurn);

async function checkLateSnapshot() {
  await runOfflineTurn('', true);
}
ts.test('stale child completion snapshots cannot interrupt a verified host turn', checkLateSnapshot);

async function checkFailedTurn() {
  await runOfflineTurn('', true, 'subquadratic/subq-snap-1.3');
  await runOfflineTurn('', true, 'unknown-fixture');
}
ts.test('decision model preflight blocks requests and unexpected HTTP 400 survives recovery', checkFailedTurn);

async function checkEmbeddingTurn() {
  await runOfflineTurn('', true, 'alibaba/qwen3-embedding-0.6b');
  await runOfflineTurn('', true, 'opaque-vector');
}
ts.test('embedding preflight blocks chat and unknown embedding errors survive recovery', checkEmbeddingTurn);
