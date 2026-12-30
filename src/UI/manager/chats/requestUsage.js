// Keep one last reported value per provider, inside this chat's existing usage metadata.
import * as ds from '../dashboard/dashboardState.js';

function providerKey(chat, event) {
  return event?.provider || chat.usageProvider || ds.getDashboardProvider() || chat.conversation?.provider || '';
}

function lastReport(chat, provider) {
  var reports = chat.S?.sessionUsage?.cacheReports;
  if (!Array.isArray(reports)) return null;
  for (var report of reports) {
    if (report?.provider === provider && Number.isFinite(report.input) && report.input > 0 &&
        Number.isFinite(report.cached) && report.cached >= 0 && report.cached <= report.input) return report;
  }
  return null;
}

function remember(chat, latest) {
  var session = chat.S.sessionUsage || {};
  var reports = [];
  if (Array.isArray(session.cacheReports)) {
    for (var item of session.cacheReports) {
      if (item?.provider !== latest.provider) reports.push(item);
    }
  }
  reports.push({ provider: latest.provider, cached: latest.cached, input: latest.input });
  chat.S.sessionUsage = Object.assign({}, session, { cacheReports: reports });
}

// A retried request can finish delivering events after its replacement starts.
export function staleUsage(chat, event) {
  var latest = chat?.S?.latestRequest;
  if (event.type !== 'usage' || !event.requestId || !latest?.requestId) return false;
  if (event.runId && latest.runId && event.runId !== latest.runId) return false;
  return latest.requestId !== event.requestId || Boolean(latest.complete);
}

// Request snapshots replace earlier streaming updates. Never divide cumulative session totals.
export function updateRequestUsage(chat, event) {
  if (!chat?.S || event.agentType === 'subagent' || event.parentSessionId) return;
  var state = chat.S;
  var provider = providerKey(chat, event);
  if (staleUsage(chat, event)) return;
  if (event.failed) {
    if (state.latestRequest?.pending) state.latestRequest.pending = false;
    return;
  }
  if (event.type === 'context_estimate') {
    state.latestRequest = { provider, requestId: event.requestId, runId: event.runId, pending: true, input: event.estimated_input_tokens || 0, estimated: true };
  } else if (event.type === 'usage' && event.usage) {
    var data = event.usage;
    var reported = data.cache_reported !== false && Number.isSafeInteger(data.cached_input_tokens) &&
      Number.isSafeInteger(data.prompt_tokens) && data.prompt_tokens > 0 &&
      data.cached_input_tokens >= 0 && data.cached_input_tokens <= data.prompt_tokens;
    state.latestRequest = {
      provider, requestId: event.requestId, runId: event.runId, complete: Boolean(event.requestComplete),
      input: data.prompt_tokens || data.estimated_input_tokens || 0,
      output: data.completion_tokens || data.estimated_output_tokens || 0,
      estimated: Boolean(data.context_tokens_estimated),
      pending: !event.requestComplete && !reported,
      cached: reported ? data.cached_input_tokens : null
    };
    if (reported) remember(chat, state.latestRequest);
  } else if (state.latestRequest?.pending) {
    state.latestRequest.pending = false;
  }
}

function percentage(report) {
  var ratio = 100 * report.cached / report.input;
  if (ratio > 0 && ratio < 0.1) return '<0.1%';
  if (ratio > 99.9 && ratio < 100) return '>99.9%';
  return Math.round(ratio * 10) / 10 + '%';
}

export function displayCache(chat) {
  var hit = chat?.container?.querySelector?.('.cr-cache-hit');
  if (!hit || !chat.S) return;
  var latest = chat.S.latestRequest;
  var provider = latest?.provider || providerKey(chat);
  var previous = lastReport(chat, provider);
  var known = Number.isFinite(latest?.cached);
  var label = ds.formatProviderDisplayLabel(provider) || 'Unknown';
  var fallback = previous ? 'Last ' + percentage(previous) + ' · ' : '';
  var text = known ? 'Cache-hit: ' + percentage(latest) : fallback + (latest?.pending ? 'Cache-hit: …' : 'Cache-hit: NONE');
  if (!known && latest?.pending && previous) text = 'Cache-hit: ' + percentage(previous) + ' (last)';
  var title = known ? latest.cached.toLocaleString() + ' of ' + latest.input.toLocaleString() + ' input tokens reused'
    : latest?.pending ? 'Waiting for ' + label + ' usage'
    : latest ? 'Provider ' + label + ' did not report cache usage in this response.'
    : 'No current cache report for ' + label + '.';
  if (!known && previous) title += ' Last reported for this provider in this chat: ' + percentage(previous) + '.';
  hit.classList?.toggle('cr-cache-with-history', Boolean(!known && previous));
  if (hit.textContent !== text) hit.textContent = text;
  hit.title = title;
  var info = chat.container.querySelector('.cr-request-info');
  if (info) info.textContent = title;
}

export function displayRequestUsage(chat, limit, format) {
  displayCache(chat);
  var latest = chat.S?.latestRequest;
  if (!latest) return;
  var info = chat.container.querySelector('.cr-request-info');
  if (info) info.textContent = 'Latest request · ' + (latest.estimated ? '~' : '') + format(latest.input) + ' in · ' +
    format(latest.output || 0) + ' out\n' + info.textContent;
  if (info && limit) info.title = 'Context window ' + format(limit) + ' tokens';
}
