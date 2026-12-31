// toolCardRenderer.js
// Formats tool names/results and builds collapsible tool cards and live progress action lines.
// Pure functions, traditional function declarations only.

import * as groups from './toolGroups.js';
import * as cx from '../chats/chatContextState.js';
import * as um from './unifiedToolMediaRenderer.js';
import * as ti from './toolInputBlockUpdater.js';
import * as al from './toolActionLogRenderer.js';
import * as tor from './toolOutputReader.js';

// ==========================================
// CHAT TOOL CARD RENDERER
// ==========================================

export function formatToolName(name) {
  var map = {
    'read_file': 'Read File',
    'read_file_lines': 'Read File Lines',
    'write_file': 'Write File',
    'edit_file': 'Edit File',
    'patch_file': 'Patch File',
    'delete_file': 'Delete File',
    'create_folder': 'Create Folder',
    'delete_folder': 'Delete Folder',
    'list_directory': 'List Directory',
    'search_files': 'Search Files',
    'get_file_info': 'File Info',
    'run_terminal': 'Run Terminal',
    'terminal_input': 'Terminal Input',
    'stop_terminal': 'Stop Terminal',
    'check_terminal_state': 'Check Terminal State',
    'create_plan': 'Create Plan',
    'update_plan': 'Update Plan',
    'get_current_datetime': 'Get Datetime',
    'sandbox': 'User Sandbox',
    'add_mcp_server': 'Add MCP Server',
    'list_mcp_servers': 'List MCP Servers',
    'check_mcp_package': 'Check MCP Package',
    'install_mcp_package': 'Install MCP Package',
    'remove_mcp_server': 'Remove MCP Server',
    'ask_question': 'Ask Question',
    'speak': 'Spoken Update',
    'spawn_subagent': 'Spawn Subagent',
    'subagent_response': 'Subagent Response',
    'subagent_status': 'Subagent Status',
    'subagents_list': 'Subagents List',
    'stop_subagent': 'Stop Subagent',
    'wait_for_subagent': 'Wait For Subagent',
    'pause_subagent': 'Pause Subagent',
    'resume_subagent': 'Resume Subagent'
  };
  if (map[name]) return map[name];
  if (!name) return 'Tool';
  if (name.startsWith('mcp__puppeteer__') || name.startsWith('puppeteer_')) {
    var puppeteerAction = name.replace(/^mcp__puppeteer__/, '').replace(/^puppeteer_/, '');
    return 'Browser: ' + puppeteerAction.replace(/_/g, ' ');
  }
  if (name.startsWith('mcp__memory__') || name.startsWith('memory_')) {
    var memoryAction = name.replace(/^mcp__memory__/, '').replace(/^memory_/, '');
    return 'Memory: ' + memoryAction.replace(/_/g, ' ');
  }
  if (name.startsWith('mcp__')) {
    var parts = name.split('__');
    var sName = parts[1] || 'MCP';
    var tName = parts[2] || parts[1];
    return sName + ': ' + tName.replace(/_/g, ' ');
  }
  return name.replace(/_/g, ' ');
}

export function getToolSubtitle(toolName, args) {
  if (!args) return '';
  if (toolName === 'spawn_subagent' || toolName === 'subagent_response') {
    var rolePrefix = args.role ? '[' + String(args.role).toUpperCase() + '] ' : '';
    var subTitleName = args.name || args.agentId || args.id || '';
    return rolePrefix + (subTitleName ? subTitleName + ' — ' : '') + (args.task ? cx.truncate(args.task, 40) : '');
  }
  if (toolName === 'wait_for_subagent') {
    return args.name ? (args.name + ' (' + (args.agentId || '') + ')') : (args.agentId || '');
  }
  if (toolName === 'read_file_lines') {
    var rangedPath = args.path || args.file_path || args.target_file || '';
    if (args.start_line) {
      return rangedPath + (args.end_line ? (' (L' + args.start_line + '-' + args.end_line + ')') : (' (from L' + args.start_line + ')'));
    }
    return rangedPath;
  }
  if (toolName === 'read_file' || toolName === 'write_file' || toolName === 'edit_file' || toolName === 'delete_file') {
    return args.path || args.file_path || args.target_file || '';
  }
  if (toolName === 'run_terminal') {
    return args.command || args.cmd || args.commandLine || '';
  }
  if (toolName === 'check_terminal_state') {
    var isBg = (args && (args.background === true || args.terminal === 'background' || args.terminal === 'bg'));
    return isBg ? 'Background Terminal (CodeRun(BG))' : 'Main Terminal (CodeRun(main))';
  }
  if (toolName === 'add_mcp_server') {
    var mcpLabel = args.name || 'MCP Server';
    var mcpTransport = args.transport || 'stdio';
    var mcpEndpoint = mcpTransport === 'stdio' ? (args.command || '') : (args.url || '');
    return mcpLabel + ' (' + mcpTransport + (mcpEndpoint ? ': ' + mcpEndpoint : '') + ')';
  }
  if (toolName === 'list_mcp_servers') {
    return 'Configured MCP Servers';
  }
  if (toolName === 'check_mcp_package') {
    return args.package_name || args.command || 'MCP Package';
  }
  if (toolName === 'install_mcp_package') {
    var pkgLabel = args.package_name || 'package';
    var ecoLabel = args.ecosystem ? (args.ecosystem + ', ') : '';
    var scopeLabel = args.scope || 'isolated';
    return pkgLabel + ' (' + ecoLabel + scopeLabel + ')';
  }
  if (toolName === 'remove_mcp_server') {
    return args.server_id || '';
  }
  if (toolName === 'ask_question') {
    return args.question || '';
  }
  if (toolName === 'speak') {
    return args.text || '';
  }
  if (toolName === 'list_directory' || toolName === 'create_folder' || toolName === 'delete_folder') {
    return args.folder_path || args.path || args.dir_path || args.directory_path || '';
  }
  if (toolName === 'search_files' || toolName === 'find_in_files') {
    return args.query || args.glob_pattern || args.regex || args.pattern || '';
  }
  if (toolName === 'get_file_info') {
    return args.file_path || args.path || '';
  }
  return args.url || args.command || args.path || args.file_path || args.folder_path || args.glob_pattern || args.target_file || args.message || args.query || '';
}

export function sanitizeToolArgs(args) {
  if (!args || typeof args !== 'object') return args;
  var clean = {};
  var keys = Object.keys(args);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (!k.startsWith('_')) {
      if ((k === 'env' || k === 'headers') && args[k] && typeof args[k] === 'object' && !Array.isArray(args[k])) {
        var maskedMap = {};
        var mapKeys = Object.keys(args[k]);
        for (var mi = 0; mi < mapKeys.length; mi++) {
          maskedMap[mapKeys[mi]] = '***';
        }
        clean[k] = maskedMap;
      } else {
        clean[k] = args[k];
      }
    }
  }
  return clean;
}

export function getToolIcon(name) {
  var iconMap = {
    'read_file': '📄',
    'read_file_lines': '📄',
    'write_file': '✏️',
    'edit_file': '📝',
    'patch_file': '📝',
    'delete_file': '🗑️',
    'create_folder': '📁',
    'delete_folder': '🗑️',
    'list_directory': '📂',
    'search_files': '🔍',
    'get_file_info': 'ℹ️',
    'run_terminal': '💻',
    'terminal_input': '⌨️',
    'stop_terminal': '🛑',
    'check_terminal_state': '📊',
    'create_plan': '📋',
    'update_plan': '📋',
    'get_current_datetime': '🕒',
    'sandbox': '📦',
    'add_mcp_server': '🔌',
    'list_mcp_servers': '🔌',
    'check_mcp_package': '🔍',
    'install_mcp_package': '📦',
    'remove_mcp_server': '🗑️',
    'ask_question': '❓',
    'speak': '🔊',
    'listBrowserPages': '🌐',
    'screenshotPage': '📸',
    'spawn_subagent': '🤖',
    'subagent_response': '🤖',
    'wait_for_subagent': '⏳',
    'subagent_status': '📊',
    'subagents_list': '👥'
  };
  if (iconMap[name]) return iconMap[name];
  if (name && (name.includes('puppeteer') || name.includes('browser'))) {
    return '🌐';
  }
  if (name && name.includes('memory')) {
    return '🧠';
  }
  if (name && name.includes('github')) {
    return '🐙';
  }
  return '🛠️';
}

function formatToolResultText(toolName, result) {
  if (!result) return '';
  if (toolName === 'create_plan' || toolName === 'update_plan') {
    if (result.success === false || result.error) return result.message || result.error || 'Plan change rejected.';
    var planVal = result.plan;
    if (planVal) {
      return typeof planVal === 'string' ? planVal : JSON.stringify(planVal, null, 2);
    }
  }
  if (toolName === 'spawn_subagent') {
    var agentId = result.agentId || result.id || (result.args && (result.args.id || result.args.agentId || result.args.subagent_id)) || '';
    var agentName = result.name || (result.args && result.args.name) || agentId;
    var status = result.status || 'completed';
    var role = result.role || (result.args && result.args.role) || 'coder';
    var subSummary = (result && (result.summary || result.output || result.content)) || (result && result.result && (result.result.summary || result.result.output || result.result.content)) || '';
    var execMode = (result && result.execution) || (result && result.args && result.args.execution) || '';
    if (execMode !== 'wait' || (subSummary && typeof subSummary === 'string' && subSummary.indexOf('is running on the assigned task') !== -1)) {
      return '✓ Subagent [' + String(role).toUpperCase() + '] ' + agentName + ' is running on the assigned task and will return the response.';
    }
    if (status !== 'running' && status !== 'starting' && subSummary) {
      var header = '✓ Subagent [' + String(role).toUpperCase() + '] ' + agentName + ' finished (' + status + ').';
      var cleanOutput = typeof subSummary === 'string' ? subSummary : JSON.stringify(subSummary, null, 2);
      return header + '\n\n' + cleanOutput;
    }
    return '✓ Subagent [' + String(role).toUpperCase() + '] ' + agentName + ' is running on the assigned task and will return the response.';
  }
  if (toolName === 'wait_for_subagent') {
    var subRes = (result && result.result) || result || {};
    var subAgentId = (result && (result.agentId || result.subagent_id)) || subRes.subagent_id || subRes.agentId || 'subagent';
    var subName = (result && result.name) || subRes.name || subAgentId;
    var subStatus = subRes.status || (result && result.status) || 'completed';
    var subSummary = (result && (result.summary || result.output || result.content)) || subRes.summary || subRes.output || subRes.content || '';
    var subRole = subRes.role || (result && result.role) || 'coder';
    var header = '✓ Subagent [' + String(subRole).toUpperCase() + '] ' + subName + ' finished (' + subStatus + ').';
    if (!subSummary) return header;
    var cleanOutput = typeof subSummary === 'string' ? subSummary : JSON.stringify(subSummary, null, 2);
    return header + '\n\n' + cleanOutput;
  }
  if (toolName === 'subagent_response') {
    var srRes = (result && result.result) || result || {};
    var srAgentId = (result && (result.subagent_id || result.agentId || result.id)) || srRes.subagent_id || srRes.agentId || srRes.id || 'subagent';
    var srName = (result && result.name) || srRes.name || srAgentId;
    var srStatus = srRes.status || (result && result.status) || 'completed';
    var srSummary = (result && (result.output || result.summary || result.content)) || srRes.output || srRes.summary || srRes.content || '';
    var srRole = srRes.role || (result && result.role) || 'coder';
    var srHeader = '✓ Subagent [' + String(srRole).toUpperCase() + '] ' + srName + ' finished (' + srStatus + ').';
    if (!srSummary) return srHeader;
    var srClean = typeof srSummary === 'string' ? srSummary : JSON.stringify(srSummary, null, 2);
    if (srClean.indexOf('finished (' + srStatus + ')') !== -1) {
      return srClean;
    }
    return srHeader + '\n\n' + srClean;
  }
  if (toolName === 'subagent_status') {
    var stRes = (result && result.result) || result || {};
    var stAgentId = (result && (result.agentId || result.subagent_id)) || stRes.subagent_id || stRes.agentId || 'subagent';
    var stStatus = stRes.status || (result && result.status) || 'running';
    var stTask = stRes.task || (result && result.task) || '';
    var stOutput = (result && (result.output || result.summary)) || (stRes && (stRes.output || stRes.summary)) || (result && result.latest_result && (result.latest_result.output || result.latest_result.summary)) || '';
    var baseText = 'Subagent ' + stAgentId + ' status: ' + stStatus + (stTask ? '\nTask: ' + stTask : '');
    if (stOutput) {
      var cleanStOut = typeof stOutput === 'string' ? stOutput : JSON.stringify(stOutput, null, 2);
      return baseText + '\n\n' + cleanStOut;
    }
    return baseText;
  }
  if (toolName === 'subagents_list') {
    var subList = result.subagents || result.agents || [];
    if (!subList.length) return 'No active subagents.';
    var lines = ['Active Subagents (' + subList.length + '):'];
    for (var si = 0; si < subList.length; si++) {
      var s = subList[si];
      lines.push('- [' + String(s.role || 'coder').toUpperCase() + '] ' + s.agentId + ' (' + s.status + '): ' + (s.task || ''));
    }
    return lines.join('\n');
  }
  if (toolName === 'run_terminal') {
    var parts = [];
    parts.push('Shell: ' + (result.shell || 'unknown'));
    parts.push('Platform: ' + (result.platform || 'unknown'));
    parts.push('Command: ' + (result.command || ''));
    parts.push('Exit code: ' + (result.exit_code != null ? result.exit_code : result.exitCode != null ? result.exitCode : '?'));
    parts.push('Duration: ' + (result.duration_ms || result.durationMs || 0) + 'ms');
    var stdout = result.stdout || result.output || '';
    if (stdout) parts.push('\n--- stdout ---\n' + stdout);
    var stderr = result.stderr || '';
    if (stderr) parts.push('\n--- stderr ---\n' + stderr);
    return parts.join('\n');
  }
  if (toolName === 'check_terminal_state' || toolName === 'get_terminal_state') {
    var tParts = [];
    var termLabel = (result.terminal === 'background' ? 'Background Terminal' : 'Main Terminal') +
      (result.terminalName ? ' (' + result.terminalName + ')' : (result.terminal_name ? ' (' + result.terminal_name + ')' : ''));
    var statusStr = String(result.status || 'idle').toUpperCase();
    tParts.push('Terminal: ' + termLabel + ' [' + statusStr + ']');
    if (result.command) {
      tParts.push('Command: ' + result.command);
    }
    if (result.exit_code != null) {
      var exitIcon = result.exit_code_zero ? '✓' : '❌';
      tParts.push('Exit status: ' + exitIcon + ' Exit code ' + result.exit_code + (result.exit_code_zero ? ' (Success)' : ' (Failed)'));
    } else if (result.waiting_for_input) {
      tParts.push('Exit status: ⏳ Waiting for input');
    } else if (result.status === 'active' || result.status === 'running') {
      tParts.push('Exit status: ⏳ Still running');
    } else if (result.has_executed_command === false && !result.command) {
      tParts.push('Exit status: No command executed');
    }
    if (result.working_directory || result.cwd) {
      tParts.push('Working directory: ' + (result.working_directory || result.cwd));
    }
    if (result.shell) {
      tParts.push('Shell: ' + result.shell);
    }
    if (result.url) {
      tParts.push('URL: ' + result.url);
    }
    var outText = result.stdout || result.output || '';
    if (outText && outText.trim()) {
      tParts.push('\n--- Output ---\n' + outText);
    } else if (result.message) {
      tParts.push('\n' + result.message);
    }
    if (result.stderr && result.stderr.trim()) {
      tParts.push('\n--- Stderr ---\n' + result.stderr);
    }
    return tParts.join('\n');
  }
  var text = tor.getToolOutputText(result, '');
  if (!text) {
    if (result.entries) {
      var entryList = [];
      for (var ei = 0; ei < result.entries.length; ei++) {
        var entry = result.entries[ei];
        entryList.push('- [' + entry.type.toUpperCase() + '] ' + entry.name);
      }
      text = entryList.join('\n');
    }
    else if (result.matches) {
      var matchList = [];
      for (var mi = 0; mi < result.matches.length; mi++) {
        matchList.push('- ' + result.matches[mi]);
      }
      text = matchList.join('\n');
    }
    else if (result.info) {
      try {
        text = JSON.stringify(result.info, null, 2);
      } catch (err) {
        console.debug('[UI TOOL] Info serialize fallback:', err ? err.message : err);
        text = String(result.info);
      }
    }
    else if (result.datetime) text = 'Datetime: ' + result.datetime;
    else if (result.command) text = 'Command: ' + result.command + '\nExit code: ' + (result.exit_code != null ? result.exit_code : '?') + '\n\n' + (result.output || '');
    else {
      try {
        text = JSON.stringify(result, null, 2);
      } catch (serErr) {
        console.debug('[UI TOOL] Result serialize fallback:', serErr ? serErr.message : serErr);
        text = String(result);
      }
    }
  }
  if ((toolName === 'generate_image' || toolName === 'generate_video' || (result && result.media)) && result && result.media && result.media.filePath) {
    if (text.indexOf('![') === -1) {
      var mediaLabel = toolName === 'generate_video' ? 'Generated Video' : 'Generated Image';
      text += (text ? '\n\n' : '') + '![' + mediaLabel + '](' + result.media.filePath + ')';
    }
  }
  return text;
}

export function getLastPendingCard(S) {
  if (!S._toolQueue || !S._toolQueue.length) return null;
  for (var i = S._toolQueue.length - 1; i >= 0; i--) {
    var entry = S._toolQueue[i];
    var card = S.toolCards[entry.key];
    if (card && !cx.isTerminalCardStatus(card.dataset.status)) {
      return card;
    }
  }
  return null;
}

export function findPendingCardByToolName(S, toolName, toolId, indexKey) {
  var exact = toolId && S.toolCards[toolId];
  if (exact?.dataset?.toolName === toolName && !cx.isTerminalCardStatus(exact.dataset.status) &&
      (!indexKey || !exact.dataset.streamSlot || exact.dataset.streamSlot === indexKey)) return exact;
  for (var cardKey in S.toolCards) {
    var card = S.toolCards[cardKey];
    if (card && card.dataset && card.dataset.toolName === toolName &&
        !cx.isTerminalCardStatus(card.dataset.status)) {
      var cid = card.dataset.toolCallId;
      var pid = card.dataset.permissionId;
      if (indexKey && card.dataset.streamSlot && card.dataset.streamSlot !== indexKey) continue;
      if (!cid || (toolId && (cid === toolId || pid === toolId))) {
        return card;
      }
    }
  }
  return null;
}

var TOOL_CARD_STATUS_META = {
  running: { norm: 'running', label: 'Running', active: true, iconState: 'pending' },
  pending: { norm: 'pending', label: 'Pending', active: true, iconState: 'pending' },
  waiting: { norm: 'pending', label: 'Pending', active: true, iconState: 'pending' },
  succeeded: { norm: 'completed', label: 'Completed', active: false, iconState: 'completed' },
  success: { norm: 'completed', label: 'Completed', active: false, iconState: 'completed' },
  completed: { norm: 'completed', label: 'Completed', active: false, iconState: 'completed' },
  approved: { norm: 'completed', label: 'Approved', active: false, iconState: 'completed' },
  denied: { norm: 'denied', label: '✗ Denied', active: false, iconState: 'failed' },
  rejected: { norm: 'denied', label: '✗ Denied', active: false, iconState: 'failed' },
  timeout: { norm: 'timeout', label: 'Timed Out', active: false, iconState: 'failed' },
  timed_out: { norm: 'timeout', label: 'Timed Out', active: false, iconState: 'failed' },
  timedout: { norm: 'timeout', label: 'Timed Out', active: false, iconState: 'failed' },
  stopped: { norm: 'stopped', label: 'Stopped', active: false, iconState: 'failed' },
  cancelled: { norm: 'cancelled', label: 'Cancelled', active: false, iconState: 'failed' },
  canceled: { norm: 'cancelled', label: 'Cancelled', active: false, iconState: 'failed' },
  max_iterations: { norm: 'max_iterations', label: 'Iteration Limit', active: false, iconState: 'failed' },
  interrupted: { norm: 'interrupted', label: 'Interrupted', active: false, iconState: 'failed' },
  unknown: { norm: 'unknown', label: 'Finished', active: false, iconState: 'neutral' },
  error: { norm: 'failed', label: 'Failed', active: false, iconState: 'failed' },
  failed: { norm: 'failed', label: 'Failed', active: false, iconState: 'failed' }
};

// Map raw structured payload outcomeStatus / flags into a normalized UI badge key
export function resolveUiToolOutcomeStatus(payload) {
  if (!payload || typeof payload !== 'object') return 'unknown';
  var rawOutcome = String(payload.outcomeStatus || '').toLowerCase();
  if (rawOutcome === 'denied' || payload.denied === true || payload.rejected === true) return 'denied';
  if (rawOutcome === 'cancelled' || rawOutcome === 'canceled' || payload.cancelled === true || payload.canceled === true) return 'cancelled';
  if (rawOutcome === 'stopped' || payload.stopped === true) return 'stopped';
  if (rawOutcome === 'timeout' || rawOutcome === 'timed_out' || rawOutcome === 'timedout' || payload.timedOut === true || payload.timeout === true) return 'timeout';
  if (rawOutcome === 'failed' || rawOutcome === 'fail' || rawOutcome === 'error') return 'error';
  if (rawOutcome === 'succeeded' || rawOutcome === 'success' || rawOutcome === 'completed') return 'success';
  if (rawOutcome === 'unknown') return 'unknown';
  if (typeof payload.isError === 'boolean') return payload.isError ? 'error' : 'success';
  if (payload.success === false) return 'error';
  if (payload.success === true) return 'success';
  if (payload.error) return 'error';
  return 'unknown';
}

export function resolveToolCardStatusMeta(statusVal) {
  var key = String(statusVal || '').toLowerCase();
  return TOOL_CARD_STATUS_META[key] || { norm: 'pending', label: 'Pending', active: true, iconState: 'pending' };
}

var LARGE_TOOL_BODY_DEFER_CHARS = 32768;

function isPotentialVisualMediaResult(toolName, result, resText) {
  if (toolName === 'generate_image' || toolName === 'generate_video' || toolName === 'screenshotPage') {
    return true;
  }
  if (result && result.media) {
    return true;
  }
  var txt = String(resText || '');
  return txt.indexOf('![') !== -1;
}

function statusText(toolName, meta, result) {
  if (ti.isPlanTool(toolName) && result?.success && result.plan) {
    if (result.pending_evidence?.length) return 'Pending evidence · ' + result.pending_evidence.join(', ');
    return 'Applied';
  }
  return meta.label;
}

export function appendToolCard(S, msgList, body, cardKey, toolName, args, status, result) {
  if (!body) return null;
  status = status || 'running';
  var meta = resolveToolCardStatusMeta(status);
  var card = cx.mk('details', 'cr-tool-card cr-tool-card--' + meta.norm);
  if (toolName === 'check_terminal_state' || toolName === 'get_terminal_state') {
    card.open = true;
  } else {
    card.open = meta.active;
  }
  card.dataset.cardKey = cardKey;
  card.dataset.toolName = toolName;
  card.dataset.status = meta.norm;
  var rawSubId = (args && (args.agentId || args.subagent_id || args.id)) || (result && (result.agentId || result.subagent_id || result.id)) || '';
  if (rawSubId) card.dataset.subagentId = rawSubId;
  if (args && args.execution) card.dataset.execution = args.execution;

  var displayName = formatToolName(toolName);
  card.dataset.toolDisplayName = displayName;
  var subtitle = getToolSubtitle(toolName, args);
  var iconHtml = getToolIcon(toolName);

  var statusLabel = statusText(toolName, meta, result);
  var statusClass = 'cr-tool-card-status--' + (result?.pending_evidence?.length ? 'pending' : meta.norm);
  var iconClass = 'cr-tool-card-icon--' + meta.iconState;

  var head = cx.mk('summary', 'cr-tool-card-head');
  var iconSpan = cx.mk('span', 'cr-tool-card-icon ' + iconClass);
  iconSpan.innerHTML = meta.active ? cx.I.spin : iconHtml;
  var titleGroup = cx.mk('span', 'cr-tool-card-title-group');
  var titleSpan = cx.mk('span', 'cr-tool-card-title');
  titleSpan.textContent = displayName;
  titleGroup.appendChild(titleSpan);
  if (subtitle) {
    var subtitleSpan = cx.mk('span', 'cr-tool-card-subtitle');
    subtitleSpan.textContent = subtitle;
    titleGroup.appendChild(subtitleSpan);
  }
  var statusSpan = cx.mk('span', 'cr-tool-card-status ' + statusClass);
  statusSpan.textContent = statusLabel;
  var chevronSpan = cx.mk('span', 'cr-tool-card-chevron');
  chevronSpan.innerHTML = cx.I.chevron;
  head.appendChild(iconSpan);
  head.appendChild(titleGroup);
  head.appendChild(statusSpan);
  head.appendChild(chevronSpan);
  card.appendChild(head);

  if (S.headerOnly) {
    body.appendChild(card);
    return card;
  }
  var cardBody = cx.mk('div', 'cr-tool-card-body');
  cardBody.style.display = 'block';

  var sanitizedArgs = (args && typeof args === 'object') ? sanitizeToolArgs(args) : null;
  var argsStr = '';
  if (sanitizedArgs) {
    try {
      argsStr = JSON.stringify(sanitizedArgs, null, 2);
    } catch (serErr) {
      console.debug('[UI TOOL] Tool args serialize skipped:', serErr ? serErr.message : serErr);
      argsStr = '';
    }
  }
  if (argsStr && argsStr !== '{}') {
    var inputBlock = cx.mk('div', 'cr-tool-card-input-block');
    inputBlock.innerHTML = ti.inputMarkup(toolName, cx.esc(argsStr));
    cardBody.appendChild(inputBlock);
  }

  var actionsContainer = cx.mk('div', 'cr-tool-card-actions');
  actionsContainer.style.display = 'none';
  cardBody.appendChild(actionsContainer);
  al.restoreToolActionLog(actionsContainer, result && result.actionLog);

  var resultContainer = cx.mk('div', 'cr-tool-card-result cr-tool-card-output-block');
  resultContainer.style.display = 'none';
  var resText = result ? formatToolResultText(toolName, result) : '';
  var blobRef = (result && typeof result === 'object' && result.blobRef && result.blobRef.hash) ? result.blobRef : null;
  var shouldDeferLargeOutput = Boolean(
    S && S.isHistoryReplay === true && !S.detailReplay &&
    !card.open &&
    !isPotentialVisualMediaResult(toolName, result, resText) &&
    ((resText && resText.length > LARGE_TOOL_BODY_DEFER_CHARS) || blobRef)
  );

  if (blobRef) {
    card.dataset.blobHash = blobRef.hash;
    card.dataset.blobLoaded = '0';
    card._blobMeta = {
      toolName: toolName,
      status: status,
      result: result,
      preview: blobRef.preview || resText,
      byteLength: blobRef.byteLength || 0,
      resultContainer: resultContainer
    };
  }

  function requestExternalBlobForCard() {
    if (!blobRef || card.dataset.blobLoaded === '1' || card.dataset.blobPending === '1') return;
    card.dataset.blobPending = '1';
    var loadingKB = Math.max(1, Math.round((blobRef.byteLength || 0) / 1024));
    var loadingText = (blobRef.preview || resText || '') + '\n\n⏳ Loading full output (' + loadingKB + ' KB)...';
    um.renderToolResultContent(resultContainer, toolName, status, result, loadingText);
    if (typeof window !== 'undefined' && window.VSCODE_API) {
      var activeConvId = S.conversationId || (typeof window.getDashboardActiveConversationId === 'function' ? window.getDashboardActiveConversationId() : '');
      window.VSCODE_API.postMessage({
        type: 'requestToolOutputBlob',
        conversationId: activeConvId || '',
        cardKey: cardKey,
        hash: blobRef.hash
      });
    }
  }

  if (result) {
    if (shouldDeferLargeOutput) {
      card.dataset.deferredBody = '1';
      if (toolName === 'spawn_subagent' || toolName === 'wait_for_subagent' || toolName === 'subagent_response') {
        var deferredSubId = (result && (result.agentId || result.subagent_id || result.id)) || (args && (args.agentId || args.subagent_id || args.id)) || '';
        resultContainer.style.display = 'block';
        resultContainer.innerHTML =
          '<div class="cr-subagent-execution-line" style="margin-top:8px;">' +
            '<button type="button" class="cr-subagent-execution-link" data-subagent-id="' + cx.esc(deferredSubId) + '" title="View subagent in Subagents tab">Execution ↗</button>' +
          '</div>';
      }
      function hydrateDeferredToolResult() {
        if (card.dataset.deferredBody !== '1') return;
        card.dataset.deferredBody = '0';
        if (blobRef && card.dataset.blobLoaded !== '1') {
          requestExternalBlobForCard();
        } else {
          um.renderToolResultContent(resultContainer, toolName, status, result, resText);
        }
        if (toolName === 'spawn_subagent' || toolName === 'wait_for_subagent' || toolName === 'subagent_response') {
          var subIdLazy = (result && (result.agentId || result.subagent_id || result.id)) || (args && (args.agentId || args.subagent_id || args.id)) || '';
          resultContainer.style.display = 'block';
          resultContainer.innerHTML +=
            '<div class="cr-subagent-execution-line" style="margin-top:8px;">' +
              '<button type="button" class="cr-subagent-execution-link" data-subagent-id="' + cx.esc(subIdLazy) + '" title="View subagent in Subagents tab">Execution ↗</button>' +
            '</div>';
        }
      }
      function onLazyToolCardToggle() {
        if (card.open) {
          hydrateDeferredToolResult();
        }
      }
      card._hydrateDeferredBody = hydrateDeferredToolResult;
      if (typeof card.addEventListener === 'function') {
        card.addEventListener('toggle', onLazyToolCardToggle);
      }
    } else if (blobRef) {
      requestExternalBlobForCard();
    } else {
      var hasVisualMedia = um.renderToolResultContent(resultContainer, toolName, status, result, resText);
      if (hasVisualMedia) {
        card.dataset.hasVisualMedia = '1';
        if (card.dataset.userClosed !== 'true') {
          card.open = true;
        }
      }
      if (toolName === 'spawn_subagent' || toolName === 'wait_for_subagent' || toolName === 'subagent_response') {
        var subagentId = (result && (result.agentId || result.subagent_id || result.id)) || (args && (args.agentId || args.subagent_id || args.id)) || '';
        resultContainer.style.display = 'block';
        var execLinkHtml = '<div class="cr-subagent-execution-line" style="margin-top:8px;">' +
          '<button type="button" class="cr-subagent-execution-link" data-subagent-id="' + cx.esc(subagentId) + '" title="View subagent in Subagents tab">Execution ↗</button>' +
          '</div>';
        resultContainer.innerHTML += execLinkHtml;
      }
    }
  }
  cardBody.appendChild(resultContainer);

  card.appendChild(cardBody);
  body.appendChild(card);

  card.onclick = function onToolCardElementClick(evt) {
    var execLink = evt.target && evt.target.closest ? evt.target.closest('.cr-subagent-execution-link') : null;
    if (execLink) {
      evt.preventDefault();
      evt.stopPropagation();
      var aId = execLink.getAttribute('data-subagent-id');
      if (window.switchDashboardSubView) {
        window.switchDashboardSubView('subagents', aId);
      }
    }
  };

  S.toolCards[cardKey] = card;
  groups.register(S, body, card, args, result);

  if (!S || S.isHistoryReplay !== true) {
    cx.scrollBottom(msgList);
  }
  return card;
}

export function reuseOrCreateToolCard(S, msgList, toolName, toolArgs, toolId, toolIndex) {
  if (typeof toolArgs === 'string') {
    try {
      toolArgs = JSON.parse(toolArgs);
    } catch (parseErr) {
      // Partial streaming JSON chunks naturally fail until closing braces arrive
      console.debug('[UI TOOL] Partial streaming args skipped:', parseErr ? parseErr.message : parseErr);
    }
  }
  var iter = S.iterationCount || 0;
  var idKey = toolId || '';
  var indexKey = (toolIndex !== undefined && toolIndex !== null)
    ? ('iter_' + iter + '_' + toolName + '_idx_' + toolIndex)
    : (idKey || ('iter_' + iter + '_' + toolName + '_anon_' + (++S._toolIdCounter)));

  var card = (idKey && S.toolCards[idKey]) || S.toolCards[indexKey];
  if (idKey && card?.dataset.toolCallId && card.dataset.toolCallId !== idKey) card = null;
  if (card) {
    if (card._toolEntry?.data) card._toolEntry.data.args = toolArgs;
    if (idKey) {
      S._seenToolIds[idKey] = true;
      card.dataset.toolCallId = idKey;
      S.toolCards[idKey] = card;
    }
    ti.syncToolCardInputAndSubtitle(card, toolName, toolArgs, sanitizeToolArgs, getToolSubtitle, cx.esc);
    return card;
  }

  var existingCard = findPendingCardByToolName(S, toolName, toolId, indexKey);
  if (existingCard) {
    existingCard.dataset.streamSlot = indexKey;
    S._seenToolIds[indexKey] = true;
    if (idKey) {
      S._seenToolIds[idKey] = true;
      existingCard.dataset.toolCallId = idKey;
      S.toolCards[idKey] = existingCard;
    }
    S.toolCards[indexKey] = existingCard;
    if (existingCard._toolEntry?.data) existingCard._toolEntry.data.args = toolArgs;
    ti.syncToolCardInputAndSubtitle(existingCard, toolName, toolArgs, sanitizeToolArgs, getToolSubtitle, cx.esc);
    return existingCard;
  }

  S._seenToolIds[indexKey] = true;
  if (idKey) S._seenToolIds[idKey] = true;

  cx.closeAllOpenCards(S);
  cx.closeCurrentContentBlock(S);

  var displayId = toolId || 'tool_' + (++S._toolIdCounter);
  var cardKey = toolName + '_' + (++S._toolIdCounter) + '_' + Date.now();
  var targetMsgList = msgList || (window._activeChatCtx && window._activeChatCtx.msgList) || null;
  var cardElement = appendToolCard(S, targetMsgList, S.botBody, cardKey, toolName, toolArgs, 'running');
  cardElement.dataset.streamSlot = indexKey;
  if (toolId) {
    cardElement.dataset.toolCallId = toolId;
  }
  S.toolCards[cardKey] = cardElement;
  if (displayId) {
    S.toolCards[displayId] = cardElement;
  }
  S.toolCards[indexKey] = cardElement;
  S._toolQueue.push({ key: cardKey, toolName: toolName, id: displayId });
  return cardElement;
}

export function updateToolCard(chatCtx, card, status, result) {
  if (!card) return;
  var meta = resolveToolCardStatusMeta(status);
  var normStatus = meta.norm;
  card.className = 'cr-tool-card cr-tool-card--' + normStatus;
  card.dataset.status = normStatus;
  var toolName = card.dataset.toolName;
  if (result && result.args) {
    ti.syncToolCardInputAndSubtitle(card, toolName, result.args, sanitizeToolArgs, getToolSubtitle, cx.esc);
  }

  var hasPreservedVisual = card.dataset.hasVisualMedia === '1';
  var hasPreservedDiffOrPerm = card.dataset.hasDiff === '1' || card.dataset.hasPermission === '1';
  if (card.dataset.userOpened !== 'true' && card.dataset.userClosed !== 'true') {
    if (toolName === 'check_terminal_state' || toolName === 'get_terminal_state' || hasPreservedVisual || hasPreservedDiffOrPerm || meta.active) {
      card.open = true;
    } else {
      card.open = false;
    }
  }

  var iconEl = card.querySelector('.cr-tool-card-icon');
  if (iconEl) {
    iconEl.className = 'cr-tool-card-icon cr-tool-card-icon--' + meta.iconState;
    var iconHtml = getToolIcon(toolName);
    iconEl.innerHTML = meta.active ? cx.I.spin : iconHtml;
  }

  var statusEl = card.querySelector('.cr-tool-card-status');
  if (statusEl) {
    statusEl.className = 'cr-tool-card-status cr-tool-card-status--' + (result?.pending_evidence?.length ? 'pending' : normStatus);
    statusEl.textContent = statusText(toolName, meta, result);
  }

  var subtitleEl = card.querySelector('.cr-tool-card-subtitle');
  if ((toolName === 'check_terminal_state' || toolName === 'get_terminal_state') && subtitleEl && result) {
    if (result.terminal === 'background' || (result.terminalName && result.terminalName.indexOf('BG') !== -1) || (result.terminal_name && result.terminal_name.indexOf('BG') !== -1)) {
      subtitleEl.textContent = 'Background Terminal (' + (result.terminalName || result.terminal_name || 'CodeRun(BG)') + ')';
    } else if (result.terminal === 'main' || (result.terminalName && result.terminalName.indexOf('main') !== -1) || (result.terminal_name && result.terminal_name.indexOf('main') !== -1)) {
      subtitleEl.textContent = 'Main Terminal (' + (result.terminalName || result.terminal_name || 'CodeRun(main)') + ')';
    }
  }

  if (result && (!card._toolEntry || meta.active || card.dataset.userOpened)) {
    var cardBody = card.querySelector('.cr-tool-card-body');
    if (cardBody) {
      var resText = formatToolResultText(toolName, result);
      var resultContainer = cardBody.querySelector('.cr-tool-card-result');
      if (!resultContainer) {
        resultContainer = cx.mk('div', 'cr-tool-card-result cr-tool-card-output-block');
        cardBody.appendChild(resultContainer);
      } else {
        resultContainer.className = 'cr-tool-card-result cr-tool-card-output-block';
      }
      resultContainer.style.display = 'block';
      var hasLiveVisualMedia = um.renderToolResultContent(resultContainer, toolName, status, result, resText);
      if (hasLiveVisualMedia) {
        card.dataset.hasVisualMedia = '1';
        if (card.dataset.userClosed !== 'true') {
          card.open = true;
        }
      }

      if (toolName === 'spawn_subagent' || toolName === 'wait_for_subagent' || toolName === 'subagent_response') {
        var subId = (result && (result.agentId || result.subagent_id || result.id)) || (card.dataset.subagentId) || '';
        if (subId && !resultContainer.querySelector('.cr-subagent-execution-link')) {
          var execLine = '<div class="cr-subagent-execution-line" style="margin-top:8px;">' +
            '<button type="button" class="cr-subagent-execution-link" data-subagent-id="' + cx.esc(subId) + '" title="View subagent in Subagents tab">Execution ↗</button>' +
            '</div>';
          resultContainer.innerHTML += execLine;
        }
        if (!card.onclick) {
          card.onclick = function onToolCardElementClick(evt) {
            var execLink = evt.target && evt.target.closest ? evt.target.closest('.cr-subagent-execution-link') : null;
            if (execLink) {
              evt.preventDefault();
              evt.stopPropagation();
              var aId = execLink.getAttribute('data-subagent-id');
              if (window.switchDashboardSubView) {
                window.switchDashboardSubView('subagents', aId);
              }
            }
          };
        }
      }

      if (toolName === 'write_file' || toolName === 'edit_file') {
        var inputBlock = cardBody.querySelector('.cr-tool-card-input-block');
        if (inputBlock) {
          // Keep clean
        }
      }
    }
  }

  groups.sync(card, result);
  cx.scrollBottom(chatCtx.msgList);
}

export function appendToolAction(chatCtx, card, action, message, actionStatus) {
  if (card?._toolEntry?.data && !card._replaying) {
    var data = card._toolEntry.data;
    if (!data.actions) data.actions = [];
    data.actions.push([action, message, actionStatus]);
  }
  if (!card) return;
  var cardTool = card.dataset.toolName;
  if (cardTool === 'check_terminal_state' || cardTool === 'get_terminal_state') {
    var subEl = card.querySelector('.cr-tool-card-subtitle');
    if (subEl && message) {
      if (message.indexOf('background terminal') !== -1 || message.indexOf('CodeRun(BG)') !== -1) {
        subEl.textContent = 'Background Terminal (CodeRun(BG))';
      } else if (message.indexOf('main terminal') !== -1 || message.indexOf('CodeRun(main)') !== -1) {
        subEl.textContent = 'Main Terminal (CodeRun(main))';
      }
    }
  }
  var cardBody = card.querySelector('.cr-tool-card-body');
  if (!cardBody) return;

  var actionsContainer = cardBody.querySelector('.cr-tool-card-actions');
  if (!actionsContainer) {
    actionsContainer = cx.mk('div', 'cr-tool-card-actions');
    cardBody.insertBefore(actionsContainer, cardBody.querySelector('.cr-tool-card-result'));
  }
  actionsContainer.style.display = 'block';

  var lastAction = actionsContainer.lastChild;
  if (lastAction && lastAction.textContent === (actionStatus === 'started' ? '▶ ' : '✓ ') + (message || action)) {
    return;
  }

  var line = cx.mk('div', 'cr-tool-card-action-line');
  var icon = actionStatus === 'started' ? '▶' : '✓';
  var color = actionStatus === 'started' ? '#d29922' : '#3fb950';
  line.innerHTML = '<span style="color:' + color + ';margin-right:6px;">' + icon + '</span>' + cx.esc(message || action);
  actionsContainer.appendChild(line);
  cx.scrollBottom(chatCtx.msgList);
}

// Hydrate expanded tool card bodies once an external >64 KB blob arrives (with graceful missing fallback)
export function handleToolOutputBlobLoaded(msg) {
  if (!msg || !msg.hash || typeof document === 'undefined') return;
  var cards = document.querySelectorAll('.cr-tool-card[data-blob-hash="' + String(msg.hash).replace(/"/g, '') + '"]');
  for (var i = 0; i < cards.length; i++) {
    var card = cards[i];
    if (!card || !card._blobMeta) continue;
    if (msg.cardKey && msg.cardKey !== card.dataset.cardKey) continue;
    if (card._toolEntry && (!card.open || !card._toolEntry.group.el.open ||
        (msg.conversationId && msg.conversationId !== card._toolEntry.group.ctx.convId))) continue;
    card.dataset.blobLoaded = '1';
    card.dataset.blobPending = '0';
    var meta = card._blobMeta;
    var nextRes = Object.assign({}, meta.result || {});
    delete nextRes.blobRef;
    delete nextRes.hasExternalBlob;
    if (!msg.missing && typeof msg.content === 'string') {
      nextRes.content = msg.content;
    } else {
      var prev = typeof meta.preview === 'string' ? meta.preview : '';
      var unavailableReason = msg.integrityError
        ? '[Output integrity check failed: external blob SHA-256 mismatch]'
        : '[Output unavailable: external blob missing on disk]';
      nextRes.content = prev + '\n\n' + unavailableReason;
      nextRes.blobMissing = true;
      if (msg.integrityError) nextRes.blobCorrupted = true;
    }
    var renderedText = formatToolResultText(meta.toolName, nextRes) || nextRes.content;
    um.renderToolResultContent(meta.resultContainer, meta.toolName, meta.status, nextRes, renderedText);
  }
}
