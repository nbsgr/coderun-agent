import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as env from '../helpers/testEnv.js';
import * as cb from '../../src/UI/manager/chats/chatBubbles.js';
import * as stream from '../../src/UI/manager/chats/chatStreamEngine.js';

function checkImageIndicator() {
  var oldStorage = globalThis.localStorage;
  function getItem() { return null; }
  function onStreamError(message) { at.equal(message, 'Generation failed'); }
  var oldWindow = globalThis.window;
  var oldDocument = globalThis.document;
  var body = env.createVmMockElement('div', 'cr-bot-body');
  var state = { botBody: body, isStreaming: true, runId: 'current' };
  var chat = { onStreamError, convId: 'mine', S: state, conversation: { messages: [] } };
  var status = { type: 'agent_status', status: 'generating_image' };
  function pending() { return body.querySelector('.cr-image-pending'); }
  try {
    globalThis.localStorage = { getItem };
    globalThis.window = {};
    globalThis.document = { createElement: env.createVmMockElement };
    cb.showRequestIndicator(state, '@cf/black-forest-labs/flux-1-schnell', 'compatible');
    var first = pending();
    at.match(first.innerHTML, /Creating image/);
    var pixels = first.querySelector('.cr-image-mosaic').children;
    at.equal(pixels.length, 60);
    at.notEqual(pixels[0].style.animationDelay, pixels[1].style.animationDelay);
    stream.handleEvent(chat, status, state);
    at.equal(pending(), first);
    at.equal(body.children.length, 1);
    stream.handleEvent(chat, { type: 'media_generated', webviewUri: 'view:image.jpg' }, state);
    at.equal(pending(), null);
    at.equal(state.media.webviewUri, 'view:image.jpg');
    state.media = null;
    cb.showRequestIndicator(state, 'chat-model', 'compatible');
    at.equal(pending(), null);
    stream.handleActiveChatStream(chat, { ...status, sessionId: 'other' });
    stream.handleActiveChatStream(chat, { ...status, runId: 'old' });
    at.equal(pending(), null);
    stream.handleEvent(chat, status, state);
    at.ok(pending());
    at.equal(body.children.length, 1);
    stream.handleStopButtonClick(chat);
    stream.handleEvent(chat, status, state);
    at.equal(pending(), null);
    chat.isUserStopped = false;
    cb.showRequestIndicator(state, 'agnes-image-2.5-flash', 'compatible');
    at.ok(pending());
    stream.setStreaming(chat, true);
    stream.handleActiveChatStream(chat, { type: 'stream_error', error: 'Generation failed', nonRetryable: true });
    at.ok(body.querySelector('.cr-error-line'));
    stream.handleEvent(chat, status, state);
    at.equal(pending(), null);
    at.equal(state.callingIndicator, null);
    at.equal(chat.conversation.messages.length, 0);
  } finally {
    globalThis.localStorage = oldStorage;
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  }
}

ts.test('image placeholder follows the active turn and clears on media, stop and stream cleanup', checkImageIndicator);
