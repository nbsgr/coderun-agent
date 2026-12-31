import * as hk from '../repository/hooks/hookStore.js';
import * as wm from '../manager/agent/workModes.js';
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
var edits = new Set(['rename_symbol', 'format_document', 'organize_imports', 'apply_code_action', 'write_file', 'edit_file', 'patch_file', 'create_folder']);
var reads = new Set(['get_implementations', 'get_type_definition', 'get_hover_info', 'get_call_hierarchy', 'get_diagnostics', 'get_code_actions',
  'inspect_environment', 'read_file', 'read_file_lines', 'list_directory', 'get_file_info', 'search_files',
  'find_in_files', 'list_symbols', 'get_definition', 'find_references', 'document_symbols']);
// These built-ins only interact with the user or the current agent session.
// MCP read-only hints and aliases must never grant an external tool this exemption.
var sessionTools = new Set(['list_hook_events', 'speak', 'ask_question', 'get_current_datetime', 'create_plan', 'update_plan',
  'discover_tools', 'subagent_status', 'subagents_list', 'wait_for_subagent']);
var inspection = new Set(['load_skill', 'query_project_db', 'spawn_subagent', 'pause_subagent', 'resume_subagent',
  'stop_subagent', 'list_attachments', 'recall_attachment', 'recall_tool_result', 'list_mcp_servers', 'check_terminal_state']);

function isSessionTool(name) {
  if (!sessionTools.has(name)) return false;
  var metadata = tr.get(name)?.metadata;
  return metadata && metadata.category !== 'mcp' && !metadata.dangerous && !metadata.needsPermission;
}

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
    type: 'permissionModeState', conversationId: id, ...wm.state(id), mode: ensurePermissionMode(id), locked: Boolean(run)
  }, '[PERMISSION]');
}

export function reserveMode(id, webview, childId) {
  var owner = owners.get(id) || id;
  var run = runs.get(owner);
  // Directly spawned research must inherit Plan even without a chat runner.
  if (!run && childId && !wm.planning(owner) && !modes.has(owner)) return;
  if (!run) {
    run = { count: 0, mode: ensurePermissionMode(owner), webview };
    runs.set(owner, run);
  }
  run.count++;
  if (childId) {
    owners.set(childId, owner);
    wm.link(childId, owner);
  }
  else publishMode(owner, webview);
  var released = false;
  function release() {
    if (released) return;
    released = true;
    if (childId) {
      owners.delete(childId);
      wm.link(childId);
    }
    if (--run.count) return;
    runs.delete(owner);
    hk.reset(owner);
    wm.released(owner);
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

// Use the reserved host mode for both the model instructions and MCP setup.
export function fullAccessActive(id) {
  return Boolean(id && getPermissionMode(id) === 'fullAccess' && vs.workspace?.isTrusted === true && !wm.planning(id));
}

export function permissionPrompt(id) {
  if (!fullAccessActive(id)) return '';
  return '\nFull Access is active. Use permitted tools directly for the requested task, including MCP tools. ' +
    'Do not ask for tool approval via ask_question. Ask only for missing information or decisions. ' +
    'For requested MCP installations use the specified scope, defaulting to isolated. Respect explicit denials and tool restrictions.\n';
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
  var legacy = getPermissionMode(id) === 'readOnly';
  if (!legacy && !wm.planning(id)) return definitions;
  var allowed = [];
  for (var definition of definitions) {
    var name = definition.function?.name || definition.name;
    var tool = tr.resolveAlias(name) || name;
    if (!wm.permitted(id, tool, tr.get(tool)?.metadata)) continue;
    if (tool === 'web_request' && definition.function && wm.planning(id)) {
      var parameters = { type: 'object', properties: { url: { type: 'string', description: 'HTTPS URL' },
        method: { type: 'string', enum: ['GET'] } }, required: ['url'], additionalProperties: false };
      definition = { ...definition, function: { ...definition.function, description: 'Read a public HTTPS URL using GET.', parameters } };
    }
    if (!legacy || reads.has(tool) || inspection.has(tool) || isSessionTool(tool)) allowed.push(definition);
  }
  return allowed;
}

export function toolPolicy(id, name, args, workspace, config) {
  var parent = owners.get(id) || rt.getSessionRuntime(id).parentSessionId;
  var mode = getPermissionMode(id);
  var tool = tr.resolveAlias(name) || name;
  args = args || {};
  var metadata = tr.get(tool)?.metadata;
  if (parent && metadata?.rootOnly) return 'deny';
  if (!wm.permitted(parent || id, tool, metadata, args)) return 'deny';
  var sessionTool = isSessionTool(tool);
  if (!mode && !sessionTool) return ap.requiresApproval(name, args, config) ? 'ask' : 'allow';
  if (pm.getRequestDecision(tool, args, id, parent) === 'deny') return 'deny';
  if (sessionTool) return 'allow';
  if (mode === 'fullAccess' && vs.workspace?.isTrusted !== false) return 'allow';
  if (mode === 'askFirst') return 'ask';
  if (['list_hooks', 'get_hook_logs'].includes(tool) && tr.get(tool)?.metadata?.category === 'hooks') return 'allow';

  // Read Only remains restrictive for legacy callers. Auto Read can request edits.
  if (mode === 'readOnly' && inspection.has(tool)) return 'allow';
  var restricted = mode === 'readOnly' ? 'deny' : 'ask';
  if (!reads.has(tool) && !edits.has(tool)) return restricted;
  var directory = ['inspect_environment', 'create_folder', 'list_directory', 'search_files', 'find_in_files'].includes(tool);
  var target = directory ? args.folder_path || '.' : args.file_path;
  if (!ordinaryPath(workspace, target, edits.has(tool))) return restricted;
  if (reads.has(tool)) return 'allow';
  if (vs.workspace?.isTrusted !== false && mode === 'autoEdit') return 'allow';
  return restricted;
}
