// Keep command identities separate from display labels. Raw commands may contain credentials.
import * as cr from 'node:crypto';
import * as vc from './classifyVerificationCommand.js';
import * as pt from 'node:path';
import * as rq from './taskRequirements.js';

export function identity(value) {
  return cr.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function currentRevision(ctx) {
  return (ctx?.executionBudget?.workspaceRevision || 0) + ':' + (ctx?.localRevision || 0);
}

export function invalidate(ctx) {
  ctx.localRevision = (ctx.localRevision || 0) + 1;
  ctx.verificationPassed = false;
}

function statusOf(result, outcome, browser, terminal) {
  if (result.cancelled || result.stopped || ['cancelled', 'stopped', 'denied'].includes(outcome)) return 'cancelled';
  if (browser?.status === 'unavailable' && !result.timedOut && !result.timeout && outcome !== 'timeout') return 'unavailable';
  if (result.timedOut || result.timeout || ['timeout', 'failed'].includes(outcome) || result.success === false) return 'failed';
  if (result.waiting_for_input || ['pending', 'running', 'waiting_for_input'].includes(result.status)) return 'pending';
  if (browser) return browser.passed === true && outcome === 'succeeded' ? 'passed' : 'failed';
  var exit = result.exit_code ?? result.exitCode;
  if (terminal && !Number.isInteger(exit)) return 'pending';
  if (exit != null && exit !== 0) return 'failed';
  return outcome === 'succeeded' && !result.error ? 'passed' : 'unknown';
}

export function record(ctx, name, args, result, outcome, callId, initialRevision) {
  var command = result.command || args.command || args.cmd || '';
  var browser = (name === 'readPage' || name === 'check_responsive_layout') && result.browserAssertion;
  var kind = browser ? 'browser' : vc.classify(name, command);
  if (!kind) return false;
  var terminal = vc.isTerminal(name);
  var key = identity([kind, result.working_directory || args.cwd || '', browser ? browser.id : command || name]);
  var checks = ctx.checks ||= new Map();
  var prior = checks.get(key);
  // A terminal poll may finish an outstanding check but must never refresh a stale one.
  if (name === 'check_terminal_state' && prior?.status !== 'pending') return true;
  var revision = name === 'check_terminal_state' ? prior.revision : initialRevision ?? currentRevision(ctx);
  var entry = { key, kind, callId, revision, attempt: (prior?.attempt || 0) + 1,
    status: statusOf(result, outcome, browser, terminal), exitCode: result.exit_code ?? result.exitCode ?? null };
  if (kind === 'test') {
    entry.scopes = [];
    for (var scope of ['unit', 'integration', 'e2e']) {
      if (new RegExp('(?:^|[\\s:./\\\\_-])' + scope + '(?:$|[\\s:./\\\\_-])', 'i').test(command)) entry.scopes.push(scope);
    }
  }
  if (browser) {
    entry.assertions = [];
    entry.unavailable = [];
    entry.backend = browser.backend;
    if (browser.discovery) entry.discovery = browser.discovery;
    if (browser.viewports) {
      entry.viewports = browser.viewports;
      var keep = ctx.config?.walkthroughHistory ?? 1;
      if (prior?.viewports && Number.isSafeInteger(keep) && keep > 0) {
        var shots = [];
        for (var view of prior.viewports) if (view.image) shots.push({ width: view.width, height: view.height, image: view.image });
        var earlier = prior.earlier || [];
        if (shots.length) earlier = [...earlier, { attempt: prior.attempt, shots }];
        entry.earlier = earlier.slice(-keep);
      }
    }
    entry.mutationCount = ctx.mutations?.length || 0;
    for (var assertion of browser.checks || []) {
      if (assertion.status === 'passed') entry.assertions.push(assertion.kind);
      if (assertion.status === 'unavailable') entry.unavailable.push(assertion.kind);
    }
    if (browser.status === 'partial' && browser.backend === 'vscodeLm' && outcome === 'succeeded' &&
        result.success === true && !result.timedOut && !result.timeout && entry.assertions.length && entry.unavailable.length) {
      var required = rq.required([ctx.approvedObjective, ctx.resumeObjective, ctx.currentUserPrompt].join('\n'));
      entry.status = 'passed';
      for (var kind of entry.unavailable) if (required.has(kind)) entry.status = 'unavailable';
    }
  }
  checks.set(key, entry);
  ctx.verificationRan = true;
  ctx.verificationPassed = summarize(ctx).passed;
  return true;
}

// A browser interaction can be observed only while its disposable page exists.
// Preserve that observation only when every later revision is accounted for
// by verified removal of artifacts inside directories created during this run.
function cleanedDemo(ctx, entry) {
  var budget = ctx.executionBudget;
  if (entry.kind !== 'browser' || entry.status !== 'passed' || !Number.isInteger(entry.mutationCount) ||
      !budget?.fileStamps?.size || budget.invalidated?.size || !ctx.mutations?.length) return false;
  var removed = ctx.mutations.length - entry.mutationCount;
  if (removed <= 0 || entry.revision !== (budget.workspaceRevision - removed) + ':' + (ctx.localRevision - removed)) return false;
  var roots = new Set();
  var empty = new Set();
  for (var prior of ctx.mutations.slice(0, entry.mutationCount)) {
    if (!prior.createdFolder || !prior.filePath) continue;
    if (ctx.emptySandboxDirectories?.has(prior.filePath)) empty.add(prior.filePath);
    if (budget.fileStamps.get(prior.filePath) === 'missing' || empty.has(prior.filePath)) {
      var directory = pt.normalize(prior.filePath);
      if (directory.endsWith(pt.sep)) directory = directory.slice(0, -1);
      if (directory) roots.add(directory);
    }
  }
  if (!roots.size) return false;
  for (var [target, stamp] of budget.fileStamps) {
    if (stamp !== 'missing' && !(stamp === 'directory' && empty.has(target))) return false;
  }
  for (var op of ctx.mutations.slice(entry.mutationCount)) {
    if (!op.confirmedMissing || !['delete_file', 'delete_folder'].includes(op.tool) ||
        budget.fileStamps.get(op.filePath) !== 'missing') return false;
    var inside = false;
    for (var root of roots) {
      var path = pt.normalize(op.filePath);
      if (path === root || path.startsWith(root + pt.sep)) inside = true;
    }
    if (!inside) return false;
  }
  return true;
}

export function summarize(ctx) {
  var checks = [];
  var failed = false;
  var passed = true;
  var revision = currentRevision(ctx);
  for (var entry of ctx.checks?.values() || []) {
    var beforeCleanup = entry.revision === revision ? entry.beforeCleanup === true : cleanedDemo(ctx, entry);
    var stale = entry.revision !== revision && !beforeCleanup;
    var status = stale && entry.status === 'passed' ? 'stale' : entry.status;
    if (status === 'failed') failed = true;
    if (status !== 'passed' || stale) passed = false;
    checks.push({ ...entry, status, stale, beforeCleanup });
  }
  return { executed: !!checks.length, passed: !!checks.length && passed, failed, checks };
}

export function restore(ctx, evidence) {
  ctx.checks = new Map();
  if (!Array.isArray(evidence?.verification?.checks)) return;
  for (var check of evidence.verification.checks) {
    if (!/^[a-f0-9]{64}$/.test(check?.key)) continue;
    var historical = check.kind === 'browser' && check.beforeCleanup === true && check.status === 'passed' && !check.stale;
    ctx.checks.set(check.key, { ...check, revision: historical ? currentRevision(ctx) : 'restored', beforeCleanup: historical });
  }
}
