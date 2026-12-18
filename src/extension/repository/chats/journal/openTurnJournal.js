// ==========================================
// DURABLE TURN EVENT WRITER
// ==========================================
import * as gb from '../locking/storageBarrier.js';
import * as rc from './removeConversation.js';
import * as ot from './observeTurn.js';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as ca from '../conversationStorageAdapter.js';
import * as wj from './writeJournalBlock.js';

var active = new Map();

// Keep raw prompts and provider chunks independent of UI rendering and model projections.
export async function openTurnJournal(context, conversationId, runId, child = false) {
  var root = ca.resolveChatsDir(context && context.globalStorageUri);
  if (!root) return null;
  async function openWhileProtected() {
    await rc.assertWritable(root, conversationId);
    return createWriter(root, context, conversationId, runId, child);
  }
  return gb.withChatLane(root, conversationId, openWhileProtected);
}

async function createWriter(root, context, conversationId, runId, child) {
  var prefix = cr.createHash('sha256').update(conversationId).digest('hex');
  var dir = pa.join(root, 'journal');
  await fs.mkdir(dir, { recursive: true });
  var file = pa.join(dir, prefix + '.' + process.pid + '.' + runId + (child ? '.child' : '.pending'));
  var handle = await fs.open(file, 'wx', 0o600);
  var manifest = ot.createManifest(conversationId);
  var sequence = 0;
  var chain = Promise.resolve();
  var queue = [];
  var queuedBytes = 0;
  var timer;
  var writeState = { failure: null };
  var closed = false;

  function flushFromTimer() {
    flush().catch(function onTimerFlushErr(err) {
      console.debug('[JOURNAL] Deferred flush error captured:', err ? err.message : err);
    });
  }

  // Capture immediately so later object mutations cannot alter pending records.
  function record(type, payload) {
    if (closed) return;
    if (writeState.failure) throw writeState.failure;
    var body = JSON.stringify({ version: 1, conversationId, runId, sequence: ++sequence, type, time: Date.now(), payload });
    if (!child && type !== 'history') {
      var captured = type === 'chunk' && payload.sessionId === conversationId ? payload : JSON.parse(body).payload;
      ot.observeTurn(manifest, type, captured);
    }
    var digest = cr.createHash('sha256').update(body).digest('hex');
    queue.push(digest + ' ' + body + '\n');
    queuedBytes += Buffer.byteLength(body);
    if (queuedBytes >= 65536) return flush();
    if (!timer) timer = setTimeout(flushFromTimer, 40);
  }

  // Serialize batches and retain the first write failure for the next commit barrier.
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!queue.length) return chain;
    var block = queue.join('');
    queue = [];
    queuedBytes = 0;
    function commitQueuedBlock() {
      return wj.writeJournalBlock(handle, block, writeState);
    }
    chain = chain.then(commitQueuedBlock);
    // Some synchronous event producers cannot await the batch. The barrier still rejects.
    chain.catch(function reportDeferredFailure(error) {
      console.error('[JOURNAL] Deferred block failed:', error.message);
    });
    return chain;
  }

  // Only retire a pending file once the history store has acknowledged the turn.
  async function close(committed) {
    if (closed) return;
    closed = true;
    try {
      try {
        await flush();
      } finally {
        await handle.close();
      }
      if (committed && child) await fs.rename(file, file.slice(0, -6) + '.saved');
      if (committed && !child) await fs.rename(file, file.slice(0, -8) + '.events');
    } finally {
      active.delete(file);
    }
  }
  var writer = { context, record, flush, close, conversationId, file, manifest };
  active.set(file, writer);
  return writer;
}

export { active };
