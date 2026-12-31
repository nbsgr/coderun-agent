// ==========================================
// SHARED DIFF REQUEST & SNAPSHOT HELPER
// ==========================================

import * as inbox from '../../manager/chats/inbox.js';
import * as modes from '../permissionModes.js';
import * as th from './toolHelpers.js';
import * as vs from 'vscode';

var DEFAULT_RAW_SNAPSHOT_CAP_BYTES = 51200; // 50 KB per-side cap (R9)

// Build compact unified patch text from original and modified contents cleanly
function buildCompactUnifiedPatch(originalText, modifiedText, filePath) {
  var origLines = String(originalText || '').split('\n');
  var modLines = String(modifiedText || '').split('\n');
  var m = origLines.length;
  var n = modLines.length;
  var prefix = 0;
  while (prefix < m && prefix < n && origLines[prefix] === modLines[prefix]) {
    prefix++;
  }
  var suffix = 0;
  while (suffix < (m - prefix) && suffix < (n - prefix) && origLines[m - 1 - suffix] === modLines[n - 1 - suffix]) {
    suffix++;
  }

  var hunkOrigCount = Math.max(0, m - prefix - suffix);
  var hunkModCount = Math.max(0, n - prefix - suffix);
  var header = '--- a/' + (filePath || 'file') + '\n+++ b/' + (filePath || 'file') + '\n@@ -' + (prefix + 1) + ',' + hunkOrigCount + ' +' + (prefix + 1) + ',' + hunkModCount + ' @@';
  var bodyLines = [header];
  if (prefix > 0) {
    bodyLines.push(' ' + origLines[prefix - 1]);
  }
  for (var di = prefix; di < m - suffix; di++) {
    bodyLines.push('-' + origLines[di]);
  }
  for (var ai = prefix; ai < n - suffix; ai++) {
    bodyLines.push('+' + modLines[ai]);
  }
  if (suffix > 0) {
    bodyLines.push(' ' + origLines[m - suffix]);
  }
  return bodyLines.join('\n');
}

// Check raw size against 50 KB per-side cap so giant files persist unified patches without raw bloat (R9)
function boundSnapshotContent(rawText, capBytes) {
  var text = typeof rawText === 'string' ? rawText : String(rawText || '');
  var byteLen = Buffer.byteLength(text, 'utf8');
  var maxCap = (typeof capBytes === 'number' && capBytes > 0) ? capBytes : DEFAULT_RAW_SNAPSHOT_CAP_BYTES;
  if (byteLen <= maxCap) {
    return { text: text, truncated: false, strippedAboveCap: false };
  }
  return {
    text: '',
    truncated: true,
    strippedAboveCap: true
  };
}

// Compute quick added/deleted line counts for persisted diff summary headers
function countDiffLineTotals(originalText, modifiedText) {
  var origLines = String(originalText || '').split('\n');
  var modLines = String(modifiedText || '').split('\n');
  var m = origLines.length;
  var n = modLines.length;
  var prefix = 0;
  while (prefix < m && prefix < n && origLines[prefix] === modLines[prefix]) {
    prefix++;
  }
  var suffix = 0;
  while (suffix < (m - prefix) && suffix < (n - prefix) && origLines[m - 1 - suffix] === modLines[n - 1 - suffix]) {
    suffix++;
  }
  return {
    additions: Math.max(0, n - prefix - suffix),
    deletions: Math.max(0, m - prefix - suffix)
  };
}

// Build persistent diff snapshot metadata (unified patch + <=50 KB raw snapshots) for reload UI parity (R9)
export function buildPersistedDiffSnapshot(opts, diffId, diffResult) {
  var configuredCap = 0;
  try {
    var vsCfg = vs.workspace && typeof vs.workspace.getConfiguration === 'function' ? vs.workspace.getConfiguration('coderun') : null;
    configuredCap = Number((vsCfg && typeof vsCfg.get === 'function' && vsCfg.get('storage.diffSnapshotCapBytes')) || 0);
  } catch (cfgErr) {
    console.debug('[DIFF] Config cap lookup skipped:', cfgErr ? cfgErr.message : cfgErr);
  }
  var capBytes = (opts && typeof opts.rawSnapshotCapBytes === 'number')
    ? opts.rawSnapshotCapBytes
    : (configuredCap >= 4096 ? configuredCap : DEFAULT_RAW_SNAPSHOT_CAP_BYTES);
  var origBounded = boundSnapshotContent(opts.originalContent, capBytes);
  var modBounded = boundSnapshotContent(opts.newContent, capBytes);
  var counts = countDiffLineTotals(opts.originalContent, opts.newContent);
  var accepted = Boolean(diffResult && diffResult.accepted);
  var patchText = buildCompactUnifiedPatch(opts.originalContent, opts.newContent, opts.filePath);
  return {
    diffId: diffId,
    tool: opts.tool,
    filePath: opts.filePath,
    isNewFile: Boolean(opts.isNewFile),
    additions: counts.additions,
    deletions: counts.deletions,
    patch: patchText,
    original_content: origBounded.text,
    new_content: modBounded.text,
    rawTrimmedAboveCap: Boolean(origBounded.strippedAboveCap || modBounded.strippedAboveCap),
    truncated: Boolean(origBounded.truncated || modBounded.truncated),
    status: accepted ? 'approved' : 'rejected',
    subagentName: (opts.context && opts.context.agentType === 'subagent') ? (opts.context.agentName || 'Subagent') : null
  };
}

// Yield unified request_diff event, await user resolution, and return persisted diff snapshot
export async function* requestAndAwaitDiffApproval(opts) {
  var ctx = opts.context || {};
  var sessionId = opts.sessionId || (ctx && ctx.sessionId) || 'default';
  var deferred = th.createDeferredPromise();
  var diffId = 'diff_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);

  function editPolicy() {
    return modes.toolPolicy(sessionId, opts.tool, { file_path: opts.filePath }, ctx.workspace, ctx.config);
  }
  var owner = ctx.instructionSession;
  var target = owner ? th.resolveToolPath(th.extractWorkspace(ctx), opts.filePath) : opts.filePath;
  var proposal = th.computeSha256(opts.newContent);
  if (owner?.declinedEdits?.get(target)?.has(proposal)) {
    return { accepted: false, message: 'This proposal contains previously declined changes. Wait for new user instructions.' };
  }
  var decision = modes.getPermissionMode(sessionId) ? editPolicy() : 'ask';
  if (decision !== 'ask') {
    var auto = { accepted: decision === 'allow' };
    return { accepted: auto.accepted, diffId, diffSnapshot: buildPersistedDiffSnapshot(opts, diffId, auto) };
  }
  yield {
    type: 'request_diff',
    id: diffId,
    tool: opts.tool,
    file_path: opts.filePath,
    original_content: opts.originalContent,
    new_content: opts.newContent,
    is_new_file: Boolean(opts.isNewFile),
    deferred: deferred,
    sessionId: sessionId,
    agentId: ctx.agentId || null,
    parentAgentId: ctx.parentAgentId || null,
    parentSessionId: ctx.parentSessionId || null,
    rootSessionId: ctx.rootSessionId || null
  };

  var diffResult = await deferred.promise;
  if (inbox.pending(ctx.instructionSession?.instructionOwner || sessionId, ctx.instructionSession?.childInstructions)) diffResult = { accepted: false, message: 'Edit superseded by a user correction.' };
  if (modes.getPermissionMode(sessionId) && editPolicy() === 'deny') diffResult = { accepted: false, message: 'Blocked by chat permissions.' };
  var accepted = Boolean(diffResult && diffResult.accepted);
  var approvedContent = diffResult?.approvedContent ?? opts.newContent;
  var partial = accepted && approvedContent !== opts.newContent;
  var snapshot = buildPersistedDiffSnapshot({ ...opts, newContent: approvedContent }, diffId, diffResult);
  snapshot.partial = partial;
  if (owner && (partial || !accepted && !diffResult?.conflict)) {
    owner.declinedEdits ||= new Map();
    if (!owner.declinedEdits.has(target)) owner.declinedEdits.set(target, new Set());
    owner.declinedEdits.get(target).add(proposal);
  }

  return {
    accepted: accepted, approvedContent, partial,
    diffId: diffId,
    message: diffResult && diffResult.message ? diffResult.message : '',
    diffSnapshot: snapshot
  };
}
