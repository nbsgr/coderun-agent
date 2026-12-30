// ==========================================
// RANK ONLY TOOLS ALREADY VISIBLE TO THE CALLER
// ==========================================
var synonyms = {
  ui: 'browser page screenshot', dom: 'page browser element', mobile: 'viewport browser',
  git: 'terminal diff', api: 'http network request', db: 'database sql', sql: 'database query',
  inspect: 'read snapshot', references: 'usages reference', js: 'javascript', ts: 'typescript',
  css: 'style stylesheet', url: 'navigate browser', ux: 'browser screenshot', diagnose: 'diagnostics errors'
};
var noise = new Set('a the and for an to of is it do in on with my this please use'.split(' '));

function tokens(value) {
  var result = new Set();
  var words = String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  for (var word of words) if (!noise.has(word)) result.add(word);
  return result;
}

function compare(left, right) {
  return right.score - left.score || left.tool.function.name.localeCompare(right.tool.function.name);
}

export function rank(tools, query, lookup) {
  var words = tokens(query);
  var ranked = [];
  if (!words.size) return [];
  for (var tool of tools) {
    var fn = tool.function;
    var name = fn.name.toLowerCase();
    var names = tokens(fn.name);
    var details = tokens(fn.description);
    var descriptor = lookup?.(fn.name) || tool;
    var aliases = descriptor.metadata?.aliases || descriptor.aliases || [];
    var categories = tokens(descriptor.metadata?.category || descriptor.category);
    var alternative = tokens(aliases.join(' '));
    var score = name === String(query).trim().toLowerCase() ? 10000 : 0;
    for (var word of words) {
      if (categories.has(word)) score += 12;
      if (alternative.has(word)) score += 40;
      if (names.has(word)) score += 50;
      else if (word.length >= 3 && name.includes(word)) score += 35;
      else if (details.has(word)) score += 20;
      if (!Object.hasOwn(synonyms, word)) continue;
      for (var synonym of synonyms[word].split(' ')) {
        if (names.has(synonym)) score += 30;
        else if (details.has(synonym)) score += 5;
      }
    }
    if (score) ranked.push({ score, tool });
  }
  ranked.sort(compare);
  var result = [];
  for (var entry of ranked) result.push(entry.tool);
  return result;
}
