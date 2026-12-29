// ==========================================
// COMPACT CHAT HEADER AND PROVIDER HEALTH
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as env from '../helpers/testEnv.js';
import * as ms from '../../src/UI/manager/models/modelSelector.js';
import * as mc from '../../src/UI/manager/models/modelConnectionStatus.js';

// Check the active provider even when another provider finishes refreshing first.
function verifySelectedStatus() {
  var previous = globalThis.document;
  var snapshot = Object.assign({}, ds.state);
  var elements = { 'status-dot': {}, 'status-text': {}, modelInput: {} };
  function getElementById(id) { return elements[id]; }
  try {
    globalThis.document = { getElementById };
    ds.state.selectedProvider = 'selected';
    ds.state.selectedModel = 'example-model';
    ds.state.provider = 'other';
    ds.state.providerHealth = { other: 'Online' };
    mc.updateModelStatus();
    at.equal(elements['status-text'].textContent, 'Connecting');
    ds.state.providerHealth.selected = 'Online';
    ds.state.providerHealth.other = 'Offline';
    mc.updateModelStatus();
    at.equal(elements['status-text'].textContent, 'Online');
    at.equal(elements['status-dot'].className, 'cr-status-dot');
    ds.state.providerHealth.selected = 'Offline';
    ds.state.providerErrors = { selected: 'Connection failed' };
    mc.updateModelStatus();
    at.equal(elements['status-text'].textContent, 'Offline');
    at.equal(elements['status-dot'].title, 'Connection failed');
    at.equal(ds.state.selectedModel, 'example-model');
  } finally {
    Object.assign(ds.state, snapshot);
    globalThis.document = previous;
  }
}

function verifyProviderOrder() {
  var dropdown = env.createVmMockElement('div');
  var oldDocument = globalThis.document;
  var oldWindow = globalThis.window;
  var snapshot = { ...ds.state };
  function getElementById(id) {
    return id === 'modelDropdownList' ? dropdown : null;
  }
  try {
    globalThis.document = { getElementById, createElement: env.createVmMockElement };
    globalThis.window = {};
    ds.state.selectedProvider = 'openai';
    ds.state.selectedModel = '';
    ds.state.modelsByProvider = { bedrock: ['other'] };
    ms.renderModelOptions();
    at.equal(ds.state.selectedProvider, 'openai');
    at.equal(ds.state.selectedModel, '');
    ds.state.modelsByProvider.openai = ['chosen'];
    ms.renderModelOptions();
    at.equal(ds.state.selectedModel, 'chosen');
  } finally {
    Object.assign(ds.state, snapshot);
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  }
}

ts.test('late model discovery never auto-selects a different provider', verifyProviderOrder);

// Keep the model and status in one control and the transcript free of repeated titles.
async function verifyLayout() {
  var shell = await fs.readFile(new URL('../../src/UI/manager/dashboard/shellLayout.js', import.meta.url), 'utf8');
  var chat = await fs.readFile(new URL('../../src/UI/manager/chats/chatViewManager.js', import.meta.url), 'utf8');
  var field = shell.slice(shell.indexOf('<label class="cr-model-field"'), shell.indexOf('id="modelDropdownList"'));
  at.match(field, /id="modelInput"[\s\S]*id="status-text"[\s\S]*modelDropdownArrow/);
  at.equal(shell.match(/id="status-text"/g).length, 1);
  at.doesNotMatch(shell, /headerModelBadge|<header class="cr-header"/);
  at.doesNotMatch(shell, /newChatHeaderBtn/);
  at.match(shell, /id="refreshModelsBtn"/);
  at.match(shell, /id="newChatBtn"/);
  var manifest = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  function isNewChat(item) { return item.command === 'coderun.newChat'; }
  at.ok(manifest.contributes.menus['view/title'].some(isNewChat));
  at.doesNotMatch(chat, /cr-chat-header|cr-header-title|cr-header-avatar/);
  at.match(chat, /cr-composer-footer[\s\S]*cr-commit-state/);
}
ts.test('provider status follows the selected model', verifySelectedStatus);
ts.test('one model selector and no duplicate prompt row', verifyLayout);
