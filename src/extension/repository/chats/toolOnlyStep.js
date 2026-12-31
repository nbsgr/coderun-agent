// A pure call batch cannot start a page halfway through a run of tools.
export function toolOnlyStep(row) {
  if (row?.role !== 'assistant' || (!row.tool_calls?.length && !row.fieldRefs?.tool_calls)) return false;
  for (var key of ['content', 'thinking', 'reasoning_content', 'reasoning', 'thought', 'thoughts',
    'thinking_content', 'reasoning_text', 'reasoning_summary']) {
    var field = row[key];
    if (row.fieldRefs?.[key]) return false;
    if (typeof field === 'string' ? field.trim() : field) return false;
  }
  return true;
}
