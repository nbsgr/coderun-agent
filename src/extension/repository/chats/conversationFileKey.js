// ==========================================
// COLLISION SAFE CONVERSATION FILE KEYS
// ==========================================
import * as ah from 'node:async_hooks';
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as cr from 'node:crypto';

var pinned = new ah.AsyncLocalStorage();

export function currentKey(directory, id) {
  var active = pinned.getStore();
  return active && active.directory === directory && active.id === id ? active.key : null;
}

export function withKey(directory, id, key, operation) {
  return pinned.run({ directory, id, key }, operation);
}

// The tilde namespace cannot be produced by the old underscore sanitizer.
export function conversationFileKey(id, directory) {
  var raw = String(id || 'default');
  var active = currentKey(directory, raw);
  if (directory && active) return active;
  var legacy = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  var ordinary = raw === legacy && raw.length <= 140 && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(raw);
  if (ordinary && !raw.includes('_') && raw === raw.toLowerCase() && process.platform === 'linux') return raw;
  var unique = '~' + cr.createHash('sha256').update(JSON.stringify(raw)).digest('hex');
  // A DOS device cannot be opened as a legacy chat on Windows.
  if (process.platform === 'win32' && /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(legacy)) return unique;
  if (directory && legacy.length <= 200) {
    // Prefer a previously allocated unique name even if a sibling was deleted.
    if (fs.existsSync(pa.join(directory, unique + '.head.json')) || fs.existsSync(pa.join(directory, unique + '.json'))) return unique;
    var owner = readConversationOwner(directory, legacy);
    if (owner) return owner === raw ? legacy : unique;
  }
  if (ordinary && (process.platform === 'linux' || raw === raw.toLowerCase())) return raw;
  return unique;
}

// Inspect only a bounded prefix. Never claim a legacy file with unknown ownership.
export function readConversationOwner(directory, stem) {
  for (var suffix of ['.head.json', '.meta.json', '.json']) {
    var file = pa.join(directory, stem + suffix);
    var descriptor;
    try {
      descriptor = fs.openSync(file, 'r');
      var bytes = Buffer.alloc(8192);
      var size = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
      var prefix = bytes.toString('utf8', 0, size);
      if (size < bytes.length) {
        var id = JSON.parse(prefix).id;
        if (id) return String(id);
      }
      var match = /^\s*\{\s*"id"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(prefix);
      if (match) return JSON.parse(match[1]);
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      if (error instanceof SyntaxError) console.warn('[STORAGE] Invalid chat identity metadata', stem);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      descriptor = undefined;
    }
  }
  return '';
}
