// ==========================================
// CONTINUE THE SAME ITERATION ONLY BEFORE ANY OUTPUT
// ==========================================
import * as vs from 'vscode';
import * as cp from '../../repository/settings/configStore.js';
import * as ft from '../../providers/recovery/resolveFallbackTarget.js';
import * as pm from '../../providers/providerManager.js';
import * as hp from '../hooks/hookProcess.js';

var cooldowns = new Map();

export function cooling(config) {
  var entry = cooldowns.get(ft.identity(config));
  if (entry && entry.until > Date.now()) return { reason: entry.reason, delay: entry.until - Date.now() };
}

async function approve(turn, policy, config) {
  if (policy.mode === 'automatic') return true;
  var detail = 'Send this conversation, including code and tool results, to ' +
    config.model + ' at ' + config.baseUrl + '? Charges may apply.';
  var answer = await hp.untilStopped(turn, vs.window.showWarningMessage(
    'Continue this task with another provider?', { modal: true, detail }, 'Continue'));
  return answer === 'Continue';
}

export async function resolve(turn, failure, policy = cp.readFallbackPolicy()) {
  var session = turn.sessionCtx;
  if (!session?.extensionContext || !policy || !failure || hp.stopped(turn)) return;
  var current = turn.config;
  var key = ft.identity(current);
  for (var [id, entry] of cooldowns) if (entry.until <= Date.now()) cooldowns.delete(id);
  cooldowns.set(key, { reason: failure.reason, until: Date.now() + failure.delay });
  var attempted = session.attemptedProviders ||= new Set();
  attempted.add(key);
  turn.sendEvent({ type: 'status', message: current.model + ' ' + failure.reason +
    '. Cooldown ' + Math.ceil(failure.delay / 1000) + 's. Previous tool results preserved.' });
  if (session.images?.length || session.attachments?.length || session.recalled?.size) {
    turn.sendEvent({ type: 'status', message: 'Switch manually to review which attachments to share with another provider.' });
    return;
  }
  if (attempted.size > 8) return;
  for (var target of policy.targets) {
    if (hp.stopped(turn)) return;
    if (!target) continue;
    if (attempted.has(ft.identity(target)) || cooling(target)) continue;
    var next = await ft.resolve(session.extensionContext, target, current);
    if (!next || hp.stopped(turn)) continue;
    if (!await approve(turn, policy, next) || hp.stopped(turn)) return;
    if (cooling(next)) continue;
    var event = { provider: next.provider, model: next.model, iteration: turn.iteration,
      reason: failure.reason, attempt: attempted.size + 1 };
    if (session.journal) {
      session.journal.record('provider_switch', event);
      await session.journal.flush();
    }
    if (hp.stopped(turn)) return;
    session.switchIteration = turn.iteration;
    session.previousProviderMessages = new WeakSet(turn.messages || []);
    session._usageCalibrationState = null;
    session.learnedContextCap = 0;
    session.lastRequestContextTokens = 0;
    session.v2CompactionRecord = null;
    session.signatures = null;
    turn.sendEvent({ type: 'status', message: 'Continuing with ' + next.provider + ' / ' + next.model +
      ' (attempt ' + event.attempt + '). Previous operations will not be replayed.' });
    return { provider: pm.createProvider(next), config: next };
  }
}
