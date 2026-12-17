// ==========================================
// READ HISTORICAL SUBAGENT EVIDENCE
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as re from '../chats/journal/readTurnEvents.js';
import * as js from '../chats/jsonlChatStore.js';

// Read scoped application storage only. Other profiles and fallback test traces are excluded.
export async function readLegacyChildren(root) {
  var sessions = new Map();
  var parents = new Map();
  var sources = new Set();
  var chats = pa.join(root, 'chats');
  for (var name of await fs.readdir(pa.join(root, 'traces'))) {
    if (!name.endsWith('.json')) continue;
    var file = pa.join(root, 'traces', name);
    for (var trace of [].concat(JSON.parse(await fs.readFile(file, 'utf8')))) {
      if (trace.agentType !== 'subagent' || !trace.sessionId || !/^cr_[a-zA-Z0-9_-]+$/.test(trace.parentSessionId)) continue;
      sources.add(file);
      if (sessions.has(trace.sessionId)) throw new Error('Ambiguous historical child ' + trace.sessionId);
      sessions.set(trace.sessionId, { trace, events: [] });
      parents.set(trace.parentSessionId, []);
    }
  }
  var files = new Set(await fs.readdir(chats));
  for (var parent of parents.keys()) {
    var chat = null;
    if (files.has(parent + '.head.json')) {
      chat = await js.readFullJsonlConversation(chats, parent);
      for (var part of files) {
        if (part.startsWith(parent + '.')) sources.add(pa.join(chats, part));
      }
    } else if (files.has(parent + '.json')) {
      var path = pa.join(chats, parent + '.json');
      chat = JSON.parse(await fs.readFile(path, 'utf8'));
      sources.add(path);
    }
    for (var msg of chat?.messages || []) {
      if (msg.tool_name === 'spawn_subagent') parents.get(parent).push(msg.rawResult || msg.result);
      for (var child of msg.childTurns || []) {
        var saved = sessions.get(child.sessionId);
        if (saved?.trace.parentSessionId === parent && child.events?.length) saved.events = child.events;
      }
    }
  }
  var dir = pa.join(chats, 'journal');
  for (var journal of await fs.readdir(dir)) {
    if (!/\.(events|recovered)$/.test(journal)) continue;
    var source = pa.join(dir, journal);
    var groups = new Map();
    for await (var event of re.readTurnEvents(source)) {
      var sid = event.payload?.sessionId;
      var item = sessions.get(sid);
      if (!item || event.conversationId !== item.trace.parentSessionId) continue;
      if (!groups.has(sid)) groups.set(sid, []);
      groups.get(sid).push({ type: event.type, data: event.payload, time: event.time });
      sources.add(source);
    }
    for (var [id, events] of groups) {
      if (events.length >= sessions.get(id).events.length) sessions.get(id).events = events;
    }
  }
  return { sessions, parents, sources };
}
