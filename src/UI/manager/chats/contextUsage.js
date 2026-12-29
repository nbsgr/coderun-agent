// The active request is a snapshot. Historical consumption remains cumulative.
export function snapshot(previous, event) {
  if (event.failed) return previous;
  if (event.type === 'context_estimate') {
    return {
      model: event.model, provider: event.provider, requestId: event.requestId,
      input: event.estimated_input_tokens, output: 0, limit: event.context_limit,
      budget: event.input_budget, reserve: event.reserved_output_tokens,
      approximate: event.approximate !== false, source: event.countSource || 'Local estimate'
    };
  }
  var data = event.usage;
  if (!data || (event.status && event.status !== 'completed')) return previous;
  var input = data.inputReported === false ? data.estimated_input_tokens ?? previous?.input : data.prompt_tokens;
  var output = data.outputReported === false ? data.estimated_output_tokens : data.completion_tokens;
  return { ...previous, model: event.model || previous?.model, provider: event.provider || previous?.provider,
    input: input ?? previous?.input ?? 0, output: output || 0,
    limit: event.totalUsage?.context_limit || previous?.limit, approximate: Boolean(data.context_tokens_estimated),
    source: data.context_tokens_estimated ? 'Estimated usage' : 'Reported usage' };
}

export function addChild(usage, event) {
  var id = event.subagentSessionId || event.sessionId;
  var reports = { ...usage.childReports };
  var data = event.totalUsage;
  if (!id || !data) return usage;
  var total = (data.total_tokens || 0) + (data.estimated_prompt_tokens || 0) + (data.estimated_completion_tokens || 0);
  var key = JSON.stringify([event.runId, id]);
  var prior = reports[key];
  if (!prior || prior.total <= total) reports[key] = {
    name: event.subagentName || 'Subagent', total, estimated: Boolean(data.usage_estimated), requests: data.requests || 0
  };
  return { ...usage, childReports: reports };
}

export function display(chat, usage, limit, format, total) {
  var panel = chat.container.querySelector('.cr-live-context');
  if (!panel) return;
  var current = usage.currentContext;
  if (current?.model && chat.model && current.model !== chat.model) current = null;
  if (current?.provider && chat.usageProvider && current.provider !== chat.usageProvider) current = null;
  var badge = chat.container.querySelector('.cr-context-now');
  var bar = panel.querySelector('progress');
  var label = panel.querySelector('.cr-context-description');
  var extra = panel.querySelector('.cr-context-detail');
  var size = current?.limit || limit;
  var used = (current?.input || 0) + (current?.output || 0);
  var available = Math.max(0, (current?.budget || size) - used);
  var pct = size ? Math.round(100 * used / size) : 0;
  var valid = Boolean(size && used);
  var prefix = current?.approximate ? '~' : '';
  badge.hidden = !valid;
  badge.textContent = valid ? prefix + pct + '%' : '';
  badge.title = valid ? badge.textContent + ' context used' : '';
  bar.hidden = !valid;
  bar.value = Math.min(100, pct);
  bar.style.accentColor = pct >= 92 ? '#e76d66' : pct >= 80 ? '#e5ad48' : 'var(--vscode-focusBorder, #49aeea)';
  label.textContent = valid ? prefix + format(used) + ' / ' + format(size) + ' · ' + pct + '% context' :
    'Context ' + (size ? format(size) : 'unknown') + ' · awaiting request';
  extra.textContent = valid ? current.source + ' · ' + format(available) + ' input left · ' + format(current.reserve || 0) + ' reserved' : '';
  var rows = [];
  if (usage.count_calls || usage.upload_calls) rows.push('Input counts · ' + (usage.count_calls || 0) + '   File uploads · ' + (usage.upload_calls || 0));
  if (usage.failed_calls) rows.push(usage.failed_calls + ' unsuccessful · ' + (usage.retries || 0) + ' retried · ' + (usage.interrupted_calls || 0) + ' interrupted');
  if (usage.reasoning_tokens) rows.push('Reasoning reported · ' + format(usage.reasoning_tokens));
  var combined = total;
  var estimated = Boolean(usage.estimated_prompt_tokens || usage.estimated_completion_tokens);
  for (var child of Object.values(usage.childReports || {})) {
    rows.push(child.name + ' · ' + (child.estimated ? '~' : '') + format(child.total) + ' · ' + child.requests + ' requests');
    combined += child.total;
    estimated ||= child.estimated;
  }
  if (usage.childReports) rows.push('Combined · ' + (estimated ? '~' : '') + format(combined) + ' tokens');
  panel.querySelector('.cr-agent-costs').textContent = rows.join('\n');
}
