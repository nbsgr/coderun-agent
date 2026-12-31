// toolContextBuilder.js — Tool execution context and loop safety utilities
// Extracted from agentLoop.js. All functions are pure or operate on their arguments only.

import * as toolRegistry from '../../tools/toolRegistry.js';
import * as tor from '../../tools/shared/toolOutputReader.js';
import * as pg from '../../manager/agent/progressSignature.js';
import * as pp from '../../manager/agent/planProgressSync.js';
import * as ml from '../../manager/agent/mutationLedger.js';

/**
 * Build the context object passed to every tool execution.
 * Contains workspace, session, agent identity, and callback references.
 */
export function buildToolContext(workspace, sessionId, signal, sessionCtx, sendEvent, askPermission) {
  var identity = sessionCtx && sessionCtx.agentIdentity ? sessionCtx.agentIdentity : {};
  function acceptDelivery(childId, evidence, execution) {
    ml.acceptDelivery(sessionCtx, childId, evidence, execution);
  }
  function assessChecklist(text) {
    return pp.evaluate({ ...sessionCtx, updatedPlan: text }, sessionId);
  }
  return {
    assessChecklist: sessionCtx?.executionBudget ? assessChecklist : undefined,
    loadedTools: sessionCtx?.loadedTools,
    acceptDelivery,
    executionBudget: sessionCtx?.executionBudget,
    recalled: sessionCtx?.recalled,
    journal: sessionCtx?.journal,
    workspace: workspace,
    sessionId: sessionId,
    signal: signal,
    config: sessionCtx ? sessionCtx.config : null,
    sendEvent: sendEvent,
    askPermission: askPermission,
    agentId: identity.agentId || 'root',
    agentName: identity.name || 'Main Agent',
    parentAgentId: identity.parentAgentId || null,
    parentSessionId: identity.parentSessionId || null,
    rootSessionId: (identity.rootSessionId || (sessionCtx && sessionCtx.rootSessionId)) || sessionId,
    agentType: identity.agentType || 'root',
    agentRunner: sessionCtx ? sessionCtx.agentRunner : null,
    shareAttachments: sessionCtx?.shareAttachments,
    attachments: sessionCtx?.shareAttachments ? sessionCtx.attachments : [],
    images: sessionCtx ? sessionCtx.images : [],
    conversationId: sessionId,
    extensionContext: sessionCtx ? sessionCtx.extensionContext : null,
    getHistoryMessages: function getImmutableHistoryForTools() {
      return (sessionCtx && Array.isArray(sessionCtx.immutableUiMessages)) ? sessionCtx.immutableUiMessages : [];
    },
    resolveOrigToolCallId: function resolveOrigId(wireCallId) {
      if (!wireCallId) return '';
      return (sessionCtx && sessionCtx._wireIdToOrigId && sessionCtx._wireIdToOrigId[wireCallId]) || wireCallId;
    }
  };
}

/**
 * Returns true when the tool is read-only and safe to run in parallel
 * without worrying about write conflicts. First queries toolRegistry metadata,
 * falling back to built-in descriptor knowledge.
 */
export function isReadOnlyTool(toolName) {
  var canonical = (toolRegistry && typeof toolRegistry.resolveAlias === 'function')
    ? (toolRegistry.resolveAlias(toolName) || toolName)
    : toolName;
  if (toolRegistry && typeof toolRegistry.getExecutionSemantics === 'function' && toolRegistry.get(canonical)) {
    var semantics = toolRegistry.getExecutionSemantics(canonical);
    return Boolean(semantics && semantics.concurrency === 'parallel-safe' && toolRegistry.isReadOnly(canonical));
  }
  if (toolRegistry && typeof toolRegistry.isReadOnly === 'function' && toolRegistry.isReadOnly(canonical)) {
    return true;
  }
  var readTools = {
    read_file: true,
    read_file_lines: true,
    search_code: true,
    search_files: true,
    list_dir: true,
    list_directory: true,
    get_file_info: true,
    grep_search: true,
    find_by_name: true,
    find_in_files: true,
    get_symbols: true,
    list_symbols: true,
    get_stats: true,
    view_file: true,
    read_url_content: true,
    read_rules: true,
    get_definition: true,
    find_references: true,
    document_symbols: true,
    get_current_datetime: true,
    query_project_db: true,
    list_mcp_servers: true,
    check_mcp_package: true,
    subagent_status: true,
    subagents_list: true
  };
  return !!readTools[canonical];
}

/**
 * Returns true when the tool mutates the filesystem.
 * Used to track failed mutations and report them to the caller.
 * First queries toolRegistry metadata, falling back to built-in descriptor knowledge.
 */
export function isMutationTool(toolName) {
  var canonical = (toolRegistry && typeof toolRegistry.resolveAlias === 'function')
    ? (toolRegistry.resolveAlias(toolName) || toolName)
    : toolName;
  if (toolRegistry && typeof toolRegistry.isMutation === 'function' && toolRegistry.isMutation(canonical)) {
    return true;
  }
  return canonical === 'write_file' || canonical === 'edit_file' || canonical === 'patch_file' ||
    canonical === 'delete_file' || canonical === 'create_folder' || canonical === 'delete_folder';
}

/**
 * Strips private underscore-prefixed fields (_sessionId etc.) from args
 * before using them as a loop repetition signature.
 */
export function cleanToolArgs(args) {
  if (!args || typeof args !== 'object') return {};
  var clean = {};
  var keys = Object.keys(args);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k.charAt(0) === '_') continue;
    clean[k] = args[k];
  }
  return clean;
}

/**
 * Produces a stable string representation of a tool result
 * for use in repetition-detection signatures.
 */
export function normalizeToolOutput(result, formattedResult) {
  if (formattedResult && typeof formattedResult === 'string') {
    return formattedResult.trim();
  }
  if (!result) return '';
  if (typeof result === 'string') return result.trim();
  if (typeof result.message === 'string' && result.message) return result.message.trim();
  var out = tor.extractToolResultText(result, '');
  if (typeof out === 'string') return out.trim();
  return JSON.stringify(out);
}

// Track duplicate operations for the execution guard without adding model instructions.
export function checkLoopHygiene(sessionCtx, toolName, args, result, formattedResult) {
  if (!sessionCtx || !toolName) return null;
  sessionCtx.consecutiveToolInvocations = sessionCtx.consecutiveToolInvocations || [];

  var cleanArgsObj = cleanToolArgs(args);
  var normalizedOutput = normalizeToolOutput(result, formattedResult);
  if (pg.polling(toolName, result)) {
    sessionCtx.consecutiveToolInvocations = [];
    return null;
  }
  var key = pg.operation(toolRegistry.resolveAlias(toolName) || toolName, cleanArgsObj);
  var signature = pg.signature(key, normalizedOutput, sessionCtx.executionBudget?.workspaceRevision);

  sessionCtx.consecutiveToolInvocations.push({
    signature: signature,
    toolName: toolName,
    key
  });

  var list = sessionCtx.consecutiveToolInvocations;
  if (list.length > 12) list.shift();
  return null;
}
