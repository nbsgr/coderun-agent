import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs';
import * as tools from '../../src/extension/tools/tools.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as modes from '../../src/extension/tools/permissionModes.js';
import * as bu from '../../src/extension/manager/agent/baseUsage.js';
import * as ui from '../../src/UI/manager/chats/baseUsage.js';
import * as speech from '../../src/extension/manager/dictation/transcribeAttachment.js';

async function estimateChanges() {
  tools.registerAllTools();
  var id = 'base-test';
  var original = await bu.estimateBase(id, {});
  at.ok(original.system > 0 && original.schemas > 0);
  var history = [{ role: 'user', content: 'not part of the base'.repeat(200) }];
  at.deepEqual(await bu.estimateBase(id, { history }), original);
  var events = 0;
  function changed() {
    events++;
  }
  function handler() {}
  tr.onDefinitionsChanged(changed);
  var name = 'mcp__sample__example';
  tr.register({ name, description: 'Example tool', parameters: { type: 'object', properties: {} },
    metadata: { category: 'mcp' }, handler });
  var updated = await bu.estimateBase(id, { mcpContext: 'Example server and its example tool' });
  at.equal(updated.mcp, original.mcp + 1);
  at.equal(updated.count, original.count + 1);
  at.ok(updated.system > original.system && updated.schemas > original.schemas);
  at.equal(updated.system + updated.schemas, updated.total);
  tr.unregister(name);
  at.equal(events, 2);
  at.deepEqual(await bu.estimateBase(id, {}), original);
  modes.setPermissionMode(id, 'readOnly');
  at.ok((await bu.estimateBase(id, {})).count < original.count);
  at.equal((await bu.estimateBase(id, { enableTools: false })).schemas, 0);
  var badge = {};
  var detail = {};
  function querySelector(selector) {
    return selector === '.cr-base-usage' ? badge : detail;
  }
  var chat = { convId: id, baseRequest: 2, container: { querySelector } };
  ui.displayBase(chat, { conversationId: id, requestId: 2, estimate: updated });
  ui.displayBase(chat, { conversationId: id, requestId: 1, estimate: original });
  at.match(badge.textContent, /Base ~/);
  at.ok(detail.textContent.includes(updated.total.toLocaleString()));
}

async function localAudio() {
  var bytes = Buffer.alloc(48);
  bytes.write('RIFF');
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(4, 40);
  var path;
  async function transcribe(filename) {
    path = filename;
    at.deepEqual(fs.readFileSync(filename), bytes);
    return { text: 'Speech sample' };
  }
  function createAudioClient() {
    return { transcribe };
  }
  var model = { createAudioClient };
  at.equal(await speech.transcribe(model, 'data:audio/wav;base64,' + bytes.toString('base64')), 'Speech sample');
  at.equal(fs.existsSync(path), false);
  await at.rejects(speech.transcribe(model, 'bad'), /Invalid audio/);
}

ts.test('Base preview follows tool registrations and permission changes without counting history', estimateChanges);
ts.test('Local transcription validates audio and removes its temporary input', localAudio);
