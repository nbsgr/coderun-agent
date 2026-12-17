// ==========================================
// END-TO-END BUGFIX INTEGRATION REGRESSIONS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as ee from 'node:events';
import * as cr from 'node:crypto';
import * as jcs from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as lj from '../../src/extension/repository/chats/journal/listTurnJournals.js';
import * as cbs from '../../src/extension/manager/chats/chatBootstrapService.js';
import * as cds from '../../src/extension/manager/chats/conversationDeltaSync.js';
import * as csv from '../../src/extension/manager/chats/conversationsService.js';
import * as car from '../../src/extension/manager/chats/chatAgentRunner.js';
import * as paProv from '../../src/extension/providers/providerAnthropic.js';
import * as cm from '../../src/extension/tools/checkpointManager.js';
import * as rre from '../../src/extension/mcp/transport/readRpcEvents.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as csUi from '../../src/UI/manager/dashboard/conversationStore.js';
import * as adUi from '../../src/UI/manager/chats/applyTurnDelta.js';

function createMemExtensionContext(rootDir, extraValues) {
  var values = Object.assign({}, extraValues || {});
  function get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback;
  }
  async function update(key, value) {
    values[key] = value;
  }
  return {
    globalStorageUri: { fsPath: rootDir },
    globalState: { get: get, update: update },
    secrets: { get: async function getSecret() { return ''; } },
    _values: values
  };
}

// 1. Startup bootstrap recovers uncommitted journals before pushing webview state
async function testStartupBootstrapRecovery() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-boot-rec-'));
  var chatsDir = pa.join(root, 'chats');
  var convId = 'conv_boot_rec';
  var writer = null;
  try {
    await jcs.writeFullJsonlConversation(chatsDir, {
      id: convId,
      title: 'Boot Chat',
      updatedAt: 1000,
      messages: [{ role: 'user', kind: 'user', msgId: 'u1', seq: 1, content: 'first prompt' }]
    });
    var ctx = createMemExtensionContext(root, {
      coderun_conversations_storage_index: { version: 2, mode: 'file_offloaded' },
      coderun_conversations: '[]'
    });
    writer = await oj.openTurnJournal(ctx, convId, cr.randomUUID());
    writer.record('prompt', { role: 'user', kind: 'user', msgId: 'u2', content: 'recover me' });
    writer.record('chunk', { iteration: 1, sessionId: convId, chunk: { content: 'partial output' } });
    await writer.close(false);

    var posted = [];
    var mockWebview = {
      postMessage: function onPost(payload) { posted.push(payload); },
      asWebviewUri: function onUri(u) { return u; }
    };
    await cbs.initializeWebviewState(mockWebview, ctx, null, convId);
    var loadedEvt = null;
    for (var i = 0; i < posted.length; i++) {
      if (posted[i] && posted[i].type === 'loadConversations') {
        loadedEvt = posted[i];
        break;
      }
    }
    at.ok(loadedEvt, 'initializeWebviewState posts loadConversations');
    var parsedConvs = JSON.parse(loadedEvt.conversations);
    at.equal(parsedConvs.length, 1);
    at.equal(parsedConvs[0].messages.length, 3);
    at.equal(parsedConvs[0].messages[1].content, 'recover me');
    at.equal(parsedConvs[0].messages[2].content, 'partial output');
    at.equal(parsedConvs[0].messages[2].status, 'interrupted');
  } finally {
    if (writer) await writer.close(false);
    await fs.rm(root, { recursive: true, force: true });
  }
}

// 2. UI delta merge syncs VS Code state, sidebar, commit indicator, and DOM recovery
async function testUiDeltaAndCommitStateParity() {
  var prevWindow = globalThis.window;
  var prevSetStateCalls = 0;
  var sidebarRenders = 0;
  var prevConversations = ds.state.conversations;
  var prevActive = ds.state.activeConversationId;
  var prevIsVsCode = ds.state.isVsCode;
  var prevRenderSidebar = ds.hooks.renderSidebar;

  try {
    var commitLabel = { textContent: '' };
    var fakeMsgList = { innerHTML: '', scrollTop: 0, scrollHeight: 0, appendChild: function noop() {} };
    var baseConv = {
      id: 'ui_delta_1',
      title: 'UI Delta',
      updatedAt: 100,
      messages: [{ role: 'user', msgId: 'm1', seq: 1, content: 'hi' }]
    };
    ds.state.conversations = [baseConv];
    ds.state.activeConversationId = 'ui_delta_1';
    ds.state.isVsCode = true;
    ds.hooks.renderSidebar = function countSidebar() { sidebarRenders++; };

    var chatCtx = {
      convId: 'ui_delta_1',
      conversation: baseConv,
      msgList: fakeMsgList,
      S: { isStreaming: false, commitState: '' },
      container: {
        querySelector: function findEl(sel) {
          return sel === '.cr-commit-state' ? commitLabel : null;
        }
      }
    };
    globalThis.window = {
      _activeChatCtx: chatCtx,
      _chatCtxRegistry: { ui_delta_1: chatCtx },
      VSCODE_API: {
        setState: function onSetState() { prevSetStateCalls++; },
        postMessage: function onPost() {}
      }
    };

    adUi.applyTurnDelta(chatCtx, {
      conversationId: 'ui_delta_1',
      messages: [{ role: 'assistant', msgId: 'm2', content: 'recovered reply' }]
    });
    at.equal(baseConv.messages.length, 2);
    at.equal(prevSetStateCalls, 1);
    at.equal(sidebarRenders, 1);

    csUi.handleConversationDeltaAck({
      conversationId: 'ui_delta_1',
      seqAssigns: [{ msgId: 'm2', seq: 2 }],
      totalMessageCount: 2
    });
    at.equal(baseConv.messages[1].seq, 2);
    at.equal(commitLabel.textContent, 'Saved');
    csUi.handleConversationDeltaAck({ conversationId: 'ui_delta_1', revision: 4, conflicts: [{ reason: 'stale' }] });
    at.equal(commitLabel.textContent, 'Conflict');
    csUi.handleConversationDeltaAck({ conversationId: 'ui_delta_1', revision: 3, committed: true });
    at.equal(commitLabel.textContent, 'Conflict');
    csUi.handleConversationDeltaAck({ conversationId: 'ui_delta_1', committed: false });
    at.equal(commitLabel.textContent, 'Save failed');
  } finally {
    globalThis.window = prevWindow;
    ds.state.conversations = prevConversations;
    ds.state.activeConversationId = prevActive;
    ds.state.isVsCode = prevIsVsCode;
    ds.hooks.renderSidebar = prevRenderSidebar;
  }
}

// 3. Anthropic outbound messages preserve signed thinking and skip unsigned thinking
async function testAnthropicThinkingSignatures() {
  var prevFetch = globalThis.fetch;
  var capturedBodies = [];
  try {
    globalThis.fetch = async function mockAnthropicFetch(url, init) {
      capturedBodies.push(JSON.parse(init.body));
      var streamPayload = 'data: {"type":"message_stop"}\n\n';
      var stream = new ReadableStream({
        start: function startStream(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(streamPayload));
          ctrl.close();
        }
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    var msgs = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1', thinking: 'signed plan', signatures: { 0: 'sig_abc123' } },
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: 'a2', thinking: 'unsigned synthetic' },
      { role: 'user', content: 'q3' }
    ];
    for await (var chunk of paProv.chat({ model: 'claude-sonnet-4-5', apiKey: 'test-key' }, msgs, [])) {
      at.ok(chunk !== undefined);
    }
    at.equal(capturedBodies.length, 1);
    var sent = capturedBodies[0].messages;
    at.ok(Array.isArray(sent[1].content), 'signed thinking promotes assistant content to blocks');
    at.deepEqual(sent[1].content[0], { type: 'thinking', thinking: 'signed plan', signature: 'sig_abc123' });
    at.deepEqual(sent[1].content[1], { type: 'text', text: 'a1' });
    at.equal(sent[3].content, 'a2', 'unsigned thinking is omitted cleanly');
  } finally {
    globalThis.fetch = prevFetch;
  }
}

// 4. Selective rewind preserves earlier checkpoints strictly below cutoffSeq
async function testSelectiveRewindCheckpoints() {
  var dir = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-sel-rewind-'));
  try {
    var messages = [];
    for (var i = 1; i <= 6; i++) {
      messages.push({ role: i % 2 ? 'user' : 'assistant', seq: i, msgId: 's' + i, content: 'msg ' + i });
    }
    await jcs.writeFullJsonlConversation(dir, {
      id: 'sel_rewind',
      messages: messages,
      compactCheckpoint: { compactedUpToSeq: 3, summary: 'early summary' },
      v2CompactionCheckpoint: { stepFoldUpToSeq: 3, summary: 'v2 fold' }
    });
    var partial = await jcs.applyDeltaToJsonlConversation(
      dir,
      'sel_rewind',
      { truncateFromSeq: 5 },
      cds.applyConversationDeltaToRecord
    );
    at.equal(partial.head.compactCheckpoint.compactedUpToSeq, 3);
    at.equal(partial.head.v2CompactionCheckpoint.stepFoldUpToSeq, 3);

    var deep = await jcs.applyDeltaToJsonlConversation(
      dir,
      'sel_rewind',
      { truncateFromSeq: 3 },
      cds.applyConversationDeltaToRecord
    );
    at.equal(deep.head.compactCheckpoint, null);
    at.equal(deep.head.v2CompactionCheckpoint, null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// 5. Folder rollback preserves user-created files and detects conflicts
async function testFolderRollbackProtectsNewFiles() {
  var workspace = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-folder-undo-'));
  var session = 'session_folder_undo';
  var folderRel = 'target_dir';
  var folderFull = pa.join(workspace, folderRel);
  try {
    await fs.mkdir(pa.join(folderFull, 'keep_sub'), { recursive: true });
    await fs.writeFile(pa.join(folderFull, 'keep_sub', 'orig.txt'), 'original');
    var cpId = await cm.createFolderDeleteCheckpoint(folderRel, workspace, session, 'Snapshot dir');
    at.ok(cpId);

    // Mutate directory after checkpoint: modify original + add extra file & directory
    await fs.writeFile(pa.join(folderFull, 'keep_sub', 'orig.txt'), 'modified');
    await fs.mkdir(pa.join(folderFull, 'extra_dir'), { recursive: true });
    await fs.writeFile(pa.join(folderFull, 'extra_dir', 'stray.txt'), 'stray');
    await fs.writeFile(pa.join(folderFull, 'stray_root.txt'), 'stray root');

    var res = await cm.undoFile(folderRel, workspace, session);
    at.equal(res.success, false);
    at.match(res.message, /conflict/i);
    at.equal(await fs.readFile(pa.join(folderFull, 'keep_sub', 'orig.txt'), 'utf8'), 'modified');
    await fs.unlink(pa.join(folderFull, 'keep_sub', 'orig.txt'));
    at.equal((await cm.undoFile(folderRel, workspace, session)).success, true);
    at.equal(await fs.readFile(pa.join(folderFull, 'keep_sub', 'orig.txt'), 'utf8'), 'original');
    at.equal(await fs.readFile(pa.join(folderFull, 'stray_root.txt'), 'utf8'), 'stray root');
    at.equal(await fs.readFile(pa.join(folderFull, 'extra_dir', 'stray.txt'), 'utf8'), 'stray');
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
}

// 6. Runner config precheck leaves no orphan journals, clearAll clears inline store, SSE caps overflow
async function testRunnerPrecheckClearAllAndSseCap() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-precheck-clear-'));
  try {
    var ctx = createMemExtensionContext(root, {
      coderun_conversations: JSON.stringify([{ id: 'inline_1', messages: [] }])
    });
    var posted = [];
    var mockWebview = {
      postMessage: function onPost(m) { posted.push(m); },
      asWebviewUri: function onUri(u) { return u; }
    };
    await car.startChatSession({ conversationId: 'no_model_chat', message: 'hello', model: '', provider: 'ollama' }, mockWebview, ctx);
    at.equal((await lj.listTurnJournals(ctx)).length, 0);

    await csv.clearAllConversationsOnHost(ctx);
    at.equal(ctx._values.coderun_conversations, '[]');

    var fakeResp = new ee.EventEmitter();
    fakeResp.destroyed = false;
    fakeResp.setEncoding = function setEnc() {};
    fakeResp.destroy = function destroyStream() { fakeResp.destroyed = true; };
    var sseErr = null;
    var p = new Promise(function runSseReader(resolve, reject) {
      rre.readRpcEvents(fakeResp, 1, resolve, reject, { maxBufferBytes: 32 });
    }).catch(function captureErr(err) { sseErr = err; });
    fakeResp.emit('data', 'data: ' + 'x'.repeat(64));
    await p;
    at.ok(sseErr && sseErr.message.includes('exceeded'));
    at.equal(fakeResp.destroyed, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('startup bootstrap recovers uncommitted turn journals', testStartupBootstrapRecovery);
ts.test('UI turn delta updates store, sidebar, and commit badge', testUiDeltaAndCommitStateParity);
ts.test('Anthropic request serialization preserves signed thinking blocks', testAnthropicThinkingSignatures);
ts.test('selective rewind preserves earlier compaction checkpoints below cutoff', testSelectiveRewindCheckpoints);
ts.test('folder rollback preserves user files and detects conflicts', testFolderRollbackProtectsNewFiles);
ts.test('runner model precheck, inline clearAll, and SSE buffer cap', testRunnerPrecheckClearAllAndSseCap);
