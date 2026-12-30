// ==========================================
// COMPARE ONLY EQUIVALENT TASKS, MODELS AND QUOTAS
// ==========================================
export function compare(rows) {
  var groups = new Map();
  if (!Array.isArray(rows) || !rows.length) throw new TypeError('Expected an array of benchmark runs.');
  for (var row of rows) {
    for (var key of ['agent', 'model', 'fixture', 'permissions', 'budget']) {
      if (typeof row[key] !== 'string' || !row[key].trim()) throw new TypeError('Missing ' + key);
    }
    for (var field of ['inputTokens', 'outputTokens', 'requests', 'toolCalls', 'elapsedMs', 'interventions', 'duplicates', 'required', 'passed']) {
      if (!Number.isSafeInteger(row[field]) || row[field] < 0) throw new TypeError('Invalid ' + field);
    }
    if (!row.required || row.passed > row.required || typeof row.claimedComplete !== 'boolean') throw new Error('Invalid requirement counts or completion claim.');
    var group = JSON.stringify([row.fixture, row.model, row.permissions, row.budget, row.agent]);
    var summary = groups.get(group) || { fixture: row.fixture, agent: row.agent, model: row.model, permissions: row.permissions,
      budget: row.budget, runs: 0, completed: 0, incorrectClaims: 0, requests: 0, tokens: 0, elapsedMs: 0, interventions: 0, duplicates: 0, toolCalls: 0 };
    summary.runs++;
    if (row.passed === row.required && !row.duplicates) summary.completed++;
    else if (row.claimedComplete) summary.incorrectClaims++;
    summary.tokens += row.inputTokens + row.outputTokens;
    for (var measure of ['requests', 'elapsedMs', 'interventions', 'duplicates', 'toolCalls']) summary[measure] += row[measure];
    summary.tasksPerThousandRequests = summary.requests ? 1000 * summary.completed / summary.requests : null;
    groups.set(group, summary);
  }
  return Array.from(groups.values());
}
