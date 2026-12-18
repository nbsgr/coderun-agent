// ==========================================
// CLEAR CHAT FILES WHILE ALL WRITER LANES ARE HELD
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as ak from '../resolveConversationKey.js';
import * as rg from './restoreGeneration.js';
import * as rc from './removeConversation.js';

import * as lj from './listTurnJournals.js';
import * as cm from './commitRemoval.js';

// A busy journal in another window vetoes the whole operation before any unlink.
export async function clearStorage(directory, context, id, update, inlineIds) {
  await fs.mkdir(directory, { recursive: true });
  var files = await lj.listTurnJournals(context, id, 'plan');
  for (var name of await fs.readdir(directory)) {
    if (/^[~A-Za-z0-9_-]+\.pending-generation$/.test(name)) await rg.restoreGeneration(directory, name.slice(0, -19));
  }
  var names = new Set(await fs.readdir(directory));
  var owners = new Set(id ? [id] : inlineIds);
  var target = id && await ak.resolveConversationKey(id, directory);
  var stems = new Set();
  for (var file of names) {
    var match = /^([~A-Za-z0-9_-]+)\.(?:jsonl|(?:head\.|idx\.|meta\.)?json|idxp\..+)$/.exec(file);
    if (!match || (id && match[1] !== target)) continue;
    stems.add(match[1]);
    files.push(pa.join(directory, file));
  }
  for (var stem of stems) {
    var owner = await ak.readOwner(directory, stem);
    if (id && owner !== id) throw new Error('Unable to verify conversation ownership before deletion');
    owners.add(owner || stem);
  }
  if (!id && names.has('blobs')) {
    var blobs = pa.join(directory, 'blobs');
    for (var blob of await fs.readdir(blobs)) {
      if (/^[a-f0-9]{64}\.txt$/.test(blob)) files.push(pa.join(blobs, blob));
    }
  }
  var markers = [];
  for (var key of owners) {
    var marker = pa.basename(rc.tombstone(directory, key));
    if (!names.has(marker)) markers.push(marker);
  }
  await cm.commitRemoval(directory, files, markers, update);
}
