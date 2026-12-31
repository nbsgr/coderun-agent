import * as vl from './verificationLedger.js';
import * as tr from '../../tools/toolRegistry.js';
import * as vc from './classifyVerificationCommand.js';
import * as co from '../../tools/shared/classifyToolOutcome.js';

function keyFor(name, args) {
  var entries = [];
  for (var key of Object.keys(args).sort()) {
    if (!key.startsWith('_')) entries.push([key, args[key]]);
  }
  return vl.identity([name, entries]);
}

// Invalid empty search blocks cannot be applied. Match the remaining ordered
// edits, so a different successful patch to the same file cannot hide a failure.
function patchIntent(args) {
  if (!args.file_path || !Array.isArray(args.patches)) return;
  var edits = [];
  for (var patch of args.patches) {
    if (typeof patch?.find !== 'string') return;
    if (patch.find.trim()) edits.push([patch.find, String(patch.replace ?? '')]);
  }
  if (edits.length) return vl.identity([args.file_path, edits]);
}

function recordMutation(ctx, name, args, result, callId, succeeded) {
  var path = args.file_path || args.folder_path || '';
  var key = keyFor(name, args);
  var intent = name === 'patch_file' ? patchIntent(args) : undefined;
  var unresolved = [];
  for (var previous of ctx.failedMutations || []) {
    var corrected = intent && previous.patchIntent === intent && /^\d+\./.test(result.workspaceStamp);
    if ((previous.key === key || corrected) && succeeded && !result.partial && !previous.unknownOutcome && !previous.denied) {
      previous.resolvedBy = callId;
    } else unresolved.push(previous);
  }
  var operation = { key, tool: name, filePath: path, callId, succeeded, denied: !!(result.denied || result.rejected || result.cancelled || result.stopped), unknownOutcome: result.unknownOutcome === true };
  if (intent) operation.patchIntent = intent;
  ctx.mutations ||= [];
  if (succeeded && name === 'create_folder' && result.existed === false) operation.createdFolder = true;
  if (succeeded && result.workspaceStamp === 'missing') operation.confirmedMissing = true;
  ctx.mutations.push(operation);
  if (!succeeded) {
    operation.message = result.message || result.error || 'Mutation failed';
    unresolved.push(operation);
  }
  ctx.failedMutations = unresolved;
  if (succeeded && path) {
    ctx.modifiedTargets ||= new Set();
    ctx.modifiedTargets.add(path);
    vl.invalidate(ctx);
  }
}

export function observe(ctx, name, args, result, callId, mutation, verified, initialRevision) {
  if (!ctx || !result) return;
  name = tr.resolveAlias(name) || name;
  // A later metadata lookup can confirm cleanup without claiming that a failed delete ran.
  if (name === 'get_file_info' && result.info?.exists === false && args.file_path &&
      result.info.file_path === args.file_path && !result.denied && !result.unknownOutcome) {
    var remaining = [];
    for (var failure of ctx.failedMutations || []) {
      if (failure.tool === 'delete_file' && failure.filePath === args.file_path && !failure.denied && !failure.unknownOutcome) {
        failure.resolvedBy = callId;
      } else remaining.push(failure);
    }
    ctx.failedMutations = remaining;
  }
  var outcome = co.classifyToolOutcome(name, result, result);
  var succeeded = outcome === 'succeeded' && result.success !== false && !result.unknownOutcome;
  if (mutation && Array.isArray(result.applied) && result.applied.length) {
    for (var change of result.applied) {
      recordMutation(ctx, name, { ...args, file_path: change.file }, result, callId, true);
    }
    if (!succeeded) recordMutation(ctx, name, args, result, callId, false);
  } else if (mutation || result.unknownOutcome) recordMutation(ctx, name, args, result, callId, succeeded && verified !== false);
  var check = vl.record(ctx, name, args, result, outcome, callId, initialRevision);
  if (!check && vc.isTerminal(name) && name !== 'check_terminal_state' && !result.denied &&
      !/^\s*(?:pwd|ls|dir|cat|type|Get-Content|Get-ChildItem|git\s+(?:status|diff|log))\b[^;&|><\r\n]*$/i.test(args.command || '')) {
    vl.invalidate(ctx);
  }
  if (succeeded && verified !== false && !['create_plan', 'update_plan', 'spawn_subagent', 'wait_for_subagent', 'ask_question'].includes(name)) {
    ctx.taskOperations ||= [];
    var tool = name === 'sandbox' && args.action === 'clean' ? 'sandbox_clean' : name;
    ctx.taskOperations.push({ callId, tool, path: args.file_path || args.folder_path || '', mutation, check });
  }
}

// Import the child's actual tool receipts. A launch or status event is never proof.
export function acceptDelivery(ctx, childId, evidence, execution) {
  if (!ctx || !childId || !evidence || evidence.version !== 1) return;
  ctx.deliveredChildren ||= new Set();
  if (ctx.deliveredChildren.has(childId)) return;
  ctx.deliveredChildren.add(childId);
  if (execution && ['completed', 'completed_unverified'].includes(evidence.taskStatus)) {
    ctx.taskOperations ||= [];
    ctx.taskOperations.push({ tool: execution === 'wait' ? 'child_wait' : 'child_background', callId: childId, path: '' });
  }
  for (var failure of evidence.unresolved || []) {
    ctx.failedMutations ||= [];
    ctx.failedMutations.push({ ...failure, callId: childId + '/' + failure.callId });
  }
  for (var operation of evidence.operations || []) {
    if (!operation.mutation || !operation.path || !ctx.executionBudget?.fileStamps?.has(operation.path)) continue;
    ctx.modifiedTargets ||= new Set();
    ctx.modifiedTargets.add(operation.path);
    ctx.taskOperations ||= [];
    ctx.taskOperations.push({ ...operation, callId: childId + '/' + operation.callId });
  }
  for (var check of evidence.verification?.checks || []) {
    if (check.stale || String(check.revision).split(':')[0] !== String(ctx.executionBudget?.workspaceRevision)) continue;
    ctx.checks ||= new Map();
    ctx.checks.set(check.key, { ...check, callId: childId + '/' + check.callId, revision: vl.currentRevision(ctx) });
  }
}

export function unresolved(ctx) {
  var records = [];
  for (var op of ctx.failedMutations || []) {
    records.push({ key: op.key, patchIntent: op.patchIntent, tool: op.tool, filePath: op.filePath, callId: op.callId, denied: op.denied, unknownOutcome: op.unknownOutcome });
  }
  return records;
}
