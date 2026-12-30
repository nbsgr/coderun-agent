import * as wm from '../manager/agent/workModes.js';
import * as hd from '../manager/hooks/hookDispatcher.js';
// toolRegistry.js — Production-grade Unified Tool Registry
//
// SINGLE source of truth for all tools. Consolidates:
//   - Old toolRegistry.js (name→fn map)
//   - Old toolDefinitions.js (LLM schemas)
//   - Old toolExecutor.js (result formatting)

import * as cs from './registry/compactToolSchema.js';
import * as ag from './shared/mcpAliasGuard.js';

var _tools = Object.create(null);
var _aliasMap = Object.create(null);
var _ambiguousAliases = Object.create(null);
var _definitions = [];
var _dirty = true;
var notifyDefinitionsChanged;

export function onDefinitionsChanged(listener) {
  notifyDefinitionsChanged = listener;
}

function invalidateDefinitions() {
  _dirty = true;
  if (notifyDefinitionsChanged) notifyDefinitionsChanged();
}
var _middleware = [];
var _disabledBuiltinMap = Object.create(null);

export function setDisabledBuiltinTools(disabledList) {
  _disabledBuiltinMap = Object.create(null);
  if (Array.isArray(disabledList)) {
    for (var i = 0; i < disabledList.length; i++) {
      if (disabledList[i]) {
        _disabledBuiltinMap[disabledList[i]] = true;
      }
    }
  }
  invalidateDefinitions();
}

export function isBuiltinToolDisabled(name) {
  var canonical = resolveAlias(name) || name;
  return !!_disabledBuiltinMap[canonical];
}

export function listBuiltinTools() {
  var list = [];
  for (var name in _tools) {
    var tool = _tools[name];
    var cat = (tool.metadata && tool.metadata.category) || 'utility';
    if (cat === 'mcp') continue;
    if (tool.metadata && tool.metadata.hidden) continue;

    list.push({
      name: name,
      category: cat,
      description: tool.description || '',
      dangerous: !!(tool.metadata && tool.metadata.dangerous),
      enabled: !_disabledBuiltinMap[name]
    });
  }
  return list;
}

// ═══════════════════════════════════════════════════════════
// REGISTRATION
// ═══════════════════════════════════════════════════════════

export function register(descriptor) {
  if (!descriptor || !descriptor.name) throw new Error('[TR] Tool must have a name');
  if (!descriptor.handler) throw new Error('[TR] Tool ' + descriptor.name + ' must have a handler');

  var name = descriptor.name;
  if (_tools[name]) throw new Error('[TR] Tool "' + name + '" is already registered');

  if (!descriptor.metadata) descriptor.metadata = {};
  if (descriptor.metadata.dangerous === undefined) descriptor.metadata.dangerous = descriptor.dangerous || false;
  if (descriptor.metadata.needsPermission === undefined) descriptor.metadata.needsPermission = descriptor.metadata.dangerous;
  if (descriptor.metadata.hidden === undefined) descriptor.metadata.hidden = descriptor.hidden || false;
  if (!descriptor.metadata.category) descriptor.metadata.category = descriptor.category || 'utility';
  if (!descriptor.metadata.timeout) descriptor.metadata.timeout = 30000;
  if (descriptor.metadata.rootOnly === undefined) descriptor.metadata.rootOnly = descriptor.rootOnly || false;
  if (descriptor.metadata.readOnly === undefined) {
    descriptor.metadata.readOnly = descriptor.readOnly !== undefined ? descriptor.readOnly : false;
  }
  if (descriptor.metadata.mutation === undefined) {
    descriptor.metadata.mutation = descriptor.mutation !== undefined ? descriptor.mutation : false;
  }
  if (descriptor.metadata.sideEffect === undefined) {
    descriptor.metadata.sideEffect = descriptor.sideEffect || (descriptor.metadata.readOnly ? 'none' : (descriptor.metadata.mutation ? 'mutation' : 'unknown'));
  }
  if (descriptor.metadata.concurrency === undefined) {
    descriptor.metadata.concurrency = descriptor.concurrency || (descriptor.metadata.readOnly ? 'parallel-safe' : 'serialized');
  }
  if (descriptor.metadata.workspaceAccess === undefined) {
    descriptor.metadata.workspaceAccess = descriptor.workspaceAccess || (descriptor.metadata.mutation ? 'write' : (descriptor.metadata.readOnly ? 'read' : 'none'));
  }

  _tools[name] = descriptor;
  var rebuiltAliases = ag.rebuildToolAliasIndex(_tools);
  _aliasMap = rebuiltAliases.aliasMap;
  _ambiguousAliases = rebuiltAliases.ambiguousMap;

  invalidateDefinitions();
  return true;
}

export function unregister(name) {
  var canonical = resolveAlias(name);
  if (!canonical || !_tools[canonical]) return false;
  delete _tools[canonical];
  var rebuiltAliases = ag.rebuildToolAliasIndex(_tools);
  _aliasMap = rebuiltAliases.aliasMap;
  _ambiguousAliases = rebuiltAliases.ambiguousMap;
  invalidateDefinitions();
  return true;
}

export function unregisterCategory(category) {
  var removedCount = 0;
  for (var name in _tools) {
    if (_tools[name].metadata && _tools[name].metadata.category === category) {
      if (unregister(name)) removedCount++;
    }
  }
  return removedCount;
}

export function unregisterMcpServer(serverName) {
  var removedCount = 0;
  for (var name in _tools) {
    if (_tools[name].metadata && _tools[name].metadata.mcpServer === serverName) {
      if (unregister(name)) removedCount++;
    }
  }
  return removedCount;
}

// ═══════════════════════════════════════════════════════════
// MIDDLEWARE
// ═══════════════════════════════════════════════════════════

function sortMiddleware(a, b) {
  return a.priority - b.priority;
}

function removeMiddleware(entry) {
  var idx = _middleware.indexOf(entry);
  if (idx !== -1) _middleware.splice(idx, 1);
}

export function use(fn, priority) {
  priority = (priority !== undefined && priority !== null) ? priority : 10;
  var entry = { fn: fn, priority: priority };
  _middleware.push(entry);
  _middleware.sort(sortMiddleware);
  function unsubscribe() {
    removeMiddleware(entry);
  }
  return unsubscribe;
}

// ═══════════════════════════════════════════════════════════
// EXECUTION
// ═══════════════════════════════════════════════════════════

export function execute(name, args, context) {
  if (typeof context === 'string') {
    context = { workspace: context };
  }
  context = context || {};
  args = args || {};

  var canonicalName = resolveAlias(name);
  if (!canonicalName) {
    var candidates = getAmbiguousAliasCandidates(name);
    if (candidates.length > 1) {
      return validationErrorGenerator(name, [
        'Tool alias "' + name + '" is ambiguous across multiple MCP servers (' + candidates.join(', ') + '). Call one of the fully-qualified names instead.'
      ]);
    }
    return notFoundGenerator(name);
  }

  var tool = _tools[canonicalName];
  if (!tool) return notFoundGenerator(name);

  if (canonicalName === 'search_files' && args.pattern !== undefined && args.glob_pattern === undefined) {
    args.glob_pattern = args.pattern;
  }

  if (tool.hidden || (tool.metadata && (tool.metadata.hidden || tool.metadata.internalOnly))) {
    if (!context.allowInternal) {
      return validationErrorGenerator(canonicalName, ['Tool ' + canonicalName + ' is internal and cannot be invoked as an agent tool call.']);
    }
  }

  if (isRootOnly(tool)) {
    if (context.agentType === 'subagent') {
      return validationErrorGenerator(canonicalName, ['This tool is not available to subagents: ' + canonicalName + '.']);
    }
  }

  if (_disabledBuiltinMap[canonicalName]) {
    return disabledToolGenerator(canonicalName);
  }

  var validation = validate(canonicalName, args);
  if (!validation.valid) return validationErrorGenerator(canonicalName, validation.errors);

  if (!wm.permitted(context.sessionId, canonicalName, tool.metadata, args)) {
    return validationErrorGenerator(canonicalName, ['This action is unavailable in Plan mode.']);
  }
  function invoke() {
    return executeWithMiddleware(canonicalName, tool, args, context);
  }
  if (!context.sessionId || !hd.configured(context.workspace) || tool.metadata.category === 'hooks' || wm.planning(context.sessionId)) return invoke();
  return hd.around(canonicalName, args, context, invoke);
}

function isRootOnly(tool) {
  var metadata = tool.metadata || {};
  return metadata.rootOnly || metadata.category === 'subagent'
    || (metadata.category !== 'mcp' && tool.name.includes('subagent'));
}

export function get(name) {
  var canonical = resolveAlias(name);
  return canonical ? _tools[canonical] : null;
}

export function has(name) {
  return !!resolveAlias(name);
}

export function list(category) {
  var names = Object.keys(_tools);
  if (category) {
    var filtered = [];
    for (var i = 0; i < names.length; i++) {
      if (_tools[names[i]].metadata.category === category) {
        filtered.push(names[i]);
      }
    }
    return filtered;
  }
  return names;
}

export function listCategories() {
  var cats = {};
  for (var name in _tools) {
    cats[_tools[name].metadata.category] = true;
  }
  return Object.keys(cats).sort();
}

export function listByCategory() {
  var grouped = {};
  for (var name in _tools) {
    var cat = _tools[name].metadata.category;
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push(name);
  }
  return grouped;
}

export function getAmbiguousAliasCandidates(name) {
  if (!name) return [];
  var lower = name.toLowerCase ? name.toLowerCase() : name;
  var list = _ambiguousAliases[name] || _ambiguousAliases[lower];
  return Array.isArray(list) ? list.slice() : [];
}

export function resolveAlias(name) {
  if (!name) return null;
  return _aliasMap[name] || (_aliasMap[name.toLowerCase ? name.toLowerCase() : name]) || null;
}

// ═══════════════════════════════════════════════════════════
// VALIDATION
// ═══════════════════════════════════════════════════════════

export function validate(name, args) {
  var tool = _tools[name];
  if (!tool) return { valid: false, errors: ['Tool not found: ' + name] };

  var errors = [];
  var required = tool.required || [];
  var schemaParams = tool.parameters || {};

  for (var i = 0; i < required.length; i++) {
    var key = required[i];
    var val = args[key];
    if (val === undefined || val === null) {
      errors.push('Missing required argument: ' + key);
    }
  }

  for (var paramKey in schemaParams) {
    var paramVal = args[paramKey];
    if (paramVal !== undefined && paramVal !== null) {
      var paramSchema = schemaParams[paramKey];
      var expectedType = paramSchema.type;
      if (expectedType === 'string' && typeof paramVal !== 'string') {
        errors.push("Invalid type for parameter '" + paramKey + "': expected string, got " + typeof paramVal);
      } else if (expectedType === 'integer') {
        if (typeof paramVal !== 'number' || !Number.isInteger(paramVal)) {
          errors.push("Invalid type for parameter '" + paramKey + "': expected integer, got " + (typeof paramVal === 'number' ? 'decimal' : typeof paramVal));
        }
      } else if (expectedType === 'number') {
        if (typeof paramVal !== 'number' || isNaN(paramVal)) {
          errors.push("Invalid type for parameter '" + paramKey + "': expected number, got " + typeof paramVal);
        }
      } else if (expectedType === 'boolean' && typeof paramVal !== 'boolean') {
        errors.push("Invalid type for parameter '" + paramKey + "': expected boolean, got " + typeof paramVal);
      } else if (expectedType === 'array') {
        if (!Array.isArray(paramVal)) {
          errors.push("Invalid type for parameter '" + paramKey + "': expected array, got " + typeof paramVal);
        } else if (paramSchema.items) {
          var itemSchema = paramSchema.items;
          for (var ai = 0; ai < paramVal.length; ai++) {
            var itemVal = paramVal[ai];
            if (itemSchema.type === 'object') {
              // Permit string shorthand if items allows flexible options
              if (typeof itemVal === 'string') {
                continue;
              }
              if (typeof itemVal !== 'object' || itemVal === null || Array.isArray(itemVal)) {
                errors.push("Invalid item type at index " + ai + " in '" + paramKey + "': expected object, got " + (itemVal === null ? 'null' : typeof itemVal));
              } else if (itemSchema.required) {
                for (var ri = 0; ri < itemSchema.required.length; ri++) {
                  var reqProp = itemSchema.required[ri];
                  if (itemVal[reqProp] === undefined || itemVal[reqProp] === null) {
                    errors.push("Missing required field '" + reqProp + "' in item #" + (ai + 1) + " of '" + paramKey + "'");
                  }
                }
              }
            } else if (itemSchema.type === 'string' && typeof itemVal !== 'string') {
              errors.push("Invalid item type at index " + ai + " in '" + paramKey + "': expected string, got " + typeof itemVal);
            } else if (itemSchema.type === 'integer' && (typeof itemVal !== 'number' || !Number.isInteger(itemVal))) {
              errors.push("Invalid item type at index " + ai + " in '" + paramKey + "': expected integer, got " + typeof itemVal);
            } else if (itemSchema.type === 'number' && (typeof itemVal !== 'number' || isNaN(itemVal))) {
              errors.push("Invalid item type at index " + ai + " in '" + paramKey + "': expected number, got " + typeof itemVal);
            } else if (itemSchema.type === 'boolean' && typeof itemVal !== 'boolean') {
              errors.push("Invalid item type at index " + ai + " in '" + paramKey + "': expected boolean, got " + typeof itemVal);
            }
          }
        }
      } else if (expectedType === 'object' && (typeof paramVal !== 'object' || Array.isArray(paramVal))) {
        errors.push("Invalid type for parameter '" + paramKey + "': expected object, got " + typeof paramVal);
      }
      if (Array.isArray(paramSchema.enum) && paramSchema.enum.indexOf(paramVal) === -1) {
        errors.push("Invalid value for parameter '" + paramKey + "': expected one of [" + paramSchema.enum.join(', ') + ']');
      }
    }
  }

  return { valid: errors.length === 0, errors: errors, error: errors.join('; ') };
}

export function isDangerous(name) {
  var tool = get(name);
  return tool ? !!tool.metadata.dangerous : false;
}

export function needsPermission(name) {
  var tool = get(name);
  return tool ? !!tool.metadata.needsPermission : false;
}

export function isReadOnly(name) {
  var tool = get(name);
  if (!tool) return false;
  if (tool.readOnly === true) return true;
  if (tool.metadata && tool.metadata.readOnly !== undefined) return Boolean(tool.metadata.readOnly);
  if (tool.metadata && tool.metadata.sideEffect === 'none') return true;
  if (tool.metadata && tool.metadata.concurrency === 'parallel-safe') return true;
  return false;
}

export function isMutation(name) {
  var tool = get(name);
  if (!tool) return false;
  if (tool.mutation === true) return true;
  if (tool.metadata && tool.metadata.mutation !== undefined) return Boolean(tool.metadata.mutation);
  if (tool.metadata && (tool.metadata.sideEffect === 'mutation' || tool.metadata.sideEffect === 'filesystem')) return true;
  return false;
}

export function getExecutionSemantics(name) {
  var canonical = resolveAlias(name) || name;
  var tool = get(canonical);
  if (!tool) {
    return {
      name: canonical,
      sideEffect: 'unknown',
      concurrency: 'serialized',
      requiresApproval: false,
      workspaceAccess: 'none'
    };
  }
  var meta = tool.metadata || {};
  return {
    name: canonical,
    sideEffect: meta.sideEffect || (meta.readOnly ? 'none' : (meta.mutation ? 'mutation' : 'unknown')),
    concurrency: meta.concurrency || (meta.readOnly ? 'parallel-safe' : 'serialized'),
    requiresApproval: Boolean(meta.needsPermission || meta.dangerous),
    workspaceAccess: meta.workspaceAccess || (meta.mutation ? 'write' : (meta.readOnly ? 'read' : 'none'))
  };
}

// ═══════════════════════════════════════════════════════════
// LLM SCHEMAS
// ═══════════════════════════════════════════════════════════

export function getDefinitions(filterOptions) {
  if (_dirty) rebuildDefinitions();
  var isSubagent = filterOptions && filterOptions.agentType === 'subagent';
  // Media tools (generate_image, generate_video) only make sense when the active
  // model routes to /v1/images/generations or /v1/videos — not /v1/chat/completions.
  // modelModality is derived from extractModelModality(config.model) in agentLoop.
  var modality = (filterOptions && filterOptions.modelModality) || 'chat';
  var excludeMedia = (modality !== 'image' && modality !== 'video');
  var excludeTts = Boolean(filterOptions && filterOptions.enableTts === false);
  if (isSubagent || excludeMedia || excludeTts) {
    var filtered = [];
    for (var i = 0; i < _definitions.length; i++) {
      var dName = _definitions[i] && _definitions[i].function ? _definitions[i].function.name : '';
      var toolObj = get(dName);
      if (isSubagent && toolObj && isRootOnly(toolObj)) {
        continue;
      }
      if (excludeMedia && toolObj && toolObj.metadata && toolObj.metadata.category === 'media') {
        continue;
      }
      if (excludeTts && dName === 'speak') {
        continue;
      }
      filtered.push(_definitions[i]);
    }
    return filtered;
  }
  return _definitions;
}

export function getDefinition(name) {
  var canonical = resolveAlias(name);
  if (!canonical) return null;
  var tool = _tools[canonical];
  if (!tool) return null;
  return buildDefinition(tool);
}

function rebuildDefinitions() {
  _definitions = [];
  for (var name in _tools) {
    if (_tools[name].metadata && _tools[name].metadata.hidden) {
      continue;
    }
    if (_disabledBuiltinMap[name] === true) {
      continue;
    }
    _definitions.push(buildDefinition(_tools[name]));
  }
  _dirty = false;
}

function buildDefinition(tool) {
  return cs.buildCompactToolDefinition(tool);
}

// ═══════════════════════════════════════════════════════════
// RESULT FORMATTING
// ═══════════════════════════════════════════════════════════

export function formatResult(toolName, result) {
  var tool = get(toolName);
  if (tool && tool.formatResult) return tool.formatResult(result);
  return defaultFormatResult(toolName, result);
}

export function formatToolCallsForHistory(toolCalls) {
  var formatted = [];
  for (var i = 0; i < toolCalls.length; i++) {
    var tc = toolCalls[i];
    formatted.push({
      id: tc.id || tc.function?.name || 'call_' + Date.now(),
      type: 'function',
      function: {
        name: tc.function?.name || tc.name,
        arguments: tc.function?.arguments || tc.arguments || {}
      }
    });
  }
  return formatted;
}

function defaultFormatResult(toolName, result) {
  var res = result || {};
  var parts = ['Tool: ' + toolName];
  parts.push('Success: ' + (res.success !== false));
  if (res.status !== undefined && res.status !== 'completed' && res.status !== 'failed') {
    parts.push('Status: ' + res.status);
  }
  if (res.waiting_for_input === true || res.interactive === true) {
    parts.push('Interactive: ' + (res.interactive === true));
    parts.push('Waiting For Input: ' + (res.waiting_for_input === true));
    if (res.prompt_detected === true) parts.push('Prompt Detected: true');
  }
  if (res.content !== undefined) parts.push('Content:' + res.content);
  if (res.stdout !== undefined && res.stdout) parts.push('Stdout:\n' + res.stdout);
  if (res.output !== undefined && (res.content === undefined || String(res.output) !== String(res.content))) {
    parts.push('Output:' + res.output);
  }
  if (res.message !== undefined &&
      (res.content === undefined || String(res.message) !== String(res.content)) &&
      (res.output === undefined || String(res.message) !== String(res.output))) {
    parts.push('Message: ' + res.message);
  }
  if (res.entries !== undefined) parts.push('Entries: ' + JSON.stringify(res.entries));
  if (res.symbols !== undefined) parts.push('Symbols: ' + JSON.stringify(res.symbols));
  if (res.definitions !== undefined) parts.push('Definitions: ' + JSON.stringify(res.definitions));
  if (res.references !== undefined) parts.push('References: ' + JSON.stringify(res.references));
  if (res.subagents !== undefined) {
    parts.push('Count: ' + (res.count !== undefined ? res.count : (Array.isArray(res.subagents) ? res.subagents.length : 0)));
    parts.push('Subagents: ' + JSON.stringify(res.subagents));
  }
  if (res.matches !== undefined) parts.push('Matches: ' + JSON.stringify(res.matches));
  if (res.results !== undefined) {
    if (Array.isArray(res.results)) {
      var resultLines = [];
      for (var rli = 0; rli < res.results.length; rli++) {
        var rItem = res.results[rli];
        if (rItem && rItem.path) {
          resultLines.push('- ' + rItem.path + (rItem.matches ? ' (' + rItem.matches + ' matches)' : '') + (rItem.snippet ? ': ' + rItem.snippet : ''));
        } else {
          resultLines.push('- ' + JSON.stringify(rItem));
        }
      }
      parts.push('Results:\n' + resultLines.join('\n'));
    } else {
      parts.push('Results:\n' + JSON.stringify(res.results, null, 2));
    }
  }
  if (res.info !== undefined) parts.push('Info: ' + JSON.stringify(res.info));
  if (res.datetime !== undefined) parts.push('Datetime: ' + res.datetime);

  if (res.plan !== undefined && res.plan !== null) {
    var plan = res.plan;
    if (typeof plan === 'string') {
      parts.push('Plan:\n' + plan);
    } else {
      parts.push('Plan ID: ' + (plan.id || 'unknown'));
      parts.push('Goal: ' + (plan.goal || plan.summary || ''));
      parts.push('Status: ' + (plan.status || 'unknown'));
      parts.push('Complexity: ' + ((plan.complexity && plan.complexity.label) || 'unknown'));
      if (plan.phases && plan.phases.length) {
        parts.push('Phases:');
        for (var pi = 0; pi < plan.phases.length; pi++) {
          var ph = plan.phases[pi];
          parts.push('  Phase ' + (pi + 1) + ': ' + ph.name + ' [' + ph.status + ']');
          if (ph.tasks && ph.tasks.length) {
            for (var ti = 0; ti < ph.tasks.length; ti++) {
              var t = ph.tasks[ti];
              parts.push('    Task ' + t.id + ': ' + t.description + ' [' + t.status + ']' +
                (t.dependsOn && t.dependsOn.length ? ' (depends: ' + t.dependsOn.join(',') + ')' : '') +
                (t.parallelWith && t.parallelWith.length ? ' (parallel: ' + t.parallelWith.join(',') + ')' : ''));
            }
          }
        }
      }
      if (plan.executionGraph && plan.executionGraph.entryPoints) {
        parts.push('Entry Points: ' + plan.executionGraph.entryPoints.join(', '));
      }
      if (plan.executionGraph && plan.executionGraph.criticalPath) {
        parts.push('Critical Path: ' + plan.executionGraph.criticalPath.join(' -> '));
      }
    }
  }
  return parts.join('\n');
}

// ═══════════════════════════════════════════════════════════
// INTERNAL
// ═══════════════════════════════════════════════════════════

function* notFoundGenerator(name) {
  console.warn('[TR] Tool not found: ' + name);
  yield {
    type: 'tool_result', tool: name, success: false,
    message: 'Tool "' + name + '" is not available. Available: ' + list().join(', ')
  };
}

function* disabledToolGenerator(name) {
  console.warn('[TR] Tool disabled: ' + name);
  yield {
    type: 'tool_result',
    tool: name,
    success: false,
    message: 'Tool "' + name + '" is disabled in your Agent Tools settings. Please enable it in the MCP panel to use.'
  };
}

function* validationErrorGenerator(name, errors) {
  yield {
    type: 'tool_result', tool: name, success: false,
    message: 'Validation failed: ' + errors.join('; ')
  };
}

function createNextBound(nxt, n, a, ctx) {
  function nextBound(on, oa, octx) {
    return nxt(on || n, oa || a, octx !== undefined ? octx : ctx);
  }
  return nextBound;
}

function executeMiddlewareStep(mwf, nxt, n, a, ctx) {
  var nextBound = createNextBound(nxt, n, a, ctx);
  var contextObj = (typeof ctx === 'object' && ctx !== null) ? ctx : { workspace: ctx };
  return mwf(n, a, contextObj, nextBound);
}

function createToolExecutor(tool) {
  function toolExecutor(n, a, ctx) {
    return tool.handler(a, ctx);
  }
  return toolExecutor;
}

function wrapMiddlewareStep(mwf, nxt) {
  function wrapped(n, a, ctx) {
    return executeMiddlewareStep(mwf, nxt, n, a, ctx);
  }
  return wrapped;
}

function executeWithMiddleware(canonicalName, tool, args, context) {
  if (!_middleware.length) {
    return tool.handler(args, context);
  }

  var executeFn = createToolExecutor(tool);

  for (var i = _middleware.length - 1; i >= 0; i--) {
    var mw = _middleware[i];
    executeFn = wrapMiddlewareStep(mw.fn, executeFn);
  }

  return executeFn(canonicalName, args, context);
}

export function clear() {
  _tools = Object.create(null);
  _aliasMap = Object.create(null);
  _ambiguousAliases = Object.create(null);
  _definitions = [];
  invalidateDefinitions();
  _middleware = [];
}

export function clearDefinitions() {
  clear();
}

export function count() { return Object.keys(_tools).length; }

export function dump() {
  var out = {};
  for (var name in _tools) {
    var t = _tools[name];
    out[name] = {
      aliases: t.aliases || [],
      category: t.metadata.category,
      dangerous: t.metadata.dangerous,
      timeout: t.metadata.timeout,
      required: t.required || []
    };
  }
  return out;
}