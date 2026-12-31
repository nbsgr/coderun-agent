// ==========================================
// COORDINATE MUTATIONS ACROSS THE TASK TREE
// ==========================================
import * as inbox from '../chats/inbox.js';
import * as pt from 'node:path';
import * as te from '../../tools/toolExecutor.js';
import * as pg from './progressSignature.js';
import * as tr from '../../tools/toolRegistry.js';
import * as ml from './mutationLedger.js';
import * as vc from './classifyVerificationCommand.js';
import * as we from './workspaceEvidence.js';
async function refuse(params, message, unknownOutcome) {
  var [, sessionId, iteration, sendEvent, , , , context, call] = params;
  var name = call.function.name;
  var result = { success: false, message, unknownOutcome, args: call.function.arguments };
  var args = call.function.arguments || {};
  var canonical = tr.resolveAlias(name) || name;
  if (context.journal) {
    context.journal.record('tool_result', { sessionId, iteration, tcId: call.id, toolName: name, args, result });
    await context.journal.flush();
  }
  if (!unknownOutcome && tr.isMutation(canonical)) ml.observe(context, canonical, args, result, call.id, true, false);
  sendEvent({ type: 'tool_result', tool: name, tool_name: name, toolCallId: call.id, ...result });
  return { tool_name: name, tool_call_id: call.id, formattedResult: message, checkpoints: [], result };
}

function targetPath(workspace, args) {
  var target = args?.file_path || args?.folder_path || args?.path;
  if (typeof target !== 'string') return '';
  var absolute = pt.resolve(workspace || '.', target);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

function conflicts(writes, target) {
  for (var active of writes.keys()) {
    if (!active || !target || active === target || active.startsWith(target + pt.sep) || target.startsWith(active + pt.sep)) return true;
  }
  return false;
}

export async function executeSingleToolCall(...params) {
  var [workspace, session, , , , , , context, call, , signal, batchSize] = params;
  if (!context) return te.executeSingleToolCall(...params);
  if (!call?.function?.name) return te.executeSingleToolCall(...params);
  var name = tr.resolveAlias(call.function.name) || call.function.name;
  var args = call.function.arguments;
  if (inbox.pending(context.instructionOwner || session, context.childInstructions)) return refuse(params, 'Skipped before dispatch because a correction is pending.', false);
  var key = pg.operation(name, args);
  if (context.executionBudget && !args?._jsonParseError && !tr.get(name) && !tr.getAmbiguousAliasCandidates(name).length) {
    return refuse(params, 'Unknown tool. Use discover_tools with a short description, then call a permitted tool by its exact name.', false);
  }
  var budget = context.executionBudget;
  if (budget?.expired?.()) return refuse(params, 'Shared task time limit reached.', false);
  if (name === 'update_plan' && batchSize > 1) {
    return refuse(params, 'Plan unchanged. Inspect the tool results first, then call update_plan alone in a later response. Check off only confirmed successes.', false);
  }
  var target = targetPath(workspace, args);
  var multi = ['rename_symbol', 'format_document', 'organize_imports', 'apply_code_action'].includes(name);
  if (multi) target = '';
  var write = multi || /^(write_file|edit_file|patch_file|delete_file|create_folder|delete_folder|rename_file|move_file|run_terminal)$/.test(name);
  var external = name.startsWith('mcp__');
  if (budget?.unknown?.has(key)) return refuse(params, 'This operation has an unknown external outcome. Inspect the external state before resuming.', true);
  if (context.suppressionRevision !== budget?.workspaceRevision) {
    context.suppressedCalls?.clear();
    context.suppressionRevision = budget?.workspaceRevision;
  }
  if (pg.stalled(context.consecutiveToolInvocations, key)) {
    context.consecutiveToolInvocations = [];
    context.suppressedCalls ||= new Set();
    context.suppressedCalls.add(key);
  }
  if (context.suppressedCalls?.has(key) && !pg.polling(name)) {
    context.stallCount = (context.stallCount || 0) + 1;
    return refuse(params, 'Duplicate suppressed. Use the prior result or perform a different diagnostic step.', false);
  }
  var observation = JSON.stringify([session, target]);
  if (budget && write) {
    if (conflicts(budget.writes, target)) {
      return refuse(params, 'Another agent is modifying this workspace target. Wait and inspect the new content.', false);
    }
    var owner = budget.owners.get(target);
    if (target && owner && owner.session !== session && budget.observations.get(observation) !== owner.revision) {
      return refuse(params, 'Another agent changed this target. Read the current file before editing.', false);
    }
    budget.writes.set(target, session);
  }
  try {
    if (name === 'check_responsive_layout' || vc.classify(name, args?.command) || args?.assertions) await we.refresh(context, workspace);
    var before = budget?.workspaceRevision;
    var output = await te.executeSingleToolCall(...params);
    if (multi && budget && output.result?.applied?.length) {
      for (var change of output.result.applied) {
        budget.workspaceRevision++;
        budget.owners.set(targetPath(workspace, { file_path: change.file }), { session, revision: budget.workspaceRevision });
      }
    }
    if (external && output.result?.unknownOutcome && budget) budget.unknown.add(key);
    if (budget && output.result?.success === true && !signal?.stopped && !signal?.aborted) {
      context.stallCount = 0;
      if (name === 'run_terminal' && !vc.classify(name, args?.command) &&
          !/^\s*(?:pwd|ls|dir|cat|type|Get-Content|Get-ChildItem|git\s+(?:status|diff|log))\b[^;&|><\r\n]*$/i.test(args?.command || '')) {
        budget.workspaceRevision++;
      }
      if (write && name !== 'run_terminal') {
        budget.workspaceRevision++;
        if (target) budget.owners.set(target, { session, revision: budget.workspaceRevision });
        context.suppressedCalls?.clear();
      } else if (target && /^read_file/.test(name) && before === budget.workspaceRevision) {
        budget.observations.set(observation, budget.owners.get(target)?.revision);
      }
    }
    return output;
  } finally {
    if (budget && write) budget.writes.delete(target);
  }
}
