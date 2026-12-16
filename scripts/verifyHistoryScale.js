// ==========================================
// OPT-IN LARGE HISTORY AND OUTPUT INTEGRITY CHECK
// ==========================================
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cr from 'node:crypto';
import * as js from '../src/extension/repository/chats/jsonlChatStore.js';
import * as ds from '../src/extension/manager/chats/conversationDeltaSync.js';
import * as tb from '../src/extension/repository/chats/toolBlobStore.js';

// Compare hashes without printing the payload.
function digest(text) {
  return cr.createHash('sha256').update(text).digest('hex');
}

// Generate many unique messages without building a large source array.
async function* messages() {
  for (var i = 1; i <= 100000; i++) {
    yield { role: i % 2 ? 'user' : 'assistant', msgId: 'm' + i, seq: i, content: 'message ' + i };
  }
}

// All writes go to a unique disposable directory.
async function verifyScale() {
  var dir = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-scale-'));
  try {
    var start = performance.now();
    var written = await js.writeJsonlConversationStream(dir, { id: 'scale' }, messages());
    at.equal(written.messageCount, 100000);
    console.log('[SCALE] 100000 messages written and verified in ms', Math.round(performance.now() - start));
    var appendStart = performance.now();
    var appended = await js.applyDeltaToJsonlConversation(dir, 'scale', {
      upsertMessages: [{ role: 'user', msgId: 'last', content: 'final prompt' }]
    }, ds.applyConversationDeltaToRecord);
    at.equal(appended.totalMessageCount, 100001);
    console.log('[SCALE] Append ms', Math.round(performance.now() - appendStart));
    var full = await js.readFullJsonlConversation(dir, 'scale');
    at.equal(full.messages.length, 100001);
    for (var i = 1; i <= 100000; i++) at.equal(full.messages[i - 1].content, 'message ' + i);
    at.equal(full.messages.at(-1).content, 'final prompt');
    var large = 'x'.repeat(100 * 1024 * 1024);
    var expected = digest(large);
    var saved = await tb.externalizeToolMessageBlobs(dir, { role: 'tool', tool_call_id: 'large', content: large });
    at.equal(saved.message.contentBlobRef.hash, expected);
    var loaded = await tb.hydrateToolMessageBlobs(dir, saved.message);
    at.equal(digest(loaded.content), expected);
    console.log('[SCALE] Verified all records and 100 MiB tool output');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

await verifyScale();
