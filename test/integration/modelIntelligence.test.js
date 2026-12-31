import * as vs from 'vscode';
import * as intelligence from '../../src/extension/manager/models/intelligence.js';
import * as test from 'node:test';
import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as journal from '../../src/extension/repository/modelJournal.js';
import * as store from '../../src/extension/providers/inputCapabilityStore.js';
import * as inputs from '../../src/extension/providers/inputCapabilities.js';
import * as policy from '../../src/UI/manager/models/attachmentSupport.js';

var config = { provider: 'compatible:demo', baseUrl: 'https://demo.invalid/private', apiType: 'openai-responses', model: 'demo/模型' };

async function migration() {
  var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cr-inputs-'));
  var id = JSON.stringify([config.provider, journal.digest(config.baseUrl), 'responses', config.model]);
  var pairs = [[id, { declared: { audio: true }, observed: { image: { supported: true, until: 123 }, pdf: { supported: false } } }]];
  var before = JSON.stringify(pairs);
  function get() { return pairs; }
  var context = { globalStorageUri: { fsPath: directory }, globalState: { get } };
  try {
    await store.initialize(context);
    var selected = await store.load(config, true);
    assert.deepEqual(inputs.resolve(config), { image: true, audio: true });
    assert.deepEqual(selected.state.unconfirmed, ['pdf']);
    var file = store.address(config).file;
    var first = await fs.readFile(file, 'utf8');
    await store.initialize(context);
    assert.equal(await fs.readFile(file, 'utf8'), first);
    assert.equal(JSON.stringify(pairs), before);
    var copy = { ...config, inputOverrides: { pdf: false } };
    await store.edit(copy, 'save', { pdf: null });
    assert.equal(inputs.resolve(copy).pdf, undefined);
    await fs.appendFile(file, '{"truncated":');
    var a = { ...config };
    var b = { ...config };
    await Promise.all([store.edit(a, 'save', { doc: true }), store.edit(b, 'save', { docx: false })]);
    var restored = { ...config };
    await store.load(restored, true);
    assert.equal(inputs.resolve(restored).doc, true);
    assert.equal(inputs.resolve(restored).docx, false);
    assert.equal(inputs.resolve(restored).image, true);
    assert.equal(inputs.resolve({ ...restored, apiType: 'openai' }).image, undefined);
    assert.equal(inputs.resolve({ ...restored, baseUrl: 'https://elsewhere.invalid' }).doc, undefined);
    var data = await fs.readFile(file, 'utf8');
    assert.ok(data.startsWith(first));
    assert.doesNotMatch(data, /private|demo.invalid/);
    await assert.rejects(store.edit(restored, 'reset', {}, 1), /Reload/);
    await store.edit(restored, 'reset', {}, store.entry(restored).seq);
    assert.deepEqual(inputs.resolve(restored), {});
    assert.equal((await journal.page(file, undefined, 10)).rows.length, 5);
  } finally {
    await store.initialize();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function learning() {
  var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cr-discovery-'));
  var prompts = [];
  async function ask(target, question) { prompts.push(question.choices); }
  try {
    await store.initialize({ globalStorageUri: { fsPath: directory } }, null, ask);
    var item = { ...config };
    var models = [];
    for (var i = 0; i < 700; i++) models.push({ id: '模型/' + i, supports_image: true });
    await inputs.registerModels(item, models);
    var catalog = store.address(item).catalog;
    var size = (await fs.stat(catalog)).size;
    await inputs.registerModels(item, models);
    assert.equal((await fs.stat(catalog)).size, size);
    assert.equal((await store.catalog(item)).size, 700);
    assert.equal((await store.catalog(item, '模型/0')).size, 1);
    assert.equal(models[0].learnedInputs, undefined);
    var images = [{ role: 'user', images: ['first', 'second'] }];
    inputs.observe(item, images, new Error('Unsupported image input'));
    assert.deepEqual(prompts, [['multiple_images']]);
    assert.deepEqual(inputs.resolve(item), {});
    inputs.observe(item, images, { status: 429, message: 'Unsupported image' });
    assert.equal(prompts.length, 1);
    await inputs.observe(item, images).saved;
    assert.equal(inputs.observe(item, images), null);
    assert.deepEqual(inputs.resolve(item), { image: true, multiple_images: true });
    assert.equal(store.entry(item).seq, 1);
    var doc = { file_data: 'data:' + policy.types.docx + ';base64,AAAA' };
    await inputs.observe(item, [{ role: 'user', attachments: [doc] }]).saved;
    assert.equal(inputs.resolve(item).docx, true);
    assert.equal(inputs.resolve(item).doc, undefined);
    await store.edit(item, 'confirm', { docx: false });
    assert.equal(inputs.observe(item, [{ role: 'user', attachments: [doc] }]), null);
    assert.equal(inputs.resolve(item).docx, false);
    assert.equal(inputs.observe(item, [{ role: 'user', content: 'Converted document' }]), null);
    var latest = await journal.page(store.address(item).file, undefined, 2);
    var older = await journal.page(store.address(item).file, latest.cursor, 2);
    assert.equal(latest.rows[1].seq, 2);
    assert.equal(older.rows[0].seq, 1);
    assert.equal(older.cursor, 0);
  } finally {
    await store.flush();
    await store.initialize();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test.test('Model intelligence preserves legacy inputs, survives a torn append and merges concurrent writes', migration);
test.test('Discovery, response learning, confirmation and cursor pagination stay model scoped', learning);

async function confirmation() {
  var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cr-confirm-'));
  var original = vs.window.showInformationMessage;
  var answer;
  var shown = 0;
  async function choose(message, options, yes, no, skip) {
    shown++;
    assert.match(options.detail, /compatible:demo/);
    assert.match(options.detail, /demo\/模型/);
    assert.match(options.detail, /PDF/);
    assert.doesNotMatch(options.detail, /private/);
    assert.deepEqual([yes, no, skip], ['Yes', 'No', 'Skip']);
    return answer;
  }
  try {
    vs.window.showInformationMessage = choose;
    var pending;
    async function prompt(selected, question) {
      pending = intelligence.confirmInput(selected, question);
      await pending;
    }
    await store.initialize({ globalStorageUri: { fsPath: directory } }, null, prompt);
    var target = { ...config };
    var upload = { file_id: 'opaque' };
    inputs.rememberUpload(upload, policy.types.pdf);
    var sent = [{ role: 'user', attachments: [upload] }];
    await inputs.observe(target, sent).saved;
    assert.equal(inputs.resolve(target).files_api, true);
    assert.equal(inputs.resolve(target).pdf, true);
    for (answer of ['Skip', 'No', 'Yes']) {
      inputs.observe(target, sent, new Error('Unsupported PDF input on https://demo.invalid/private'));
      await pending;
      await store.load(target, true);
      assert.equal(inputs.resolve(target).pdf, answer !== 'No');
      if (answer === 'Skip') assert.equal(inputs.preferences(target).pdf, undefined);
      else assert.equal(inputs.preferences(target).pdf, answer === 'Yes');
    }
    assert.equal(shown, 3);
    assert.doesNotMatch(await fs.readFile(store.address(target).file, 'utf8'), /private|opaque|Unsupported/);
  } finally {
    vs.window.showInformationMessage = original;
    await store.initialize();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test.test('Uploaded PDF learns from the submitted reference and only explicit Yes or No overrides it', confirmation);

async function historyIsolation() {
  var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cr-history-'));
  var context = { globalStorageUri: { fsPath: directory } };
  var reply;
  function postMessage(message) {
    reply = message;
  }
  async function send(action, provider, identity, changes, model = 'shared') {
    var message = { requestId: 1, action, provider, model, identity, changes };
    await intelligence.handle({ context, message, webview: { postMessage } });
    return reply;
  }
  try {
    await store.initialize(context);
    var first = await send('read', 'openai');
    var second = await send('read', 'ollama');
    assert.ok(first.identity && second.identity);
    assert.notEqual(first.identity, second.identity);
    var saved = await send('save', 'openai', first.identity, { image: true, multiple_images: true });
    assert.equal(saved.manual.image, true);
    await send('save', 'openai', first.identity, { image: false });
    var blocked = await send('history', 'ollama', first.identity);
    assert.match(blocked.error, /Provider changed/);
    assert.match((await send('history', 'openai', first.identity, {}, 'other')).error, /Provider changed/);
    var records = await send('history', 'openai', first.identity);
    assert.equal(records.history.length, 2);
    assert.equal(records.history[0].values.image, false);
    assert.equal(records.history[1].values.image, true);
    var restored = { ...records.history[1].values, pdf: false };
    await send('save', 'openai', first.identity, restored);
    await store.initialize(context);
    var latest = await send('read', 'openai');
    assert.deepEqual(latest.manual, restored);
    var after = await send('history', 'openai', first.identity);
    assert.equal(after.history.length, 3);
    assert.deepEqual(after.history.slice(1), records.history);
    assert.deepEqual((await send('history', 'ollama', second.identity)).history, []);
  } finally {
    await store.initialize();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test.test('Editable history appends revisions and stays isolated by provider and model', historyIsolation);
