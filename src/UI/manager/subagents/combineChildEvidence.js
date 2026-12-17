// ==========================================
// JOIN COMPLEMENTARY CHILD SNAPSHOTS BY STEP AND EXECUTION ID
// ==========================================

// The preferred snapshot controls lifecycle fields. Never replace populated text with an empty projection.
export function combineChildEvidence(base, preferred) {
  if (!base || !preferred) return preferred || base;
  var merged = Object.assign({}, base, preferred);
  for (var field of ['content', 'thinking', 'text', 'output', 'rawResult', 'input', 'arguments', 'signatures', 'thinkingKey', 'thoughtSignature']) {
    var old = base[field];
    var next = preferred[field];
    if (old && typeof old === 'object' && next && typeof next === 'object') {
      merged[field] = retainFields(old, next);
      continue;
    }
    if (old != null && (next == null || next === '' ||
        (typeof old === 'string' && typeof next === 'string' && old.startsWith(next)))) merged[field] = old;
  }
  for (var key of ['trace', 'finalResponse', 'result', 'llmCall']) {
    if (base[key] && preferred[key] && typeof preferred[key] === 'object' && !Array.isArray(preferred[key])) {
      merged[key] = combineChildEvidence(base[key], preferred[key]);
    }
  }
  if (base.steps && preferred.steps) merged.steps = joinRows(base.steps, preferred.steps, 'stepIndex');
  if (base.toolCalls && preferred.toolCalls) merged.toolCalls = joinRows(base.toolCalls, preferred.toolCalls, 'id');
  return merged;
}

// Restore nested fields from the same execution without joining unrelated array elements.
function retainFields(old, next) {
  if (next == null || next === '') return old;
  if (Array.isArray(old)) return Array.isArray(next) && next.length >= old.length ? next : old;
  if (!old || typeof old !== 'object') return next;
  if (typeof next !== 'object' || Array.isArray(next)) return old;
  var result = { ...old, ...next };
  for (var key of Object.keys(old)) {
    if (key !== '__proto__' && Object.hasOwn(next, key)) result[key] = retainFields(old[key], next[key]);
  }
  return result;
}

function joinRows(previous, latest, key) {
  var rows = new Map();
  for (var row of previous) rows.set(row[key] ?? row, row);
  for (var item of latest) {
    var id = item[key] ?? item;
    rows.set(id, combineChildEvidence(rows.get(id), item));
  }
  return Array.from(rows.values());
}
