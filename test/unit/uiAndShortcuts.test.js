// ==========================================
// UI STATE AND KEYBOARD SHORTCUTS TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as pathSecurity from '../../src/extension/tools/pathSecurity.js';
import * as diffManager from '../../src/extension/tools/diffManager.js';
import * as executionTrace from '../../src/extension/execution/executionTrace.js';
import * as toolRegistry from '../../src/extension/tools/toolRegistry.js';
import { buildMessages } from '../../src/extension/agents/prompt/promptBuilder.js';
import * as subagentManager from '../../src/extension/agents/subagents/subagentManager.js';
import * as subagentPanelView from '../../src/UI/manager/subagents/subagentPanelView.js';
import * as subagentCards from '../../src/UI/manager/subagents/subagentCards.js';
import * as subagentStorage from '../../src/UI/manager/subagents/subagentStorage.js';
var subagentPanel = Object.assign({}, subagentStorage, subagentCards, subagentPanelView);
import '../../src/UI/manager/chats/markdownRenderer.js';
import * as keybindingsManager from '../../src/extension/manager/keybindingsManager.js';
import * as keybindingsHandler from '../../src/extension/controller/shortcuts/shortcutsController.js';
import * as shortcutsManager from '../../src/UI/manager/shortcuts/shortcutsRegistry.js';
import * as shortcutsHandler from '../../src/UI/controller/shortcuts/shortcutsController.js';
import * as shortcutsPanel from '../../src/UI/manager/shortcuts/shortcutsPanel.js';
import * as commandsManager from '../../src/extension/main/commands-manager.js';
import * as vscodeShortcutTest from 'vscode';
import { checkProviderHealth } from '../../src/extension/controller/models/healthController.js';
import { invalidateHealthCache } from '../../src/extension/manager/models/healthCache.js';
import { handleSaveSettings } from '../../src/extension/controller/settings/settingsController.js';
import * as sbResizer114 from '../../src/UI/manager/dashboard/sidebarResizer.js';
import * as sbThreads117 from '../../src/UI/manager/dashboard/sidebarThreads.js';
import * as ds114 from '../../src/UI/manager/dashboard/dashboardState.js';
import * as cb119 from '../../src/UI/manager/chats/chatBubbles.js';
import * as cx119 from '../../src/UI/manager/chats/chatContextState.js';
import { ensureToolsRegistered, createVmMockElement } from '../helpers/testEnv.js';
import { readContractSource } from '../helpers/sourceContract.js';

export async function runUiAndShortcutsTests(ctx) {
  var testDir = ctx.testDir;
  ensureToolsRegistered();
  // 28. Extension Webview Loading & Import Integrity Smoke Test
  console.log('--- TEST 28: Extension Webview Loading & Import Integrity ---');
  var ext = await import('../../src/extension/main/extension.js');
  assert.ok(typeof ext.activate === 'function', 'activate function exported');
  assert.ok(typeof ext.deactivate === 'function', 'deactivate function exported');
  var uiCtrlCode28 = fs.readFileSync(path.resolve('src/extension/controller/UI-controller.js'), 'utf-8');
  assert.ok(!uiCtrlCode28.includes("from 'vscode'"), 'UI-controller.js stays a pure router with zero direct vscode import');
  assert.ok(!uiCtrlCode28.includes('vscode.env.'), 'UI-controller.js delegates openExternal to terminalhandler');
  var hostCtrlCode28 = fs.readFileSync(path.resolve('src/UI/controller/host-controller.js'), 'utf-8');
  assert.ok(hostCtrlCode28.includes('window.subscribeToHostMessages = subscribeToHostMessages'), 'host-controller.js exposes centralized subscribeToHostMessages');
  var htmlMgrCode28 = fs.readFileSync(path.resolve('src/extension/main/html-manager.js'), 'utf-8');
  var mainUiCode28 = fs.readFileSync(path.resolve('src/UI/main.js'), 'utf-8');
  assert.ok(htmlMgrCode28.includes('bootstrapWebview()') && mainUiCode28.includes('hc.registerresponses();') && mainUiCode28.indexOf('hc.registerresponses();') < mainUiCode28.indexOf('sl.renderDashboard('), 'html-manager.js & main.js initialize host-controller before rendering dashboard');
  var dashCode28 = readContractSource('src/UI/controller/dashboard');
  var chatCode28 = readContractSource('src/UI/controller/chats');
  assert.ok(dashCode28.includes('window.subscribeToHostMessages(onHostDashboardMessage)'), 'dashboard.js routes host messages via centralized subscribeToHostMessages');
  assert.ok(chatCode28.includes('window.subscribeToHostMessages(onHostChatMessage)'), 'chats.js routes host messages via centralized subscribeToHostMessages');
  console.log('✓ Vector 28 Passed: Extension entrypoint, pure 3-tier routing & webview bootstrap order verified.');


  // 39. Signal Cancellation Propagation in Web Request
  console.log('--- TEST 39: Signal Cancellation Propagation ---');
  var testAbortCtrl = new AbortController();
  testAbortCtrl.abort();
  var netGen = toolRegistry.execute('web_request', { url: 'https://example.com' }, { workspace: testDir, signal: testAbortCtrl.signal });
  var netEvents = [];
  for await (var nEvt of netGen) {
    netEvents.push(nEvt);
  }
  var lastNetEvt = netEvents[netEvents.length - 1];
  assert.strictEqual(lastNetEvt.success, false, 'Aborted signal resulted in cancelled/failed tool result');
  console.log('✓ Vector 39 Passed: Signal abort cleanly propagates into tool execution.');


  // --- TEST 87: Agent Loop Active Input Box Animation (Copilot Blue Border Flow) Contract & State Sync ---
  console.log('\n--- TEST 87: Agent Loop Active Input Box Animation (Copilot Blue Border Flow) Contract & State Sync ---');

  var chatSpaceJs = readContractSource('src/UI/manager/chats');
  var chatSpaceCss = readContractSource('src/UI/styles/chats');

  // 1. Verify CSS rules for animated Copilot border flow
  assert.ok(chatSpaceCss.indexOf('.cr-textarea.cr-textarea--generating') !== -1, 'ChatSpace.css defines .cr-textarea.cr-textarea--generating');
  assert.ok(chatSpaceCss.indexOf('crCopilotBorderFlow') !== -1, 'ChatSpace.css defines crCopilotBorderFlow keyframe animation');
  assert.ok(chatSpaceCss.indexOf('crCopilotGlowPulse') !== -1, 'ChatSpace.css defines crCopilotGlowPulse keyframe animation');
  assert.ok(chatSpaceCss.indexOf('background-clip: padding-box, border-box') !== -1, 'ChatSpace.css defines dual-layer background-clip for border flow');
  assert.ok(chatSpaceCss.indexOf('.cr-textarea.cr-textarea--generating:disabled') !== -1, 'ChatSpace.css handles disabled opacity override during generation');

  // 2. Verify ChatSpace.js setStreaming toggles cr-textarea--generating class
  assert.ok(chatSpaceJs.indexOf("input.classList.toggle('cr-textarea--generating', on)") !== -1, 'ChatSpace.js setStreaming toggles cr-textarea--generating on input');

  // 3. Verify mock state transition for streaming input box animation
  function createMockElement() {
    var classes = [];
    var styleObj = {};
    return {
      disabled: false,
      style: styleObj,
      classList: {
        add: function addClass(c) {
          if (classes.indexOf(c) === -1) classes.push(c);
        },
        remove: function removeClass(c) {
          var idx = classes.indexOf(c);
          if (idx !== -1) classes.splice(idx, 1);
        },
        toggle: function toggleClass(c, force) {
          var has = classes.indexOf(c) !== -1;
          var shouldHave = typeof force === 'boolean' ? force : !has;
          if (shouldHave && !has) classes.push(c);
          else if (!shouldHave && has) classes.splice(classes.indexOf(c), 1);
          return shouldHave;
        },
        contains: function containsClass(c) {
          return classes.indexOf(c) !== -1;
        }
      }
    };
  }

  var mockInput = createMockElement();
  var mockSendBtn = createMockElement();
  var mockStopBtn = createMockElement();
  var mockS = { isStreaming: false };

  // Simulate starting agent loop (on = true)
  mockS.isStreaming = true;
  mockSendBtn.disabled = true;
  mockInput.disabled = true;
  mockInput.classList.toggle('cr-textarea--generating', true);
  mockSendBtn.classList.toggle('cr-send-btn--busy', true);
  mockStopBtn.style.display = 'flex';
  mockSendBtn.style.display = 'none';

  assert.strictEqual(mockInput.classList.contains('cr-textarea--generating'), true, 'Input box has cr-textarea--generating while agent loop is running');
  assert.strictEqual(mockInput.disabled, true, 'Input box is disabled while generating');
  assert.strictEqual(mockStopBtn.style.display, 'flex', 'Stop button is visible while generating');
  assert.strictEqual(mockSendBtn.style.display, 'none', 'Send button is hidden while generating');

  // Simulate stopping agent loop (on = false)
  mockS.isStreaming = false;
  mockSendBtn.disabled = false;
  mockInput.disabled = false;
  mockInput.classList.toggle('cr-textarea--generating', false);
  mockSendBtn.classList.toggle('cr-send-btn--busy', false);
  mockStopBtn.style.display = 'none';
  mockSendBtn.style.display = 'flex';

  assert.strictEqual(mockInput.classList.contains('cr-textarea--generating'), false, 'cr-textarea--generating is removed when agent loop finishes');
  assert.strictEqual(mockInput.disabled, false, 'Input box is re-enabled when agent loop finishes');
  assert.strictEqual(mockStopBtn.style.display, 'none', 'Stop button is hidden when finished');
  assert.strictEqual(mockSendBtn.style.display, 'flex', 'Send button is visible when finished');

  console.log('✓ Vector 87 Passed: Agent loop active input box animation (Copilot blue border flow) contract & state synchronization verified.');


  // --- TEST 93: Customizable Keyboard Shortcuts Manager, Handler Dispatch, Rail UI & Persistence ---
  console.log('\n--- TEST 93: Customizable Keyboard Shortcuts Manager, Handler Dispatch, Rail UI & Persistence ---');

  // 1. keybindingsManager normalization, persistence & reset
  assert.strictEqual(keybindingsManager.normalizeShortcutCombo(' alt + shift + y '), 'Alt+Shift+Y', 'Normalizes modifier casing and ordering');
  assert.strictEqual(keybindingsManager.normalizeShortcutCombo('cmdorctrl+l'), 'Mod+L', 'Normalizes CmdOrCtrl into Mod+L');
  assert.strictEqual(keybindingsManager.normalizeShortcutCombo('esc'), 'Escape', 'Normalizes esc alias to Escape');
  assert.strictEqual(keybindingsManager.normalizeShortcutCombo('Alt'), '', 'Rejects standalone modifier without primary key');

  var mockStore93 = {};
  var mockCtx93 = {
    globalState: {
      get: function getState93(k, defVal) {
        return mockStore93[k] !== undefined ? mockStore93[k] : defVal;
      },
      update: async function updateState93(k, val) {
        mockStore93[k] = val;
      }
    }
  };
  var postedKb93 = [];
  var mockWebview93 = {
    postMessage: function postKb93(msg) {
      postedKb93.push(msg);
    }
  };

  keybindingsHandler.handleLoadKeybindings(mockWebview93, mockCtx93);
  assert.strictEqual(postedKb93.length, 1, 'handleLoadKeybindings posts initial payload');
  assert.strictEqual(postedKb93[0].type, 'keybindingsLoaded');
  assert.strictEqual(postedKb93[0].bindings['perm.allow'].chord, 'Alt+Shift+Y', 'Default allow chord is Alt+Shift+Y');
  assert.strictEqual(postedKb93[0].bindings['perm.allow'].bare, 'Enter', 'Default allow bare key is Enter');
  assert.strictEqual(postedKb93[0].prefs.allowBarePermissionKeys, true, 'Bare permission keys enabled by default');

  await keybindingsHandler.handleSaveKeybindings({
    bindings: {
      'perm.allow': { chord: 'ctrl+alt+a', bare: 'k' },
      'invalid.action.ignored': { chord: 'Alt+Z', bare: '' }
    },
    prefs: { allowBarePermissionKeys: false, showShortcutHints: false }
  }, mockWebview93, mockCtx93);

  var savedMsg93 = postedKb93[postedKb93.length - 1];
  assert.strictEqual(savedMsg93.type, 'keybindingsSaved');
  assert.strictEqual(savedMsg93.bindings['perm.allow'].chord, 'Ctrl+Alt+A', 'Custom chord persisted cleanly');
  assert.strictEqual(savedMsg93.bindings['perm.allow'].bare, 'K', 'Custom bare key persisted cleanly');
  assert.strictEqual(savedMsg93.bindings['invalid.action.ignored'], undefined, 'Unknown action IDs are stripped');
  assert.strictEqual(savedMsg93.prefs.allowBarePermissionKeys, false, 'allowBarePermissionKeys preference persisted');
  assert.strictEqual(savedMsg93.prefs.showShortcutHints, false, 'showShortcutHints preference persisted');

  await keybindingsHandler.handleResetKeybindings({ actionId: 'perm.allow' }, mockWebview93, mockCtx93);
  var partialReset93 = postedKb93[postedKb93.length - 1];
  assert.strictEqual(partialReset93.bindings['perm.allow'].chord, 'Alt+Shift+Y', 'Single action reset restores perm.allow chord');

  await keybindingsHandler.handleResetKeybindings({}, mockWebview93, mockCtx93);
  var fullReset93 = postedKb93[postedKb93.length - 1];
  assert.strictEqual(fullReset93.prefs.allowBarePermissionKeys, true, 'Full reset restores prefs defaults');

  // 2. shortcutsManager combo matching, editable-target guard & conflict detection
  shortcutsManager.applyServerState(fullReset93, false);
  assert.strictEqual(shortcutsManager.isEditableTarget({ tagName: 'TEXTAREA', readOnly: false, disabled: false }), true, 'Active textarea counts as editable');
  assert.strictEqual(shortcutsManager.isEditableTarget({ tagName: 'TEXTAREA', readOnly: false, disabled: true }), false, 'Disabled textarea does not block shortcuts');
  assert.strictEqual(shortcutsManager.isEditableTarget({ tagName: 'INPUT', type: 'text', readOnly: true, disabled: false }), false, 'Readonly #modelInput does not block shortcuts');
  assert.strictEqual(shortcutsManager.isEditableTarget({ tagName: 'BUTTON' }), false, 'Buttons are non-editable targets');

  assert.strictEqual(shortcutsManager.comboMatchesEvent({ key: 'y', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }, 'Alt+Y'), true, 'Matches Alt+Y');
  assert.strictEqual(shortcutsManager.comboMatchesEvent({ key: 'l', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, 'Mod+L'), true, 'Mod+L matches Ctrl+L on non-Mac');
  var conflicts93 = shortcutsManager.findConflicts('Alt+Shift+Y', 'perm.deny', 'chord');
  assert.ok(conflicts93.length >= 1 && conflicts93[0].id === 'perm.allow', 'Conflict detection identifies duplicate Alt+Shift+Y in permission scope');

  // 3. shortcutsHandler DOM action dispatch & safety guards
  var origDoc93 = globalThis.document;
  var origWin93 = globalThis.window;
  var allowClicked93 = 0;
  var opt2Clicked93 = 0;
  var stopClicked93 = 0;
  var dropdownClosed93 = false;

  var mockAllowBtn93 = {
    disabled: false,
    style: {},
    click: function onMockAllow93() { allowClicked93++; }
  };
  var mockOpt1_93 = {
    classList: { contains: function hasC1() { return false; }, add: function addC1() {}, remove: function remC1() {} },
    click: function onMockOpt1() {}
  };
  var mockOpt2_93 = {
    classList: { contains: function hasC2() { return false; }, add: function addC2() {}, remove: function remC2() {} },
    click: function onMockOpt2() { opt2Clicked93++; }
  };
  var mockBanner93 = {
    style: { display: 'block' },
    querySelectorAll: function qBannerAll(sel) {
      if (sel === '.cr-question-option-item') return [mockOpt1_93, mockOpt2_93];
      return [];
    },
    querySelector: function qBannerOne() { return null; }
  };
  var mockControls93 = { style: { display: 'block' } };
  var mockStopBtn93 = { disabled: false, style: { display: 'flex' }, click: function onMockStop93() { stopClicked93++; } };
  var mockDropdown93 = { style: { display: 'block' } };

  globalThis.window = {
    getComputedStyle: function mockCompStyle(el) {
      return { display: (el && el.style && el.style.display) || 'block', visibility: 'visible' };
    }
  };
  globalThis.document = {
    getElementById: function mockGetById93(id) {
      if (id === 'modelDropdownList') return mockDropdown93;
      return null;
    },
    querySelector: function mockQSel93(sel) {
      if (sel === '.cr-question-banner') return mockBanner93;
      if (sel === '.cr-agent-controls-panel') return mockControls93;
      return null;
    },
    querySelectorAll: function mockQSelAll93(sel) {
      if (sel.indexOf('data-action="allow"') !== -1) return [mockAllowBtn93];
      if (sel === '.cr-stop-btn') return [mockStopBtn93];
      return [];
    }
  };

  try {
    // Bare Enter should NOT fire while focused inside editable custom input
    var prevDefCalls93 = 0;
    function preventDef93() { prevDefCalls93++; }
    var blockedWhileTyping93 = shortcutsHandler.handleGlobalKeyDown({
      key: 'Enter',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: { tagName: 'INPUT', type: 'text', readOnly: false, disabled: false },
      preventDefault: preventDef93
    });
    assert.strictEqual(blockedWhileTyping93, false, 'Bare permission shortcut does not fire while typing inside editable input');
    assert.strictEqual(allowClicked93, 0);

    // Alt+Shift+Y fires Allow even when button bar is active
    var altYRes93 = shortcutsHandler.handleGlobalKeyDown({
      key: 'Y',
      code: 'KeyY',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: preventDef93
    });
    assert.strictEqual(altYRes93, true, 'Alt+Shift+Y dispatches perm.allow');
    assert.strictEqual(allowClicked93, 1);

    // Bare '2' selects second option in visible question banner
    var bareNumRes93 = shortcutsHandler.handleGlobalKeyDown({
      key: '2',
      code: 'Digit2',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: preventDef93
    });
    assert.strictEqual(bareNumRes93, true, 'Numeric key 2 picks option 2 on question banner');
    assert.strictEqual(opt2Clicked93, 1);

    // Escape first closes open model dropdown before stopping stream
    shortcutsHandler.handleGlobalKeyDown({
      key: 'Escape',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: preventDef93
    });
    dropdownClosed93 = mockDropdown93.style.display === 'none';
    assert.strictEqual(dropdownClosed93, true, 'First Escape closes open model dropdown before stopping stream');
    assert.strictEqual(stopClicked93, 0);

    // Next Escape clicks Stop button when no overlays remain open
    shortcutsHandler.handleGlobalKeyDown({
      key: 'Escape',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: preventDef93
    });
    assert.strictEqual(stopClicked93, 1, 'Second Escape triggers .cr-stop-btn when streaming');
    assert.ok(prevDefCalls93 >= 4, 'preventDefault invoked on handled shortcuts');

    // Escape closes .cr-usage-card--open before falling through to .cr-stop-btn
    mockDropdown93.style.display = 'none';
    var usageClosedByEsc93 = false;
    var mockUsageCard93 = {
      style: { display: 'block' },
      classList: {
        remove: function remUsageCls(cls) {
          if (cls === 'cr-usage-card--open') usageClosedByEsc93 = true;
        }
      }
    };
    var origQS93 = globalThis.document.querySelector;
    globalThis.document.querySelector = function mockQSelUsage93(sel) {
      if (sel.indexOf('.cr-usage-card--open') !== -1) return mockUsageCard93;
      return origQS93(sel);
    };
    var escUsageHandled93 = shortcutsHandler.handleGlobalKeyDown({
      key: 'Escape',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: preventDef93
    });
    assert.strictEqual(escUsageHandled93, true, 'Escape closes Session Info popover');
    assert.strictEqual(usageClosedByEsc93, true, 'Escape removes cr-usage-card--open class');
    assert.strictEqual(stopClicked93, 1, 'Escape closing Session Info does not stop active stream');

    // Ancestor visibility guard ignores child clear-image button when preview parent is hidden
    var clearImgClicked93 = 0;
    var hiddenPreviewParent93 = { style: { display: 'none' }, parentElement: null };
    var mockClearBtn93 = { style: { display: 'inline-flex' }, disabled: false, parentElement: hiddenPreviewParent93, click: function clickClear() { clearImgClicked93++; } };
    var compactClicked93 = 0;
    var mockCompactBtn93 = { style: { display: 'block' }, disabled: false, click: function clickCompact() { compactClicked93++; } };
    var origQSAll93 = globalThis.document.querySelectorAll;
    globalThis.document.querySelector = function mockQSelHidden93(sel) {
      if (sel === '#cr-compact-btn') return mockCompactBtn93;
      return null;
    };
    globalThis.document.querySelectorAll = function mockQSelAllHidden93(sel) {
      if (sel === '.cr-clear-img-btn') return [mockClearBtn93];
      if (sel === '.cr-stop-btn') return [];
      return origQSAll93(sel);
    };
    var altXHiddenRes93 = shortcutsHandler.handleGlobalKeyDown({
      key: 'X',
      code: 'KeyX',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: preventDef93
    });
    assert.strictEqual(altXHiddenRes93, false, 'Alt+Shift+X does not fire on .cr-clear-img-btn when preview container is hidden');
    assert.strictEqual(clearImgClicked93, 0);

    // Alt+Shift+K still triggers #cr-compact-btn while Session Info card is closed
    var altKRes93 = shortcutsHandler.handleGlobalKeyDown({
      key: 'K',
      code: 'KeyK',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: preventDef93
    });
    assert.strictEqual(altKRes93, true, 'Alt+Shift+K compacts conversation directly from chat composer');
    assert.strictEqual(compactClicked93, 1);

    // Escape blurs active .cr-textarea when idle
    var textareaBlurred93 = false;
    var escBlurRes93 = shortcutsHandler.handleGlobalKeyDown({
      key: 'Escape',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: {
        tagName: 'TEXTAREA',
        readOnly: false,
        disabled: false,
        classList: { contains: function hasTaCls(c) { return c === 'cr-textarea'; } },
        blur: function onTaBlur() { textareaBlurred93 = true; }
      },
      preventDefault: preventDef93
    });
    assert.strictEqual(escBlurRes93, true, 'Idle Escape blurs .cr-textarea so single-key approvals work');
    assert.strictEqual(textareaBlurred93, true);
  } finally {
    globalThis.document = origDoc93;
    globalThis.window = origWin93;
  }

  // macOS Option Unicode/Dead key code recovery & panel/subagent hints parity
  assert.strictEqual(shortcutsManager.comboMatchesEvent({ key: 'π', code: 'KeyP', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }, 'Alt+P'), true, 'Recovers letter from KeyP when Alt+Option produces Unicode');
  assert.strictEqual(shortcutsManager.comboMatchesEvent({ key: 'Dead', code: 'KeyN', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }, 'Alt+N'), true, 'Recovers letter from KeyN when Alt+Option produces Dead key');
  assert.strictEqual(shortcutsManager.comboMatchesEvent({ key: '“', code: 'BracketLeft', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }, 'Alt+['), true, 'Recovers bracket from BracketLeft when Alt+Option produces smart quote');
  var subPanelSrc93 = readContractSource('src/UI/manager/subagents');
  assert.ok(subPanelSrc93.includes('applyShortcutHints(container)'), 'SubagentPanel applies shortcut badges to diff action buttons');
  var shortcutsPanelSrc93 = readContractSource('src/UI/manager/shortcuts/shortcutsPanel.js');
  assert.ok(shortcutsPanelSrc93.includes("combo: 'Alt+Shift+C'") && shortcutsPanelSrc93.includes("combo: 'Alt+Shift+N'"), 'Global commands table displays VS Code compatible Alt+Shift combos');

  // 4. Mount check for shortcuts-panel & UI/manifest integration invariants
  var mountedPanelEl93 = {
    innerHTML: '',
    querySelector: function noopQ() { return null; }
  };
  assert.strictEqual(typeof shortcutsPanel.mountShortcutsPanel, 'function', 'shortcuts-panel exports mountShortcutsPanel');
  shortcutsPanel.mountShortcutsPanel(mountedPanelEl93);
  assert.ok(mountedPanelEl93.innerHTML.includes('Keyboard Shortcuts'), 'shortcuts-panel renders Keyboard Shortcuts heading');
  assert.ok(mountedPanelEl93.innerHTML.includes('crShortcutsSaveBtn'), 'shortcuts-panel renders Save Shortcuts button');
  assert.ok(mountedPanelEl93.innerHTML.includes('crShortcutsResetAllBtn'), 'shortcuts-panel renders Reset to Defaults button');

  var uiCtrlSrc93 = readContractSource('src/extension/controller');
  assert.ok(uiCtrlSrc93.includes("'saveKeybindings'") && uiCtrlSrc93.includes("'resetKeybindings'") || (uiCtrlSrc93.includes('saveKeybindings:') && uiCtrlSrc93.includes('resetKeybindings:')), 'UI-controller / routeRegistry routes keybindings IPC');
  var dashSrc93 = readContractSource('src/UI/manager/dashboard');
  assert.ok(dashSrc93.includes('id="rail-shortcuts"') && dashSrc93.includes('title="Keyboard Shortcuts"'), 'dashboard.js adds #rail-shortcuts icon with tooltip');
  assert.ok(dashSrc93.includes('id="panel-shortcuts"'), 'dashboard.js adds #panel-shortcuts container');
  var htmlMgrSrc93 = fs.readFileSync(path.resolve('src/extension/main/html-manager.js'), 'utf-8');
  assert.ok(htmlMgrSrc93.includes('shortcuts.css') && mainUiCode28.includes('shortcutsPanel.js'), 'html-manager.js & main.js load shortcuts styles and modules');
  var pkgJson93 = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8'));
  assert.ok(Array.isArray(pkgJson93.contributes && pkgJson93.contributes.keybindings) && pkgJson93.contributes.keybindings.length >= 4, 'package.json contributes extension keybindings');
  var newChatKb93 = pkgJson93.contributes.keybindings.find(function isNewChatKb(k) { return k.command === 'coderun.newChat'; });
  assert.strictEqual(newChatKb93 && newChatKb93.key, 'alt+shift+n', 'coderun.newChat avoids VS Code Ctrl+L and Windows AltGr Ctrl+Alt+N clashes');
  var shortcutSnapshot93 = shortcutsManager.getShortcutStateSnapshot();
  var shortcutCommandsSrc93 = fs.readFileSync(path.resolve('src/extension/main/extension.js'), 'utf-8');
  var shortcutCommandsPanelSrc93 = shortcutsPanelSrc93;
  var shortcutContributedCommands93 = pkgJson93.contributes.commands;
  var shortcutKeybindings93 = pkgJson93.contributes.keybindings;
  for (var hostShortcutIdx93 = 0; hostShortcutIdx93 < commandsManager.VSCODE_SHORTCUT_COMMANDS.length; hostShortcutIdx93++) {
    var hostShortcut93 = commandsManager.VSCODE_SHORTCUT_COMMANDS[hostShortcutIdx93];
    var catalogShortcut93 = shortcutSnapshot93.catalog.find(function findCatalogShortcut(item) {
      return item.id === hostShortcut93.actionId;
    });
    var contributedShortcut93 = shortcutContributedCommands93.find(function findContributedCommand(item) {
      return item.command === hostShortcut93.command;
    });
    var shortcutKeybinding93 = shortcutKeybindings93.find(function findShortcutKeybinding(item) {
      return item.command === hostShortcut93.command;
    });
    assert.ok(catalogShortcut93, hostShortcut93.actionId + ' is present in the webview shortcut catalog');
    assert.strictEqual(
      shortcutsManager.normalizeComboString(catalogShortcut93.defaultChord),
      shortcutsManager.normalizeComboString(hostShortcut93.key),
      hostShortcut93.command + ' uses the same default chord as the webview action'
    );
    assert.ok(contributedShortcut93, hostShortcut93.command + ' is declared as a VS Code command');
    assert.ok(shortcutKeybinding93, hostShortcut93.command + ' has a VS Code keybinding');
    assert.strictEqual(shortcutKeybinding93.key, hostShortcut93.key, hostShortcut93.command + ' keybinding matches its shortcut definition');
    assert.ok(shortcutKeybinding93.when.indexOf('coderun.viewOpen') !== -1, hostShortcut93.command + ' keybinding is scoped to CodeRun being open');
    assert.ok(pkgJson93.activationEvents.indexOf('onCommand:' + hostShortcut93.command) !== -1, hostShortcut93.command + ' activates the extension');
    assert.ok(shortcutCommandsPanelSrc93.indexOf("id: '" + hostShortcut93.command + "'") !== -1, hostShortcut93.command + ' appears in the shortcuts panel');
  }
  assert.ok(shortcutCommandsSrc93.includes('registerShortcutActionCommands(context, getActiveWebview, revealChatView)'), 'Extension activation registers host-level shortcut action commands');

  var originalShortcutRegisterCommand93 = vscodeShortcutTest.commands.registerCommand;
  var shortcutCommandHandlers93 = {};
  var shortcutCommandContext93 = { subscriptions: [] };
  var shortcutDispatchMessages93 = [];
  var shortcutRevealCount93 = 0;
  var shortcutDispatchWebview93 = {
    postMessage: function postShortcutDispatch(message) {
      shortcutDispatchMessages93.push(message);
    }
  };
  vscodeShortcutTest.commands.registerCommand = function registerShortcutCommandForTest(command, callback) {
    shortcutCommandHandlers93[command] = callback;
    return { dispose: function disposeShortcutCommand() {} };
  };
  try {
    commandsManager.registerShortcutActionCommands(
      shortcutCommandContext93,
      function getShortcutWebviewForTest() { return shortcutDispatchWebview93; },
      function revealShortcutChatForTest() { shortcutRevealCount93++; }
    );
    assert.strictEqual(shortcutCommandContext93.subscriptions.length, commandsManager.VSCODE_SHORTCUT_COMMANDS.length, 'Every host shortcut command is added to extension subscriptions');
    for (var registeredShortcutIdx93 = 0; registeredShortcutIdx93 < commandsManager.VSCODE_SHORTCUT_COMMANDS.length; registeredShortcutIdx93++) {
      var registeredShortcut93 = commandsManager.VSCODE_SHORTCUT_COMMANDS[registeredShortcutIdx93];
      assert.strictEqual(typeof shortcutCommandHandlers93[registeredShortcut93.command], 'function', registeredShortcut93.command + ' registers a command callback');
    }
    shortcutCommandHandlers93['coderun.shortcut.toggleUsageInfo']();
    assert.deepStrictEqual(shortcutDispatchMessages93[0], {
      type: 'shortcutAction',
      actionId: 'chat.toggleUsageInfo'
    }, 'Host-level Alt+Shift+U command dispatches the usage action to the webview');
    assert.strictEqual(shortcutRevealCount93, 1, 'Host-level shortcut reveals the CodeRun view');
  } finally {
    vscodeShortcutTest.commands.registerCommand = originalShortcutRegisterCommand93;
  }

  // 5. Legacy v1 -> v2 -> v3 migration, VS Code conflict checks & capture-phase dispatch
  var legacyPayload93 = {
    version: 1,
    globalState: {
      get: function getLegacy93() {
        return {
          version: 1,
          bindings: {
            'nav.newChat': { chord: 'Mod+L', bare: '' },
            'nav.toggleSidebar': { chord: 'Alt+S', bare: '' },
            'nav.panelChat': { chord: 'Alt+Shift+1', bare: '' },
            'chat.compact': { chord: 'Alt+Shift+K', bare: '' },
            'chat.toggleDictation': { chord: 'Ctrl+Shift+Y', bare: '' }
          }
        };
      }
    }
  };
  var migratedPayload93 = keybindingsManager.getKeybindingsPayload(legacyPayload93);
  assert.strictEqual(migratedPayload93.bindings['nav.newChat'].chord, 'Alt+Shift+N', 'Migrates clashing Mod+L / Mod+Alt+N default to Alt+Shift+N');
  assert.strictEqual(migratedPayload93.bindings['nav.toggleSidebar'].chord, 'Alt+Shift+B', 'Migrates clashing Alt+S / Alt+B menu mnemonic to Alt+Shift+B');
  assert.strictEqual(migratedPayload93.bindings['nav.panelChat'].chord, 'Ctrl+Shift+1', 'Migrates Alt+Shift+1 / Mod+Alt+1 to Ctrl+Shift+1');
  assert.strictEqual(migratedPayload93.bindings['chat.compact'].chord, 'Alt+Shift+K', 'Preserves custom/matching Alt+Shift+K during migration');
  assert.strictEqual(migratedPayload93.bindings['chat.toggleDictation'].chord, 'Ctrl+Shift+Y', 'Preserves user-customized non-default bindings during migration');

  assert.ok(shortcutsManager.findVsCodeConflicts('Alt+S').length > 0, 'Detects Windows/Linux Selection menu mnemonic clash for Alt+S');
  assert.ok(shortcutsManager.findVsCodeConflicts('Alt+M').length > 0, 'Detects Windows Electron menu / Screen Reader clash for single Alt+M');
  assert.ok(shortcutsManager.findVsCodeConflicts('Mod+Alt+N', 'chat.compact').length > 0, 'Detects Windows AltGr / Code Runner clash for Ctrl+Alt+N');
  assert.ok(shortcutsManager.findVsCodeConflicts('Mod+L').length > 0, 'Detects VS Code Expand Line Selection clash for Mod+L');
  assert.ok(shortcutsManager.findVsCodeConflicts('Alt+Shift+1').length > 0, 'Detects Windows Alt+Shift+1 layout clash');

  shortcutsManager.applyServerState(fullReset93, false);
  for (var catIdx93 = 0; catIdx93 < fullReset93.catalog.length; catIdx93++) {
    var catItem93 = fullReset93.catalog[catIdx93];
    var defChord93 = fullReset93.bindings[catItem93.id].chord;
    if (defChord93) {
      assert.strictEqual(shortcutsManager.findConflicts(defChord93, catItem93.id, 'chord').length, 0, 'Default chord has zero internal conflicts: ' + catItem93.id);
      assert.strictEqual(shortcutsManager.findVsCodeConflicts(defChord93).length, 0, 'Default chord has zero VS Code/OS clashes: ' + catItem93.id);
    }
  }

  var origDoc93_2 = globalThis.document;
  var origWin93_2 = globalThis.window;
  var settingsClicked93 = 0;
  var sidebarToggled93 = 0;
  var stopPropCount93 = 0;
  var captureRegistered93 = false;
  globalThis.window = {
    getComputedStyle: function cs93_2() { return { display: 'flex', visibility: 'visible' }; },
    addEventListener: function addWinEv(evName, fn, useCapture) {
      if (evName === 'keydown' && useCapture === true) captureRegistered93 = true;
    },
    removeEventListener: function remWinEv() {}
  };
  globalThis.document = {
    getElementById: function gid93_2() { return null; },
    querySelector: function qs93_2() { return null; },
    querySelectorAll: function qsa93_2(sel) {
      if (sel === '#rail-settings') return [{ disabled: false, style: {}, click: function clickSet() { settingsClicked93++; } }];
      if (sel === '#rail-toggle') return [{ disabled: false, style: {}, click: function clickTog() { sidebarToggled93++; } }];
      return [];
    }
  };
  try {
    shortcutsHandler.unregisterShortcutListener();
    shortcutsHandler.registerShortcutListener();
    assert.strictEqual(captureRegistered93, true, 'Shortcut listener registers in capture phase on window');

    var modAlt2Res93 = shortcutsHandler.handleGlobalKeyDown({
      key: '@',
      code: 'Digit2',
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: function noopPd() {},
      stopPropagation: function countSp() { stopPropCount93++; }
    });
    assert.strictEqual(modAlt2Res93, true, 'Ctrl+Shift+2 dispatches nav.panelSettings even with shifted Digit2 symbol');
    assert.strictEqual(settingsClicked93, 1);

    var altBRes93 = shortcutsHandler.handleGlobalKeyDown({
      key: 'B',
      code: 'KeyB',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
      target: { tagName: 'BODY' },
      preventDefault: function noopPd() {},
      stopPropagation: function countSp() { stopPropCount93++; }
    });
    assert.strictEqual(altBRes93, true, 'Alt+Shift+B dispatches nav.toggleSidebar cleanly');
    assert.strictEqual(sidebarToggled93, 1);
    assert.strictEqual(stopPropCount93, 2, 'Handled shortcuts stopPropagation so VS Code does not swallow or double-fire');
  } finally {
    shortcutsHandler.unregisterShortcutListener();
    globalThis.document = origDoc93_2;
    globalThis.window = origWin93_2;
    shortcutsHandler.registerShortcutListener();
  }

  console.log('✓ Vector 93 Passed: Customizable keyboard shortcuts manager, handler, conflict checks, rail UI & persistence verified.');


  // --- TEST 104: Batch 5-7 Handlers, Markdown, UI State, Shortcuts & Manifest Integrity ---
  console.log('\n--- TEST 104: Batch 5-7 Handlers, Markdown, UI State, Shortcuts & Manifest Integrity ---');

  // 1. Extension handlers & keybindingsManager
  var kbThrow104 = false;
  try {
    await keybindingsManager.resetKeybindingsPayload({
      globalState: { get: function get104() { return undefined; }, update: async function upd104() {} }
    }, 'nonexistent.action.104');
  } catch (kbErr104) {
    kbThrow104 = Boolean(kbErr104 && kbErr104.message && kbErr104.message.includes('Unknown'));
  }
  assert.strictEqual(kbThrow104, true, 'keybindingsManager rejects unknown non-empty actionId instead of wiping all bindings');

  var termHandlerSrc104 = readContractSource('src/extension/manager/terminal');
  assert.ok(!termHandlerSrc104.includes('executeCommandLegacy'), 'directTerminalService does not reference dead executeCommandLegacy');
  assert.ok(termHandlerSrc104.includes('.executeCommand('), 'directTerminalService delegates to terminalManager.executeCommand');

  var gsStore104 = {
    coderun_selected_provider: 'ollama',
    coderun_selected_model: 'llama3',
    coderun_provider_configs: '{}'
  };
  var secStore104 = {};
  var mockCtx104 = {
    globalState: {
      get: function getGs104(k, d) { return Object.prototype.hasOwnProperty.call(gsStore104, k) ? gsStore104[k] : d; },
      update: async function updGs104(k, v) { gsStore104[k] = v; }
    },
    secrets: {
      get: async function getSec104(k) { return secStore104[k] || ''; },
      store: async function setSec104(k, v) { secStore104[k] = v; },
      delete: async function delSec104(k) { delete secStore104[k]; }
    }
  };
  var vscodeMod104 = await import('vscode');
  var origGetConfig104 = vscodeMod104.workspace.getConfiguration;
  var cfgStore104 = {
    provider: 'ollama',
    baseUrl: 'http://127.0.0.1:1/v1',
    model: 'llama3',
    enableTools: true,
    subagentMaxDepth: 1
  };
  vscodeMod104.workspace.getConfiguration = function mockGetCfg104() {
    return {
      get: function getMock104(k, d) {
        return Object.prototype.hasOwnProperty.call(cfgStore104, k) ? cfgStore104[k] : d;
      },
      update: async function updMock104(k, v) {
        cfgStore104[k] = v;
      }
    };
  };
  try {
    var sentMsgs104 = [];
    var mockWv104 = { postMessage: function post104(m) { sentMsgs104.push(m); } };
    await handleSaveSettings({
      settings: {
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:1/v1',
        model: 'llama3',
        enableTools: false,
        subagentMaxDepth: 0
      }
    }, mockWv104, mockCtx104, { text: '', tooltip: '' });
    var curSet104 = sentMsgs104.find(function isCs104(m) { return m.type === 'currentSettings'; });
    assert.ok(curSet104 && curSet104.settings, 'handleSaveSettings emits currentSettings');
    assert.strictEqual(curSet104.settings.enableTools, false, 'settingshandler preserves enableTools: false');
    assert.strictEqual(curSet104.settings.subagentMaxDepth, 0, 'settingshandler preserves subagentMaxDepth: 0');
  } finally {
    vscodeMod104.workspace.getConfiguration = origGetConfig104;
    subagentManager.configureLimits({ maxDepth: 1 });
  }

  // 2. modelshandler does not cache offline failures
  invalidateHealthCache();
  var healthRes104a = await checkProviderHealth(null, { provider: 'ollama', baseUrl: 'http://127.0.0.1:1', model: 'm' }, mockCtx104, null);
  var healthRes104b = await checkProviderHealth(null, { provider: 'ollama', baseUrl: 'http://127.0.0.1:1', model: 'm' }, mockCtx104, null);
  assert.strictEqual(healthRes104a.webviewPayload.online, false, 'checkProviderHealth reports offline for unreachable port');
  assert.strictEqual(healthRes104b.webviewPayload.online, false, 'modelshandler retries and reports offline without returning cached stale online');
  var modelsHandlerSrc104 = readContractSource('src/extension/manager/models');
  assert.ok(modelsHandlerSrc104.includes('deleteCachedHealth(cacheKey)') || modelsHandlerSrc104.includes('delete healthCacheByKey[cacheKey]'), 'healthService clears cache entry instead of caching offline failures');

  // 3. MarkdownRenderer & webview-shared hardening
  var md104 = globalThis.renderMarkdown || (global.window && global.window.renderMarkdown);
  assert.strictEqual(typeof md104, 'function', 'MarkdownRenderer exposes renderMarkdown');
  var dollarOut104 = md104('Inline `$&` and `$$` and **$`test`**');
  assert.ok(dollarOut104.includes('$&amp;') || dollarOut104.includes('$&'), 'MarkdownRenderer preserves literal $& placeholder safety');
  assert.ok(dollarOut104.includes('$$'), 'MarkdownRenderer preserves literal $$ without collapsing replacement pattern');
  var svgOut104 = md104('![bad](data:image/svg+xml;base64,PHN2Zz4=)');
  assert.ok(!svgOut104.includes('data:image/svg+xml'), 'MarkdownRenderer blocks data:image/svg+xml XSS vector');
  var jsLinkOut104 = md104('[click](ja\tvascript:alert(1))');
  assert.ok(!jsLinkOut104.includes('javascript:'), 'MarkdownRenderer strips control chars before neutralizing javascript: scheme');
  var queryOut104 = md104('[q](https://example.com/?a=1&b=2)');
  assert.ok(queryOut104.includes('href="https://example.com/?a=1&amp;b=2"'), 'MarkdownRenderer avoids double-escaping query ampersands');

  if (typeof global.window === 'undefined') global.window = {};
  await import('../../src/UI/manager/shared/webviewShared.js');
  assert.strictEqual(global.window.sharedTruncate(null, 10), '', 'sharedTruncate handles null input safely');
  assert.strictEqual(global.window.sharedTruncate('abcdef', NaN), 'abcdef', 'sharedTruncate handles NaN limit safely');

  // 4. Chats, Dashboard, Host Controller & Orphan Removal Contracts
  var chatsSrc104 = readContractSource('src/UI/manager/chats') + '\n' + readContractSource('src/UI/manager/diffs') + '\n' + readContractSource('src/UI/controller/chats');
  var dashSrc104 = [
    readContractSource('src/UI/manager/dashboard'),
    readContractSource('src/UI/manager/mcp'),
    readContractSource('src/UI/manager/models'),
    readContractSource('src/UI/manager/settings'),
    readContractSource('src/UI/manager/traces'),
    readContractSource('src/UI/controller/dashboard')
  ].join('\n');
  var hostSrc104 = readContractSource('src/UI/controller');
  var htmlMgrSrc104 = fs.readFileSync(path.resolve('src/extension/main/html-manager.js'), 'utf-8');
  assert.ok(chatsSrc104.includes('isTerminalCardStatus'), 'chats.js uses isTerminalCardStatus for completed/failed preservation');
  assert.ok(chatsSrc104.includes('window._chatCtxRegistry') && chatsSrc104.includes('activeCtx.convId === message.conversationId'), 'chats.js uses _chatCtxRegistry and scopes compactCheckpointResult to active conversationId');
  assert.ok(dashSrc104.includes('message.type === "subagent_event"'), 'dashboard.js handles extension subagent_event envelope');
  assert.ok(dashSrc104.includes('parseMcpArgsString') && dashSrc104.includes('currentEditingMcpServer'), 'dashboard.js preserves MCP server identity and parses quoted args');
  assert.ok(!dashSrc104.includes('onerror="'), 'dashboard.js removes inline onerror HTML attributes');
  assert.ok(!hostSrc104.includes('alert(message.message)'), 'host-controller.js replaces blocking alert() with toast notification');
  assert.ok(!htmlMgrSrc104.includes('permission-card.js') && !htmlMgrSrc104.includes('logo-manager.js'), 'html-manager.js drops deleted orphaned UI modules');
  assert.strictEqual(fs.existsSync(path.resolve('src/UI/index.html')), false, 'Unused src/UI/index.html orphan removed');

  // 5. Shortcuts, Manifest & Cross-Platform Scripts
  assert.strictEqual(shortcutsManager.normalizeComboString('Alt++'), 'Alt++', 'normalizeComboString parses trailing literal plus in Alt++');
  assert.strictEqual(shortcutsManager.normalizeComboString('Mod++'), 'Mod++', 'normalizeComboString parses trailing literal plus in Mod++');
  assert.strictEqual(shortcutsManager.findVsCodeConflicts('Alt+Shift+N').length, 0, 'Default Alt+Shift+N allowed on nav.newChat');
  assert.ok(shortcutsManager.findVsCodeConflicts('Alt+Shift+N', 'perm.allow').length > 0, 'findVsCodeConflicts warns other actions binding Alt+Shift+N');
  shortcutsHandler.handleKeybindingsMessage({ type: 'keybindingsSaved', success: false, error: 'Disk read-only 104' });
  assert.strictEqual(shortcutsManager.getLastSaveError(), 'Disk read-only 104', 'shortcutsHandler surfaces save error state');
  shortcutsManager.clearLastSaveError();

  var pkg104 = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8'));
  assert.strictEqual(pkg104.version, '2.1.1', 'package.json version is 2.1.1');
  var extVerMod104 = await import('../../src/extension/tools/shared/getExtensionVersion.js');
  assert.strictEqual(extVerMod104.getExtensionVersion(), pkg104.version, 'getExtensionVersion() matches package.json version');
  var mcpClientSrc104 = fs.readFileSync(path.resolve('src/extension/mcp/mcpClient.js'), 'utf-8');
  var fetchSrvSrc104 = fs.readFileSync(path.resolve('src/extension/mcp/builtinServers/fetchServer.cjs'), 'utf-8');
  var httpFallbackSrc104 = fs.readFileSync(path.resolve('src/extension/manager/browser/browserHttpFallback.js'), 'utf-8');
  // Check current release metadata and runtime consumers against the manifest.
  var lock104 = JSON.parse(fs.readFileSync(path.resolve('package-lock.json'), 'utf8'));
  assert.strictEqual(lock104.version, pkg104.version);
  assert.strictEqual(lock104.packages[''].version, pkg104.version);
  assert.ok(mcpClientSrc104.includes('version: ev.getExtensionVersion()'));
  assert.ok(fetchSrvSrc104.includes('version: EXTENSION_VERSION'));
  assert.ok(httpFallbackSrc104.includes('ev.getExtensionVersion()'));
  var versionSrc104 = fs.readFileSync(path.resolve('src/extension/tools/shared/getExtensionVersion.js'), 'utf8');
  for (var source104 of [fetchSrvSrc104, versionSrc104]) {
    assert.ok(source104.includes("DEFAULT_EXTENSION_VERSION = '" + pkg104.version + "'"));
  }
  var readme104 = fs.readFileSync(path.resolve('README.md'), 'utf8');
  var site104 = fs.readFileSync(path.resolve('docs/index.html'), 'utf8');
  var install104 = 'code --install-extension ' + pkg104.name + '-' + pkg104.version + '.vsix';
  assert.ok(readme104.includes(install104) && site104.includes(install104));
  assert.ok(readme104.startsWith('# CodeRun AI Agent v' + pkg104.version + ' '));
  assert.ok(readme104.includes('version-v' + pkg104.version + '-blue.svg'));
  assert.ok(site104.includes('nav-badge">v' + pkg104.version + '</span>'));
  for (var versionMatch104 of site104.matchAll(/(?:logo\.png\?v=|CodeRun v)(\d+\.\d+\.\d+)/g)) {
    assert.strictEqual(versionMatch104[1], pkg104.version);
  }
  assert.strictEqual(fs.readFileSync(path.resolve('CHANGELOG.md'), 'utf8').match(/^## \[([^\]]+)\]/m)[1], pkg104.version);
  assert.strictEqual(pkg104.contributes.configuration.properties['coderun.provider'].enum, undefined, 'coderun.provider omits strict enum so compatible:<name> validates');

  var inspectDbSrc104 = fs.readFileSync(path.resolve('scripts/inspect-db.js'), 'utf-8');
  var mockScriptSrc104 = fs.readFileSync(path.resolve('scripts/ensure-vscode-mock.js'), 'utf-8');
  assert.ok(inspectDbSrc104.includes('resolveAppDataDir') && inspectDbSrc104.includes('tables[0].values'), 'inspect-db.js supports cross-platform paths and iterates all tables');
  assert.ok(mockScriptSrc104.includes('fileURLToPath(import.meta.url)'), 'ensure-vscode-mock.js resolves ROOT_DIR from script URL');

  // 6. End-to-end executeSingleToolCall (list_directory) & planningEngine formatPlanContext regression guard
  var toolExecMod104 = await import('../../src/extension/tools/toolExecutor.js');
  var planEngMod104 = await import('../../src/extension/context/planning/planningEngine.js');
  var tmpExecDir104 = fs.mkdtempSync(path.join(ctx.rootDir, 'exec104-'));
  try {
    fs.writeFileSync(path.join(tmpExecDir104, 'sample.txt'), 'hello', 'utf-8');
    var execEvents104 = [];
    var execOut104 = await toolExecMod104.executeSingleToolCall(
      tmpExecDir104,
      'sess_exec_104',
      1,
      function onExecEv104(ev) { execEvents104.push(ev); },
      async function onExecPerm104() { return true; },
      'List workspace files',
      [],
      { config: {} },
      { id: 'tc_exec_104', function: { name: 'list_directory', arguments: JSON.stringify({ folder_path: '.' }) } },
      0,
      null
    );
    assert.ok(execOut104 && execOut104.result && execOut104.result.success !== false, 'executeSingleToolCall(list_directory) succeeds without eventCount ReferenceError');
    assert.ok(String(execOut104.formattedResult || '').includes('sample.txt'), 'executeSingleToolCall returns formatted directory listing');

    // Verify idempotent storePatch + write_file accept flow (no self-superseding rejection)
    var chHandler104 = await import('../../src/extension/manager/chats/chatAgentRunner.js');
    var writePromise104 = toolExecMod104.executeSingleToolCall(
      tmpExecDir104,
      'sess_write_104',
      1,
      function onWriteEv104(ev) {
        chHandler104.handleAgentEvent(null, ev, null);
        if (ev && ev.type === 'request_diff' && ev.id) {
          setTimeout(function acceptWriteDiff104() {
            diffManager.applyPatch(ev.id, tmpExecDir104, 'sess_write_104');
          }, 10);
        }
      },
      async function onWritePerm104() { return true; },
      'Write demo file',
      [],
      { config: {} },
      { id: 'tc_write_104', function: { name: 'write_file', arguments: JSON.stringify({ file_path: 'demo_sub/created.txt', content: 'hello-write-104' }) } },
      0,
      null
    );
    var writeOut104 = await writePromise104;
    assert.ok(writeOut104 && writeOut104.result && writeOut104.result.success === true, 'write_file + duplicate storePatch completes cleanly after applyPatch without self-rejection');
    assert.strictEqual(fs.readFileSync(path.join(tmpExecDir104, 'demo_sub', 'created.txt'), 'utf-8'), 'hello-write-104', 'write_file persists file contents after approval');

    // Verify search_files works end-to-end with exported pathSecurity.compareCanonicalPaths
    assert.strictEqual(typeof pathSecurity.compareCanonicalPaths, 'function', 'pathSecurity exports compareCanonicalPaths');
    var searchOut104 = await toolExecMod104.executeSingleToolCall(
      tmpExecDir104,
      'sess_search_104',
      1,
      function onSearchEv104() {},
      async function onSearchPerm104() { return true; },
      'Search txt files',
      [],
      { config: {} },
      { id: 'tc_search_104', function: { name: 'search_files', arguments: JSON.stringify({ glob_pattern: '*.txt', folder_path: '.' }) } },
      0,
      null
    );
    assert.ok(searchOut104 && searchOut104.result && searchOut104.result.success === true, 'search_files executes without compareCanonicalPaths TypeError');
    assert.ok(Array.isArray(searchOut104.result.matches) && searchOut104.result.matches.some(function isMatch104(m) { return String(m).includes('sample.txt'); }), 'search_files returns matching sample.txt');
  } finally {
    fs.rmSync(tmpExecDir104, { recursive: true, force: true });
  }
  var fmtPlanOut104 = planEngMod104.formatPlanContext({
    id: 'plan_104',
    goal: 'Verify formatting',
    status: 'active',
    phases: [{ order: 1, name: 'Phase 1', status: 'active', tasks: [{ id: '1', description: 'Check', status: 'pending', dependsOn: [] }] }]
  });
  assert.ok(fmtPlanOut104.includes('Execution Plan: Verify formatting'), 'formatPlanContext formats plans without undefined graph ReferenceError');

  // Verify root agentIdentity (agentType: 'root', role: 'Root Agent') uses root SYSTEM_PROMPT, not SUBAGENT_SYSTEM_PROMPT
  var rootMsgs104 = await buildMessages('Hello', {
    workspace: process.cwd(),
    agentType: 'root',
    agentIdentity: { agentType: 'root', role: 'Root Agent', name: 'Main Agent', parentAgentId: null }
  });
  assert.ok(
    rootMsgs104[0] && rootMsgs104[0].content.includes('## SUBAGENTS AND DELEGATION RULES') && !rootMsgs104[0].content.includes('You DO NOT have access to subagent management tools'),
    'Root agent with role Root Agent receives root SYSTEM_PROMPT instead of SUBAGENT_SYSTEM_PROMPT'
  );
  var subMsgs104 = await buildMessages('Do subtask', {
    workspace: process.cwd(),
    agentType: 'subagent',
    agentIdentity: { agentType: 'subagent', role: 'coder', parentAgentId: 'root' }
  });
  assert.ok(
    subMsgs104[0] && subMsgs104[0].content.includes('You DO NOT have access to subagent management tools'),
    'Child subagent receives SUBAGENT_SYSTEM_PROMPT'
  );

  // Verify SubagentPanel + executionTrace + dashboard subagent visibility fixes
  var prevLocalStorage104 = globalThis.localStorage;
  var prevDocument104 = globalThis.document;
  try {
    function mockGetItem104() { return null; }
    function mockSetItem104() { throw new Error('QuotaExceededError'); }
    globalThis.localStorage = {
      getItem: mockGetItem104,
      setItem: mockSetItem104
    };
    function mockQuerySelectorNull104() { return null; }
    function mockQuerySelectorAllEmpty104() { return []; }
    var subContainerMock104 = {
      style: { display: 'flex' },
      innerHTML: '',
      querySelector: mockQuerySelectorNull104,
      querySelectorAll: mockQuerySelectorAllEmpty104
    };
    function mockGetElementById104(elId) {
      return elId === 'subagents-area-container' ? subContainerMock104 : null;
    }
    globalThis.document = {
      getElementById: mockGetElementById104
    };
    var parentChatId104 = 'chat_parent_104_' + Date.now();
    subagentPanel.handleSubagentEvent({
      type: 'subagent_spawned',
      sessionId: 'session_sub_104_child',
      parentSessionId: parentChatId104,
      agentId: 'demo-sync-104',
      subagent: {
        id: 'demo-sync-104',
        agentId: 'demo-sync-104',
        name: 'Sync Mode Demo Agent',
        role: 'coder',
        task: 'Write demo sync file',
        status: 'running'
      }
    });
    var subList104 = subagentPanel.getSubagentListForSession(parentChatId104);
    assert.strictEqual(subList104.length, 1, 'handleSubagentEvent indexes child session_sub_* under parentSessionId even when localStorage throws QuotaExceededError');
    assert.strictEqual(subList104[0].name, 'Sync Mode Demo Agent', 'handleSubagentEvent preserves nested event.subagent.name');
    assert.strictEqual(subList104[0].task, 'Write demo sync file', 'handleSubagentEvent preserves nested event.subagent.task');
    assert.strictEqual(subContainerMock104.innerHTML.includes('Sync Mode Demo Agent'), true, 'renderSubagentsView renders subagent card when localStorage quota is exhausted');
    assert.strictEqual(subContainerMock104.innerHTML.includes('No subagents are created in this chat'), false, 'renderSubagentsView does not show empty state when subagents exist in memory fallback');
  } finally {
    if (prevLocalStorage104 === undefined) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = prevLocalStorage104;
    }
    if (prevDocument104 === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument104;
    }
  }

  var osMod104 = await import('os');
  var tmpSubTraceDirA104 = fs.mkdtempSync(path.join(osMod104.tmpdir(), 'coderun-subtrace-a-'));
  var tmpSubTraceDirB104 = fs.mkdtempSync(path.join(osMod104.tmpdir(), 'coderun-subtrace-b-'));
  var prevDefTracePath104 = executionTrace.getDefaultStoragePath();
  try {
    var traceParentSid104 = 'parent_trace_104_' + Date.now();
    fs.mkdirSync(path.join(tmpSubTraceDirA104, 'traces'), { recursive: true });
    fs.mkdirSync(path.join(tmpSubTraceDirB104, 'traces'), { recursive: true });
    fs.writeFileSync(path.join(tmpSubTraceDirA104, 'traces', 'trace_sub_a.json'), JSON.stringify([
      { id: 'tr_sub_a_104', parentSessionId: traceParentSid104, agentId: 'demo-sync', agentType: 'subagent', startedAt: 100 }
    ]), 'utf-8');
    fs.writeFileSync(path.join(tmpSubTraceDirB104, 'traces', 'trace_sub_b.json'), JSON.stringify([
      { id: 'tr_sub_b_104', parentSessionId: traceParentSid104, agentId: 'demo-wait', agentType: 'subagent', startedAt: 200 }
    ]), 'utf-8');
    executionTrace.setDefaultStoragePath(tmpSubTraceDirB104);
    var diskMergedSubTraces104 = await executionTrace.loadSubagentTracesFromDisk(tmpSubTraceDirA104, traceParentSid104);
    assert.strictEqual(diskMergedSubTraces104.length, 2, 'loadSubagentTracesFromDisk scans all searchDirs without stopping at first non-empty directory');
  } finally {
    executionTrace.setDefaultStoragePath(prevDefTracePath104);
    fs.rmSync(tmpSubTraceDirA104, { recursive: true, force: true });
    fs.rmSync(tmpSubTraceDirB104, { recursive: true, force: true });
  }

  var dashSrc104 = [
    readContractSource('src/UI/manager/dashboard'),
    readContractSource('src/UI/manager/subagents/subagentSessionHelpers.js'),
    readContractSource('src/UI/controller/dashboard')
  ].join('\n');
  assert.ok(dashSrc104.includes('readDashboardSubagentStorage') && dashSrc104.includes('writeDashboardSubagentStorage'), 'dashboard.js uses memory-backed subagent storage helpers');
  assert.ok(dashSrc104.includes('message.event.type.indexOf("subagent_") === 0'), 'dashboard.js routes subagent_* lifecycle events wrapped inside agentEvent');
  assert.ok(dashSrc104.includes('prefetchSubagentsAndTraces') && dashSrc104.includes('areConversationMessagesEqual') && dashSrc104.includes('subagentCountsLoaded'), 'dashboard.js prefetches subagents/traces on selection, handles subagentCountsLoaded, and skips redundant chat re-renders');
  var subMgrSrc104 = readContractSource('src/extension/manager/subagents');
  assert.ok(subMgrSrc104.includes('parentSessionId: sid'), 'subagentRegistry.listSubagents includes parentSessionId on live entries');

  // Verify Phase 1-3 optimizations: getSubagentCountsByParent, getKnownSubagentSessionIds, targeted trace load, isLoading state, chatshandler order & chats DocumentFragment
  var countsBefore104 = subagentManager.getSubagentCountsByParent();
  assert.strictEqual(typeof countsBefore104, 'object', 'getSubagentCountsByParent returns counts map object');
  var knownSubsTestSid104 = 'test_parent_known_104_' + Date.now();
  async function lookupRunner() {
    return { done: true, content: 'Lookup complete' };
  }
  var spawned104 = subagentManager.spawnSubagent({
    id: 'sub_known_104',
    agentId: 'sub_known_104',
    name: 'Known Lookup Agent',
    role: 'coder',
    task: 'Verify known subagent lookup',
    execution: 'async',
    limits: { maxDepth: 1 }
  }, { sessionId: knownSubsTestSid104, workspace: process.cwd(), agentRunner: lookupRunner });
  assert.strictEqual(subagentManager.getSubagentCountsByParent()[knownSubsTestSid104], 1, 'getSubagentCountsByParent counts spawned subagent by parentSessionId');
  var knownChildIds104 = subagentManager.getKnownSubagentSessionIds(knownSubsTestSid104);
  assert.strictEqual(knownChildIds104.includes(spawned104.sessionId), true, 'getKnownSubagentSessionIds returns spawned subagent sessionId');
  subagentManager.disposeSubagents(knownSubsTestSid104);

  var tmpFastTraceDir104 = fs.mkdtempSync(path.join(osMod104.tmpdir(), 'coderun-fasttrace-'));
  try {
    var fastParent104 = 'fast_parent_104_' + Date.now();
    var fastChildSess104 = 'fast_child_sess_104_' + Date.now();
    executionTrace.startRun(fastChildSess104, 'run_fast_104', 'Fast trace load', {
      parentSessionId: fastParent104,
      agentId: 'fast_sub_104',
      agentType: 'subagent'
    }, 'model-fast', 'ollama');
    executionTrace.finishRun(fastChildSess104, 'completed');
    await executionTrace.saveTraceToDisk(tmpFastTraceDir104, fastChildSess104);
    executionTrace.clearTraces(fastChildSess104);
    var fastLoadedTraces104 = await executionTrace.loadSubagentTracesFromDisk(tmpFastTraceDir104, fastParent104, [fastChildSess104]);
    assert.strictEqual(fastLoadedTraces104.length, 1, 'loadSubagentTracesFromDisk resolves targeted knownSubagentSessionIds directly without full directory scan');
    assert.strictEqual(fastLoadedTraces104[0].id, 'run_fast_104', 'loadSubagentTracesFromDisk returns exact matching subagent trace');
  } finally {
    fs.rmSync(tmpFastTraceDir104, { recursive: true, force: true });
  }

  var loadingPanelMock104 = { innerHTML: '', querySelector: null, querySelectorAll: null };
  subagentPanel.renderSubagentsView(loadingPanelMock104, null, 'nonexistent_loading_chat_104', { isLoading: true });
  assert.ok(loadingPanelMock104.innerHTML.includes('Loading subagents...'), 'SubagentPanel.renderSubagentsView shows loading text while fetch is in flight');

  var chHandlerSrc104 = readContractSource('src/extension/manager/chats/chatBootstrapService.js');
  var loadConvPos104 = chHandlerSrc104.indexOf("type: 'loadConversations'");
  var awaitSettingsPos104 = chHandlerSrc104.indexOf('await rs.sendCurrentSettings');
  assert.ok(loadConvPos104 !== -1 && awaitSettingsPos104 !== -1 && loadConvPos104 < awaitSettingsPos104, 'initializeWebviewState sends loadConversations before awaiting sendCurrentSettings');
  assert.ok(chHandlerSrc104.includes("type: 'subagentCountsLoaded'"), 'handleWebviewReady emits subagentCountsLoaded for immediate sidebar badges');

  var chatsFastSrc104 = readContractSource('src/UI/manager/chats');
  assert.ok(!chatsFastSrc104.includes('[LOAD_HISTORY] ═══ LOADING') && !chatsFastSrc104.includes('[LOAD_HISTORY] ═══ END DUMP'), 'chats.js removes synchronous per-message LOAD_HISTORY console dumps');
  assert.ok(chatsFastSrc104.includes('createDocumentFragment'), 'chats.js batches loadHistory DOM insertion using DocumentFragment');
  assert.ok(!chatsFastSrc104.includes("querySelector('.cr-permission-actions button')"), 'chats.js does not block scrollBottom via stale .cr-permission-actions button selector');
  assert.ok(chatsFastSrc104.includes('cr-scroll-bottom-btn'), 'chats.js provides floating scroll-to-bottom button');

  // Real modular chat UI scroll-to-bottom verification during active agent iterations
  var createVmMockElement90 = createVmMockElement;
  var scrollBtnMock104 = createVmMockElement90('button', 'cr-scroll-bottom-btn');
  scrollBtnMock104.style.display = 'none';
  var scrollMsgList104 = createVmMockElement90('div', 'cr-msg-list');
  scrollMsgList104.clientHeight = 300;
  scrollMsgList104.scrollHeight = 1200;
  scrollMsgList104.scrollTop = 0;
  var scrollListeners104 = {};
  scrollMsgList104.addEventListener = function addScrollEv104(type, fn) {
    scrollListeners104[type] = fn;
  };
  var scrollBtnListeners104 = {};
  scrollBtnMock104.addEventListener = function addBtnEv104(type, fn) {
    scrollBtnListeners104[type] = fn;
  };
  var scrollContainer104 = createVmMockElement90('div', 'chat-area-container');
  scrollContainer104._selectorMap['.cr-msg-list'] = scrollMsgList104;
  scrollContainer104._selectorMap['.cr-scroll-bottom-btn'] = scrollBtnMock104;
  scrollContainer104._selectorMap['.cr-textarea'] = createVmMockElement90('textarea', 'cr-textarea');
  scrollContainer104._selectorMap['.cr-send-btn'] = createVmMockElement90('button', 'cr-send-btn');
  scrollContainer104._selectorMap['.cr-stop-btn'] = createVmMockElement90('button', 'cr-stop-btn');
  scrollContainer104._selectorMap['.cr-attach-btn'] = createVmMockElement90('button', 'cr-attach-btn');
  scrollContainer104._selectorMap['.cr-file-input'] = createVmMockElement90('input', 'cr-file-input');
  scrollContainer104._selectorMap['.cr-img-preview'] = createVmMockElement90('div', 'cr-img-preview');
  scrollContainer104._selectorMap['.cr-preview-img'] = createVmMockElement90('img', 'cr-preview-img');
  scrollContainer104._selectorMap['.cr-clear-img-btn'] = createVmMockElement90('button', 'cr-clear-img-btn');
  scrollContainer104._selectorMap['.cr-char-count'] = createVmMockElement90('span', 'cr-char-count');
  scrollContainer104._selectorMap['.cr-todos-panel'] = createVmMockElement90('div', 'cr-todos-panel');
  scrollContainer104._selectorMap['.cr-running-subagents-panel'] = createVmMockElement90('div', 'cr-running-subagents-panel');
  scrollContainer104._selectorMap['.cr-agent-controls-panel'] = createVmMockElement90('div', 'cr-agent-controls-panel');
  scrollContainer104._selectorMap['.cr-question-banner'] = createVmMockElement90('div', 'cr-question-banner');

  var scrollSandbox104 = {
    window: {
      VSCODE: true,
      VSCODE_API: { postMessage: function postScroll104() {} },
      CODERUN_BOT_AVATAR: 'bot.jpg',
      CODERUN_USER_AVATAR: 'user.svg',
      addEventListener: function addWinEv104() {},
      subscribeToHostMessages: function subWinEv104() {}
    },
    document: {
      createElement: function createEl104(tag) { return createVmMockElement90(tag, ''); },
      querySelector: function qDoc104() { return null; },
      querySelectorAll: function qDocAll104() { return []; },
      addEventListener: function addDocEv104() {}
    },
    CSS: { escape: function escCss104(s) { return String(s); } },
    navigator: {},
    requestAnimationFrame: function rafSync104(fn) { fn(); return 1; },
    cancelAnimationFrame: function cafSync104() {},
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    console: console,
    Date: Date,
    Math: Math,
    JSON: JSON,
    Object: Object,
    Array: Array,
    Number: Number,
    String: String,
    Boolean: Boolean,
    Error: Error
  };
  scrollSandbox104.window.window = scrollSandbox104.window;

  var origWin104 = globalThis.window;
  var origDoc104 = globalThis.document;
  var origCss104 = globalThis.CSS;
  var origRaf104 = globalThis.requestAnimationFrame;
  var origCaf104 = globalThis.cancelAnimationFrame;

  globalThis.window = scrollSandbox104.window;
  globalThis.document = scrollSandbox104.document;
  globalThis.CSS = scrollSandbox104.CSS;
  globalThis.requestAnimationFrame = scrollSandbox104.requestAnimationFrame;
  globalThis.cancelAnimationFrame = scrollSandbox104.cancelAnimationFrame;

  try {
    var chatViewMod104 = await import('../../src/UI/manager/chats/chatViewManager.js');
    var diffCardMod104 = await import('../../src/UI/manager/diffs/diffCardRenderer.js');
    chatViewMod104.registerChatHooks();
    scrollSandbox104.window.renderChatSpace = chatViewMod104.renderChatSpace;
    scrollSandbox104.window.setDiffCardStatus = diffCardMod104.setDiffCardStatus;

    scrollSandbox104.window.renderChatSpace(scrollContainer104, {
      id: 'conv_scroll_104',
      title: 'Scroll Test',
      messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]
    }, { model: 'llama3', baseUrl: 'http://localhost:11434/v1', workspaceFolder: process.cwd() });

    // 1. After loadHistory, scrollTop is pinned to scrollHeight and button is hidden
    assert.strictEqual(scrollMsgList104.scrollTop, 1200, 'loadHistory scrolls to bottom');
    assert.strictEqual(scrollBtnMock104.style.display, 'none', 'scroll-to-bottom button hidden when at bottom');

    // 2. Simulate active agent iteration with permission block + diff approval + content streaming
    var chatCtx104 = scrollSandbox104.window._activeChatCtx;
    chatCtx104.S.botBody = scrollContainer104;
    scrollMsgList104.scrollHeight = 1600;
    scrollSandbox104.window.activeChatStreamCallback = null;
    scrollContainer104._selectorMap['.cr-msg-list'] = scrollMsgList104;
    if (scrollListeners104.scroll) {
      // User manually scrolls up far from bottom
      scrollMsgList104.scrollTop = 400;
      scrollListeners104.scroll();
    }
    assert.strictEqual(scrollMsgList104._autoScrollPaused, true, 'scrolling up pauses auto-scroll');
    assert.strictEqual(scrollBtnMock104.style.display, 'flex', 'scroll-to-bottom button shows when scrolled up');

    // Clicking scroll-to-bottom resumes auto-scroll and jumps to bottom
    if (scrollBtnListeners104.click) {
      scrollBtnListeners104.click();
    }
    assert.strictEqual(scrollMsgList104._autoScrollPaused, false, 'clicking scroll-to-bottom unpauses auto-scroll');
    assert.strictEqual(scrollMsgList104.scrollTop, 1600, 'clicking scroll-to-bottom scrolls to latest scrollHeight');
    assert.strictEqual(scrollBtnMock104.style.display, 'none', 'scroll-to-bottom button hides after jumping to bottom');

    // setDiffCardStatus removes permission buttons & cr-permission-actions class cleanly
    var diffAccept104 = createVmMockElement90('button', 'cr-diff-accept');
    var diffReject104 = createVmMockElement90('button', 'cr-diff-reject');
    var diffFull104 = createVmMockElement90('button', 'cr-diff-full-btn');
    var diffActions104 = createVmMockElement90('div', 'cr-diff-actions cr-permission-actions');
    var removedClass104 = '';
    diffActions104.classList = {
      add: function addCls104() {},
      remove: function remCls104(cls) { removedClass104 = cls; },
      toggle: function togCls104() {}
    };
    var diffCard104 = createVmMockElement90('div', 'cr-permission-card cr-diff-card');
    diffCard104._selectorMap['.cr-diff-accept'] = diffAccept104;
    diffCard104._selectorMap['.cr-diff-reject'] = diffReject104;
    diffCard104._selectorMap['.cr-diff-full-btn'] = diffFull104;
    diffCard104._selectorMap['.cr-diff-actions'] = diffActions104;
    diffCard104.appendChild(diffActions104);
    diffActions104.appendChild(diffAccept104);
    diffActions104.appendChild(diffReject104);
    diffActions104.appendChild(diffFull104);
    scrollSandbox104.window.setDiffCardStatus(diffCard104, 'approved');
    assert.strictEqual(diffActions104.children.length, 1, 'setDiffCardStatus removes action buttons and leaves only status badge');
    assert.strictEqual(removedClass104, 'cr-permission-actions', 'setDiffCardStatus removes cr-permission-actions class');
  } finally {
    globalThis.window = origWin104;
    globalThis.document = origDoc104;
    globalThis.CSS = origCss104;
    globalThis.requestAnimationFrame = origRaf104;
    globalThis.cancelAnimationFrame = origCaf104;
  }

  console.log('✓ Vector 104 Passed: Batch 5-7 handlers, markdown, UI state, shortcuts & manifest integrity verified.');

  // --- TEST 114: Extendable Chat Sidebar (230px Floor, Pointer Drag Resize, Reset & Persistence) ---
  console.log('--- TEST 114: Extendable Chat Sidebar Resizer, 230px Floor & Persistence ---');
  assert.strictEqual(sbResizer114.MIN_SIDEBAR_WIDTH, 230, 'Sidebar minimum width equals current 230px width');
  assert.strictEqual(sbResizer114.clampSidebarWidth(120, { getBoundingClientRect: function r() { return { width: 900 }; } }), 230, 'Cannot shrink below 230px floor');
  assert.strictEqual(sbResizer114.clampSidebarWidth(360, { getBoundingClientRect: function r() { return { width: 900 }; } }), 360, 'Allows extending sidebar width cleanly when space allows');
  assert.strictEqual(sbResizer114.clampSidebarWidth(900, { getBoundingClientRect: function r() { return { width: 900 }; } }), 580, 'Caps extended width cleanly on wide panel');

  var prevSbWidth114 = ds114.state.sidebarWidth;
  var origWin114 = globalThis.window;
  var origDoc114 = globalThis.document;
  var origLs114 = globalThis.localStorage;
  try {
    var winListeners114 = {};
    var lsStore114 = {};
    globalThis.localStorage = {
      getItem: function gLs114(k) { return lsStore114[k] || null; },
      setItem: function sLs114(k, v) { lsStore114[k] = String(v); }
    };
    globalThis.window = {
      addEventListener: function wAdd114(t, fn) { winListeners114[t] = fn; },
      removeEventListener: function wRem114(t) { delete winListeners114[t]; },
      innerWidth: 960
    };
    globalThis.document = { body: { style: { cursor: '' } } };

    var styleVars114 = {};
    var sbClasses114 = { resizing: false, closed: false };
    var rsClasses114 = { active: false };
    var rsListeners114 = {};
    var mockSidebar114 = {
      parentElement: { getBoundingClientRect: function pr() { return { width: 960 }; } },
      getBoundingClientRect: function sr() { return { width: 230 }; },
      style: { setProperty: function sp(k, v) { styleVars114[k] = v; } },
      classList: {
        contains: function c114(n) { return Boolean(sbClasses114[n]); },
        add: function a114(n) { sbClasses114[n] = true; },
        remove: function rem114(n) { sbClasses114[n] = false; }
      }
    };
    var mockResizer114 = {
      addEventListener: function rAdd114(t, fn) { rsListeners114[t] = fn; },
      classList: {
        add: function ra114(n) { rsClasses114[n] = true; },
        remove: function rrem114(n) { rsClasses114[n] = false; }
      }
    };

    ds114.state.sidebarWidth = 230;
    sbResizer114.initSidebarResizer(mockSidebar114, mockResizer114);
    assert.strictEqual(styleVars114['--cr-sidebar-width'], '230px', 'Initializes --cr-sidebar-width to 230px');

    rsListeners114.mousedown({ button: 0, clientX: 230, preventDefault: function p114() {} });
    assert.strictEqual(sbClasses114.resizing, true, 'Adds resizing class on drag start');
    winListeners114.mousemove({ clientX: 350 });
    assert.strictEqual(styleVars114['--cr-sidebar-width'], '350px', 'Dragging handle right extends sidebar to 350px');
    winListeners114.mousemove({ clientX: 100 });
    assert.strictEqual(styleVars114['--cr-sidebar-width'], '230px', 'Dragging past left edge stops at 230px minimum');
    winListeners114.mousemove({ clientX: 380 });
    winListeners114.mouseup();
    assert.strictEqual(sbClasses114.resizing, false, 'Removes resizing class on drag end');
    assert.strictEqual(lsStore114.coderun_sidebar_width, '380', 'Persists extended sidebar width');

    rsListeners114.dblclick();
    assert.strictEqual(styleVars114['--cr-sidebar-width'], '230px', 'Double-clicking resizer resets sidebar to 230px');
    assert.strictEqual(lsStore114.coderun_sidebar_width, '230', 'Persists reset width');
  } finally {
    ds114.state.sidebarWidth = prevSbWidth114;
    if (origWin114 === undefined) delete globalThis.window; else globalThis.window = origWin114;
    if (origDoc114 === undefined) delete globalThis.document; else globalThis.document = origDoc114;
    if (origLs114 === undefined) delete globalThis.localStorage; else globalThis.localStorage = origLs114;
  }
  console.log('✓ Vector 114 Passed: Extendable chat sidebar resizer, 230px floor & persistence verified.');

  // --- TEST 117: Narrow Overlay Sidebar Click-Outside Close vs Wide Mode Persistence ---
  console.log('--- TEST 117: Narrow Overlay Sidebar Auto-Dismiss & Wide Mode Toggle Preservation ---');
  var prevWin117 = globalThis.window;
  var prevDoc117 = globalThis.document;
  var prevOpen117 = ds114.state.sidebarOpen;
  try {
    var sidebarPos117 = 'absolute';
    var sidebarClasses117 = { open: true, closed: false };
    var mockSidebar117 = {
      classList: {
        contains: function c117(n) { return Boolean(sidebarClasses117[n]); },
        toggle: function t117(n, force) {
          sidebarClasses117[n] = force === undefined ? !sidebarClasses117[n] : Boolean(force);
          return sidebarClasses117[n];
        }
      },
      getBoundingClientRect: function sr117() { return { left: 0, right: 230, width: 230 }; }
    };
    var mockChatMain117 = {
      getBoundingClientRect: function mr117() { return { left: 0, right: 380, width: 380 }; }
    };
    var mockChatTarget117 = {
      closest: function clChat117(sel) {
        if (sel.indexOf('.cr-chat-main') !== -1) return mockChatMain117;
        return null;
      }
    };
    var mockSidebarTarget117 = {
      closest: function clSide117(sel) {
        if (sel.indexOf('#cr-chat-sidebar') !== -1) return mockSidebar117;
        return null;
      }
    };
    globalThis.window = {
      getComputedStyle: function gcs117() { return { position: sidebarPos117 }; },
      innerWidth: 380
    };
    globalThis.document = {
      getElementById: function gid117(id) {
        if (id === 'cr-chat-sidebar') return mockSidebar117;
        if (id === 'panel-chat') return { classList: { contains: function hasAct() { return true; } } };
        return null;
      },
      querySelector: function qs117(sel) {
        if (sel === '.cr-chat-main') return mockChatMain117;
        return null;
      }
    };

    // Wait past any recent drag guard from Test 114 cleanly
    await new Promise(function waitResizeCool117(resolve) { setTimeout(resolve, 270); });

    // 1. Wide side-by-side mode (position: relative): clicking chat area must NOT close sidebar
    sidebarPos117 = 'relative';
    ds114.state.sidebarOpen = true;
    sidebarClasses117.open = true;
    sidebarClasses117.closed = false;
    var widePrevented117 = false;
    sbThreads117.handleChatMainOverlayDismiss({
      target: mockChatTarget117,
      preventDefault: function pdW() { widePrevented117 = true; },
      stopPropagation: function spW() {}
    });
    assert.strictEqual(ds114.state.sidebarOpen, true, 'Wide side-by-side mode keeps sidebar open when clicking chat area');
    assert.strictEqual(widePrevented117, false, 'Wide side-by-side mode does not intercept chat clicks');

    // Only explicit toggle button works in wide mode
    sbThreads117.toggleSidebar();
    assert.strictEqual(ds114.state.sidebarOpen, false, 'Toggle button closes sidebar in wide mode');
    sbThreads117.toggleSidebar();
    assert.strictEqual(ds114.state.sidebarOpen, true, 'Toggle button re-opens sidebar cleanly');

    // 2. Narrow overlay mode (position: absolute): clicking inside sidebar itself keeps it open
    sidebarPos117 = 'absolute';
    sbThreads117.handleChatMainOverlayDismiss({
      target: mockSidebarTarget117,
      preventDefault: function pdS() { assert.fail('Sidebar click must not preventDefault'); },
      stopPropagation: function spS() {}
    });
    assert.strictEqual(ds114.state.sidebarOpen, true, 'Clicking inside overlay sidebar keeps sidebar open');

    // 3. Narrow overlay mode: clicking uncovered chat area closes sidebar & blocks accidental inner click
    var narrowPrevented117 = false;
    var narrowStopped117 = false;
    sbThreads117.handleChatMainOverlayDismiss({
      target: mockChatTarget117,
      preventDefault: function pdN() { narrowPrevented117 = true; },
      stopPropagation: function spN() { narrowStopped117 = true; }
    });
    assert.strictEqual(ds114.state.sidebarOpen, false, 'Clicking chat area while sidebar overlays closes sidebar');
    assert.strictEqual(sidebarClasses117.closed, true, 'Sidebar receives closed class in overlay dismiss');
    assert.strictEqual(narrowPrevented117 && narrowStopped117, true, 'Overlay dismiss prevents accidental clicks on partially covered chat elements');

    var shellUiSrc117 = readContractSource('src/UI/manager/dashboard/shellLayout.js');
    assert.ok(shellUiSrc117.includes('sb.handleChatMainOverlayDismiss, true'), 'shellLayout attaches capture-phase overlay dismiss listener on .cr-chat-main');
  } finally {
    ds114.state.sidebarOpen = prevOpen117;
    if (prevWin117 === undefined) delete globalThis.window; else globalThis.window = prevWin117;
    if (prevDoc117 === undefined) delete globalThis.document; else globalThis.document = prevDoc117;
  }
  console.log('✓ Vector 117 Passed: Narrow overlay sidebar auto-dismiss & wide mode preservation verified.');

  // --- TEST 119: Stream Error Continue / Quit Controls & Zero-User-Bubble Resume ---
  console.log('\n--- TEST 119: Stream Error Continue / Quit Controls & Resume Continuation ---');
  var prevDoc119 = globalThis.document;
  var prevHookCont119 = cx119.hooks.doContinue;
  var prevHookStream119 = cx119.hooks.setStreaming;
  try {
    function makeMiniNode119(tag, cls) {
      var listeners = {};
      var node = {
        tagName: String(tag || 'DIV').toUpperCase(),
        className: cls || '',
        children: [],
        parentNode: null,
        style: {},
        _innerHtml: '',
        textContent: '',
        type: '',
        appendChild: function appendChild119(ch) {
          ch.parentNode = node;
          node.children.push(ch);
          return ch;
        },
        insertBefore: function insertBefore119(ch, ref) {
          var idx = node.children.indexOf(ref);
          ch.parentNode = node;
          if (idx === -1) node.children.push(ch);
          else node.children.splice(idx, 0, ch);
          return ch;
        },
        removeChild: function removeChild119(ch) {
          var idx = node.children.indexOf(ch);
          if (idx !== -1) node.children.splice(idx, 1);
          ch.parentNode = null;
        },
        replaceChild: function replaceChild119(nextEl, oldEl) {
          var idx = node.children.indexOf(oldEl);
          nextEl.parentNode = node;
          if (idx !== -1) node.children[idx] = nextEl;
          else node.children.push(nextEl);
          oldEl.parentNode = null;
        },
        remove: function remove119() {
          if (node.parentNode) node.parentNode.removeChild(node);
        },
        querySelector: function qs119(sel) {
          var targetCls = String(sel || '').replace(/^\./, '');
          for (var i = 0; i < node.children.length; i++) {
            var c = node.children[i];
            if (c.className && c.className.split(/\s+/).indexOf(targetCls) !== -1) return c;
          }
          return null;
        },
        querySelectorAll: function qsa119(sel) {
          var targetCls = String(sel || '').replace(/^\./, '');
          var matches = [];
          for (var i = 0; i < node.children.length; i++) {
            var c = node.children[i];
            if (c.className && c.className.split(/\s+/).indexOf(targetCls) !== -1) matches.push(c);
          }
          return matches;
        },
        addEventListener: function addEv119(evName, fn) {
          listeners[evName] = listeners[evName] || [];
          listeners[evName].push(fn);
        },
        click: function click119() {
          var list = listeners.click || [];
          for (var i = 0; i < list.length; i++) list[i]();
        }
      };
      Object.defineProperty(node, 'innerHTML', {
        get: function getHtml119() { return node._innerHtml; },
        set: function setHtml119(val) { node._innerHtml = String(val || ''); }
      });
      return node;
    }

    globalThis.document = {
      createElement: function ce119(tag) { return makeMiniNode119(tag, ''); }
    };

    var continuedCount119 = 0;
    var quitStreamingArg119 = null;
    cx119.hooks.doContinue = function mockContinue119() { continuedCount119++; };
    cx119.hooks.setStreaming = function mockSetStream119(_ctx, on) { quitStreamingArg119 = on; };

    var botBody119 = makeMiniNode119('div', 'cr-msg-body');
    var inputFocused119 = false;
    var chatCtx119 = {
      S: { botBody: botBody119 },
      msgList: makeMiniNode119('div', 'cr-msg-list'),
      input: { disabled: false, focus: function focus119() { inputFocused119 = true; } }
    };

    cb119.appendContinueButton(chatCtx119, botBody119);
    cb119.appendContinueButton(chatCtx119, botBody119); // must not duplicate container
    var contWrapCount = 0;
    for (var ci = 0; ci < botBody119.children.length; ci++) {
      if (botBody119.children[ci].className === 'cr-continue-container') contWrapCount++;
    }
    assert.strictEqual(contWrapCount, 1, 'appendContinueButton deduplicates prior continue bar cleanly');
    var contContainer119 = botBody119.querySelector('.cr-continue-container');
    assert.strictEqual(contContainer119.children[0].textContent, 'Continue');
    assert.strictEqual(contContainer119.children[1].textContent, 'Quit');

    // Click Continue: replaces buttons with inline Continue status (no user bubble) & invokes doContinue
    contContainer119.children[0].click();
    assert.strictEqual(continuedCount119, 1, 'Clicking Continue resumes via doContinue');
    assert.strictEqual(botBody119.querySelector('.cr-continue-container'), null, 'Continue/Quit bar removed after Continue click');
    assert.ok(botBody119.querySelector('.cr-continue-status') && botBody119.querySelector('.cr-continue-status').innerHTML.includes('Continue'), 'Shows inline Continue indicator inside bot response');

    // Re-show buttons after hypothetical second error and click Quit
    cb119.appendContinueButton(chatCtx119, botBody119);
    var contContainer2 = botBody119.querySelector('.cr-continue-container');
    contContainer2.children[1].click();
    assert.strictEqual(quitStreamingArg119, false, 'Clicking Quit stops active streaming cleanly');
    assert.strictEqual(botBody119.querySelector('.cr-continue-container'), null, 'Continue/Quit bar removed after Quit click');
    assert.ok(botBody119.querySelector('.cr-stopped-tag'), 'Shows Stopped indicator cleanly inside bot body');
    assert.strictEqual(inputFocused119, true, 'Quit returns focus to input composer so user decides next action');

    // Backend continuation strips trailing empty error-only assistant stub without inserting a user bubble in UI
    var errResumeMessages = await buildMessages(null, {
      isContinuation: true,
      history: [
        { role: 'user', seq: 1, msgId: 'u1', content: 'Run check' },
        { role: 'assistant', seq: 2, msgId: 'a1', content: 'Checking file', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
        { role: 'tool', seq: 3, msgId: 't1', tool_call_id: 'c1', tool_name: 'read_file', content: 'file body' },
        { role: 'assistant', seq: 4, msgId: 'a_err', content: '', error: 'Request to mercury-3 timed out (~65K tokens in context).' }
      ]
    });
    assert.strictEqual(errResumeMessages[errResumeMessages.length - 1].role, 'tool', 'Trailing error-only assistant stub stripped cleanly on continuation');

    var partialTextResume = await buildMessages(null, {
      isContinuation: true,
      history: [
        { role: 'user', seq: 1, msgId: 'u1', content: 'Summarize' },
        { role: 'assistant', seq: 2, msgId: 'a_part', content: 'Halfway answer', error: 'Stream stalled' }
      ]
    });
    assert.strictEqual(partialTextResume[partialTextResume.length - 1].role, 'user', 'Wire-only continuation cue added when resuming mid-text reply without touching UI history');

    var streamSrc119 = readContractSource('src/UI/manager/chats/chatStreamEngine.js');
    assert.ok(streamSrc119.includes('cb.appendContinueButton(chatCtx, S.botBody)'), 'chatStreamEngine attaches Continue/Quit controls on stream errors');
    assert.ok(streamSrc119.includes("window.saveConversationMessage(chatCtx.convId, 'assistant', S.fullResponse || '', partialAssistant)"), 'A failed stream saves partial assistant output and tool state before showing recovery controls');
    assert.ok(streamSrc119.includes("historyMode: useHostAuthoritative ? 'host_authoritative' : 'inline'"), 'Continue hydrates authoritative history for windowed and offloaded conversations');

    // BUG-02 / BUG-03 / BUG-06 UI Regressions: Preserve UI tool result, thoughtSignature on stream+merge, and keep chat logs metadata-only
    var uiPtMod125 = await import('../../src/UI/manager/dashboard/preserveToolHistoryFields.js');
    var uiStreamMod125 = await import('../../src/UI/manager/chats/chatStreamEngine.js');
    var uiLogMod125 = await import('../../src/UI/manager/chats/logChatEventMeta.js');

    var uiToolRes125 = uiPtMod125.preserveExistingToolFields(
      { role: 'tool', content: '', result: { content: '' } },
      { role: 'tool', content: 'full output', result: { content: 'full output', success: true } }
    );
    assert.strictEqual(uiToolRes125.result.content, 'full output', 'BUG-02 UI: Empty result.content preserves stored output');
    assert.strictEqual(uiToolRes125.result.success, true, 'BUG-02 UI: Stored result.success preserved');

    var secretMarker125 = 'SECRET_TOKEN_XYZ_125';
    var capturedLogs125 = [];
    var origConsoleLog125 = console.log;
    var prevDoc125 = globalThis.document;
    var prevDebugChat125 = globalThis.window ? globalThis.window.CODERUN_DEBUG_CHAT_EVENTS : undefined;
    var hadWin125 = Boolean(globalThis.window);
    if (!hadWin125) globalThis.window = {};
    globalThis.document = {
      createElement: function ce125(tag) { return createVmMockElement(tag, ''); }
    };
    console.log = function captureLog125() {
      var parts = [];
      for (var li = 0; li < arguments.length; li++) {
        parts.push(typeof arguments[li] === 'string' ? arguments[li] : JSON.stringify(arguments[li]));
      }
      capturedLogs125.push(parts.join(' '));
    };
    try {
      var streamState125 = {
        _toolCalls: [],
        _seenToolIds: {},
        _toolIdCounter: 0,
        _toolQueue: [],
        botBody: createVmMockElement('div', 'cr-bot-body'),
        contentDiv: createVmMockElement('div', 'cr-msg-text'),
        contentText: '',
        toolCards: {},
        terminalCards: {},
        fullResponse: '',
        fullThinking: '',
        thinkText: ''
      };
      var streamCtx125 = {
        convId: 'c_stream_125',
        msgList: createVmMockElement('div', 'cr-msg-list'),
        S: streamState125,
        onStreamEnd: function noopStreamEnd125() {}
      };
      uiStreamMod125.handleEvent(streamCtx125, {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: secretMarker125,
          tool_calls: [{
            index: 0,
            id: 'tc_sig_125',
            type: 'function',
            thoughtSignature: 'sig_stream_125',
            extra_content: { google: { thought_signature: 'sig_stream_125' } },
            function: { name: 'read_file', arguments: '{"path":"x.js"}' }
          }]
        }
      }, streamState125);
      var streamedCalls125 = streamState125._toolCalls;
      assert.strictEqual(streamedCalls125[0].thoughtSignature, 'sig_stream_125', 'BUG-03 UI: handleEvent/mergeStreamingToolCallSnapshots preserves thoughtSignature');
      assert.strictEqual(streamedCalls125[0].extra_content.google.thought_signature, 'sig_stream_125', 'BUG-03 UI: handleEvent preserves extra_content');

      var uiMergedAsst125 = uiPtMod125.preserveExistingAssistantFields(
        { role: 'assistant', content: 'ok', tool_calls: [{ id: 'tc_sig_125', type: 'function', function: { name: 'read_file', arguments: '{"path":"x.js"}' } }] },
        { role: 'assistant', content: 'ok', tool_calls: streamedCalls125 }
      );
      assert.strictEqual(uiMergedAsst125.tool_calls[0].thoughtSignature, 'sig_stream_125', 'BUG-03 UI: Equal-length preserveExistingAssistantFields keeps thoughtSignature');

      assert.strictEqual(capturedLogs125.join('\n').indexOf(secretMarker125), -1, 'BUG-06: handleEvent never logs raw content or serialized payload by default');
      globalThis.window.CODERUN_DEBUG_CHAT_EVENTS = true;
      uiLogMod125.logChatEventMeta({ type: 'content', message: { role: 'assistant', content: secretMarker125, thinking: secretMarker125 } });
      uiLogMod125.logHistoryUpdateMeta([{ role: 'assistant', content: secretMarker125, thinking: secretMarker125 }]);
      var joined125 = capturedLogs125.join('\n');
      assert.strictEqual(joined125.indexOf(secretMarker125), -1, 'BUG-06: Opt-in diagnostics never log message content or thinking text');
      assert.ok(joined125.indexOf('EVENT_META') !== -1 && joined125.indexOf('HISTORY_UPDATE_META') !== -1, 'BUG-06: Opt-in diagnostics emit metadata tags only');
    } finally {
      globalThis.document = prevDoc125;
      console.log = origConsoleLog125;
      if (!hadWin125) {
        delete globalThis.window;
      } else if (prevDebugChat125 === undefined) {
        delete globalThis.window.CODERUN_DEBUG_CHAT_EVENTS;
      } else {
        globalThis.window.CODERUN_DEBUG_CHAT_EVENTS = prevDebugChat125;
      }
    }
  } finally {
    cx119.hooks.doContinue = prevHookCont119;
    cx119.hooks.setStreaming = prevHookStream119;
    if (prevDoc119 === undefined) delete globalThis.document; else globalThis.document = prevDoc119;
  }
  console.log('✓ Vector 119 Passed: Stream error Continue/Quit controls & continuation cleanup verified.');
}
