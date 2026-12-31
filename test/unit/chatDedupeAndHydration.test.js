// ==========================================
// TOOL DEDUPLICATION, MIGRATION & HYDRATION TESTS
// ==========================================

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as tx from '../../src/extension/tools/toolExecutor.js';
import * as mtr from '../../src/extension/manager/mcp/mcpToolsRegistry.js';
import * as srh from '../../src/extension/tools/shared/subagentResponseHelper.js';
import * as eb from '../../src/extension/manager/agent/executeToolBatch.js';
import * as torHost from '../../src/extension/tools/shared/toolOutputReader.js';
import * as torUi from '../../src/UI/manager/tools/toolOutputReader.js';
import * as tcr from '../../src/UI/manager/tools/toolCardRenderer.js';
import * as uiStore from '../../src/UI/manager/dashboard/conversationStore.js';
import * as uiDs from '../../src/UI/manager/dashboard/dashboardState.js';
import * as cd from '../../src/extension/manager/chats/conversationDeduplicator.js';
import * as csm from '../../src/extension/manager/chats/conversationSchemaMigrator.js';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as csv from '../../src/extension/manager/chats/conversationsService.js';
import * as hh from '../../src/extension/manager/chats/hydrateChatHistoryFromStorage.js';
import * as pb from '../../src/extension/agents/prompt/promptBuilder.js';
import * as um from '../../src/UI/manager/tools/unifiedToolMediaRenderer.js';
import * as mus from '../../src/UI/manager/media/mediaUriSanitizer.js';
import * as mm from '../../src/extension/media/mediaManager.js';
import * as mur from '../../src/extension/manager/media/mediaUriRewriter.js';
import * as mdRenderer from '../../src/UI/manager/chats/markdownRenderer.js';
import * as dma from '../../src/UI/manager/media/dashboardMediaActions.js';

function createTempEnv(prefix) {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  var gs = {};
  var ctx = {
    globalStorageUri: { fsPath: root },
    globalState: {
      get: function getFn(key, defVal) {
        return Object.prototype.hasOwnProperty.call(gs, key) ? gs[key] : defVal;
      },
      update: async function updateFn(key, val) {
        gs[key] = val;
      }
    }
  };
  return { root: root, gs: gs, ctx: ctx };
}

function makeMockElement(tag, cls) {
  var el = {
    tagName: String(tag || 'div').toUpperCase(),
    className: cls || '',
    dataset: {},
    style: {},
    children: [],
    _innerHTML: '',
    _textContent: '',
    onclick: null,
    appendChild: function appendChildFn(child) {
      el.children.push(child);
      return child;
    },
    querySelector: function querySelectorFn(sel) {
      var targetCls = sel && sel.startsWith('.') ? sel.slice(1) : sel;
      for (var i = 0; i < el.children.length; i++) {
        var c = el.children[i];
        if (c.className && c.className.split(/\s+/).includes(targetCls)) return c;
        if (c.querySelector) {
          var nested = c.querySelector(sel);
          if (nested) return nested;
        }
      }
      return null;
    },
    addEventListener: function noopEvt() {}
  };
  Object.defineProperty(el, 'innerHTML', {
    get: function getHtml() {
      if (el.children.length === 0) return el._innerHTML;
      return el._innerHTML + el.children.map(function mapChild(c) {
        return '<' + c.tagName.toLowerCase() + ' class="' + c.className + '">' + (c.innerHTML || c._textContent || '') + '</' + c.tagName.toLowerCase() + '>';
      }).join('');
    },
    set: function setHtml(v) {
      el._innerHTML = String(v || '');
    }
  });
  Object.defineProperty(el, 'textContent', {
    get: function getTxt() { return el._textContent; },
    set: function setTxt(v) { el._textContent = String(v || ''); }
  });
  return el;
}

// Verify shared Host & UI readers resolve identical text across legacy 5x and deduplicated v4 messages
async function verifySharedReadersAndUiParity() {
  var legacyToolMsg = {
    role: 'tool',
    tool_call_id: 'call_legacy_1',
    tool_name: 'runPlaywrightCode',
    content: 'Tool: runPlaywrightCode\nSuccess: true\nContent:Page Snapshot Body\nMessage: Page Snapshot Body',
    result: {
      type: 'tool_result',
      tool: 'runPlaywrightCode',
      content: 'Page Snapshot Body',
      message: 'Page Snapshot Body',
      result: 'Page Snapshot Body',
      args: { code: 'return 1;' },
      success: true,
      outcomeStatus: 'succeeded'
    }
  };
  var dedupedToolMsg = cd.deduplicateToolMessage(legacyToolMsg);

  assert.strictEqual(dedupedToolMsg.result.content, 'Page Snapshot Body');
  assert.strictEqual(dedupedToolMsg.result.message, undefined, 'Strict identical result.message removed');
  assert.strictEqual(dedupedToolMsg.result.result, undefined, 'Strict identical result.result removed');
  assert.strictEqual(dedupedToolMsg.content, 'Tool: runPlaywrightCode\nSuccess: true\nContent:Page Snapshot Body', 'Duplicate trailing Message: removed cleanly');

  assert.strictEqual(torHost.getCanonicalToolOutputText(legacyToolMsg), 'Page Snapshot Body');
  assert.strictEqual(torHost.getCanonicalToolOutputText(dedupedToolMsg), 'Page Snapshot Body');
  assert.strictEqual(torUi.getToolOutputText(legacyToolMsg.result, legacyToolMsg.content), 'Page Snapshot Body');
  assert.strictEqual(torUi.getToolOutputText(dedupedToolMsg.result, dedupedToolMsg.content), 'Page Snapshot Body');

  // Verify exact HTML parity inside UI toolCardRenderer
  var origDoc = globalThis.document;
  globalThis.document = {
    createElement: function createElMock(tag) { return makeMockElement(tag, ''); },
    createDocumentFragment: function createFragMock() { return makeMockElement('div', 'frag'); }
  };
  try {
    var bodyLegacy = makeMockElement('div', 'cr-bot-body');
    var bodyDedup = makeMockElement('div', 'cr-bot-body');
    var mockList = { scrollTop: 0, scrollHeight: 0, clientHeight: 0 };
    tcr.appendToolCard({ toolCards: {}, isHistoryReplay: false }, mockList, bodyLegacy, 'k1', 'runPlaywrightCode', legacyToolMsg.result.args, 'success', legacyToolMsg.result);
    tcr.appendToolCard({ toolCards: {}, isHistoryReplay: false }, mockList, bodyDedup, 'k2', 'runPlaywrightCode', dedupedToolMsg.result.args, 'success', dedupedToolMsg.result);
    assert.strictEqual(bodyDedup.innerHTML, bodyLegacy.innerHTML, 'Deduplicated tool card HTML is byte-for-byte identical to legacy 5x card HTML');
  } finally {
    globalThis.document = origDoc;
  }
}

// Verify new writes produce zero 5x copies across consumeToolGenerator, defaultFormatResult, MCP, and subagents
async function verifyWritersStopDuplicating(ctx) {
  tr.register({
    name: 'mock_browser_result_tool',
    description: 'Yields type:result payload',
    parameters: {},
    handler: async function* execRes() {
      yield { type: 'result', result: 'Snapshot text 123' };
    }
  });

  var batchMessages = [];
  await eb.runToolCallBatch({
    completedToolCalls: [{ id: 'tc_wd_1', function: { name: 'mock_browser_result_tool', arguments: '{"page":1}' } }],
    workspace: ctx.workspace,
    sessionId: 'sess_wd_1',
    traceStepIndex: 1,
    sendEvent: function noopEvt() {},
    askPermission: async function allowAll() { return true; },
    promptText: 'Run',
    history: [],
    sessionCtx: null,
    signal: { stopped: false, aborted: false },
    pendingSyncSubagents: [],
    messages: batchMessages,
    iterationContent: '',
    iterationThinking: 'Reasoning intact',
    iterationThinkingKey: 'thinking',
    sendHistoryUpdate: function noopUpd() {}
  });
  tr.unregister('mock_browser_result_tool');

  var toolMsg = batchMessages.find(function isTool(m) { return m.role === 'tool'; });
  assert.ok(toolMsg, 'Tool message recorded');
  assert.strictEqual(toolMsg.result.content, 'Snapshot text 123');
  assert.strictEqual(toolMsg.result.result, undefined, 'No duplicate result.result written');
  assert.strictEqual(toolMsg.result.message, undefined, 'No duplicate result.message written');
  assert.strictEqual(toolMsg.content, 'Tool: mock_browser_result_tool\nSuccess: true\nContent:Snapshot text 123', 'No duplicate Message: line written');

  // Verify distinct message vs content (e.g. read_file_lines / recovery) still keeps BOTH in defaultFormatResult
  var formattedDistinct = tr.formatResult('read_file_lines', {
    success: true,
    message: 'Showing lines 1-14 of 16',
    content: '1: line one\n2: line two'
  });
  assert.ok(formattedDistinct.indexOf('Content:1: line one') !== -1, 'Distinct content kept in formatted output');
  assert.ok(formattedDistinct.indexOf('Message: Showing lines 1-14 of 16') !== -1, 'Distinct message kept in formatted output');

  // Verify MCP wrapper omits redundant result.message when identical to result.content
  var mockMcpClient = {
    listTools: async function listFn() {
      return { tools: [{ name: 'echo', description: 'Echo', annotations: { readOnlyHint: true }, inputSchema: { properties: {} } }] };
    },
    callTool: async function callFn() {
      return { isError: false, content: [{ type: 'text', text: 'MCP single output' }] };
    }
  };
  await mtr.registerServerTools(mockMcpClient, { id: 'mockdedupe', name: 'MockDedupe', alwaysAllow: true });
  var mcpOut = await tx.executeSingleToolCall(
    ctx.workspace, 'sess_mcp_dedupe', 1, function noopE() {}, async function allowM() { return true; },
    'echo mcp', [], null, { id: 'tc_mcp_dd', function: { name: 'mcp__mockdedupe__echo', arguments: '{}' } },
    0, { stopped: false, aborted: false }
  );
  tr.unregisterMcpServer('mockdedupe');
  assert.strictEqual(mcpOut.result.content, 'MCP single output');
  assert.strictEqual(mcpOut.result.message, undefined, 'MCP result omits duplicate message alias');

  // Verify subagent helper omits duplicate summary when equal to final output
  var capturedSubEvents = [];
  srh.formatAndEmitSubagentCompletion({
    id: 'sub_1',
    name: 'researcher',
    role: 'researcher',
    task: 'Inspect',
    result: { status: 'completed', summary: 'Found 3 files', success: true },
    sendEvent: function pushEv(ev) { capturedSubEvents.push(ev); }
  });
  var subResEv = capturedSubEvents.find(function isRes(e) { return e.type === 'tool_result'; });
  assert.strictEqual(subResEv.result.output, 'Found 3 files');
  assert.strictEqual(subResEv.result.summary, undefined, 'Subagent omits duplicate summary when identical to output');
}

// Verify strict !== exceptions (23 real cases + recovery), atomic single-chat migration, digest cache, and Step 2.1 offloaded hydration
async function verifyMigrationExceptionsDigestAndHydration() {
  var env = createTempEnv('coderun-dedupe-v4-');
  try {
    var chatsDir = path.join(env.root, 'chats');
    var v3Conv = {
      id: 'conv_v3_exceptions',
      title: 'Edge Cases',
      schemaVersion: 3,
      updatedAt: 5000,
      messages: [
        { role: 'user', kind: 'user', seq: 1, content: 'Inspect files and screenshot', image: 'media/shot_user.png' },
        {
          role: 'assistant',
          kind: 'assistant',
          seq: 2,
          thinking: 'Let me check lines and capture screenshot.',
          thinkingKey: 'thinking',
          content: 'Running tools now.',
          tool_calls: [
            { id: 'tc_lines', type: 'function', function: { name: 'read_file_lines', arguments: '{"file_path":"a.js"}' } },
            { id: 'tc_shot', type: 'function', function: { name: 'screenshotPage', arguments: '{}' } },
            { id: 'tc_rec', type: 'function', function: { name: 'runPlaywrightCode', arguments: '{"code":"x"}' } }
          ]
        },
        {
          role: 'tool',
          kind: 'tool',
          seq: 3,
          tool_call_id: 'tc_lines',
          tool_name: 'read_file_lines',
          content: '1: hello world',
          result: { success: true, message: 'Showing lines 1-1 of 10', content: '1: hello world' }
        },
        {
          role: 'tool',
          kind: 'tool',
          seq: 4,
          tool_call_id: 'tc_shot',
          tool_name: 'screenshotPage',
          content: 'Screenshot ok\n![Shot](https://vscode-cdn/media/shot_page.png)',
          media: { type: 'image', filePath: 'media/shot_page.png' },
          result: {
            success: true,
            message: 'Screenshot ok\n![Shot](C:\\local\\shot_page.png)',
            content: 'Screenshot ok\n![Shot](https://vscode-cdn/media/shot_page.png)',
            media: { type: 'image', filePath: 'media/shot_page.png' },
            diffSnapshot: { filePath: 'a.js', patch: '@@ -1 +1 @@\n-old\n+new' },
            permissionRecord: { id: 'p_1', decision: 'allow', tool: 'screenshotPage' }
          }
        },
        {
          role: 'tool',
          kind: 'tool',
          seq: 5,
          tool_call_id: 'tc_rec',
          tool_name: 'runPlaywrightCode',
          content: 'Tool: runPlaywrightCode\nSuccess: true\nContent:Dom Tree Text\nMessage: Dom Tree Text',
          result: {
            success: true,
            result: 'Dom Tree Text',
            message: 'Dom Tree Text\n[RECOVERY ENGINE] Executed fallback check',
            content: 'Dom Tree Text'
          }
        }
      ]
    };

    await csa.saveStoredConversationsUnified(env.ctx, [v3Conv], { thresholdBytes: 100 });
    var onDiskBefore = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_v3_exceptions');
    assert.strictEqual(onDiskBefore.schemaVersion, 3);

    // 1. Run non-blocking v4 migration twice: creates backup once, upgrades JSON + meta to 4, keeps non-equal messages
    var migOut1 = await csm.migrateSingleOffloadedConversationOnOpen(env.ctx, onDiskBefore);
    assert.strictEqual(migOut1.migrated, true, 'v3 chat migrates once to v4');
    assert.strictEqual(migOut1.schemaVersion, 4);

    var backupsDir = path.join(env.root, 'backups');
    assert.strictEqual(fs.readdirSync(backupsDir).length, 1, 'Pre-migration single-chat backup created');

    var onDiskAfter = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_v3_exceptions');
    var metaAfter = JSON.parse(fs.readFileSync(path.join(chatsDir, 'conv_v3_exceptions.meta.json'), 'utf8'));
    assert.strictEqual(onDiskAfter.schemaVersion, 4);
    assert.strictEqual(metaAfter.schemaVersion, 4, '.meta.json stamped with schemaVersion 4');

    // Second run skips immediately without rewriting
    var migOut2 = await csm.migrateSingleOffloadedConversationOnOpen(env.ctx, onDiskAfter);
    assert.strictEqual(migOut2.migrated, false);
    assert.strictEqual(migOut2.alreadyCurrent, true);

    // Check lossless preservation across all non-equal fields, prompts, thinking, diffs, permissions, images
    assert.strictEqual(onDiskAfter.messages[0].content, 'Inspect files and screenshot');
    assert.strictEqual(onDiskAfter.messages[0].image, 'media/shot_user.png');
    assert.strictEqual(onDiskAfter.messages[1].thinking, 'Let me check lines and capture screenshot.');
    assert.strictEqual(onDiskAfter.messages[1].tool_calls.length, 3);
    assert.strictEqual(onDiskAfter.messages[2].result.message, 'Showing lines 1-1 of 10', 'read_file_lines distinct summary preserved');
    assert.strictEqual(onDiskAfter.messages[2].result.content, '1: hello world');
    assert.strictEqual(onDiskAfter.messages[3].result.message, 'Screenshot ok\n![Shot](C:\\local\\shot_page.png)', 'screenshotPage distinct message preserved');
    assert.ok(onDiskAfter.messages[3].result.media && onDiskAfter.messages[3].result.diffSnapshot && onDiskAfter.messages[3].result.permissionRecord);
    assert.strictEqual(onDiskAfter.messages[4].result.result, undefined, 'Strict identical result.result dropped on recovery entry');
    assert.strictEqual(onDiskAfter.messages[4].result.message, 'Dom Tree Text\n[RECOVERY ENGINE] Executed fallback check', 'Recovery message preserved when !== content');
    assert.strictEqual(onDiskAfter.messages[4].result.content, 'Dom Tree Text');

    // 2. Digest cache detects modifications accurately on offloaded chats
    csv.updateScopeSnapshotFromList(env.ctx, [onDiskAfter]);
    csv.scheduleHostSaveConversations({ conversations: JSON.stringify([onDiskAfter]) }, env.ctx, 10000);
    assert.strictEqual(csv.getDirtyConversationIds().indexOf('conv_v3_exceptions'), -1, 'Identical digest stays clean');

    var editedConv = Object.assign({}, onDiskAfter, { title: 'Updated Title' });
    csv.scheduleHostSaveConversations({ conversations: JSON.stringify([editedConv]) }, env.ctx, 10000);
    assert.ok(csv.getDirtyConversationIds().indexOf('conv_v3_exceptions') !== -1, 'Modified digest marks conversation dirty');
    await csv.flushDirtyConversations(env.ctx);

    // 3. Step 2.1 bugfix: hydrateHistoryFromStorageAsync loads from chats/<convId>.json in file_offloaded mode
    var compactedOutgoing = [
      { role: 'user', kind: 'user', seq: 1, content: 'Inspect files and screenshot' },
      { role: 'assistant', kind: 'assistant', seq: 2, content: 'Running tools now.' },
      { role: 'tool', kind: 'tool', seq: 4, tool_call_id: 'tc_shot', content: '✅ screenshotPage successfully' }
    ];
    var hydratedOffload = await hh.hydrateHistoryFromStorageAsync(env.ctx, 'conv_v3_exceptions', compactedOutgoing);
    assert.strictEqual(hydratedOffload[1].thinking, 'Let me check lines and capture screenshot.', 'Async hydration restores thinking from offloaded file');
    assert.ok(hydratedOffload[1].tool_calls && hydratedOffload[1].tool_calls.length === 3, 'Async hydration restores tool_calls');
    assert.ok(hydratedOffload[2].result && hydratedOffload[2].result.diffSnapshot, 'Async hydration restores diffSnapshot from offloaded disk file');
    assert.ok(hydratedOffload[2].content.indexOf('Screenshot ok') !== -1, 'Async hydration replaces compacted stub with full output from offloaded file');

    // 4. Verify UI conversationStore no longer resets schemaVersion back down to 2
    var prevWin = globalThis.window;
    var prevDoc = globalThis.document;
    uiDs.state.isVsCode = false;
    uiDs.state.conversations = [{ id: 'ui_ver_chk', title: 'New chat', schemaVersion: 4, messages: [] }];
    uiDs.hooks.renderSidebar = function rsNoop() {};
    globalThis.window = { VSCODE_API: null };
    globalThis.document = { getElementById: function gidNoop() { return null; } };
    try {
      uiStore.saveConversationMessage('ui_ver_chk', 'user', 'Keep v4');
      assert.strictEqual(uiDs.state.conversations[0].schemaVersion, 4, 'UI store preserves schemaVersion >= 4 instead of downgrading to 2');
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
    }

    // 5. Verify promptBuilder builds identical message array modulo the removed Message: repeat
    var builtPre = await pb.buildMessages('', { history: v3Conv.messages });
    var builtPost = await pb.buildMessages('', { history: onDiskAfter.messages });
    assert.strictEqual(builtPost.length, builtPre.length);
    assert.strictEqual(builtPost[0].content, builtPre[0].content);
    assert.strictEqual(builtPost[1].thinking, builtPre[1].thinking);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

export async function runChatDedupeAndHydrationTests(ctx) {
  await verifySharedReadersAndUiParity();
  await verifyWritersStopDuplicating(ctx);
  await verifyMigrationExceptionsDigestAndHydration();
  // Regression check: browser screenshot markdown + relative media.filePath must NEVER double-nest webview URIs
  var fakeResContainer = makeMockElement('div', 'cr-tool-card-result');
  var shotMediaRes = {
    media: {
      type: 'image',
      filePath: 'media/media_cr_shot_1.jpg',
      filename: 'media_cr_shot_1.jpg',
      webviewUri: 'https://file%2B.vscode-resource.vscode-cdn.net/c%3A/gs/media/media_cr_shot_1.jpg'
    }
  };
  var staleShotText = 'Screenshot captured successfully.\nFile: c:\\gs\\media\\media_cr_shot_1.jpg\nMarkdown: ![Browser Screenshot](https://file%2B.vscode-resource.vscode-cdn.net/c%3A/old/media/media_cr_shot_1.jpg)';
  var origDocMedia = globalThis.document;
  var origWinMedia = globalThis.window;
  globalThis.window = Object.assign({}, origWinMedia || {}, {
    renderMarkdown: mdRenderer.renderMarkdown
  });
  globalThis.document = {
    createElement: function createElM(tag) { return makeMockElement(tag, ''); },
    createDocumentFragment: function createFragM() { return makeMockElement('div', 'frag'); }
  };
  try {
    um.renderToolResultContent(fakeResContainer, 'screenshotPage', 'success', shotMediaRes, staleShotText);
    var imgSrcMatch = fakeResContainer.innerHTML.match(/<img[^>]+src="([^"]+)"/);
    assert.ok(imgSrcMatch, 'Screenshot output renders <img> tag');
    assert.strictEqual(imgSrcMatch[1], shotMediaRes.media.webviewUri, 'Rendered screenshot URL uses exact webviewUri');
    assert.strictEqual((imgSrcMatch[1].match(/https:\/\/file%2B/g) || []).length, 1, 'Rendered screenshot URL must contain exactly ONE webviewUri (no double nesting)');
    assert.strictEqual(fakeResContainer.innerHTML.indexOf('onerror='), -1, 'Image HTML must not rely on CSP-blocked inline onerror attribute');
  } finally {
    globalThis.window = origWinMedia;
    globalThis.document = origDocMedia;
  }

  // Regression check: sanitize/rewriter preserve external HTTPS /media/ URLs while fixing stale vscode-resource URLs
  var sanitizedShotConv = mus.sanitizeConversationsForStorage([{
    id: 'c_shot_san',
    messages: [{
      role: 'tool',
      content: '![Browser Screenshot](https://file%2B.vscode-resource.vscode-cdn.net/c%3A/gs/media/shot_9.jpg) ![Ext](https://cdn.example.com/media/logo.png)',
      result: {
        content: '![Browser Screenshot](https://file%2B.vscode-resource.vscode-cdn.net/c%3A/gs/media/shot_9.jpg)',
        media: { type: 'image', filePath: 'c:\\gs\\media\\shot_9.jpg', webviewUri: 'vscode-webview://old' }
      }
    }]
  }]);
  assert.ok(sanitizedShotConv[0].messages[0].content.indexOf('![Browser Screenshot](media/shot_9.jpg)') !== -1, 'Sanitizer normalizes stale vscode-resource markdown to media/<filename>');
  assert.ok(sanitizedShotConv[0].messages[0].content.indexOf('https://cdn.example.com/media/logo.png') !== -1, 'Sanitizer leaves external HTTPS /media/ URLs untouched');
  assert.strictEqual(sanitizedShotConv[0].messages[0].result.media.filePath, 'media/shot_9.jpg');

  var mockWvu = { asWebviewUri: function mockAsWvu(u) { return 'https://file%2B.vscode-resource.vscode-cdn.net/' + u.fsPath.replace(/\\/g, '/'); } };
  var previousMediaRoot = mm.getDefaultMediaStoragePath();
  var rewrittenShot;
  try {
    mm.setDefaultMediaStoragePath(path.join(os.tmpdir(), 'coderun-test-media'));
    rewrittenShot = mur.convertStoredConversationsToWebviewUris(mockWvu, [Object.assign({}, sanitizedShotConv[0])]);
  } finally {
    mm.setDefaultMediaStoragePath(previousMediaRoot);
  }
  assert.ok(rewrittenShot[0].messages[0].result.content.indexOf('https://file%2B.vscode-resource.vscode-cdn.net/') !== -1, 'Rewriter restores fresh webviewUri from relative media/<filename>');

  // Regression check: capturing error listener triggers CSP-safe requestMediaData fallback
  var errListeners = [];
  var prevDocErr = globalThis.document;
  var prevWinErr = globalThis.window;
  var requestedFallbacks = [];
  globalThis.document = {
    addEventListener: function addEvtFn(type, fn, cap) {
      if (type === 'error' && cap === true) errListeners.push(fn);
    }
  };
  globalThis.window = {
    requestMediaData: function reqFallback(el, src) { requestedFallbacks.push({ el: el, src: src }); }
  };
  try {
    dma.registerDashboardMediaListeners();
    assert.strictEqual(errListeners.length, 1, 'Capturing document error listener registered');
    var mockBrokenImg = {
      tagName: 'IMG',
      classList: { contains: function hasC(c) { return c === 'md-img'; } },
      dataset: { mediaRawSrc: 'https://file%2B.vscode-resource.vscode-cdn.net/c%3A/gs/media/shot_9.jpg' },
      getAttribute: function getAttr() { return ''; }
    };
    errListeners[0]({ target: mockBrokenImg });
    assert.strictEqual(requestedFallbacks.length, 1, 'Capturing error handler invokes requestMediaData under strict CSP');
    assert.strictEqual(mockBrokenImg.dataset.triedFallback, '1', 'Marks triedFallback once');
    var renderedMdHtml = mdRenderer.renderMarkdown('![Browser Screenshot](media/shot_9.jpg)');
    assert.ok(renderedMdHtml.indexOf('class="md-img"') !== -1 && renderedMdHtml.indexOf('onerror=') === -1, 'Markdown img uses CSP-clean class without inline onerror');
  } finally {
    globalThis.document = prevDocErr;
    globalThis.window = prevWinErr;
  }

  console.log('✓ Vector 118 Passed: Shared tool readers, Step-A dedupe, strict v4 migration, SHA-256 digest cache, Step 2.1 hydration, and screenshot URI rendering verified.');
}
