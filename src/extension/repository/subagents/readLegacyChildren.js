// ==========================================
// READ HISTORICAL SUBAGENT EVIDENCE
// ==========================================
import * as pe from './preferChildEvidence.js';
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
  for (var name of await listFiles(pa.join(root, 'traces'))) {
    if (!name.endsWith('.json')) continue;
    var file = pa.join(root, 'traces', name);
    var parsed;
    try {
      parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      console.warn('[CHILD REPAIR] Retaining unreadable trace', name, error.message);
      continue;
    }
    for (var trace of [].concat(parsed)) {
      if (trace?.agentType !== 'subagent' || !trace.sessionId || !/^cr_[a-zA-Z0-9_-]+$/.test(trace.parentSessionId)) continue;
      sources.add(file);
      if (sessions.has(trace.sessionId)) throw new Error('Ambiguous historical child ' + trace.sessionId);
      sessions.set(trace.sessionId, { trace, events: [] });
      parents.set(trace.parentSessionId, []);
    }
  }
  var files = new Set(await fs.readdir(chats));
  for (var entry of files) {
    var match = /^(cr_[a-zA-Z0-9_-]+)(?:\.head)?\.json$/.exec(entry);
    if (match && !parents.has(match[1])) parents.set(match[1], []);
  }
  for (var parent of parents.keys()) {
    var chat = null;
    var paths = [];
    if (files.has(parent + '.head.json')) {
      chat = await js.readFullJsonlConversation(chats, parent);
      for (var part of files) {
        if (part.startsWith(parent + '.')) paths.push(pa.join(chats, part));
      }
    } else if (files.has(parent + '.json')) {
      var path = pa.join(chats, parent + '.json');
      chat = JSON.parse(await fs.readFile(path, 'utf8'));
      paths.push(path);
    }
    for (var msg of chat?.messages || []) {
      if (msg.tool_name === 'spawn_subagent') parents.get(parent).push(msg.rawResult || msg.result);
      for (var child of msg.childTurns || []) {
        for (var prompt of child.events || []) {
          if (prompt.type === 'child_prompt') registerPrompt(sessions, parents, parent, prompt.data);
        }
        var saved = sessions.get(child.sessionId);
        if (saved?.trace.parentSessionId === parent && child.events?.length &&
            pe.preferChildEvidence(child.events, saved.events)) saved.events = child.events;
      }
    }
    if (parents.get(parent).length || chat?.messages?.some(hasChildren)) {
      for (var original of paths) sources.add(original);
    }
  }
  var dir = pa.join(chats, 'journal');
  for (var journal of await listFiles(dir)) {
    if (!/\.(events|recovered)$/.test(journal)) continue;
    var source = pa.join(dir, journal);
    var groups = new Map();
    for await (var event of re.readTurnEvents(source)) {
      var sid = event.payload?.sessionId;
      if (event.type === 'child_prompt') registerPrompt(sessions, parents, event.conversationId, event.payload);
      var item = sessions.get(sid);
      if (!item || event.conversationId !== item.trace.parentSessionId) continue;
      if (!groups.has(sid)) groups.set(sid, []);
      groups.get(sid).push({ type: event.type, data: event.payload, time: event.time });
      sources.add(source);
    }
    for (var [id, events] of groups) {
      if (pe.preferChildEvidence(events, sessions.get(id).events)) sessions.get(id).events = events;
    }
  }
  return { sessions, parents, sources };
}

// Journal-only children are accepted only with an explicit parent and child identity.
function registerPrompt(sessions, parents, parent, prompt) {
  if (!prompt?.sessionId || prompt.parentSessionId !== parent || sessions.has(prompt.sessionId)) return;
  if (!parents.has(parent)) parents.set(parent, []);
  var trace = { ...prompt, agentType: 'subagent', id: prompt.sessionId, steps: [] };
  sessions.set(prompt.sessionId, { trace, events: [] });
}

function hasChildren(message) {
  return Boolean(message.childTurns?.length);
}

async function listFiles(dir) {
  try {
    return await fs.readdir(dir);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}
