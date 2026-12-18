// ==========================================
// RESOLVE LEGACY IDENTITIES WITHOUT BLOCKING THE HOST
// ==========================================
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as sj from 'stream-json';
import * as sc from 'stream-chain';
import * as ig from 'stream-json/filters/ignore.js';
import * as so from 'stream-json/streamers/stream-object.js';
import * as fk from './conversationFileKey.js';

// Stream large legacy payloads even when their id follows the entire messages array.
export async function readOwner(directory, stem) {
  for (var suffix of ['.head.json', '.json', '.meta.json']) {
    var file = pa.join(directory, stem + suffix);
    try {
      var info = await fs.promises.stat(file);
      if (!info.isFile()) throw new Error('Invalid storage file');
      if (info.size <= 8192) {
        var value = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        if (value.id) return String(value.id);
      } else {
        var source = sc.chain([fs.createReadStream(file), sj.parser(), ig.ignore({ filter: 'messages' }), so.streamObject()]);
        for await (var field of source) {
          if (field.key === 'id' && field.value) return String(field.value);
        }
      }
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      if (suffix !== '.meta.json') throw error;
      console.warn('[STORAGE] Cannot use damaged metadata', error.message);
    }
  }
  return '';
}

export async function resolveConversationKey(id, directory) {
  var raw = String(id || 'default');
  var key = fk.conversationFileKey(raw);
  if (!directory) return key;
  var pinned = fk.currentKey(directory, raw);
  if (pinned) return pinned;
  var legacy = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  var unique = '~' + cr.createHash('sha256').update(JSON.stringify(raw)).digest('hex');
  if (legacy.length > 200 || (process.platform === 'win32' && /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(legacy))) return unique;
  if (await present(directory, unique)) return unique;
  var owner = await readOwner(directory, legacy);
  if (owner) return owner === raw ? legacy : unique;
  return key;
}

async function present(directory, stem) {
  for (var suffix of ['.head.json', '.json', '.pending-generation']) {
    try {
      await fs.promises.access(pa.join(directory, stem + suffix));
      return true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return false;
}
