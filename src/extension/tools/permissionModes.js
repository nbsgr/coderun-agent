// Chat-scoped policy. Only the extension host can authorize a tool.
import * as wr from '../controller/ipc/webviewResponder.js';
import * as vs from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as rt from '../agents/state/runtime.js';
import * as pm from './permissions.js';
import * as ps from './pathSecurity.js';
import * as tr from './toolRegistry.js';
import * as ap from './approvalSystem.js';

var modes = new Map();
var names = ['readOnly', 'askFirst', 'autoRead', 'autoEdit', 'fullAccess'];
var edits = new Set(['write_file', 'edit_file', 'patch_file', 'create_folder']);
var reads = new Set(['read_file', 'read_file_lines', 'list_directory', 'get_file_info', 'search_files',
  'find_in_files', 'list_symbols', 'get_definition', 'find_references', 'document_symbols']);
var inspection = new Set(['get_current_datetime', 'ask_question', 'create_plan', 'update_plan', 'query_project_db',
  'spawn_subagent', 'subagent_status', 'subagents_list', 'wait_for_subagent', 'pause_subagent', 'resume_subagent',
  'stop_subagent', 'discover_tools', 'list_attachments', 'recall_attachment', 'recall_tool_result', 'list_mcp_servers', 'check_terminal_state']);

// Hold the confirmed mode through replacements, cancellation and detached children.
var runs = new Map();
var owners = new Map();

export function isModeLocked(id) {
  return runs.has(owners.get(id) || id);
}

export function publishMode(id, webview) {
  var run = runs.get(id);
  if (run && webview) run.webview = webview;
  wr.postWebviewMessage(webview, {
    type: 'permissionModeState', conversationId: id, mode: ensurePermissionMode(id), locked: Boolean(run)
  }, '[PERMISSION]');
}

export function reserveMode(id, webview, childId) {
  var owner = owners.get(id) || id;
  var run = runs.get(owner);
  if (!run && childId) return;
  if (!run) {
    run = { count: 0, mode: ensurePermissionMode(owner), webview };
    runs.set(owner, run);
  }
  run.count++;
  if (childId) owners.set(childId, owner);
  else publishMode(owner, webview);
  var released = false;
  function release() {
    if (released) return;
    released = true;
    if (childId) owners.delete(childId);
    if (--run.count) return;
    runs.delete(owner);
    publishMode(owner, run.webview);
  }
  return release;
}

export function ensurePermissionMode(id) {
  if (!modes.has(id)) modes.set(id, 'askFirst');
  return modes.get(id);
}

export function setPermissionMode(id, mode) {
  if (!id || isModeLocked(id) || !names.includes(mode) || (mode === 'fullAccess' && vs.workspace?.isTrusted === false)) return false;
  if (modes.get(id) !== mode) {
    modes.set(id, mode);
    pm.cancelSessionPending(id);
  }
  return true;
}

export function getPermissionMode(id) {
  var owner = owners.get(id) || rt.getSessionRuntime(id).parentSessionId || id;
  return runs.get(owner)?.mode || modes.get(owner);
}

// Check the requested path and the resolved target, including links and sandbox paths.
export function ordinaryPath(workspace, file, editing) {
  if (!workspace || typeof file !== 'string' || !file.trim()) return false;
  var root = ps.getCanonicalWorkspace(workspace);
  var checked = ps.resolveSafePath(file, workspace);
  if (!root || !checked.safe || !ps.compareCanonicalPaths(checked.canonicalPath, root)) return false;
  var relative = path.relative(root, checked.canonicalPath);
  var sensitive = /(^|[\\/])(\.[^\\/]+|node_modules|credentials?([._-].*)?|secrets?([._-].*)?|id_(rsa|ed25519|ecdsa).*|.*\.(pem|key|pfx|p12|jks|kdbx))([\\/]|$)/i;
  if (sensitive.test(relative) || sensitive.test(file.replace(/^\.[\\/]/, ''))) return false;
  if (editing && /^(package\.json|makefile|dockerfile|.*\.config\.[cm]?[jt]s)$/i.test(path.basename(relative))) return false;
  if (fs.existsSync(checked.canonicalPath)) {
    var stat = fs.statSync(checked.canonicalPath);
    if (stat.isFile() && stat.nlink > 1) return false;
  }
  return true;
}

// Remove disallowed tools from the model's list as well as enforcing at dispatch.
export function visibleTools(id, definitions) {
  if (getPermissionMode(id) !== 'readOnly') return definitions;
  var allowed = [];
  for (var definition of definitions) {
    var name = definition.function?.name || definition.name;
    if (reads.has(name) || inspection.has(name)) allowed.push(definition);
  }
  return allowed;
}

export function toolPolicy(id, name, args, workspace, config) {
  var parent = owners.get(id) || rt.getSessionRuntime(id).parentSessionId;
  var mode = getPermissionMode(id);
  var tool = tr.resolveAlias(name) || name;
  if (tool === 'speak') return pm.getRequestDecision(tool, args, id, parent) === 'deny' ? 'deny' : 'allow';
  if (!mode) return ap.requiresApproval(name, args, config) ? 'ask' : 'allow';
  args = args || {};
  if (pm.getRequestDecision(tool, args, id, parent) === 'deny') return 'deny';
  if (mode === 'fullAccess' && vs.workspace?.isTrusted !== false) return 'allow';
  if (mode === 'askFirst') return 'ask';

  // Read Only remains restrictive for legacy callers. Auto Read can request edits.
  if (mode === 'readOnly' && inspection.has(tool)) return 'allow';
  var restricted = mode === 'readOnly' ? 'deny' : 'ask';
  if (!reads.has(tool) && !edits.has(tool)) return restricted;
  var directory = ['create_folder', 'list_directory', 'search_files', 'find_in_files'].includes(tool);
  var target = directory ? args.folder_path || '.' : args.file_path;
  if (!ordinaryPath(workspace, target, edits.has(tool))) return restricted;
  if (reads.has(tool)) return 'allow';
  if (vs.workspace?.isTrusted !== false && mode === 'autoEdit') return 'allow';
  return restricted;
}
