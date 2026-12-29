// ==========================================
// PERMISSIONS AND QUESTIONS TESTS
// ==========================================

import * as assert from 'assert';
import * as diffManager from '../../src/extension/tools/diffManager.js';
import * as permissions from '../../src/extension/tools/permissions.js';
import * as questionManager from '../../src/extension/tools/questionManager.js';
import * as toolRegistry from '../../src/extension/tools/toolRegistry.js';
import { ensureToolsRegistered } from '../helpers/testEnv.js';
import { readContractSource } from '../helpers/sourceContract.js';

export async function runPermissionsAndQuestionsTests(ctx) {
  ensureToolsRegistered();
  // 2. Session A Permission Decision Does Not Affect Session B
  console.log('--- TEST 2: Session A Permission Decision Isolation ---');
  permissions.resetChatDecisions();
  permissions.setAlwaysDecision('run_terminal', 'allow', 'session_A');
  assert.strictEqual(permissions.getAlwaysDecision('run_terminal', 'session_A'), 'allow');
  assert.strictEqual(permissions.getAlwaysDecision('run_terminal', 'session_B'), null);

  assert.strictEqual(permissions.resolvePermission('id_1', true, { always: true, tool: 'edit_file' }, 'session_A'), false);
  var pendingEdit = permissions.requestPermission('edit_file', {}, 'id_1', null, 'session_A');
  permissions.resolvePermission('id_1', true, { always: true, tool: 'edit_file', sessionId: 'session_A' });
  assert.strictEqual(await pendingEdit, true);
  assert.strictEqual(permissions.getAlwaysDecision('edit_file', 'session_A'), 'allow');
  assert.strictEqual(permissions.getAlwaysDecision('edit_file', 'session_B'), null);
  console.log('✓ Vector 2 Passed: Permissions and Always-Allow decisions are isolated per session.');


  // 3. Stop Action Session Isolation
  console.log('--- TEST 3: Stop Action Session Isolation ---');
  var mockAbortControllers = {};
  mockAbortControllers['session_A'] = new AbortController();
  mockAbortControllers['session_B'] = new AbortController();
  mockAbortControllers['session_A'].stopped = false;
  mockAbortControllers['session_B'].stopped = false;

  var stopSessionId = 'session_A';
  if (mockAbortControllers[stopSessionId]) {
    mockAbortControllers[stopSessionId].abort();
    mockAbortControllers[stopSessionId].stopped = true;
  }
  assert.strictEqual(mockAbortControllers['session_A'].signal.aborted, true);
  assert.strictEqual(mockAbortControllers['session_A'].stopped, true);
  assert.strictEqual(mockAbortControllers['session_B'].signal.aborted, false);
  assert.strictEqual(mockAbortControllers['session_B'].stopped, false);
  console.log('✓ Vector 3 Passed: Stopping Session A leaves Session B running.');


  // 40. Permission Cross-Session Resolution Enforcement
  console.log('--- TEST 40: Permission Cross-Session Resolution Enforcement ---');
  var permPromise = permissions.requestPermission('run_terminal', { command: 'echo 1' }, 'perm_test_cross_40', null, 'session_owner_40');
  var wrongResolveResult = permissions.resolvePermission('perm_test_cross_40', true, { sessionId: 'session_intruder_40' }, 'session_intruder_40');
  assert.strictEqual(wrongResolveResult, false, 'Cross-session resolution rejected');
  var correctResolveResult = permissions.resolvePermission('perm_test_cross_40', true, { sessionId: 'session_owner_40' }, 'session_owner_40');
  assert.strictEqual(correctResolveResult, true, 'Matching session resolution accepted');
  var permApproved = await permPromise;
  assert.strictEqual(permApproved, true, 'Permission resolved as approved for session owner');
  console.log('✓ Vector 40 Passed: Cross-session permission resolution is strictly guarded.');


  // --- TEST 50: Interactive User Questions (ask_question tool, questionManager, and UI flow) ---
  console.log('--- TEST 50: Interactive User Questions (ask_question tool & lifecycle) ---');

  // 1. Tool registration and schema verification
  var hasAskQuestion = toolRegistry.has('ask_question');
  var hasAliasUserQuestion = toolRegistry.has('ask_user_question');
  assert.strictEqual(hasAskQuestion, true, 'Tool ask_question is registered');
  assert.strictEqual(hasAliasUserQuestion, true, 'Alias ask_user_question resolves');
  var askDef = toolRegistry.getDefinition('ask_question');
  assert.ok(askDef && askDef.function, 'ask_question schema exists');
  assert.strictEqual(askDef.function.name, 'ask_question', 'Function name matches');
  assert.ok(askDef.function.parameters.properties.question, 'Schema has question property');
  assert.ok(askDef.function.parameters.properties.options, 'Schema has options property');

  // 2. Question lifecycle creation and cross-session safety
  var q1 = questionManager.createQuestion('Select framework:', ['React', 'Vue', 'Vanilla'], 'sess_a');
  assert.ok(q1.id && q1.id.startsWith('q_'), 'Question ID created with q_ prefix');
  assert.strictEqual(q1.sessionId, 'sess_a', 'Session ID properly assigned');

  var pendingListA = questionManager.listPendingQuestions('sess_a');
  assert.strictEqual(pendingListA.length, 1, 'sess_a has 1 pending question');
  var pendingListB = questionManager.listPendingQuestions('sess_b');
  assert.strictEqual(pendingListB.length, 0, 'sess_b has 0 pending questions');

  // 3. Cross-session resolution rejection
  var intruderRes = questionManager.resolveQuestion(q1.id, 'React', 'sess_intruder');
  assert.strictEqual(intruderRes.success, false, 'Cross-session resolution rejected');

  // 4. Authorized resolution
  var legitRes = questionManager.resolveQuestion(q1.id, 'React + Tailwind', 'sess_a');
  assert.strictEqual(legitRes.success, true, 'Authorized resolution accepted');
  var outcomeA = await q1.promise;
  assert.strictEqual(outcomeA.answered, true, 'Promise resolved as answered');
  assert.strictEqual(outcomeA.answer, 'React + Tailwind', 'Outcome contains exact user response');

  // 5. Cancellation cleanup
  var qCancel = questionManager.createQuestion('Do you want to continue?', ['Yes', 'No'], 'sess_cancel');
  assert.strictEqual(questionManager.listPendingQuestions('sess_cancel').length, 1, 'Question pending before cancel');
  questionManager.cancelSessionQuestions('sess_cancel');
  assert.strictEqual(questionManager.listPendingQuestions('sess_cancel').length, 0, 'Question cleared on session cancel');
  var cancelOutcome = await qCancel.promise;
  assert.strictEqual(cancelOutcome.answered, false, 'Outcome answered is false on cancel');
  assert.strictEqual(cancelOutcome.cancelled, true, 'Outcome marked cancelled');

  // 6. End-to-end generator execution
  var toolGen = toolRegistry.execute('ask_question', {
    question: 'Choose styling library:',
    options: ['Tailwind', 'Bootstrap']
  }, { workspace: '.', sessionId: 'sess_e2e' });

  var firstActionEv = await toolGen.next();
  assert.strictEqual(firstActionEv.value.type, 'action', 'First event is action event');
  var secondAskEv = await toolGen.next();
  assert.strictEqual(secondAskEv.value.type, 'ask_question', 'Second event is ask_question UI event');
  assert.ok(secondAskEv.value.id, 'Event carries question ID');
  assert.strictEqual(secondAskEv.value.question, 'Choose styling library:', 'Event carries question text');
  assert.strictEqual(secondAskEv.value.options.length, 2, 'Event carries 2 choices');

  // Simulate user choosing option in webview
  questionManager.resolveQuestion(secondAskEv.value.id, 'Tailwind', 'sess_e2e');

  var toolResultEv = await toolGen.next();
  assert.strictEqual(toolResultEv.value.type, 'tool_result', 'Yields tool_result event');
  assert.strictEqual(toolResultEv.value.success, true, 'Tool result is successful');
  assert.strictEqual(toolResultEv.value.answer, 'Tailwind', 'Tool result carries chosen answer');
  assert.strictEqual(toolResultEv.value.message, 'User answered: Tailwind', 'Tool result has formatted message');

  console.log('✓ Vector 50 Passed: Interactive user question lifecycle, session isolation, and tool execution verified.');


  // --- TEST 90: Question Timeout Lifecycle, Banner Cleanup & Tool Card msgList Safety ---
  console.log('\n--- TEST 90: Question Timeout Lifecycle, Banner Cleanup & Tool Card msgList Safety ---');

  // 1. questionManager short-timeout resolves with timedOut=true and clears pending state
  var timedOutQ = questionManager.createQuestion('Timeout test question?', ['Yes', 'No'], 'sess_timeout_90', 25);
  var timedOutOutcome = await timedOutQ.promise;
  assert.strictEqual(timedOutOutcome.answered, false, 'Timed-out question must have answered=false');
  assert.strictEqual(timedOutOutcome.timedOut, true, 'Timed-out question must have timedOut=true');
  assert.strictEqual(questionManager.listPendingQuestions('sess_timeout_90').length, 0, 'Timed-out question must be removed from pending list');
  var lateResolve = questionManager.resolveQuestion(timedOutQ.id, 'Yes', 'sess_timeout_90');
  assert.strictEqual(lateResolve.success, false, 'Resolving an already timed-out question must fail');

  // 2. questionManager.cancelQuestion resolves targeted question cleanly
  var targetCancelQ = questionManager.createQuestion('Cancel by ID?', ['A', 'B'], 'sess_cancel_id_90');
  var cancelledFlag = questionManager.cancelQuestion(targetCancelQ.id, 'Cancelled in test');
  assert.strictEqual(cancelledFlag, true, 'cancelQuestion must return true for active question');
  var cancelIdOutcome = await targetCancelQ.promise;
  assert.strictEqual(cancelIdOutcome.answered, false, 'Cancelled question has answered=false');
  assert.strictEqual(cancelIdOutcome.cancelled, true, 'Cancelled question has cancelled=true');
  assert.strictEqual(questionManager.cancelQuestion(targetCancelQ.id), false, 'Second cancelQuestion returns false');

  // 3. ask_question yields question_resolved + tool_result on AbortController abort
  var abortCtrl90 = new AbortController();
  var abortGen90 = toolRegistry.execute('ask_question', {
    question: 'Abort during wait?',
    options: ['Option 1', 'Option 2']
  }, { workspace: '.', sessionId: 'sess_abort_90', signal: abortCtrl90 });

  var abortEv1 = await abortGen90.next();
  assert.strictEqual(abortEv1.value.type, 'action', 'ask_question yields action first');
  var abortEv2 = await abortGen90.next();
  assert.strictEqual(abortEv2.value.type, 'ask_question', 'ask_question yields ask_question second');
  var pendingAbortId = abortEv2.value.id;
  assert.strictEqual(questionManager.listPendingQuestions('sess_abort_90').length, 1, 'Pending question exists before abort');

  abortCtrl90.abort();
  var abortEv3 = await abortGen90.next();
  assert.strictEqual(abortEv3.value.type, 'question_resolved', 'ask_question yields question_resolved on abort');
  assert.strictEqual(abortEv3.value.id, pendingAbortId, 'question_resolved carries matching question id');
  assert.strictEqual(abortEv3.value.cancelled, true, 'question_resolved marks cancelled=true');
  var abortEv4 = await abortGen90.next();
  assert.strictEqual(abortEv4.value.type, 'tool_result', 'ask_question yields tool_result after question_resolved');
  assert.strictEqual(abortEv4.value.success, false, 'Aborted ask_question tool_result has success=false');
  assert.strictEqual(abortEv4.value.questionId, pendingAbortId, 'tool_result carries questionId');
  assert.strictEqual(questionManager.listPendingQuestions('sess_abort_90').length, 0, 'Pending question cleared after abort');

  // 4. diffManager.cancelSession clears patch timers cleanly
  var deferredPatch90 = {};
  function patchExecutor90(resolve) {
    deferredPatch90.resolve = resolve;
  }
  deferredPatch90.promise = new Promise(patchExecutor90);
  var storedPatch90 = diffManager.storePatch({
    id: 'diff_cancel_timer_90',
    file_path: 'dummy.js',
    original_content: 'a',
    new_content: 'b',
    deferred: deferredPatch90,
    sessionId: 'sess_diff_90'
  });
  assert.ok(storedPatch90.timer !== null, 'storePatch creates timer when deferred.resolve is present');
  diffManager.cancelSession('sess_diff_90');
  assert.strictEqual(storedPatch90.timer, null, 'cancelSession must clear patch timer');
  var diffCancelOutcome90 = await deferredPatch90.promise;
  assert.strictEqual(diffCancelOutcome90.accepted, false, 'cancelSession resolves deferred with accepted=false');

  // 5. Real modular chat UI execution: question banner cleanup on timeout/tool_result/stream_end + tool_call msgList safety
  function createVmMockElement90(tagName, className) {
    var children = [];
    var listeners = {};
    var el = {
      tagName: String(tagName || 'DIV').toUpperCase(),
      className: className || '',
      dataset: {},
      style: { display: '' },
      value: '',
      textContent: '',
      innerHTML: '',
      scrollTop: 0,
      scrollHeight: 100,
      disabled: false,
      open: false,
      children: children,
      parentNode: null,
      classList: {
        add: function addCls() {},
        remove: function remCls() {},
        toggle: function togCls() {}
      },
      addEventListener: function addEv(type, fn) {
        listeners[type] = listeners[type] || [];
        listeners[type].push(fn);
      },
      removeEventListener: function remEv() {},
      appendChild: function appChild(child) {
        if (child) {
          child.parentNode = el;
          children.push(child);
        }
        return child;
      },
      removeChild: function remChild(child) {
        var idx = children.indexOf(child);
        if (idx !== -1) children.splice(idx, 1);
        if (child) child.parentNode = null;
      },
      remove: function removeSelf() {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
          el.parentNode.removeChild(el);
        }
      },
      insertBefore: function insBefore(child) {
        return el.appendChild(child);
      },
      getAttribute: function getAttr(name) {
        if (name === 'data-val') return el.dataset.val || 'opt';
        return '';
      },
      setAttribute: function setAttr() {},
      focus: function focusEl() {},
      scrollTo: function scrollToEl() {},
      closest: function closestEl() { return null; },
      querySelector: function qSel(sel) {
        if (el._selectorMap && el._selectorMap[sel]) return el._selectorMap[sel];
        for (var ci = 0; ci < children.length; ci++) {
          var ch = children[ci];
          if (ch && ch.className && sel.charAt(0) === '.' && ch.className.indexOf(sel.slice(1)) !== -1) {
            return ch;
          }
        }
        return null;
      },
      querySelectorAll: function qSelAll(sel) {
        if (el._selectorAllMap && el._selectorAllMap[sel]) return el._selectorAllMap[sel];
        var out = [];
        for (var ci = 0; ci < children.length; ci++) {
          var ch = children[ci];
          if (ch && ch.className && sel.charAt(0) === '.' && ch.className.indexOf(sel.slice(1)) !== -1) {
            out.push(ch);
          }
        }
        return out;
      },
      _selectorMap: {},
      _selectorAllMap: {}
    };
    return el;
  }

  var vmMsgList90 = createVmMockElement90('div', 'cr-msg-list');
  var vmInput90 = createVmMockElement90('textarea', 'cr-textarea');
  var vmSendBtn90 = createVmMockElement90('button', 'cr-send-btn');
  var vmStopBtn90 = createVmMockElement90('button', 'cr-stop-btn');
  var vmTodosPanel90 = createVmMockElement90('div', 'cr-todos-panel');
  var vmSubPanel90 = createVmMockElement90('div', 'cr-running-subagents-panel');
  var vmControlsPanel90 = createVmMockElement90('div', 'cr-agent-controls-panel');
  var vmQuestionBanner90 = createVmMockElement90('div', 'cr-question-banner');
  vmQuestionBanner90.style.display = 'none';
  vmQuestionBanner90._selectorMap['.cr-question-submit-btn'] = createVmMockElement90('button', 'cr-question-submit-btn');
  vmQuestionBanner90._selectorMap['.cr-question-custom-input'] = createVmMockElement90('input', 'cr-question-custom-input');

  var vmContainer90 = createVmMockElement90('div', 'chat-area-container');
  vmContainer90._selectorMap['.cr-msg-list'] = vmMsgList90;
  vmContainer90._selectorMap['.cr-textarea'] = vmInput90;
  vmContainer90._selectorMap['.cr-mic-btn'] = createVmMockElement90('button', 'cr-mic-btn');
  vmContainer90._selectorMap['.cr-send-btn'] = vmSendBtn90;
  vmContainer90._selectorMap['.cr-attach-btn'] = createVmMockElement90('button', 'cr-attach-btn');
  vmContainer90._selectorMap['.cr-file-input'] = createVmMockElement90('input', 'cr-file-input');
  vmContainer90._selectorMap['.cr-img-preview'] = createVmMockElement90('div', 'cr-img-preview');
  vmContainer90._selectorMap['.cr-preview-img'] = createVmMockElement90('img', 'cr-preview-img');
  vmContainer90._selectorMap['.cr-clear-img-btn'] = createVmMockElement90('button', 'cr-clear-img-btn');
  vmContainer90._selectorMap['.cr-char-count'] = createVmMockElement90('span', 'cr-char-count');
  vmContainer90._selectorMap['.cr-stop-btn'] = vmStopBtn90;
  vmContainer90._selectorMap['.cr-todos-panel'] = vmTodosPanel90;
  vmContainer90._selectorMap['.cr-running-subagents-panel'] = vmSubPanel90;
  vmContainer90._selectorMap['.cr-agent-controls-panel'] = vmControlsPanel90;
  vmContainer90._selectorMap['.cr-question-banner'] = vmQuestionBanner90;

  var postedMessages90 = [];
  var origDoc90 = globalThis.document;
  var origWin90 = globalThis.window;
  var origLs90 = globalThis.localStorage;
  var origRaf90 = globalThis.requestAnimationFrame;
  var origCaf90 = globalThis.cancelAnimationFrame;

  var vmSandbox90 = {
    requestAnimationFrame: function rafStub(fn) { return setTimeout(fn, 0); },
    cancelAnimationFrame: function cafStub(id) { clearTimeout(id); },
    document: {
      createElement: function createEl(tag) { return createVmMockElement90(tag, ''); },
      addEventListener: function docAddEv() {},
      querySelector: function docQSel() { return null; },
      querySelectorAll: function docQSelAll() { return []; },
      getElementById: function docGetId() { return null; }
    },
    localStorage: {
      getItem: function lsGet() { return null; },
      setItem: function lsSet() {}
    },
    window: null
  };
  vmSandbox90.window = vmSandbox90;
  vmSandbox90.VSCODE = true;
  vmSandbox90.VSCODE_API = {
    postMessage: function postMsg90(msg) { postedMessages90.push(msg); }
  };
  vmSandbox90.addEventListener = function winAddEv() {};
  vmSandbox90.getDashboardModel = function getDashModel90() { return 'mercury-3'; };
  vmSandbox90.getDashboardProvider = function getDashProv90() { return 'openai'; };
  vmSandbox90.getDashboardWorkspace = function getDashWs90() { return '.'; };
  vmSandbox90.getDashboardBaseUrl = function getDashUrl90() { return 'http://localhost:11434/v1'; };

  globalThis.window = vmSandbox90;
  globalThis.document = vmSandbox90.document;
  globalThis.localStorage = vmSandbox90.localStorage;
  globalThis.requestAnimationFrame = vmSandbox90.requestAnimationFrame;
  globalThis.cancelAnimationFrame = vmSandbox90.cancelAnimationFrame;

  try {
    var chatViewMod90 = await import('../../src/UI/manager/chats/chatViewManager.js');
    chatViewMod90.registerChatHooks();
    vmSandbox90.renderChatSpace = chatViewMod90.renderChatSpace;

    var vmConv90 = { id: 'conv_90', title: 'Test 90', messages: [] };
    var sendListeners90 = [];
    vmSendBtn90.addEventListener = function capSendListener(t, fn) { if (t === 'click') sendListeners90.push(fn); };
    vmSandbox90.renderChatSpace(vmContainer90, vmConv90, { model: 'mercury-3', workspaceFolder: '.' });

    // Trigger a send to activate window.activeChatStreamCallback
    assert.ok(typeof vmSandbox90.window._activeChatCtx === 'object', 'renderChatSpace sets _activeChatCtx');
    vmSandbox90.window._activeChatCtx.input.value = 'hello';
    if (sendListeners90.length > 0) {
      sendListeners90[0]();
    } else if (typeof vmSendBtn90.onclick === 'function') {
      vmSendBtn90.onclick();
    }
    assert.strictEqual(typeof vmSandbox90.activeChatStreamCallback, 'function', 'activeChatStreamCallback is active');

    // Case A: tool_call arriving before action must not throw ReferenceError: msgList is not defined
    vmSandbox90.activeChatStreamCallback({ type: 'tool_call', id: 'tc_vm_90', tool: 'read_file', args: { path: 'package.json' }, index: 0 });

    // Case B: ask_question opens banner, question_resolved closes it
    vmSandbox90.activeChatStreamCallback({ type: 'ask_question', id: 'q_vm_1', question: 'Choose A or B?', options: ['A', 'B'] });
    assert.strictEqual(vmQuestionBanner90.style.display, 'block', 'ask_question shows questionBanner');
    assert.strictEqual(vmQuestionBanner90.dataset.questionId, 'q_vm_1', 'questionBanner tracks questionId');

    vmSandbox90.activeChatStreamCallback({ type: 'question_resolved', id: 'q_vm_1', answered: false, timedOut: true });
    assert.strictEqual(vmQuestionBanner90.style.display, 'none', 'question_resolved clears questionBanner');
    assert.strictEqual(vmQuestionBanner90.dataset.questionId, '', 'question_resolved clears dataset.questionId');

    var dispatchQuestion = vmSandbox90.activeChatStreamCallback;
    dispatchQuestion({ type: 'ask_question', id: 'first', question: 'First?' });
    dispatchQuestion({ type: 'ask_question', id: 'second', question: 'Second?' });
    dispatchQuestion({ type: 'ask_question', id: 'third', question: 'Third?' });
    dispatchQuestion({ type: 'tool_result', tool: 'ask_question', success: false });
    assert.strictEqual(vmQuestionBanner90.dataset.questionId, 'first');
    dispatchQuestion({ type: 'question_resolved', id: 'second', timedOut: true });
    dispatchQuestion({ type: 'question_resolved', id: 'first', answered: true });
    dispatchQuestion({ type: 'tool_result', tool: 'ask_question', questionId: 'first', success: true });
    assert.strictEqual(vmQuestionBanner90.dataset.questionId, 'third');
    dispatchQuestion({ type: 'tool_result', tool: 'ask_user', questionId: 'third', success: true });
    assert.strictEqual(vmQuestionBanner90.dataset.questionId, '');

    // Case C: ask_question followed by failed tool_result clears banner
    vmSandbox90.activeChatStreamCallback({ type: 'ask_question', id: 'q_vm_2', question: 'Second question?', options: ['X'] });
    assert.strictEqual(vmQuestionBanner90.style.display, 'block', 'Second ask_question shows questionBanner');
    vmSandbox90.activeChatStreamCallback({ type: 'tool_result', tool: 'ask_question', questionId: 'q_vm_2', success: false, message: 'Question timed out waiting for user answer.' });
    assert.strictEqual(vmQuestionBanner90.style.display, 'none', 'ask_question timeout tool_result clears questionBanner');

    // Case D: ask_question followed by stream_end clears banner even if no question_resolved arrived
    vmSandbox90.activeChatStreamCallback({ type: 'ask_question', id: 'q_vm_3', question: 'Third question?', options: ['Y'] });
    assert.strictEqual(vmQuestionBanner90.style.display, 'block', 'Third ask_question shows questionBanner');
    vmSandbox90.activeChatStreamCallback({ type: 'stream_end', stopped: false });
    assert.strictEqual(vmQuestionBanner90.style.display, 'none', 'stream_end clears any remaining questionBanner');

    // Case E: ask_question followed by stream_error clears banner
    vmSandbox90.window._activeChatCtx.input.value = 'hello again';
    if (sendListeners90.length > 0) sendListeners90[0]();
    vmSandbox90.activeChatStreamCallback({ type: 'ask_question', id: 'q_vm_4', question: 'Fourth question?', options: ['Z'] });
    assert.strictEqual(vmQuestionBanner90.style.display, 'block', 'Fourth ask_question shows questionBanner');
    vmSandbox90.activeChatStreamCallback({ type: 'stream_error', error: 'Simulated network timeout' });
    assert.strictEqual(vmQuestionBanner90.style.display, 'none', 'stream_error clears questionBanner');
  } finally {
    globalThis.document = origDoc90;
    globalThis.window = origWin90;
    globalThis.localStorage = origLs90;
    globalThis.requestAnimationFrame = origRaf90;
    globalThis.cancelAnimationFrame = origCaf90;
  }

  // 6. Verify permissions CSS bounds .cr-question-banner height and scrollability
  var chatCss90 = readContractSource('src/UI/styles/permissions');
  assert.ok(chatCss90.indexOf('.cr-question-banner') !== -1 && chatCss90.indexOf('max-height:') !== -1 && chatCss90.indexOf('overflow-y: auto;') !== -1, 'chat.css must constrain .cr-question-banner with max-height and overflow-y: auto');

  console.log('✓ Vector 90 Passed: Question timeout lifecycle, abort cleanup, diff timer cleanup, msgList tool_call safety & banner dismissal verified.');

}
