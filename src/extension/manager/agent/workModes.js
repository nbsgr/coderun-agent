// ==========================================
// WORKSPACE CHAT WORKFLOW AND PLAN REVISIONS
// ==========================================
var storage;
var states = new Map();
var parents = new Map();
var pendingRemoval = new Set();
var research = new Map();
var key = 'coderun.workflow.v1';
var allowed = new Set([
  'read_file', 'read_file_lines', 'list_directory', 'get_file_info', 'search_files', 'find_in_files',
  'list_symbols', 'get_definition', 'find_references', 'document_symbols', 'create_plan', 'update_plan',
  'ask_question', 'speak', 'get_current_datetime', 'discover_tools', 'recall_tool_result',
  'list_attachments', 'recall_attachment', 'spawn_subagent', 'subagent_status', 'subagents_list',
  'wait_for_subagent', 'list_hooks', 'list_hook_events', 'get_hook_logs', 'web_request'
]);

export function initialize(context) {
  storage = context?.workspaceState;
  states = new Map(storage?.get(key, []) || []);
  research.clear();
  parents.clear();
  pendingRemoval.clear();
}

export function link(id, parent) {
  if (parent) parents.set(id, parent);
  else parents.delete(id);
}

export function state(id) {
  return states.get(parents.get(id) || id) || { workMode: 'act', revision: 0 };
}

export function planning(id) {
  return state(id).workMode === 'plan';
}

export function permitted(id, name, metadata, args) {
  if (!planning(id)) return true;
  if (metadata?.category === 'mcp' || name.startsWith('mcp__')) return metadata?.readOnly === true && research.get(name) === metadata && name.startsWith('mcp__');
  if (name === 'web_request' && args) {
    if (String(args.method || 'GET').toUpperCase() !== 'GET' || args.body || args.headers) return false;
    try {
      var url = new URL(args.url);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }
  return allowed.has(name);
}

export function researchEnabled(name, metadata) {
  return research.get(name) === metadata;
}

export function setResearch(name, metadata) {
  if (!metadata) research.delete(name);
  else if (metadata.category === 'mcp' && metadata.readOnly === true && metadata.researchEligible === true) research.set(name, metadata);
}

// Keep restrictions in force if a deleted chat still has a running worker.
export function forget(id, locked) {
  var ids = id ? [id] : Array.from(states.keys());
  for (var session of ids) {
    if (locked(session)) pendingRemoval.add(session);
    else states.delete(session);
  }
  save();
}

export function released(id) {
  if (!pendingRemoval.delete(id)) return;
  states.delete(id);
  save();
}

function persist(id, next) {
  states.set(id, next);
  save();
}

function save() {
  var rows = [];
  for (var entry of states) {
    if (!pendingRemoval.has(entry[0])) rows.push(entry);
  }
  storage?.update(key, rows).catch(function failed(error) {
    console.warn('[PLAN] Unable to save workflow', error.message);
  });
}

export function change(id, mode, revision) {
  if (!['plan', 'act'].includes(mode) || parents.has(id)) return false;
  var current = state(id);
  var next = { ...current, workMode: mode };
  if (revision !== undefined) {
    if (!planning(id) || mode !== 'act' || !current.draft || current.revision !== revision) return false;
    next.completed = false;
    next.approved = current.draft;
    next.approvedRevision = revision;
  } else if (mode === 'plan' || current.workMode !== mode) {
    if (current.completed) delete next.draft;
    delete next.completed;
    delete next.approved;
    delete next.approvedRevision;
  }
  persist(id, next);
  return true;
}

export function draft(id, text) {
  if (!planning(id) || parents.has(id) || !text?.trim()) return;
  var current = state(id);
  persist(id, { ...current, draft: text.trim(), revision: current.revision + 1 });
}

export function complete(id) {
  var current = state(id);
  if (!parents.has(id) && current.approved && !current.completed) persist(id, { ...current, completed: true });
}

export function prompt(id) {
  var current = state(id);
  if (planning(id)) {
    return '\n\n## PLAN MODE. Investigate only. Do not edit, execute commands or run hooks. Ask clarifying questions when needed. ' +
      'Delegate only read-only research. Finish with a detailed proposal including goals, affected paths, risks, numbered phases, tests and open decisions. ' +
      'Use create_plan or update_plan for the checklist. The user reviews the proposal before starting Act.\n' +
      (current.draft ? 'Previous draft to revise:\n' + JSON.stringify(current.draft) : '');
  }
  return '\n\n## ACT MODE. Inspect relevant files before editing. For project automation requested by the user, use list_hook_events and the hooks tools. Never edit hooks.json to bypass review.\n' +
    (current.approved && !current.completed ? 'Approved plan revision ' + current.approvedRevision + '. Recheck current files and ask before major deviations.\n' + JSON.stringify(current.approved) : '');
}
