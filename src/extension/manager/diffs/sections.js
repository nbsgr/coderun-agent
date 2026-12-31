import * as vs from 'vscode';

// Preserve terminators. Only split on unchanged anchors in both revisions.
function lines(text) { return text.match(/[^\n]*\n|[^\n]+$/g) || []; }

export function sections(original, proposed) {
  var a = lines(original);
  var b = lines(proposed);
  var unique = new Map();
  for (var j = 0; j < b.length; j++) unique.set(b[j], unique.has(b[j]) ? -1 : j);
  var result = [];
  var x = 0;
  var y = 0;
  function change(i, k) {
    if (i > x || k > y) result.push({ line: x + 1, before: a.slice(x, i).join(''), after: b.slice(y, k).join(''), id: result.length });
    x = i;
    y = k;
  }
  while (x < a.length && y < b.length) {
    if (a[x] !== b[y]) {
      var i = x;
      while (i < a.length && !(unique.get(a[i]) >= y)) i++;
      if (i === a.length) break;
      change(i, unique.get(a[i]));
    }
    var from = x;
    while (x < a.length && a[x] === b[y]) { x++; y++; }
    result.push({ unchanged: a.slice(from, x).join('') });
  }
  change(a.length, b.length);
  return result;
}

export function compose(parts, chosen) {
  var text = '';
  for (var section of parts) text += section.unchanged ?? (chosen.has(section.id) ? section.after : section.before);
  return text;
}

export async function choose(patch) {
  var parts = sections(patch.originalText, patch.modifiedText);
  var items = [];
  for (var part of parts) if (part.id !== undefined) items.push({ id: part.id, label: 'Line ' + part.line,
    description: '− ' + part.before.trim(), detail: '+ ' + part.after.trim(), picked: true });
  var selected = await vs.window.showQuickPick(items, { canPickMany: true, title: patch.filePath,
    placeHolder: 'Apply checked changes only. Related edits can depend on each other. Escape to cancel.' });
  if (!selected?.length) return;
  var ids = new Set();
  for (var item of selected) ids.add(item.id);
  return compose(parts, ids);
}
