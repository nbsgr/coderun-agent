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
  for (var i = 0; i < left.score.length; i++) if (left.score[i] !== right.score[i]) return right.score[i] - left.score[i];
  return left.tool.function.name.localeCompare(right.tool.function.name);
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
    // Compare evidence classes in order rather than adding arbitrary weights.
    var score = [Number(name === String(query).trim().toLowerCase()), 0, 0, 0, 0, 0];
    for (var word of words) {
      if (names.has(word)) score[1]++;
      if (alternative.has(word)) score[2]++;
      if (categories.has(word)) score[3]++;
      if (details.has(word)) score[4]++;
      if (Object.hasOwn(synonyms, word)) {
        for (var synonym of synonyms[word].split(' ')) if (names.has(synonym) || details.has(synonym)) score[5]++;
      }
    }
    if (score.some(Boolean)) ranked.push({ score, tool });
  }
  ranked.sort(compare);
  var result = [];
  for (var entry of ranked) result.push(entry.tool);
  return result;
}
