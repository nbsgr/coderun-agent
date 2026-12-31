import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as locks from './chats/locking/withConversationLock.js';

export function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// Read backwards in byte blocks so a split UTF-8 character is decoded only once.
export async function page(file, before, limit = 1) {
  var handle;
  try {
    handle = await fs.open(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return { rows: [], cursor: 0 };
    throw error;
  }
  var rows = [];
  try {
    var size = (await handle.stat()).size;
    var cursor = Math.min(before ?? size, size);
    var tail = Buffer.alloc(0);
    while (cursor > 0) {
      var length = Math.min(cursor, 8192);
      cursor -= length;
      var block = Buffer.alloc(length);
      var read = await handle.read(block, 0, length, cursor);
      if (read.bytesRead !== length) throw new Error('Incomplete intelligence read');
      var bytes = Buffer.concat([block, tail]);
      var end = bytes.length;
      for (var i = length - 1; i >= (cursor ? 0 : -1); i--) {
        if (i >= 0 && bytes[i] !== 10) continue;
        var line = bytes.toString('utf8', i + 1, end);
        end = i;
        if (!line.trim()) continue;
        try {
          var row = JSON.parse(line);
          if (row.v !== 1 || !Number.isSafeInteger(row.seq) || !row.state || !row.id) continue;
          rows.push(row);
          if (rows.length === limit) return { rows, cursor: cursor + i + 1 };
        } catch {
          console.warn('[INPUTS] Skipping incomplete journal entry');
        }
      }
      tail = bytes.subarray(0, end);
      if (tail.length > 1048576) throw new Error('Oversized intelligence record');
    }
    return { rows, cursor: 0 };
  } finally {
    await handle.close();
  }
}

export async function change(file, operation, edit) {
  async function append() {
    var previous = (await page(file)).rows[0];
    var state = await edit(previous?.state, previous?.seq || 0);
    if (!state) return previous;
    var row = { v: 1, seq: (previous?.seq || 0) + 1, id: crypto.randomUUID(), at: Date.now(), operation, state };
    await fs.mkdir(path.dirname(file), { recursive: true });
    var handle = await fs.open(file, 'a+');
    try {
      var size = (await handle.stat()).size;
      var last = Buffer.alloc(1);
      if (size) await handle.read(last, 0, 1, size - 1);
      var separator = size && last[0] !== 10 ? '\n' : '';
      await handle.appendFile(separator + JSON.stringify(row) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    if ((await page(file)).rows[0]?.id !== row.id) throw new Error('Intelligence write verification failed');
    return row;
  }
  return locks.withConversationLock(path.dirname(file), path.basename(file), append);
}
