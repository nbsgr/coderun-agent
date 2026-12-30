// Keep command identities separate from display labels. Raw commands may contain credentials.
import * as cr from 'node:crypto';
import * as vc from './classifyVerificationCommand.js';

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
  if (browser?.status === 'unavailable') return 'unavailable';
  if (result.cancelled || result.stopped || ['cancelled', 'stopped', 'denied'].includes(outcome)) return 'cancelled';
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
  var browser = name === 'readPage' && result.browserAssertion;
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
    for (var assertion of browser.checks || []) {
      if (assertion.status === 'passed') entry.assertions.push(assertion.kind);
    }
  }
  checks.set(key, entry);
  ctx.verificationRan = true;
  ctx.verificationPassed = summarize(ctx).passed;
  return true;
}

export function summarize(ctx) {
  var checks = [];
  var failed = false;
  var passed = true;
  var revision = currentRevision(ctx);
  for (var entry of ctx.checks?.values() || []) {
    var stale = entry.revision !== revision;
    var status = stale && entry.status === 'passed' ? 'stale' : entry.status;
    if (status === 'failed') failed = true;
    if (status !== 'passed' || stale) passed = false;
    checks.push({ ...entry, status, stale });
  }
  return { executed: !!checks.length, passed: !!checks.length && passed, failed, checks };
}

export function restore(ctx, evidence) {
  ctx.checks = new Map();
  if (!Array.isArray(evidence?.verification?.checks)) return;
  for (var check of evidence.verification.checks) {
    if (/^[a-f0-9]{64}$/.test(check?.key)) ctx.checks.set(check.key, { ...check, revision: 'restored' });
  }
}
