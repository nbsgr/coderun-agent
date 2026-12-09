// ==========================================
// SHARED DIFF REQUEST & SNAPSHOT HELPER
// ==========================================

import * as th from './toolHelpers.js';

var MAX_SNAPSHOT_CONTENT_CHARS = 50000;

// Truncate oversized file text safely before storing diff snapshots in chat state
function boundSnapshotText(rawText) {
  var text = typeof rawText === 'string' ? rawText : String(rawText || '');
  if (text.length <= MAX_SNAPSHOT_CONTENT_CHARS) {
    return { text: text, truncated: false };
  }
  return {
    text: text.slice(0, MAX_SNAPSHOT_CONTENT_CHARS) + '\n... [diff snapshot truncated for storage]',
    truncated: true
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

// Build persistent diff snapshot metadata for chat reload and post-loop UI parity
function buildPersistedDiffSnapshot(opts, diffId, diffResult) {
  var origBounded = boundSnapshotText(opts.originalContent);
  var modBounded = boundSnapshotText(opts.newContent);
  var counts = countDiffLineTotals(opts.originalContent, opts.newContent);
  var accepted = Boolean(diffResult && diffResult.accepted);
  return {
    diffId: diffId,
    tool: opts.tool,
    filePath: opts.filePath,
    isNewFile: Boolean(opts.isNewFile),
    additions: counts.additions,
    deletions: counts.deletions,
    original_content: origBounded.text,
    new_content: modBounded.text,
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
  var accepted = Boolean(diffResult && diffResult.accepted);
  var snapshot = buildPersistedDiffSnapshot(opts, diffId, diffResult);

  return {
    accepted: accepted,
    diffId: diffId,
    message: diffResult && diffResult.message ? diffResult.message : '',
    diffSnapshot: snapshot
  };
}
