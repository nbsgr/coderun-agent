// ==========================================
// PERSIST HOOK EXECUTIONS WITH THEIR ORIGINAL PROMPT
// ==========================================
export function track(state, event) {
  var hook = event.hook;
  if (!hook || !state.promptId) return;
  var key = hook.executionId || event.eventId;
  if (!key) return;
  var previous = state.hooks.get(key);
  if (previous && (!['running', 'queued'].includes(previous.status) || hook.status === 'queued')) return;
  var row = { ...previous, ...hook, executionId: key, startedAt: previous?.startedAt || hook.timestamp };
  // Concurrent starts can share a millisecond. Preserve dispatch order on late merges.
  if (!previous && row.startedAt) {
    var time = Date.parse(row.startedAt);
    if (Number.isFinite(time)) {
      state.lastStart = Math.max(time, (state.lastStart || 0) + 1);
      row.startedAt = new Date(state.lastStart).toISOString();
    }
  }
  // Terminal events can arrive after the child has detached from its parent.
  row.sessionId ||= event.subagentSessionId || event.sessionId;
  if (event.agentType === 'subagent' || event.subagentSessionId || event.subagentId) {
    row.subagentId ||= event.subagentId || event.agentId || row.sessionId;
    row.agentName ||= event.subagentName || row.subagentId;
  }
  delete row.root;
  if (!state.hooks.size) {
    // Tool cards render with the assistant message that requested the tool.
    state.hookAnchor = '';
    for (var message of state.messages.values()) {
      if (message.role === 'assistant') state.hookAnchor = message.msgId;
    }
    if (['beforeAgentFinish', 'afterAgentFinish', 'afterActFinish'].includes(hook.event)) state.hookAnchor = 'end';
  }
  row.afterMessage = state.hookAnchor;
  event.hook = row;
  event.hookPromptId = state.promptId;
  state.hooks.set(key, row);
  if (!state.finished) state.journal?.record('hook_run', { promptId: state.promptId, row });
  return true;
}

export function patch(state) {
  if (!state?.hooks?.size || !state.promptId) return;
  var hookRuns = [];
  for (var row of state.hooks.values()) {
    if (!['running', 'queued'].includes(row.status)) hookRuns.push(row);
  }
  if (hookRuns.length) return { role: 'user', msgId: state.promptId, hookRuns };
}

// Continue and late child completions update one dropdown without replacing older runs.
export function merge(existing, incoming) {
  var all = new Map();
  for (var rows of [existing, incoming]) {
    if (!Array.isArray(rows)) continue;
    for (var row of rows) {
      if (!row?.executionId) continue;
      var previous = all.get(row.executionId);
      if (!previous || ['queued', 'running', 'interrupted'].includes(previous.status)) all.set(row.executionId, row);
    }
  }
  function byStart(a, b) {
    return String(a.startedAt || '').localeCompare(String(b.startedAt || ''));
  }
  return Array.from(all.values()).sort(byStart);
}
