// ==========================================
// VALIDATE CHECKLIST IDENTITY WITHOUT INFERRING HOW WORK WAS DONE
// ==========================================
import * as ph from '../shared/planHelpers.js';

export function reconcile(text, context) {
  var progress = context?.assessChecklist?.(text);
  if (progress?.revisionChanged) throw new Error('The approved plan changed. Reload the current revision before updating it.');
  var items = ph.extractChecklistItems(text);
  var ids = new Set();
  for (var position = 0; position < items.length; position++) {
    var id = items[position].explicitId || String(position + 1);
    if (ids.has(id)) throw new Error('Duplicate checklist ID ' + id + '. Give each task a unique ID.');
    ids.add(id);
  }
  return { text, items, outstanding: progress?.outstanding, omitted: progress?.items?.length > items.length };
}
