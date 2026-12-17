// ==========================================
// LOAD VERIFIED CHILD JOURNALS BY PARENT
// ==========================================
import * as pe from './preferChildEvidence.js';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as ca from '../chats/conversationStorageAdapter.js';
import * as re from '../chats/journal/readTurnEvents.js';

// Return only verified prefixes. A partial last block must never hide earlier tool results.
export async function readChildJournals(context, parentId) {
  var root = ca.resolveChatsDir(context?.globalStorageUri);
  var children = new Map();
  if (!root || !parentId) return children;
  var dir = pa.join(root, 'journal');
  var prefix = cr.createHash('sha256').update(parentId).digest('hex') + '.';
  var files;
  try {
    files = await fs.readdir(dir);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return children;
  }
  for (var name of files) {
    if (!name.startsWith(prefix) || !/\.(saved|child)$/.test(name)) continue;
    var session = null;
    var damaged = false;
    var events = [];
    try {
      for await (var event of re.readTurnEvents(pa.join(dir, name))) {
        var data = event.payload;
        if (event.conversationId !== parentId) break;
        if (!session && event.type === 'child_prompt' && data.parentSessionId === parentId) session = data.sessionId;
        if (session && data.sessionId === session) events.push({ type: event.type, data, time: event.time });
      }
    } catch (error) {
      if (error.code === 'ENOENT' && name.endsWith('.child')) {
        // A concurrent close atomically changes the extension.
        var closed = name.slice(0, -6) + '.saved';
        if (!files.includes(closed)) files.push(closed);
      } else {
        damaged = true;
        console.warn('[SUBAGENT] Incomplete child journal', name, error.message);
      }
    }
    if (!session) continue;
    if (damaged) events[0].damaged = true;
    var previous = children.get(session);
    if (pe.preferChildEvidence(events, previous)) children.set(session, events);
  }
  return children;
}
