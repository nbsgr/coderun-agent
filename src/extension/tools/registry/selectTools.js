import * as tr from '../toolRegistry.js';
import * as modes from '../permissionModes.js';
import * as te from '../../manager/agent/tokenEstimator.js';
import * as caps from '../../providers/inputCapabilities.js';

var core = new Set(['create_plan', 'update_plan', 'list_hook_events', 'read_file', 'read_file_lines', 'write_file', 'edit_file', 'patch_file', 'list_directory',
  'search_files', 'find_in_files', 'run_terminal', 'ask_question', 'recall_tool_result', 'discover_tools',
  'list_attachments', 'recall_attachment', 'wait_for_subagent', 'subagent_response', 'stop_subagent']);

export function select(config, available, query, loaded) {
  if (config.enableTools === false || caps.resolve(config).tools === false) return [];
  var mode = config.toolLoading || 'automatic';
  if (mode === 'automatic') {
    var cost = Math.ceil(JSON.stringify(available).length / 3.8);
    var limit = te.resolveUnifiedCompactionBudget(config, { suppressWarning: true,
      workingCeiling: config.workingCeiling, tokenSaver: config.tokenSaver }).availableInputBudget;
    mode = cost > limit * 0.35 ? 'minimal' : cost > limit * 0.2 ? 'balanced' : 'full';
  }
  if (mode === 'full') return available;
  var words = String(query || '').toLowerCase().match(/[a-z0-9]{4,}/g) || [];
  var selected = [];
  var extras = 0;
  for (var definition of available) {
    var name = definition.function.name;
    if (core.has(name) || loaded?.has(name)) selected.push(definition);
    else if (mode === 'balanced' && extras < 10) {
      for (var word of words) {
        if (name.toLowerCase().includes(word)) {
          selected.push(definition);
          extras++;
          break;
        }
      }
    }
  }
  return selected;
}

export async function* discover(args, context) {
  var available = modes.visibleTools(context.sessionId, tr.getDefinitions({
    agentType: context.agentType, modelModality: 'chat', enableTts: context.config?.enableTts
  }));
  var query = String(args.query || '').toLowerCase().trim();
  var matches = [];
  for (var tool of available) {
    var fn = tool.function;
    if (!query || !(fn.name + ' ' + fn.description).toLowerCase().includes(query)) continue;
    if (core.has(fn.name) || context.loadedTools?.has(fn.name)) continue;
    if (context.loadedTools?.size >= 20) context.loadedTools.delete(context.loadedTools.values().next().value);
    context.loadedTools?.add(fn.name);
    matches.push(fn.name + ' — ' + String(fn.description || '').slice(0, 160));
    if (matches.length === 5) break;
  }
  yield { type: 'tool_result', tool: 'discover_tools', success: true,
    content: matches.length ? 'Available next request:\n' + matches.join('\n') : 'No matching permitted tools available.' };
}
