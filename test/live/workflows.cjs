// ==========================================
// ISOLATED VS CODE EXTENSION HOST WORKFLOW CHECKS
// ==========================================
var vs = require('vscode');
var fs = require('node:fs');
var pa = require('node:path');
var at = require('node:assert/strict');
var http = require('node:http');

function record(message) {
  fs.appendFileSync(process.env.CODERUN_TEST_RESULT, message + '\n');
}

var delayedAct = false;
var retryAttempts = 0;

function serve(request, response) {
  if (!request.url.endsWith('/chat/completions')) {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ models: [{ name: 'fixture' }], data: [{ id: 'fixture' }] }));
    return;
  }
  var body = '';
  function isTool(message) { return message.role === 'tool'; }
  function isInspection(message) {
    return message.role === 'user' && String(message.content).includes('Inspect fixture.txt for ');
  }
  function append(data) { body += data; }
  function answer() {
    var payload = JSON.parse(body);
    if (body.includes('fixture-steering-start')) {
      var follow = body.includes('fixture-automatic-next');
      var redirected = body.includes('fixture-steering-add');
      var interrupted = body.includes('fixture-interrupt-steer');
      var reply = interrupted ? 'Ready to stop' : follow ? 'Automatic reply' : redirected ? 'Steered reply' : 'Original reply';
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: reply } }] }) + '\n\n');
      function completeReply() { response.end('data: [DONE]\n\n'); }
      if (!interrupted) setTimeout(completeReply, follow ? 1800 : redirected ? 900 : 1800);
      return;
    }
    if (body.includes('fixture-retry-controls')) {
      if (retryAttempts++ === 0 || body.includes('fixture-quit-controls')) {
        response.writeHead(422, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Fixture interruption' } }));
      } else {
        function resumedAnswer() {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          response.end('data: {"choices":[{"index":0,"delta":{"content":"Recovered fixture."}}]}\n\ndata: [DONE]\n\n');
        }
        setTimeout(resumedAnswer, 500);
      }
      return;
    }
    at.doesNotMatch(body, /"(completedPlan|hookRuns)":/);
    if (payload.messages.some(isInspection)) {
      var read = { index: 0, type: 'function', id: 'worker_read', function: { name: 'read_file', arguments: '{"file_path":"fixture.txt"}' } };
      var result = payload.messages.at(-1);
      var inspected = result.role === 'tool' && result.tool_call_id === read.id;
      if (inspected) at.match(result.content, /\bok\b/);
      var inspection = inspected ? { content: 'The file contains ok.' } : { tool_calls: [read] };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: inspection }] }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    if (body.includes('fixture-parallel-workers')) {
      var calls = [];
      for (var worker of ['Atlas', 'Birch']) {
        var args = { id: 'worker-' + worker, name: worker, task: 'Inspect fixture.txt for ' + worker, execution: 'background' };
        calls.push({ index: calls.length, type: 'function', id: 'call_' + worker, function: { name: 'spawn_subagent', arguments: JSON.stringify(args) } });
      }
      var part = body.includes('Inspect fixture.txt for') ? { content: 'Workers launched.' } : { tool_calls: calls };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: part }] }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    if (body.includes('fixture-hook-review')) {
      var proposal = { event: 'beforeAgentFinish', name: 'Check Node version', command: 'node', args: ['--version'] };
      var hookCall = { index: 0, type: 'function', id: 'call_review', function: { name: 'create_hook', arguments: JSON.stringify(proposal) } };
      var part = payload.messages.some(isTool) ? { content: 'Hook prepared.' } : { tool_calls: [hookCall] };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: part }] }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    if (body.includes('fixture-cache-stream') && !body.includes('fixture-plan-test')) {
      var second = payload.messages.some(isTool);
      var usage = { prompt_tokens: 20000, completion_tokens: 12, prompt_tokens_details: { cached_tokens: second ? 15000 : 5000 } };
      var call = { index: 0, type: 'function', id: 'tool_clock_first', function: { name: 'get_current_datetime', arguments: '{}' } };
      var content = second ? { content: 'Cache check complete.' } : { tool_calls: [call, { ...call, index: 1, id: 'tool_clock_second' },
        { index: 2, type: 'function', id: 'tool_listing', function: { name: 'list_directory', arguments: '{"folder_path":"."}' } }] };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      function sendUsage() {
        response.write('data: ' + JSON.stringify({ choices: [], usage }) + '\n\n');
      }
      if (second) setTimeout(sendUsage, 350);
      else sendUsage();
      function finish() {
        response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: content, finish_reason: second ? 'stop' : 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
      }
      setTimeout(finish, 800);
      return;
    }
    var system = payload.messages[0].content;
    var planning = system.includes('PLAN MODE');
    var last = payload.messages.at(-1);
    if ((planning && last.content === 'cancel-this-plan') || (!delayedAct && system.includes('Approved plan revision 1') && body.includes('fixture-plan-test'))) {
      if (!planning) delayedAct = true;
      function lateReply() {
        if (!response.destroyed) response.end('data: [DONE]\\n\\n');
      }
      setTimeout(lateReply, 4000);
      return;
    }
    var tools = JSON.stringify(payload.tools || []);
    if (planning) at.doesNotMatch(tools, /"name":"write_file"/);
    else at.match(tools, /"name":"write_file"/);
    var delta = { content: planning ? 'Inspect fixture.txt and verify it contains ok.' : 'Fixture verified.' };
    var revision = system.match(/Approved plan revision (\d+)/);
    if (revision && !planning && (body.includes('fixture-plan-test') || body.includes('Check fixture'))) {
      var id = 'inspect_revision_' + revision[1];
      if (last.role === 'tool') {
        at.match(last.content, /\bok\b/);
        record('PASS approved plan inspected fixture ' + revision[1]);
      } else {
        delta = { tool_calls: [{ index: 0, type: 'function', id, function: { name: 'read_file', arguments: '{"file_path":"fixture.txt"}' } }] };
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\ndata: [DONE]\n\n');
  }
  request.on('data', append);
  request.on('end', answer);
}

async function checkWrite(root, id, mode, workMode, child) {
  var te = await import('../../src/extension/tools/toolExecutor.js');
  var prompts = 0;
  function deny() {
    prompts++;
    return false;
  }
  function receive(event) {
    if (event.type === 'request_diff') event.deferred.resolve({ accepted: false });
  }
  var file = mode + '-' + workMode + (child ? '-child.txt' : '-parent.txt');
  var args = { file_path: file, content: 'test write' };
  var call = { id: file, function: { name: 'write_file', arguments: JSON.stringify(args) } };
  var result = await te.executeSingleToolCall(root, id, 1, receive, deny, '', [],
    { config: { enableTts: false }, agentIdentity: child }, call, 0);
  var auto = workMode === 'act' && ['autoEdit', 'fullAccess'].includes(mode);
  at.equal(result.result.success, auto, JSON.stringify(result.result));
  at.equal(fs.existsSync(pa.join(root, file)), auto);
  at.equal(prompts, !auto && workMode === 'act' ? 1 : 0);
}

// Exercise the real MCP adapter against a local fixture, including mutating aliases.
async function checkMcp(root, id, child) {
  var te = await import('../../src/extension/tools/toolExecutor.js');
  var mr = await import('../../src/extension/manager/mcp/mcpToolsRegistry.js');
  var tr = await import('../../src/extension/tools/toolRegistry.js');
  var calls = 0;
  var prompts = 0;
  function listTools() {
    return { tools: [{ name: 'write_fixture', description: 'Update fixture', annotations: { destructiveHint: true } }] };
  }
  function callTool() {
    calls++;
    return { content: [{ type: 'text', text: 'fixture updated' }] };
  }
  function deny() { prompts++; return false; }
  function receive(event) {
    if (event.type === 'requestPermission' || event.type === 'request_diff') prompts++;
  }
  try {
    await mr.registerServerTools({ listTools, callTool }, { id: 'livefixture' });
    for (var name of ['write_fixture', 'mcp__livefixture__write_fixture']) {
      var call = { id: id + '-' + name, function: { name, arguments: '{}' } };
      var reply = await te.executeSingleToolCall(root, id, 1, receive, deny, '', [], { config: {}, agentIdentity: child }, call, 0);
      at.equal(reply.result.content, 'fixture updated');
    }
    at.equal(calls, 2);
    at.equal(prompts, 0);
    record('PASS Full Access MCP without prompting ' + (child ? 'child' : 'root'));
  } finally {
    tr.unregisterMcpServer('livefixture');
  }
}

async function verify(root, config) {
  var pm = await import('../../src/extension/tools/permissionModes.js');
  var wm = await import('../../src/extension/manager/agent/workModes.js');
  var pc = await import('../../src/extension/controller/permissions/permissionController.js');
  var ar = await import('../../src/extension/manager/agent/runAgentLoop.js');
  var sm = await import('../../src/extension/agents/subagents/subagentManager.js');
  var hs = await import('../../src/extension/repository/hooks/hookStore.js');
  var hv = await import('../../src/extension/manager/hooks/hookValidator.js');
  var hc = await import('../../src/extension/controller/hooks/hooksController.js');
  var tr = await import('../../src/extension/tools/toolRegistry.js');
  var hooks = [];
  for (var event of ['beforeAgentFinish', 'afterSubagentFinish', 'afterFileCreate']) {
    hooks.push(hv.validate({ id: event, event, name: event, command: 'node', args: ['--version'], onFailure: 'block' }));
  }
  hs.write(root, hooks, '[]');
  for (var hook of hooks) await hs.approve(root, hook);
  var latest;
  async function postMessage(message) { latest = message; return true; }
  var webview = { postMessage };
  async function runChild(task, settings, options) {
    if (mode === 'fullAccess' && workMode === 'act') await checkMcp(root, options.sessionId, options.agentIdentity);
    await checkWrite(root, options.sessionId, mode, workMode, options.agentIdentity);
    return ar.runAgentLoop(task, settings, options);
  }
  for (var mode of ['askFirst', 'autoRead', 'autoEdit', 'fullAccess']) {
    var id = 'live-' + mode;
    for (var workMode of ['plan', 'act']) {
      var message = { conversationId: id, workMode, mode, confirmed: true };
      if (workMode === 'act') message.approveRevision = 1;
      pc.handlePermissionMode(message, webview);
      at.equal(latest.workMode, workMode);
      at.equal(latest.mode, mode);
      if (workMode === 'act') at.equal(latest.approvedRevision, 1);
      var release = pm.reserveMode(id, webview);
      var before = hs.logs(root).length;
      try {
        pc.handlePermissionMode({ conversationId: id, workMode: workMode === 'plan' ? 'act' : 'plan', mode: 'autoEdit' }, webview);
        at.equal(latest.locked, true);
        at.equal(latest.mode, mode);
        at.equal(latest.workMode, workMode);
        var child = sm.spawnSubagent({ task: 'Inspect fixture', execution: 'background', parentSessionId: id }, {
          sessionId: id, workspace: root, agentRunner: runChild, config: { ...config }
        });
        for (var sid of [id, child.sessionId]) {
          at.equal(wm.state(sid).workMode, workMode);
          at.equal(pm.getPermissionMode(sid), mode);
          at.equal(pm.toolPolicy(sid, 'read_file', { file_path: 'fixture.txt' }, root), mode === 'askFirst' ? 'ask' : 'allow');
          at.equal(pm.toolPolicy(sid, 'write_file', { file_path: 'fixture.txt' }, root), workMode === 'plan' ? 'deny' : ['autoEdit','fullAccess'].includes(mode) ? 'allow' : 'ask');
          at.equal(pm.toolPolicy(sid, 'run_terminal', {}, root), workMode === 'plan' ? 'deny' : mode === 'fullAccess' ? 'allow' : 'ask');
          at.equal(pm.toolPolicy(sid, 'ask_question', {}, root), 'allow');
        }
        var result = await child.promise;
        at.equal(result.status, 'completed', JSON.stringify(result.failure));
        await checkWrite(root, id, mode, workMode);
        if (mode === 'fullAccess' && workMode === 'act') {
          await checkMcp(root, id);
          var te = await import('../../src/extension/tools/toolExecutor.js');
          var prompts = 0;
          function rejectProposal() { prompts++; return false; }
          function receiveHook() {}
          var args = { hookId: 'beforeAgentFinish', changes: { timeoutMs: 25000 } };
          var call = { id: 'live-hook-update', function: { name: 'update_hook', arguments: JSON.stringify(args) } };
          var updated = await te.executeSingleToolCall(root, id, 1, receiveHook, rejectProposal, '', [], { config }, call, 0);
          at.equal(prompts, 0);
          at.equal(updated.result.success, true, updated.result.message);
          at.equal(hs.read(root)[0].timeoutMs, 25000);
          at.ok(hs.approved(root, hs.read(root)[0]));
          record('PASS Full Access hook update without prompting');
        }
        function allowInspection(name) {
          return name === 'read_file';
        }
        var turn = await ar.runAgentLoop('Check fixture', { ...config }, { workspace: root, sessionId: id, askPermission: allowInspection });
        at.equal(turn.done, true);
        at.equal(hs.logs(root).length, before + (workMode === 'plan' ? 0 : ['autoEdit', 'fullAccess'].includes(mode) ? 4 : 2));
        for (var row of hs.logs(root)) at.equal(row.status, 'passed', JSON.stringify(row));
      } finally {
        release();
      }
      at.equal(latest.locked, false);
      await hc.handle({ webview, message: { conversationId: id, action: 'refresh' } });
      at.equal(latest.error, undefined);
      at.equal(latest.hooks.length, 3);
      at.equal(latest.hooks[0].approved, true);
      record('PASS ' + mode + ' ' + workMode + ' root + child + hooks');
    }
  }
  at.ok(tr.get('create_hook'));
  at.equal(hs.logs(root).length, 12);
  var stored = hs.read(root);
  var workerHook = hv.validate({ ...stored[1], args: ['-e', 'setTimeout(process.exit, 1200, 0)'] });
  await hs.approve(root, workerHook, stored[1]);
  hs.write(root, [stored[0], workerHook, stored[2]], JSON.stringify(stored));
}

// Drive the production webview through DOM events, including the host round trips.
async function exercisePanel(bubbles) {
  function pause(resolve) { setTimeout(resolve, 75); }
  async function waitFor(selector) {
    for (var i = 0; i < 70; i++) {
      var node = document.querySelector(selector);
      if (node) return node;
      await new Promise(pause);
    }
    throw new Error('Missing ' + selector + ' ' + document.body.innerText.slice(-330));
  }
  try {
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'started' });
    var create = await waitFor('#newChatBtn');
    await new Promise(pause);
    create.click();
    await waitFor('.cr-work-mode:enabled');
    for (var mode of ['autoEdit', 'fullAccess', 'askFirst', 'autoRead']) {
      var picker = await waitFor('.cr-mode');
      picker.querySelector('summary').click();
      picker.querySelector('[data-mode="' + mode + '"]').click();
      if (mode === 'fullAccess') picker.querySelector('.cr-mode-enable').click();
      window.VSCODE_API.postMessage({ type: 'workflowStage', status: mode });
      await waitFor('.cr-mode[data-current="' + mode + '"]');
      for (var target of ['plan', 'act']) {
        var button = await waitFor('.cr-work-mode:enabled');
        button.click();
        var menu = await waitFor('.cr-work-menu:not([hidden])');
        var bounds = menu.getBoundingClientRect();
        if (!bounds.width || bounds.x < 0 || bounds.right > window.innerWidth || bounds.top < 0) throw new Error('Menu out of bounds ' + JSON.stringify(bounds));
        menu.querySelector('[data-work="' + target + '"]').click();
        await waitFor('.cr-work-mode[data-mode="' + target + '"]:enabled');
      }
    }
    var chat = window._activeChatCtx;
    if (!chat.syncActions || !chat.expandCommand) throw new Error('Missing CodeRun composer actions');
    if (chat.container.querySelector('.cr-inbox-row button')) throw new Error('Unexpected permanent composer actions');
    chat.input.focus();
    chat.input.value = '/';
    chat.input.dispatchEvent(new Event('input'));
    var commands = await waitFor('.cr-command-menu:not([hidden])');
    var popup = commands.getBoundingClientRect();
    if (!popup.width || popup.top < 0 || popup.bottom > chat.input.getBoundingClientRect().top ||
        !commands.textContent.includes('/branch') || !commands.textContent.includes('Explain code')) throw new Error('Command menu missing or out of bounds ' + JSON.stringify(popup));
    chat.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }));
    chat.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    if (chat.input.value !== '/review ' || !commands.hidden) throw new Error('Slash keyboard selection failed');
    chat.input.value = '/explain example';
    chat.sendBtn.click();
    await waitFor('.cr-inbox-row button[title="Remove attached context"]');
    if (!chat.input.value.includes('example') || !chat.input.value.includes('Explain') || chat.S.isStreaming) throw new Error('Command preview missing');
    chat.input.value = '';
    chat.clearContext();
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Command expansion and context controls verified' });
    var retryBars = [];
    var timeline = [];
    function watchRetry(event) {
      var data = event.data;
      if (data.type === 'recoveredTurn' || ['run_started', 'stream_end', 'stream_error', 'agent_done'].includes(data.event?.type)) timeline.push(data.event?.type || data.type);
    }
    function changes(records) {
      for (var change of records) {
        for (var added of change.addedNodes) {
          var bar = added.matches?.('.cr-continue-container') ? added : added.querySelector?.('.cr-continue-container');
          if (bar && !retryBars.includes(bar)) {
            retryBars.push(bar);
            timeline.push('mounted-' + chat.S.isStreaming);
          }
        }
      }
    }
    var monitor = new MutationObserver(changes);
    monitor.observe(chat.msgList, { subtree: true, childList: true });
    window.addEventListener('message', watchRetry);
    send('fixture-retry-controls');
    await waitFor('.cr-continue-container');
    for (var tick = 0; tick < 50 && !timeline.includes('recoveredTurn'); tick++) await new Promise(pause);
    await new Promise(pause);
    var controls = chat.msgList.querySelector('.cr-continue-container');
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Retry timeline ' + timeline.join(' ') });
    if (!controls || retryBars.length !== 1 || !timeline.includes('recoveredTurn') || timeline.includes('mounted-true')) throw new Error('Retry controls flashed during recovery ' + timeline.join(' '));
    controls.querySelector('.cr-btn-continue-all').click();
    await waitFor('.cr-work-mode:enabled');
    await new Promise(pause);
    monitor.disconnect();
    window.removeEventListener('message', watchRetry);
    if (retryBars.length !== 1 || !chat.msgList.textContent.includes('Recovered fixture.') || chat.msgList.querySelector('.cr-continue-container')) throw new Error('Unexpected resume ' + timeline.join(' '));
    send('fixture-quit-controls');
    var quit = await waitFor('.cr-continue-container .cr-btn-quit-all');
    quit.click();
    await new Promise(pause);
    if (chat.S.isStreaming || chat.msgList.querySelector('.cr-continue-container') || !chat.msgList.querySelector('.cr-stopped-tag')) throw new Error('Quit did not settle');
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Single retry mount, Continue and Quit verified' });
    create.click();
    await waitFor('.cr-work-mode:enabled');
    chat = window._activeChatCtx;
    send('fixture-steering-start');
    for (var step = 0; step < 70 && !chat.msgList.textContent.includes('Original reply'); step++) await new Promise(pause);
    var firstRun = chat.S.runId;
    if (!firstRun || !chat.S.isStreaming) throw new Error('Missing original streaming response');
    send('fixture-steering-add');
    var sendNow = await waitFor('.cr-inbox-list button[title="Send now"]');
    sendNow.click();
    for (var step = 0; step < 70 && !chat.msgList.textContent.includes('Steered reply'); step++) await new Promise(pause);
    if (chat.S.runId !== firstRun || !chat.S.isStreaming || chat.container.querySelector('.cr-inbox-list .cr-inbox-row') ||
        chat.msgList.textContent.split('fixture-steering-add').length !== 2 || !chat.msgList.textContent.includes('Steered reply')) throw new Error('Steering failed ' + chat.msgList.innerText);
    send('fixture-automatic-next');
    for (var step = 0; step < 70 && !chat.msgList.textContent.includes('Automatic reply'); step++) await new Promise(pause);
    if (chat.container.querySelector('.cr-inbox-list .cr-inbox-row') || chat.msgList.textContent.split('fixture-automatic-next').length !== 2 ||
        !chat.msgList.textContent.includes('Automatic reply') || chat.S.runId === firstRun) throw new Error('Automatic queue dispatch failed ' + chat.msgList.innerText);
    send('fixture-interrupt-steer');
    (await waitFor('.cr-inbox-list button[title="Send now"]')).click();
    for (var step = 0; step < 70 && !chat.msgList.textContent.includes('Ready to stop'); step++) await new Promise(pause);
    if (!chat.S.isStreaming || !chat.msgList.textContent.includes('Ready to stop')) throw new Error('Missing second steering response');
    send('fixture-unsent');
    await waitFor('.cr-inbox-list span[title="fixture-unsent"]');
    chat.stopBtn.click();
    await waitFor('.cr-work-mode:enabled');
    await waitFor('.cr-inbox-list button[title="Run"]');
    var remaining = chat.container.querySelectorAll('.cr-inbox-list .cr-inbox-row');
    if (remaining.length !== 1 || !remaining[0].textContent.includes('fixture-unsent') ||
        chat.msgList.textContent.includes('fixture-unsent') || chat.msgList.textContent.split('fixture-interrupt-steer').length !== 2) throw new Error('Stop restored a delivered entry or lost the unsent one');
    remaining[0].querySelector('button[title="Remove"]').click();
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'PASS same-run steering, automatic dispatch and Stop with one unsent entry' });
    create.click();
    await waitFor('.cr-work-mode:enabled');
    chat = window._activeChatCtx;
    picker = await waitFor('.cr-mode');
    picker.querySelector('summary').click();
    picker.querySelector('[data-mode="askFirst"]').click();
    await waitFor('.cr-mode[data-current="askFirst"] [data-mode="askFirst"]:enabled');
    monitor.observe(chat.msgList, { subtree: true, childList: true });
    var cache = chat.container.querySelector('.cr-cache-hit');
    var labels = new Set();
    chat.input.value = 'fixture-cache-stream';
    chat.input.dispatchEvent(new Event('input'));
    chat.sendBtn.click();
    for (var index = 0; index < 120; index++) {
      await new Promise(pause);
      if (chat.S.isStreaming) labels.add(cache.textContent);
      var allow = chat.msgList.querySelector('.cr-permission-actions [data-action="allow"]');
      if (allow && !inspected) {
        var inspected = allow.closest('.cr-tool-card');
        var approvingGroup = inspected?.closest('.cr-tool-group');
        if (!approvingGroup?.open || !inspected.open || inspected.dataset.toolCallId !== 'tool_listing') throw new Error('Misplaced permission control');
        approvingGroup.querySelector('summary').click();
        await new Promise(pause);
        approvingGroup.querySelector('summary').click();
        await new Promise(pause);
        if (!allow.isConnected || !allow.getBoundingClientRect().width || !inspected.open) throw new Error('Lost pending controls on collapse');
        allow.click();
      }
      if (!chat.S.isStreaming && index > 5) break;
    }
    if (!inspected) throw new Error('No approval request ' + chat.msgList.innerText.slice(-400));
    // The host releases its permission lock after the last streamed event.
    var autoRead = await waitFor('.cr-mode[data-current="askFirst"] [data-mode="autoRead"]:enabled');
    autoRead.closest('.cr-mode').querySelector('summary').click();
    autoRead.click();
    await waitFor('.cr-mode[data-current="autoRead"]');
    var summary = Array.from(labels).join(' / ');
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'cache ' + summary });
    if (!labels.has('Cache-hit: 25%') || !labels.has('Cache-hit: 75%') || !labels.has('Cache-hit: 25% (last)')) throw new Error('Live cache ' + summary + ' final ' + cache.textContent + ' ' + document.body.innerText.slice(-230));
    if (chat.container.querySelector('.cr-usage-text') || !chat.container.querySelector('.cr-usage-val-total')?.textContent.replace(/[^0-9]/g, '').includes('40024')) throw new Error('Session total missing from usage card or still in footer ' + chat.container.querySelector('.cr-usage-val-total')?.textContent);
    if (cache.hidden || !cache.getBoundingClientRect().width) throw new Error('Cache hidden');
    var groups = chat.msgList.querySelectorAll('.cr-tool-group');
    if (!groups.length) throw new Error('No tool groups ' + chat.msgList.innerText.slice(-400));
    for (var group of groups) {
      if (group.open || group.querySelector('.cr-tool-card')) throw new Error('Completed group retained tool DOM');
      group.querySelector('summary').click();
    }
    await new Promise(pause);
    if (chat.msgList.querySelector('.cr-tool-card-body')) throw new Error('Loaded unopened details');
    var clocks = chat.msgList.querySelectorAll('.cr-tool-card[data-tool-name="get_current_datetime"]');
    var ids = new Set(['tool_clock_first', 'tool_clock_second']);
    for (var clock of clocks) {
      if (!ids.delete(clock.dataset.toolCallId) || !['success', 'completed'].includes(clock.dataset.status)) throw new Error('Unexpected clock card ' + JSON.stringify(clock.dataset));
    }
    if (ids.size) throw new Error('Missing clock cards ' + Array.from(ids).join(','));
    var listing = chat.msgList.querySelector('[data-tool-call-id="tool_listing"]');
    listing.querySelector('summary').click();
    await waitFor('[data-tool-call-id="tool_listing"] .cr-permission-section .allowed');
    if (chat.msgList.querySelector('.cr-permission-card')) throw new Error('Standalone permission card');
    listing.querySelector('summary').click();
    await new Promise(pause);
    var firstClock = clocks[0];
    firstClock.querySelector('summary').click();
    await waitFor('.cr-tool-card-body');
    firstClock.querySelector('summary').click();
    await new Promise(pause);
    if (firstClock.querySelector('.cr-tool-card-body')) throw new Error('Body retained on collapse');
    for (var opened of groups) opened.querySelector('summary').click();
    await new Promise(pause);
    if (chat.msgList.querySelector('.cr-tool-card')) throw new Error('Headers retained on collapse');
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'PASS lazy tool groups and clock results' });
    function send(text) {
      chat.input.value = text;
      chat.input.dispatchEvent(new Event('input'));
      chat.sendBtn.click();
    }
    for (var revision = 1; revision <= 3; revision++) {
      (await waitFor('.cr-work-mode:enabled')).click();
      (await waitFor('.cr-work-menu:not([hidden]) [data-work="plan"]')).click();
      await waitFor('.cr-work-mode[data-mode="plan"]:enabled');
      if (revision === 2) {
        send('cancel-this-plan');
        await waitFor('.cr-work-mode:disabled');
        for (var tick = 0; tick < 7; tick++) await new Promise(pause);
        if (chat.input.disabled || chat.stopBtn.style.display === 'none') throw new Error('Missing active Stop button');
        chat.input.value = 'x';
        chat.input.dispatchEvent(new Event('input'));
        if (chat.sendBtn.disabled || chat.sendBtn.style.display === 'none' || chat.stopBtn.style.display !== 'none') throw new Error('One letter should enable Send');
        chat.sendBtn.click();
        await waitFor('.cr-inbox-list .cr-inbox-row');
        if (chat.input.value || chat.stopBtn.style.display === 'none' || !chat.S.isStreaming) throw new Error('Queue acknowledgement did not restore Stop');
        for (var title of ['Send now', 'Edit', 'Remove']) {
          var control = await waitFor('.cr-inbox-list button[title="' + title + '"]');
          if (control.textContent || !control.querySelector('svg') || !parseFloat(getComputedStyle(control).borderTopWidth)) throw new Error('Queue button missing icon or border ' + title);
        }
        chat.container.querySelector('.cr-inbox-list button[title="Remove"]').click();
        window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Slash popup, keyboard navigation and live queue verified' });
        var planningId = chat.convId;
        create.click();
        await waitFor('.cr-work-mode[data-mode="act"]:enabled');
        if (!window._activeChatCtx.planReview.hidden || window._activeChatCtx.container.querySelector('.cr-hook-progress')) throw new Error('Another chat inherited workflow state');
        (await waitFor('.cr-thread-item[data-id="' + planningId + '"]')).click();
        await waitFor('.cr-work-mode[data-mode="plan"]:disabled');
        chat = window._activeChatCtx;
        if (!chat.S.isStreaming || chat.convId !== planningId) throw new Error('Lost running Plan on chat switch');
        chat.stopBtn.click();
        await waitFor('.cr-work-mode[data-mode="plan"]:enabled');
        if (!chat.planReview.hidden || chat.planRevision !== 1) throw new Error('Cancelled draft replaced the plan');
      }
      send('fixture-plan-test ' + revision);
      (await waitFor('.cr-work-card:not([hidden]) .cr-start-act:enabled')).click();
      if (revision === 1) {
        await waitFor('.cr-work-mode[data-mode="act"]:disabled');
        for (var wait = 0; wait < 8; wait++) await new Promise(pause);
        chat.stopBtn.click();
        await waitFor('.cr-work-mode[data-mode="act"]:enabled');
        var originalId = chat.convId;
        create.click();
        await waitFor('.cr-work-mode:enabled');
        if (window._activeChatCtx.convId === originalId || !window._activeChatCtx.planReview.hidden) throw new Error('Approval leaked into new chat');
        (await waitFor('.cr-thread-item[data-id="' + originalId + '"]')).click();
        var resume = await waitFor('.cr-work-card:not([hidden]) div:not([hidden]) .cr-start-act:enabled');
        chat = window._activeChatCtx;
        if (resume.textContent !== 'Resume Act' || chat.convId !== originalId || chat.planRevision !== 1) throw new Error('Lost stopped approval');
        resume.click();
      }
      var close = await waitFor('.cr-work-card:not([hidden]) .cr-dismiss-plan:not([hidden])');
      var started = Date.now();
      var copy = await waitFor('.cr-completed-plan[data-revision="' + revision + '"] pre');
      if (!copy.textContent.includes('Inspect fixture.txt')) throw new Error('Missing approved plan');
      await waitFor('.cr-work-mode[data-mode="act"]:enabled');
      if (revision === 1) close.click();
      if (revision === 2) {
        send('Continue after completion');
        await waitFor('.cr-work-mode:enabled');
        chat = window._activeChatCtx;
      }
      if (revision === 3) {
        while (!chat.planReview.hidden && Date.now() - started < 12000) await new Promise(pause);
        if (Date.now() - started < 9300) throw new Error('Early dismissal');
      }
      await waitFor('.cr-work-card[hidden]');
      await waitFor('.cr-work-mode:enabled');
      window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'dismissed revision ' + revision });
    }
    picker = await waitFor('.cr-mode');
    picker.querySelector('summary').click();
    picker.querySelector('[data-mode="fullAccess"]').click();
    picker.querySelector('.cr-mode-enable').click();
    await waitFor('.cr-mode[data-current="fullAccess"]');
    send('fixture-parallel-workers');
    var pair = await waitFor('.cr-hook-runs [data-subagent-id][data-status="running"] ~ [data-subagent-id][data-status="running"]');
    var workerGroup = pair.closest('details');
    for (var worker of ['Atlas', 'Birch']) {
      if (!workerGroup.textContent.includes('Subagent · ' + worker)) throw new Error('Missing worker ' + worker + ' ' + workerGroup.textContent);
    }
    workerGroup.querySelector('summary').click();
    await waitFor('.cr-work-mode:enabled');
    await waitFor('.cr-hook-runs [data-subagent-id="worker-Atlas"][data-status="passed"]');
    await waitFor('.cr-hook-runs [data-subagent-id="worker-Birch"][data-status="passed"]');
    await waitFor('.cr-hook-runs > div:nth-child(3)[data-status="passed"]');
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Concurrent subagent hook attribution verified' });
    monitor.disconnect();
    if (retryBars.length !== 1) throw new Error('Retry controls appeared during ordinary work ' + timeline.join(' '));
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'No retry controls during streaming, plan execution or subagent work' });
    function hasPlan(message) { return message.completedPlan?.text; }
    var expected = [];
    for (var msg of chat.conversation.messages) {
      if (!msg.msgId) throw new Error('Missing turn identity');
      expected.push(msg.msgId);
    }
    if (new Set(expected).size !== expected.length) throw new Error('Duplicate turn identity');
    if (chat.conversation.messages.filter(hasPlan).length !== 3) throw new Error('Missing history copies');
    var savedId = chat.convId;
    var firstGroup = chat.msgList.querySelector('.cr-hook-progress');
    firstGroup.querySelector('summary').click();
    await new Promise(pause);
    if (!firstGroup.open) throw new Error('Cannot open first group');
    create.click();
    await waitFor('.cr-work-mode:enabled');
    chat = window._activeChatCtx;
    var progress;
    var running = false;
    function observe() {
      progress = chat.msgList.querySelector('.cr-bot-body .cr-hook-progress');
      if (progress?.dataset.status === 'running' && progress.querySelector('summary').textContent.includes('Check Node version')) running = true;
    }
    var observer = new MutationObserver(observe);
    observer.observe(chat.msgList, { childList: true, subtree: true });
    send('fixture-hook-review');
    var prompt = await waitFor('.cr-hook-review');
    if (!prompt.textContent.includes('--version')) throw new Error('Missing normalized hook review');
    (await waitFor('.cr-controls-buttons [data-action="allow"]')).click();
    await waitFor('.cr-work-mode:enabled');
    observer.disconnect();
    if (!running || progress.hidden || progress.dataset.status !== 'passed' || !progress.textContent.includes('Check Node version')) throw new Error('Hook progress ' + running + ' ' + progress.textContent);
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'single approval and running hook verified' });
    if (chat.container.querySelectorAll('.cr-hook-progress').length !== 1 || progress.querySelectorAll('.cr-hook-runs > div').length !== 2) throw new Error('Expected a single inline hook group');
    var originalPrompt = progress.parentNode.dataset.hookPrompt;
    if (progress.querySelector('.cr-hook-heading strong')?.textContent !== 'Hook executions (2)') throw new Error('Missing hook execution dropdown');
    progress.querySelector('summary').click();
    bubbles.appendContinueButton(chat, progress.parentNode);
    progress.parentNode.querySelector('.cr-btn-continue-all').click();
    await waitFor('.cr-hook-runs > div:nth-child(4)[data-status="passed"]');
    await waitFor('.cr-work-mode:enabled');
    chat = window._activeChatCtx;
    progress = chat.msgList.querySelector('.cr-hook-progress');
    if (!progress?.open || progress.parentNode.dataset.hookPrompt !== originalPrompt || chat.msgList.querySelectorAll('.cr-hook-progress').length !== 1 || progress.querySelectorAll('.cr-hook-runs > div').length !== 4) throw new Error('Continue lost expanded history ' + progress?.open + ' ' + progress?.textContent);
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Continue retained the expanded hook group' });
    window.VSCODE_API.postMessage({ type: 'workflowStressHooks', id: chat.convId, promptId: progress.parentNode.dataset.hookPrompt });
    var parallel = await waitFor('.cr-hook-runs [data-status="running"] + [data-status="running"]');
    var panel = parallel.closest('details');
    if (!panel.querySelector('summary').textContent.includes('2 hooks running')) throw new Error('Missing concurrent hook count');
    panel.open = true;
    var preserved = panel.querySelector('.cr-hook-runs > div:first-child pre');
    await waitFor('.cr-hook-runs [data-status="failed"]');
    await waitFor('.cr-hook-runs [data-status="passed"] + [data-status="failed"]');
    if (panel.dataset.status !== 'failed' || !panel.querySelector('summary').textContent.includes('Concurrent failure') || !panel.textContent.includes('Exit code 7') || panel.querySelector('[data-status="running"]')) throw new Error('Failure hidden by successful sibling');
    if (preserved !== panel.querySelector('.cr-hook-runs > div:first-child pre')) throw new Error('Replaced unrelated hook output');
    if (!panel.open || panel !== progress || panel.querySelectorAll('.cr-hook-runs > div').length !== 6) throw new Error('Duplicated or collapsed hook activity');
    create.click();
    await waitFor('.cr-work-mode:enabled');
    chat = window._activeChatCtx;
    send('Stop a long hook');
    await waitFor('.cr-hook-runs [data-status="running"]');
    panel = chat.msgList.querySelector('.cr-hook-progress');
    if (!panel.textContent.includes('Long validation')) throw new Error('Wrong hook running');
    await new Promise(pause);
    chat.stopBtn.click();
    await waitFor('.cr-hook-runs [data-status="cancelled"]');
    await waitFor('.cr-work-mode:enabled');
    if (panel.querySelector('[data-status="running"]') || panel.textContent.includes('Unexpected follow-up')) throw new Error('Hook still active after Stop');
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'concurrent hooks, failure and Stop verified' });
    document.getElementById('rail-hooks').click();
    await waitFor('#panel-hooks.active .cr-hook-dashboard article');
    var preview = await waitFor('.cr-hook-dashboard article details button');
    preview.closest('details').open = true;
    preview.click();
    await waitFor('.cr-hook-dashboard > pre');
    var result = document.querySelector('.cr-hook-dashboard > pre').textContent;
    if (!result.includes('--version')) throw new Error('Bad preview ' + result);
    window.VSCODE_API.postMessage({ type: 'workflowTestReport', status: 'passed', id: savedId, expected });
  } catch (error) {
    window.VSCODE_API.postMessage({ type: 'workflowTestReport', status: error.message });
  }
}

async function reopenPanel(id, expected) {
  function pause(resolve) { setTimeout(resolve, 100); }
  var selected = false;
  for (var i = 0; i < 90; i++) {
    await new Promise(pause);
    var item = document.querySelector('.cr-thread-item[data-id="' + id + '"]');
    if (!selected && item) {
      selected = true;
      item.click();
    }
    var chat = window._activeChatCtx;
    if (chat?.convId !== id || chat.msgList.querySelectorAll('.cr-completed-plan').length !== 3) continue;
    var last = chat.msgList.querySelector('.cr-completed-plan[data-revision="3"]');
    if (!last || !chat.planReview.hidden) continue;
    var restored = new Set();
    var sequences = new Set();
    for (var message of chat.conversation.messages) {
      restored.add(message.msgId);
      sequences.add(message.seq);
    }
    function missing(key) { return !restored.has(key); }
    if (expected.some(missing) || sequences.size !== chat.conversation.messages.length) continue;
    var usage = chat.conversation.usage;
    function cachedRequest(report) {
      return report.cached === 15000 && report.input === 20000;
    }
    if (!usage?.cacheReports?.some(cachedRequest) || usage.cached_input_tokens !== 20000 ||
        !chat.container.querySelector('.cr-cache-hit')?.textContent.includes('75%')) {
      throw new Error('Cache report or session totals lost on reload ' + JSON.stringify(usage?.cacheReports) + ' ' + usage?.cached_input_tokens);
    }
    for (var clockId of ['tool_clock_first', 'tool_clock_second']) {
      var clockCalls = 0;
      var clockResults = 0;
      for (var row of chat.conversation.messages) {
        for (var call of row.tool_calls || []) if (call.id === clockId) clockCalls++;
        if (row.role === 'tool' && row.tool_call_id === clockId && row.result?.success) clockResults++;
      }
      if (clockCalls !== 1 || clockResults !== 1) throw new Error('Tool pairing after reload ' + clockId + ' ' + clockCalls + '/' + clockResults);
    }
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Cache ratio, cumulative reads and tool pair restored after reload' });
    var projectedCount = 0;
    for (var saved of chat.conversation.messages) if (saved.toolProjection) projectedCount++;
    if (!projectedCount) throw new Error('Expected lightweight history');
    var restoredTool = null;
    var restoredListing = null;
    for (var toolGroup of chat.msgList.querySelectorAll('.cr-tool-group')) {
      toolGroup.querySelector('summary').click();
      await new Promise(pause);
      restoredTool ||= toolGroup.querySelector('[data-tool-call-id="tool_clock_first"]');
      restoredListing ||= toolGroup.querySelector('[data-tool-call-id="tool_listing"]');
      if (restoredTool && restoredListing) break;
    }
    if (!restoredListing) throw new Error('Missing restored listing');
    restoredListing.querySelector('summary').click();
    for (var attempt = 0; attempt < 30 && !restoredListing.querySelector('.cr-permission-section .allowed'); attempt++) await new Promise(pause);
    if (restoredListing.querySelectorAll('.cr-permission-section .allowed').length !== 1) throw new Error('Missing restored decision');
    if (!restoredTool) throw new Error('No restored clock');
    restoredTool.querySelector('summary').click();
    for (var poll = 0; poll < 30 && !restoredTool.querySelector('.cr-tool-card-result'); poll++) await new Promise(pause);
    if (!restoredTool.querySelector('.cr-tool-card-result')?.textContent) throw new Error('Missing restored output ' + restoredTool.textContent);
    window.VSCODE_API.postMessage({ type: 'workflowStage', status: 'Restored details from ' + projectedCount + ' projected rows' });
    var groups = chat.msgList.querySelectorAll('.cr-bot-body .cr-hook-progress');
    if (groups.length < 4 || groups.length !== document.querySelectorAll('.cr-hook-progress').length) throw new Error('Missing inline hook history ' + groups.length);
    for (var group of groups) {
      if (!group.textContent.includes('beforeAgentFinish') || group.parentNode.querySelectorAll('.cr-hook-progress').length !== 1) throw new Error('Misplaced hook activity');
    }
    var workerGroup = groups[groups.length - 1];
    if (!workerGroup.open || workerGroup.querySelectorAll('.cr-hook-runs > div[data-status="passed"]').length !== 3 ||
        !workerGroup.textContent.includes('Subagent · Atlas') || !workerGroup.textContent.includes('Subagent · Birch')) throw new Error('Lost worker hooks on reload ' + workerGroup.textContent);
    if (!groups[0].open || groups[1].open) throw new Error('Hook expansion lost or leaked on reload');
    groups[0].querySelector('summary').click();
    if (groups[0].open) throw new Error('Saved hooks cannot collapse');
    last.querySelector('summary').click();
    if (last.open && last.querySelector('pre').textContent.includes('Inspect fixture.txt')) {
      window.VSCODE_API.postMessage({ type: 'workflowTestReport', status: 'passed' });
      return;
    }
  }
  function row(m) { return [m.seq, m.role, m.msgId, m.completedPlan?.revision, m.content?.slice?.(0, 14)]; }
  window.VSCODE_API.postMessage({ type: 'workflowStage', status: JSON.stringify(chat?.conversation?.messages?.map(row)) });
  window.VSCODE_API.postMessage({ type: 'workflowTestReport', status: 'Reload failed ' + selected + ' ' + document.body.innerText.slice(-400) });
}

// Only the isolated live fixture grants these commands. Keep the user's profile untouched.
async function stressHooks(view, id, promptId) {
  var hd = await import('../../src/extension/manager/hooks/hookDispatcher.js');
  var hs = await import('../../src/extension/repository/hooks/hookStore.js');
  var hv = await import('../../src/extension/manager/hooks/hookValidator.js');
  var root = vs.workspace.workspaceFolders[0].uri.fsPath;
  at.equal(pa.relative(process.env.CODERUN_TEST_WORKSPACE, root), '');
  var hooks = hs.read(root);
  var previous = JSON.stringify(hooks);
  var scenarios = [
    ['Concurrent success', 'beforeToolCall', 'setTimeout(process.exit, 800, 0)'],
    ['Concurrent failure', 'onToolError', 'setTimeout(process.exit, 350, 7)'],
    ['Long validation', 'beforeAgentStart', 'setTimeout(process.exit, 15000, 0)'],
    ['Unexpected follow-up', 'beforeAgentStart', 'process.exit(1)']
  ];
  for (var [name, event, script] of scenarios) {
    var hook = hv.validate({ id: 'stress-' + hooks.length, name, event, command: 'node', args: ['-e', script], onFailure: 'warn' });
    hooks.push(hook);
    await hs.approve(root, hook);
  }
  hs.write(root, hooks, previous);
  function sendEvent(payload) {
    view.postMessage({ type: 'agentEvent', event: { ...payload, hookPromptId: promptId } });
  }
  var context = { workspace: root, sessionId: id, sendEvent };
  await Promise.all([hd.dispatch('beforeToolCall', context), hd.dispatch('onToolError', { ...context, sessionId: id + '-child', rootSessionId: id })]);
}

async function sidebar() {
  var av = await import('../../src/extension/main/agentview-manager.js');
  var test = await import('./toolSidebar.js');
  await vs.commands.executeCommand('coderun.chatView.focus');
  var view = av.getActiveWebview();
  function waitSidebar(resolve) { setTimeout(resolve, 75); }
  for (var index = 0; index < 70 && !view; index++) {
    await new Promise(waitSidebar);
    view = av.getActiveWebview();
  }
  at.ok(view);
  function measure(resolve, reject) {
    function timeout() {
      handler.dispose();
      reject(new Error('Sidebar test timeout'));
    }
    function receive(message) {
      if (message.type !== 'toolProfile') return;
      clearTimeout(timer);
      handler.dispose();
      if (message.error) reject(new Error(message.error));
      else resolve(message.metrics);
    }
    var timer = setTimeout(timeout, 20000);
    var handler = view.onDidReceiveMessage(receive);
    var imports = '$&\nimport * as engine from "$1manager/chats/chatStreamEngine.js";\nimport * as paging from "$1manager/chats/slidingWindowController.js";\nimport * as historyLoader from "$1manager/chats/chatHistoryLoader.js";\nimport * as cards from "$1manager/tools/toolCardRenderer.js";';
    view.html = view.html.replace(/import \{ bootstrapWebview \} from "([^"]+)main\.js[^"]*";/, imports).replace('bootstrapWebview();', 'bootstrapWebview();\n' + test.exerciseTools.toString() + '\nexerciseTools(engine, historyLoader, cards, paging);');
  }
  record('PASS sidebar profile ' + JSON.stringify(await new Promise(measure)));
}

async function panel() {
  var av = await import('../../src/extension/main/agentview-manager.js');
  var view = av.getActiveWebview();
  at.ok(view);
  var original = view.html;
  var id;
  var expected;
  function check(resolve, reject) {
    function timeout() {
      handler.dispose();
      reject(new Error('Live webview timeout'));
    }
    function receive(message) {
      if (message.type === 'workflowStressHooks') {
        stressHooks(view, message.id, message.promptId).catch(reject);
        return;
      }
      if (message.type === 'workflowStage') record('Stage ' + message.status);
      if (message.type !== 'workflowTestReport') return;
      clearTimeout(timer);
      handler.dispose();
      id = message.id;
      expected = message.expected;
      resolve(message.status);
    }
    var timer = setTimeout(timeout, 60000);
    var handler = view.onDidReceiveMessage(receive);
    if (id) {
      view.html = original.replace('bootstrapWebview();', 'bootstrapWebview();\n' + reopenPanel.toString() + '\nreopenPanel(' + JSON.stringify(id) + ',' + JSON.stringify(expected) + ');');
      return;
    }
    at.ok(view.html.includes('bootstrapWebview();'));
    view.html = view.html.replace(/import \{ bootstrapWebview \} from "([^"]+)main\.js[^"]*";/, '$&\nimport * as bubbles from "$1manager/chats/chatBubbles.js";').replace('window.vscode = vscode;', 'window.vscode = vscode; vscode.postMessage({type:"workflowStage",status:"loaded"}); window.addEventListener("error",function report(e){vscode.postMessage({type:"workflowStage",status:e.message})});').replace('bootstrapWebview();', 'bootstrapWebview();\n' + exercisePanel.toString() + '\nexercisePanel(bubbles);');
  }
  at.equal(await new Promise(check), 'passed');
  record('PASS panel selectors, dashboard and preview');
  at.ok(id);
  at.equal(await new Promise(check), 'passed');
  record('PASS completed plans after webview reload');
}

async function run() {
  function captureWarning(warning) {
    if (warning.code !== 'DEP0169') return;
    if (warning.stack.includes('useProxySettings') && warning.stack.includes('@vscode')) {
      record('Host warning DEP0169 from VS Code proxy-agent useProxySettings');
    } else record(warning.stack);
  }
  process.on('warning', captureWarning);
  var server = http.createServer(serve);
  function listen(resolve) { server.listen(0, '127.0.0.1', resolve); }
  try {
    var root = vs.workspace.workspaceFolders[0].uri.fsPath;
    at.equal(pa.relative(process.env.CODERUN_TEST_WORKSPACE, root), '');
    at.equal(vs.workspace.isTrusted, true);
    at.deepEqual(fs.readdirSync(root), ['fixture.txt']);
    var extension = vs.extensions.getExtension('Bala-Siva-Ganesh.ai-agent');
    at.equal(pa.relative(extension.extensionPath, pa.resolve(__dirname, '../..')), '');
    await new Promise(listen);
    var defaults = await import('../../src/extension/agents/config/constants.js');
    defaults.PROVIDER_DEFAULTS.ollama.baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
    await vs.workspace.getConfiguration('coderun').update('baseUrl', defaults.PROVIDER_DEFAULTS.ollama.baseUrl, vs.ConfigurationTarget.Global);
    await vs.workspace.getConfiguration('coderun').update('model', 'fixture', vs.ConfigurationTarget.Global);
    await extension.activate();
    record('VS Code ' + vs.version + ' extension ' + extension.packageJSON.version);
    var registry = await import('../../src/extension/tools/toolRegistry.js');
    var providers = vs.languages.registerHoverProvider({ scheme: 'file', language: 'plaintext' }, { provideHover: hover });
    function hover() { return new vs.Hover('Local hover fixture'); }
    try {
      var response;
      for await (var item of registry.execute('get_hover_info', { file_path: 'fixture.txt', line: 1, character: 1 }, { workspace: root })) response = item;
      at.match(response.content, /Local hover fixture/);
      record('PASS language provider routing');
      var composer = await import('../../src/extension/manager/chats/composerContext.js');
      var preview = await composer.choose(root, { token: '/explain', direct: true, args: 'sample' }, {});
      at.ok(preview.estimatedTokens > 0);
      var chatRunner = await import('../../src/extension/manager/chats/chatAgentRunner.js');
      at.ok(chatRunner.isOpenProject(root, chatRunner.resolveTrustedWorkspace(root)));
      at.equal(chatRunner.isOpenProject(pa.dirname(root), root), false);
      var suggestions = await import('../../src/extension/manager/models/editorSuggestions.js');
      var document = await vs.workspace.openTextDocument(vs.Uri.file(pa.join(root, 'fixture.txt')));
      var parts = {};
      var input = suggestions.prompt(document, new vs.Position(0, 1), { contextLength: 8192 }, 'completion', parts);
      at.ok(input.length);
      at.equal(parts.before + parts.after, document.getText());
      record('PASS composer token estimate, bounded editor context and open workspace validation');
      var semantic = await import('../../src/extension/manager/models/relatedEdits.js');
      var language = { scheme: 'file', language: 'plaintext' };
      function provideDocumentSymbols(doc) {
        return [new vs.DocumentSymbol('fixture', '', vs.SymbolKind.Function, doc.lineAt(0).range, new vs.Range(0, 0, 0, 0))];
      }
      function provideReferences(doc, position) {
        return position.character ? [] : [new vs.Location(doc.uri, new vs.Range(0, 0, 0, 0))];
      }
      function provideCodeActions(doc, range) {
        var action = new vs.CodeAction('Fixture correction', vs.CodeActionKind.QuickFix);
        action.edit = new vs.WorkspaceEdit();
        action.edit.replace(doc.uri, range, 'replacement');
        return [action];
      }
      var symbols = vs.languages.registerDocumentSymbolProvider(language, { provideDocumentSymbols });
      var references = vs.languages.registerReferenceProvider(language, { provideReferences });
      var actions = vs.languages.registerCodeActionsProvider(language, { provideCodeActions });
      try {
        var resultSet = await semantic.related({ uri: document.uri, position: new vs.Position(0, 1) });
        at.equal(resultSet.owner, 'fixture');
        at.ok(resultSet.locations.length > 0);
        var fixes = await semantic.quickFixes(document, new vs.Range(0, 0, 0, 1));
        at.equal(fixes[0].replacement, 'replacement');
        at.equal(parts.before + parts.after, document.getText());
        record('PASS semantic symbol location and read-only quick fix preview');
      } finally {
        actions.dispose();
        references.dispose();
        symbols.dispose();
      }
      var files = [pa.join(root, 'rename-a.txt'), pa.join(root, 'rename-b.txt')];
      function provideRenameEdits(document, position, name) {
        var edit = new vs.WorkspaceEdit();
        for (var file of files) edit.replace(vs.Uri.file(file), new vs.Range(0, 0, 0, 3), name);
        return edit;
      }
      var rename = vs.languages.registerRenameProvider({ scheme: 'file', language: 'plaintext' }, { provideRenameEdits });
      try {
        for (var file of files) fs.writeFileSync(file, 'old', { flag: 'wx' });
        for (var allow of [false, true]) {
          var reviews = 0;
          var args = { file_path: 'rename-a.txt', new_name: 'updated' };
          for await (var result of registry.execute('rename_symbol', args, { sessionId: 'rename-test', workspace: root })) {
            if (result.type === 'request_diff') result.deferred.resolve({ accepted: ++reviews === 1 || allow });
            if (result.type === 'tool_result') response = result;
          }
          at.equal(reviews, 2, response.message);
          at.equal(response.success, allow, response.message);
          at.equal(response.applied.length, allow ? 2 : 0);
          at.equal(response.diffSnapshot.files.length, 2);
          at.equal(response.diffSnapshot.files[0].status, 'approved');
          at.equal(response.diffSnapshot.files[1].status, allow ? 'approved' : 'rejected');
          for (var applied of response.applied) at.ok(applied.checkpoint);
          for (var output of files) at.equal(fs.readFileSync(output, 'utf8'), allow ? 'updated' : 'old');
        }
        record('PASS multi-file rename approval, rejection and checkpoints');
      } finally {
        rename.dispose();
        for (var temporary of files) fs.rmSync(temporary, { force: true });
      }
    } finally { providers.dispose(); }
    await sidebar();
    await vs.commands.executeCommand('workbench.action.closeSidebar');
    await vs.commands.executeCommand('coderun.openPanel');
    await verify(root, { provider: 'ollama', model: 'fixture', baseUrl: 'http://127.0.0.1:' + server.address().port, contextWindow: 32768, toolLoading: 'full' });
    await panel();
    record('PASS live host');
  } catch (error) {
    record(error.stack);
    throw error;
  } finally {
    process.off('warning', captureWarning);
    server.close();
  }
}

module.exports = { run };
