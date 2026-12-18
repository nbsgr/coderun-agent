import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as env from '../helpers/testEnv.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as ms from '../../src/UI/manager/models/modelSelector.js';
import * as stream from '../../src/UI/manager/chats/chatStreamEngine.js';
import * as history from '../../src/UI/manager/chats/chatHistoryLoader.js';
import * as classifier from '../../src/extension/providers/modelClassifier.js';

function findElement(root, name) {
  if (root.className.split(' ').includes(name)) return root;
  for (var child of root.children) {
    var match = findElement(child, name);
    if (match) return match;
  }
  return null;
}

function checkBlockedChat(model, modality) {
  at.equal(classifier.extractModelModality(model), modality);
  at.equal(classifier.extractModelModality({ architecture: { output_modalities: ['embedding'] } }), 'embedding');
  at.equal(classifier.extractModelModality({ modality: 'embedding' }), 'embedding');
  at.equal(classifier.extractModelModality({ type: 'decision' }), 'decision');
  at.equal(classifier.extractModelModality({ architecture: { output_modalities: ['decision'] } }), 'decision');
  at.equal(classifier.extractModelModality('example/decision-support-chat'), 'chat');
  var dropdown = env.createVmMockElement('div');
  var notices = [];
  var notice = env.createVmMockElement('div', 'cr-model-notice');
  var text = notice.appendChild(env.createVmMockElement('span', 'cr-model-notice-text'));
  var action = notice.appendChild(env.createVmMockElement('button', 'cr-model-notice-action'));
  var chat = { model, S: {}, input: { value: 'hi' }, modelNotice: notice, conversation: { messages: [] } };
  function click() {
    dropdown.style.display = 'block';
  }
  function stopPropagation() {}

  function getElementById(id) {
    if (id === 'modelInput') return { click };
    return id === 'modelDropdownList' ? dropdown : null;
  }
  function webviewAlert(message) {
    notices.push(message);
  }
  var previous = Object.assign({}, ds.state);
  var oldWindow = globalThis.window;
  var oldDocument = globalThis.document;
  try {
    globalThis.document = { getElementById, createElement: env.createVmMockElement };
    globalThis.window = { webviewAlert };
    ds.state.selectedProvider = 'openrouter';
    ds.state.selectedModel = model;
    ds.state.modelsByProvider = { openrouter: [model, 'regular'] };
    ds.state.pinnedModels = { openrouter: [model] };
    ds.state.modelModalities = { [ds.modelMetadataKey(model)]: 'chat' };
    window._activeChatCtx = chat;
    ms.renderModelOptions();
    at.match(window._activeChatCtx.input.placeholder, /language model/);
    at.equal(notice.hidden, false);
    at.ok(text.textContent.includes(modality + ' model'));
    action.onclick({ stopPropagation });
    at.equal(dropdown.style.display, 'block');
    ds.state.selectedModel = 'regular';
    ms.updateModelSelectValue();
    at.equal(window._activeChatCtx.input.placeholder, 'Ask anything...');
    at.equal(notice.hidden, true);
    at.equal(text.textContent, '');
    ds.state.selectedModel = model;
    var pinned = findElement(dropdown, 'is-pinned');
    at.ok(findElement(pinned, 'cr-badge-' + modality));
    stream.doSend(chat);
    stream.doContinue(chat);
    at.equal(notices.length, 0);
    at.equal(notice.hidden, false);
    at.match(text.textContent, /Nothing was sent/);
    at.equal(notice.children.length, 2);
    at.equal(chat.input.value, 'hi');
    at.equal(chat.conversation.messages.length, 0);
    ds.state.modelModalities[ds.modelMetadataKey('custom')] = modality;
    at.equal(ds.blockedChatModality('custom', 'openrouter'), modality);
    at.equal(ds.blockedChatModality('custom', 'ollama'), '');
    for (var nonRetryable of [true, false]) {
      chat.msgList = env.createVmMockElement('div');
      chat.conversation.messages = [{ role: 'user', content: 'hi' },
        { role: 'assistant', turnError: true, error: 'Provider failure', nonRetryable }];
      history.loadHistory(chat, chat.msgList, chat.conversation.messages);
      at.equal(notice.hidden, false);
      at.match(findElement(chat.msgList, 'cr-error-line').innerHTML, /Provider failure/);
      at.equal(Boolean(findElement(chat.msgList, 'cr-continue-container')), !nonRetryable);
    }
  } finally {
    Object.assign(ds.state, previous);
    globalThis.document = oldDocument;
    globalThis.window = oldWindow;
  }
}
function decisionChat() {
  checkBlockedChat('subquadratic/subq-snap-1.3', 'decision');
}
function embeddingChat() {
  checkBlockedChat('alibaba/qwen3-embedding-0.6b', 'embedding');
}
ts.test('embedding badge and inline draft protection apply to Send and Continue', embeddingChat);
ts.test('decision badge, draft protection and failed turn controls survive history rendering', decisionChat);
