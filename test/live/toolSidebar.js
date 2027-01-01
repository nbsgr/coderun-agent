// Executed inside the actual sidebar. Use a disposable chat and no external provider.
export async function exerciseTools(engine, history, tx, paging) {
  function pause(resolve) { setTimeout(resolve, 15); }
  function check(value, reason) {
    if (!value) throw new Error(reason);
  }
  async function until(predicate, reason) {
    for (var attempt = 0; attempt < 150; attempt++) {
      if (predicate()) return;
      await new Promise(pause);
    }
    throw new Error(reason);
  }
  function ready() { return document.querySelector('#newChatBtn'); }
  function created() { return window._activeChatCtx?.msgList; }
  function usage() {
    if (window.gc) window.gc();
    return { nodes: list.querySelectorAll('*').length, heap: performance.memory?.usedJSHeapSize };
  }
  function click(node) { node.querySelector('summary').click(); }
  function event(type, fields) { engine.handleEvent(chat, { type, ...fields }, state); }
  async function checkAttachments(target) {
    var tray = target.container.querySelector('.cr-attachment-list');
    var transfer = new DataTransfer();
    var canvas = document.createElement('canvas');
    function encode(resolve) { canvas.toBlob(resolve); }
    var bytes = await new Promise(encode);
    for (var i = 0; i < 8; i++) transfer.items.add(new File([bytes], 'paste.png', { type: 'image/png' }));
    target.input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, cancelable: true }));
    function attached() { return target.files?.length === 8; }
    await until(attached, 'Eight pasted images missing');
    check(tray.querySelectorAll('.cr-file-chip').length === 4 && tray.textContent.includes('+4'), 'Overflow missing');
    check(tray.offsetHeight > 0 && tray.offsetHeight <= 50 && !tray.querySelector('select'), 'Expanded attachment row');
    var clickFailure = '';
    function problem(event) { clickFailure = event.message; }
    window.addEventListener('error', problem);
    tray.querySelector('button').click();
    window.removeEventListener('error', problem);
    var dialog = target.container.querySelector('dialog[open]');
    check(dialog?.querySelector('.cr-file-preview') && dialog.querySelectorAll('.cr-file-chip').length === 8, 'Preview missing ' + clickFailure + ' ' + target.container.querySelector('.cr-attachment-options')?.outerHTML.slice(0, 165));
    dialog.querySelector('[title="Remove all attachments"]').click();
    check(!target.files.length && !tray.children.length, 'Failed to clear attachments');
    var rail = document.getElementById('rail-intelligence');
    rail.click();
    var panel = document.querySelector('.cr-intelligence');
    function fields() { return panel.querySelector('[data-key="multiple_images"]'); }
    function saved() { return panel.querySelector('[role="status"]').textContent.startsWith('Saved for'); }
    await until(fields, 'No model intelligence form');
    check(panel.clientHeight > 0 && panel.scrollWidth <= panel.clientWidth + 1, 'Settings exceed sidebar width');
    fields().value = 'No';
    fields().dispatchEvent(new Event('change'));
    panel.querySelector('.cr-intelligence-actions button').click();
    await until(saved, 'Model inputs did not save');
    document.getElementById('rail-chat').click();
    rail.click();
    await until(fields, 'Model inputs did not reload');
    check(fields().value === 'No', 'Override lost on reopen');
    var historyButton = panel.querySelector('.cr-intelligence-actions button:nth-child(2)');
    historyButton.click();
    function historyLoaded() { return panel.textContent.includes('Multiple images · No'); }
    await until(historyLoaded, 'Missing override history');
    historyButton.click();
    fields().value = 'Auto';
    fields().dispatchEvent(new Event('change'));
    panel.querySelector('.cr-intelligence-actions button').click();
    await until(saved, 'Could not restore Auto');
    document.getElementById('rail-chat').click();
  }
  function start(id, name) {
    event('tool_call', { id, tool: name || 'read_file', args: { file_path: id + '.js', command: 'fixture' } });
  }
  function finish(id) {
    event('tool_result', { tool: 'read_file', toolCallId: id, success: true, content: 'result-' + id });
  }
  try {
    await until(ready, 'No sidebar');
    for (var settle = 0; settle < 30; settle++) await new Promise(pause);
    ready().click();
    await until(created, 'No chat');
    var chat = window._activeChatCtx;
    if (document.querySelector('#cr-chat-sidebar.open')) document.getElementById('rail-toggle').click();
    await checkAttachments(chat);
    var state = chat.S;
    var list = chat.msgList;
    list.replaceChildren();
    state.botBody = document.createElement('div');
    list.appendChild(state.botBody);
    state.toolCards = {};
    state._seenToolIds = {};
    state._toolQueue = [];
    state._toolIdCounter = 0;
    state.toolCallBlocks = {};
    state._toolCalls = [];
    state.fullResponse = '';
    state.fullThinking = '';
    engine.setStreaming(chat, true);
    start('a');
    var parent = list.querySelector('.cr-tool-group');
    var first = state.toolCards.a;
    check(parent?.open && first.open, 'First tool did not open');
    start('b');
    check(first.open && state.toolCards.b.open, 'Lost parallel tool');
    finish('a');
    check(!first.open && state.toolCards.b.open, 'Parallel settlement');
    await new Promise(pause);
    click(first);
    await new Promise(pause);
    function loadedFirst() { return first.textContent.includes('result-a'); }
    await until(loadedFirst, 'Missing loaded result');
    finish('b');
    event('agent_iteration', { iteration: 2 });
    start('c');
    finish('c');
    check(parent.querySelector('.cr-tool-count').textContent === '3', 'Split at iteration');
    event('thinking', { content: 'Inspect more' });
    start('d');
    finish('d');
    event('content', { content: 'One more' });
    start('e');
    click(state.toolCards.e);
    await new Promise(pause);
    finish('e');
    check(first.open && parent.open, 'Manual expansion lost');
    check(list.querySelectorAll('.cr-tool-group').length === 3, 'Bad grouping');
    engine.setStreaming(chat, false);
    await new Promise(pause);
    check(!list.querySelector('.cr-tool-card, .cr-tool-group[open]'), 'Final cleanup');
    click(parent);
    await new Promise(pause);
    first = parent.querySelector('.cr-tool-card');
    click(first);
    function restored() { return first.textContent.includes('result-a'); }
    await until(restored, 'Archive failed');
    click(parent);
    await new Promise(pause);
    engine.setStreaming(chat, true);
    start('dedup');
    finish('dedup');
    await new Promise(pause);
    check(!state.toolCards.dedup, 'Completed header kept in registry');
    finish('dedup');
    start('next');
    var consecutive = state.toolCards.next.closest('.cr-tool-group');
    check(consecutive.querySelectorAll('.cr-tool-card').length === 2, 'Duplicate result or missing first header');
    check(consecutive.querySelector('.cr-tool-count').textContent === '2', 'Count changed on result replay');
    click(consecutive);
    await new Promise(pause);
    finish('next');
    start('hidden');
    await new Promise(pause);
    check(!consecutive.open && !consecutive.querySelector('.cr-tool-card'), 'Manual parent closure was overridden');
    finish('hidden');
    engine.setStreaming(chat, false);
    state._terminalCards = {};
    state._terminalCardOrder = [];
    engine.setStreaming(chat, true);
    start('shell', 'run_terminal');
    event('terminal_start', { terminalId: 'terminal-one', toolCallId: 'shell', command: 'fixture' });
    var terminal = state.toolCards.shell;
    event('terminal_output', { terminalId: 'terminal-one', chunk: 'first\nsec' });
    click(terminal);
    await new Promise(pause);
    event('terminal_output', { terminalId: 'terminal-one', chunk: 'ond\n' });
    check(!terminal.querySelector('.cr-terminal-body'), 'Closed terminal retained output');
    click(terminal);
    await new Promise(pause);
    event('terminal_output', { terminalId: 'terminal-one', chunk: 'third\n' });
    event('terminal_exit', { terminalId: 'terminal-one', exitCode: 0, duration: 3 });
    check(terminal.open, 'Manually reopened terminal closed');
    var terminalLines = [];
    for (var line of terminal.querySelectorAll('.cr-terminal-line')) terminalLines.push(line.textContent);
    check(terminalLines.join('|') === 'first|second|third', 'Terminal replay ' + terminalLines.join('|'));
    engine.setStreaming(chat, false);
    await new Promise(pause);
    check(!list.querySelector('.cr-terminal-details'), 'Terminal retained after run');
    engine.setStreaming(chat, true);
    start('editA', 'edit_file');
    start('editB', 'edit_file');
    var edit = state.toolCards.editA;
    var editGroup = edit.closest('.cr-tool-group');
    click(editGroup);
    await new Promise(pause);
    var snapshot = { id: 'reviewA', toolCallId: 'editA', tool: 'edit_file', file_path: 'editA.js', original_content: 'one', new_content: 'two' };
    event('request_diff', snapshot);
    event('request_diff', snapshot);
    check(editGroup.open && edit.open && edit.querySelectorAll('.cr-diff-card').length === 1, 'Review did not open the correct tool');
    check(!state.toolCards.editB.querySelector('.cr-diff-card'), 'Review attached to another edit');
    click(editGroup);
    await new Promise(pause);
    click(editGroup);
    await new Promise(pause);
    for (var selector of ['.cr-diff-accept', '.cr-diff-reject', '.cr-diff-full-btn', '.cr-diff-select']) {
      check(edit.querySelector(selector)?.getClientRects().length, 'Missing review action ' + selector);
    }
    event('tool_result', { tool: 'edit_file', toolCallId: 'editA', success: true, diffSnapshot: { ...snapshot, status: 'approved', partial: true } });
    event('tool_result', { tool: 'edit_file', toolCallId: 'editB', success: false });
    check(!chat.pendingDiffs.size, 'Review still pending');
    engine.setStreaming(chat, false);
    await new Promise(pause);
    if (!editGroup.open) click(editGroup);
    await new Promise(pause);
    var reviewed = editGroup.querySelector('.cr-tool-card');
    if (!reviewed.open) click(reviewed);
    await new Promise(pause);
    check(reviewed.querySelector('[data-diff-status="partial"]') && !reviewed.querySelector('.cr-diff-accept'), 'Incorrect saved review');
    engine.setStreaming(chat, true);
    var before = state.botBody;
    event('content', { content: 'Before steering' });
    var correction = { role: 'user', kind: 'user', msgId: 'steering-test', content: 'Additional instruction', isSteering: true };
    var update = { conversationId: chat.convId, hostDelta: true, steering: true, messages: [correction] };
    event('chat_history_update', update);
    event('chat_history_update', update);
    event('content', { content: 'After steering' });
    check(list.textContent.split(correction.content).length === 2, 'Steering bubble missing or duplicated');
    check(state.isStreaming && state.botBody !== before && before.textContent.includes('Before steering') && state.fullResponse === 'After steering', 'Steering lost the response boundary');
    check(state.botBody.parentNode.previousElementSibling.textContent.includes(correction.content), 'Steering order incorrect');
    start('undo');
    event('tool_result', { tool: 'read_file', toolCallId: 'undo', success: true, checkpoint_id: 'test-undo', file_path: 'undo.js' });
    engine.setStreaming(chat, false);
    var undoGroup = list.querySelectorAll('.cr-tool-group')[list.querySelectorAll('.cr-tool-group').length - 1];
    click(undoGroup);
    await new Promise(pause);
    check(undoGroup.querySelector('.cr-action-undo'), 'Missing undo control');
    click(undoGroup);
    await new Promise(pause);
    window.updateActionsBarStatus('undo.js', 'Restored', 'test-undo');
    click(undoGroup);
    await new Promise(pause);
    check(undoGroup.querySelector('.cr-action-undo')?.disabled, 'Restored undo became actionable');
    click(undoGroup);
    await new Promise(pause);
    var files = [{ ...snapshot, status: 'approved' }, { ...snapshot, id: 'reviewB', file_path: 'editB.js', status: 'rejected' }];
    history.loadHistory(chat, list, [
      { role: 'assistant', tool_calls: [{ id: 'rename', function: { name: 'rename_symbol', arguments: { file_path: 'editA.js' } } }] },
      { role: 'tool', tool_name: 'rename_symbol', tool_call_id: 'rename', result: { success: false, diffSnapshot: { files } } }
    ]);
    var renameGroup = list.querySelector('.cr-tool-group');
    click(renameGroup);
    await new Promise(pause);
    var renameCard = renameGroup.querySelector('.cr-tool-card');
    click(renameCard);
    await new Promise(pause);
    check(renameCard.querySelectorAll('.cr-diff-card').length === 2 && !renameCard.querySelector('.cr-diff-accept'), 'Missing historical diffs');
    check(renameCard.querySelector('[data-diff-status="approved"]') && renameCard.querySelector('[data-diff-status="rejected"]'), 'Lost historical decisions');
    var metrics = { width: window.innerWidth, gc: Boolean(window.gc) };
    var rows = [];
    var large = 'fixture-output-'.repeat(1000);
    list.replaceChildren();
    metrics.empty = usage();
    for (var i = 0; i < 100; i++) {
      var id = 'profile-' + i;
      var args = { file_path: 'folder/' + id };
      var result = { success: true, content: large + i };
      rows.push({ role: 'assistant', content: i % 10 ? '' : 'Inspect ' + i, tool_calls: [{ id, function: { name: 'read_file', arguments: args } }] });
      rows.push({ role: 'tool', tool_name: 'read_file', tool_call_id: id, result });
      tx.appendToolCard({ toolCards: {}, isHistoryReplay: true }, list, list, id, 'read_file', args, 'success', result);
    }
    metrics.eager = usage();
    history.loadHistory(chat, list, rows);
    await new Promise(pause);
    metrics.grouped = usage();
    check(list.querySelectorAll('.cr-tool-group').length === 10, 'History groups');
    var group = list.querySelector('.cr-tool-group');
    click(group);
    await new Promise(pause);
    var target = group.querySelector('.cr-tool-card');
    check(group.querySelectorAll('.cr-tool-card').length === 10 && !group.querySelector('.cr-tool-card-body'), 'Header loading');
    metrics.headers = usage();
    var groupBox = group.getBoundingClientRect();
    var headerBox = target.getBoundingClientRect();
    check(groupBox.width > 0 && headerBox.width > 0 && headerBox.right <= groupBox.right + 1, 'Header overflow');
    check(group.querySelector('.cr-tool-count').textContent === '10', 'History count');
    for (var step = 0; step < 100; step++) {
      click(target);
      await new Promise(pause);
      check(target.textContent.includes(large), 'Missing large result ' + step);
      if (step === 0) metrics.expanded = usage();
      click(target);
      await new Promise(pause);
      check(!target.querySelector('.cr-tool-card-body'), 'Retained body ' + step);
    }
    metrics.after100 = usage();
    click(group);
    await new Promise(pause);
    metrics.closed = usage();
    check(metrics.closed.nodes === metrics.grouped.nodes, 'Group DOM growth');
    check(metrics.headers.nodes === metrics.after100.nodes, 'Body DOM growth');
    for (var n = 100; n < 1000; n++) {
      var key = 'stress-' + n;
      rows.push({ role: 'assistant', content: n % 10 ? '' : 'Read ' + n, tool_calls: [{ id: key, function: { name: 'read_file', arguments: '{}' } }] });
      rows.push({ role: 'tool', tool_call_id: key, tool_name: 'read_file', result: { success: true, content: large + n } });
      if (n === 499 || n === 999) {
        history.loadHistory(chat, list, rows);
        await new Promise(pause);
        metrics['groups' + (n + 1)] = usage();
        check(list.querySelectorAll('.cr-tool-group').length === (n + 1) / 10, 'Stress grouping');
        check(!list.querySelector('.cr-tool-card-body'), 'Stress history rendered details');
      }
    }
    var messages = [];
    for (var index = 0; index < 108; index++) {
      messages.push({ seq: index + 1, role: index % 2 ? 'assistant' : 'user', content: 'History row ' + index });
    }
    var compact = [];
    for (var j = 0; j < 400; j++) {
      var item = { ...rows[j], seq: j + 1, msgId: 'item-' + j, toolProjection: true };
      if (item.role === 'tool') item.result = { success: true };
      compact.push(item);
    }
    var blank = [];
    for (var transcript of [messages, compact]) {
      for (var side of ['top', 'bottom']) {
        var fixture = { ...chat, conversation: { id: 'scroll-test', messages: transcript, isWindowed: true, hasMoreNewer: true } };
        history.loadHistory(fixture, list, transcript);
        check(!list.querySelector('.cr-tool-card-body, .cr-tool-card'), 'Collapsed history hydrated tools');
        list.scrollTop = side === 'top' ? 0 : list.scrollHeight;
        check(!paging.applyDomWindowEvictionIfNeeded(fixture, side), 'Visible history evicted after scroll reversal');
        list.scrollTop = side === 'top' ? list.scrollHeight : 0;
        var rowsBefore = list.querySelectorAll('.cr-row');
        var anchor = rowsBefore[side === 'top' ? rowsBefore.length - 1 : 0];
        var anchorY = anchor.getBoundingClientRect().top;
        check(paging.applyDomWindowEvictionIfNeeded(fixture, side) > 0, 'No history eviction');
        check(anchor.isConnected && Math.abs(anchor.getBoundingClientRect().top - anchorY) <= 1, 'Reading position jumped');
        check(getComputedStyle(anchor).opacity === '1', 'History faded in');
        var bounds = list.getBoundingClientRect();
        for (var percent = 0; percent <= 100; percent += 5) {
          list.scrollTop = (list.scrollHeight - list.clientHeight) * percent / 100;
          var visible = false;
          for (var row of list.querySelectorAll('.cr-row')) {
            var box = row.getBoundingClientRect();
            if (box.bottom > bounds.top && box.top < bounds.bottom) {
              visible = true;
              break;
            }
          }
          if (!visible) blank.push(side + percent);
        }
      }
    }
    metrics.blankPositions = blank.length;
    check(!blank.length, 'Blank history viewport ' + blank.join(','));
    window.VSCODE_API.postMessage({ type: 'toolProfile', metrics });
  } catch (error) {
    window.VSCODE_API.postMessage({ type: 'toolProfile', error: error.stack });
  }
}
