import * as tr from '../toolRegistry.js';
import * as rt from './rankToolCandidates.js';
import * as modes from '../permissionModes.js';
import * as te from '../../manager/agent/tokenEstimator.js';
import * as caps from '../../providers/inputCapabilities.js';

var core = new Set(['create_plan', 'update_plan', 'list_hook_events', 'read_file', 'read_file_lines', 'write_file', 'edit_file', 'patch_file', 'list_directory',
  'search_files', 'find_in_files', 'run_terminal', 'ask_question', 'recall_tool_result', 'discover_tools',
  'list_attachments', 'recall_attachment', 'wait_for_subagent', 'subagent_response', 'stop_subagent']);

export function select(config, available, query, loaded, messages, actual, raw) {
  if (config.enableTools === false || caps.resolve(config).tools === false) return [];
  var mode = config.toolLoading || 'automatic';
  if (mode === 'full') return available;
  var limit = te.resolveUnifiedCompactionBudget(config, { suppressWarning: true }).availableInputBudget;
  var base = te.estimatePromptTokens(messages || []);
  function fits(length) {
    return te.calibratePromptEstimate(base + te.schemaTokens(length), actual, raw) <= limit;
  }
  if (mode === 'automatic' && config.resolvedProfile !== 'lightweight' && fits(JSON.stringify(available).length)) return available;
  var selected = [];
  var essentials = [];
  var discovery = [];
  var named = [];
  var tokens = new Set(String(query || '').toLowerCase().split(/[^a-z0-9_]+/));
  var requested = [];
  var optional = [];
  for (var definition of available) {
    var name = definition.function.name;
    if (name === 'discover_tools') discovery.push(definition);
    else if (tokens.has(name.toLowerCase())) named.push(definition);
    else if (core.has(name)) essentials.push(definition);
    else if (loaded?.has(name)) requested.push(definition);
    else if (mode !== 'minimal') optional.push(definition);
  }
  // The wire builder compacts history around the selected schemas. Charging the
  // entire pre-compaction history against core tools can leave Act unable to edit.
  selected.push(...discovery, ...named, ...essentials);
  var length = JSON.stringify(selected).length;
  for (var item of [...requested, ...rt.rank(optional, query, tr.get)]) {
    var combined = length + JSON.stringify(item).length + (selected.length ? 1 : 0);
    if (!fits(combined)) continue;
    selected.push(item);
    length = combined;
  }
  return selected;
}

export async function* discover(args, context) {
  var available = modes.visibleTools(context.sessionId, tr.getDefinitions({
    agentType: context.agentType, modelModality: 'chat', enableTts: context.config?.enableTts
  }));
  var query = String(args.query || '').toLowerCase().trim();
  var matches = [];
  for (var tool of rt.rank(available, query, tr.get)) {
    var fn = tool.function;
    if (core.has(fn.name) || context.loadedTools?.has(fn.name)) continue;
    context.loadedTools?.add(fn.name);
    matches.push(fn.name + ' — ' + String(fn.description || '').slice(0, 160));
    // Discovery is bounded by the set of permitted descriptors.
  }
  yield { type: 'tool_result', tool: 'discover_tools', success: true,
    content: matches.length ? 'Requested for next turn (subject to context capacity):\n' + matches.join('\n') : 'No matching permitted tools available.' };
}
