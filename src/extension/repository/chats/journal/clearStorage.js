// ==========================================
// CLEAR CHAT FILES WHILE ALL WRITER LANES ARE HELD
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as ak from '../resolveConversationKey.js';
import * as rg from './restoreGeneration.js';
import * as rc from './removeConversation.js';

export async function clearStorage(directory) {
  await fs.mkdir(directory, { recursive: true });
  for (var name of await fs.readdir(directory)) {
    if (name.endsWith('.pending-generation')) await rg.restoreGeneration(directory, name.slice(0, -19));
  }
  var stems = new Set();
  for (var file of await fs.readdir(directory)) {
    var match = /^([~A-Za-z0-9_-]+)\.(?:jsonl|(?:head\.|idx\.|meta\.)?json|idxp\..+)$/.exec(file);
    if (match) stems.add(match[1]);
  }
  for (var stem of stems) {
    var owner = await ak.readOwner(directory, stem);
    await rc.removeConversation(directory, stem, owner || stem);
  }
  // Reach this point only after successful removal of every referring payload.
  var blobs = pa.join(directory, 'blobs');
  try {
    for (var blob of await fs.readdir(blobs)) {
      if (/^[a-f0-9]{64}\.txt$/.test(blob)) await fs.unlink(pa.join(blobs, blob));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
