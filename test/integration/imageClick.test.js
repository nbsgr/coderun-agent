import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as vs from 'vscode';
import * as ui from '../../src/UI/manager/media/dashboardMediaActions.js';
import * as md from '../../src/UI/manager/chats/markdownRenderer.js';
import * as reg from '../../src/extension/controller/ipc/routeRegistry.js';
import * as ma from '../../src/extension/manager/media/mediaAccessService.js';

async function checkImageClick() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-click-'));
  var media = pa.join(root, 'media');
  var file = pa.join(media, 'media_test.png');
  var resource = 'https://file+.vscode-resource.vscode-cdn.net/' + file.replaceAll('\\', '/');
  var previous = { window: globalThis.window, document: globalThis.document, execute: vs.commands.executeCommand };
  var opened = [];
  var sent = [];
  var listeners = {};
  function addEventListener(type, listener) { listeners[type] = listener; }
  function postMessage(message) { sent.push(message); }
  function execute(command, uri) { opened.push({ command, file: uri.fsPath }); }
  function contains(name) { return name === 'md-img'; }
  function closest() { return null; }
  function preventDefault() { event.prevented = true; }
  function stopPropagation() { event.stopped = true; }
  var target = { tagName: 'IMG', src: resource, dataset: { mediaRawSrc: resource }, classList: { contains }, closest };
  var event = { target, key: 'Enter', preventDefault, stopPropagation };
  var context = { globalStorageUri: vs.Uri.file(root) };
  try {
    await fs.mkdir(media);
    await fs.copyFile('icons/logo.png', file);
    globalThis.window = { VSCODE_API: { postMessage } };
    globalThis.document = { addEventListener };
    vs.commands.executeCommand = execute;
    ui.registerDashboardMediaListeners();
    window.CODERUN_MEDIA_ROOT_URI = resource.slice(0, resource.lastIndexOf('/'));
    window.CODERUN_MEDIA_DIR_PATH = media;
    var html = md.renderMarkdown('![Generated Image](' + resource + ')');
    at.match(html, /class="md-img" role="button" tabindex="0"/);
    listeners.click(event);
    at.ok(html.includes(file));
    at.match(html, /Copy Path/);
    at.ok(event.prevented && event.stopped);
    listeners.keydown(event);
    at.equal(sent.length, 2);
    for (var message of sent) {
      at.equal(message.type, 'openMediaImage');
      await reg.getRegisteredRoutes()[message.type]({ message, context });
    }
    at.equal(opened.length, 2);
    for (var item of opened) {
      at.equal(item.command, 'vscode.open');
      at.equal(item.file, file);
    }
    await fs.writeFile(pa.join(media, 'private.txt'), 'private');
    await at.rejects(ma.openMediaImage('private.txt', context), /unavailable/);
    await at.rejects(ma.openMediaImage(pa.join(root, 'missing.png'), context), /unavailable/);
    at.equal(opened.length, 2);
    target.dataset.mediaRawSrc = 'https://example.org/photo.png';
    listeners.click(event);
    at.equal(sent.at(-1).type, 'openExternal');
  } finally {
    vs.commands.executeCommand = previous.execute;
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('managed chat images open in the editor by click or keyboard without external navigation', checkImageClick);
