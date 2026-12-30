// ==========================================
// MATCH EXPLICIT USER ACTIONS TO OBSERVED EVIDENCE
// ==========================================
var discovery = /^(?:inventory|inspect|identify|list|discover|survey|explore|enumerate|review|locate|find|read|examine|assess|audit|check available)\b/i;

var patterns = [
  ['test', /\b(?:tests?|pytest|jest|vitest)\b/i],
  ['lint', /\b(?:lint|eslint)\b/i],
  ['types', /\b(?:type[- ]?check|tsc)\b/i],
  ['build', /\b(?:compile|build)\b/i],
  ['browser', /\b(?:browser|viewport|rendered page)\b/i],
  ['noOverflow', /\b(?:horizontal overflow|no overflow|noOverflow)\b/i],
  ['noErrors', /\b(?:console errors?|noErrors)\b/i],
  ['noFailedRequests', /\b(?:failed requests?|noFailedRequests)\b/i]
];

export function required(text) {
  var kinds = new Set();
  for (var clause of text.split(/(?:[.!?;]\s+|\n|,\s*(?=(?:do not|never|skip|run|rerun|create|build|implement|write|edit|verify|check)\b)|\b(?:and |then |but )(?=(?:do not|never|skip|run|rerun|create|build|implement|write|edit|verify|check)\b))/i)) {
    var action = clause.split(/\b(?:skip|without|do not|don't|never|no (?:tests?|changes?|checks?))\b/i)[0];
    if (/\b(?:check|verify|assert|validate|test|inspect|ensure|confirm)\b/i.test(action)) {
      for (var [diagnostic, expression] of patterns) {
        if (diagnostic.startsWith('no') && expression.test(action)) kinds.add(diagnostic);
      }
    }
    if (discovery.test(action.trim()) && !/\b(?:verify|assert|validate|run|rerun|execute)\b/i.test(action)) continue;
    if (!/\b(?:run|rerun|execute|verify|check|test|lint|typecheck)\b/i.test(action)) continue;
    if (/\b(?:run|rerun|execute)\b/i.test(action) && /\b(?:unit|integration|e2e)\b/i.test(action) && /\btests?\b/i.test(action)) {
      for (var scope of ['unit', 'integration', 'e2e']) {
        if (new RegExp('\\b' + scope + '\\b', 'i').test(action)) kinds.add(scope);
      }
    }
    for (var [kind, pattern] of patterns) {
      if (kind === 'test' && /^test\s+(?!tests?\b)/i.test(action.trim())) continue;
      if (kind === 'build' && /\bbuild (?:an? |the )?(?:app|website|site|application)\b/i.test(action)) continue;
      if (pattern.test(action)) kinds.add(kind);
    }
  }
  return kinds;
}

export function supports(check, kind) {
  return check.status === 'passed' && !check.stale && (check.kind === kind || check.assertions?.includes(kind) || check.scopes?.includes(kind));
}

export function matches(path, target) {
  var actual = String(path || '').toLowerCase().replace(/\\/g, '/');
  var wanted = target.toLowerCase().replace(/\\/g, '/').replace(/^\.\//, '');
  return actual === wanted || actual.endsWith('/' + wanted);
}

export function missing(ctx, checks) {
  var request = ctx.resumeObjective || ctx.currentUserPrompt;
  if (ctx.approvedObjective && !/^\s*(?:[-*]\s*\[|\d+[.)])/m.test(ctx.approvedObjective)) {
    request = ctx.approvedObjective + '\n' + (request || '');
  }
  if (typeof request !== 'string' || !request) return [];
  // Checklist wording is never a contract for which tools must be used.
  request = request.replace(/^\s*[-*]\s*\[[ /xX!→>✓]\].*$/gm, '');
  var work = [];
  for (var match of request.matchAll(/(?:^|[.!;]\s+)(?:please )?(?:read|inspect|review)\s+(?:the\s+)?[\x60'"]?([\w./\\-]+\.[a-z][a-z0-9]{0,7})\b/gim)) {
    var seen = false;
    for (var operation of ctx.taskOperations || []) {
      if (/^read_file(?:_lines)?$/.test(operation.tool) && matches(operation.path, match[1])) seen = true;
    }
    if (!seen) work.push('Missing observed read of ' + match[1]);
  }
  if (!/(?:^|[.!;\n]\s*|\b(?:please|now|then|and|can you|could you)\s+)(?:run|rerun|execute|implement|fix|create|build|develop|add|test|check|verify|update|edit|write|modify)\b/im.test(request.trim())) return work;
  for (var kind of required(request)) {
    var passed = false;
    for (var check of checks) if (supports(check, kind)) passed = true;
    if (!passed) work.push('Requested ' + kind + ' check has no current passing result');
  }
  var targets = Array.from(ctx.modifiedTargets || []);
  for (var clause of request.split(/[.!?;]\s+|\n|\b(?:but|then)\b/i)) {
    var action = clause.split(/\b(?:skip|without|do not|don't|never|no changes?)\b/i)[0];
    var implementation = action.match(/\b(?:implement|create|build|develop|edit|modify|write|update|fix|add)\s+(.+)/i);
    if (!implementation || /\b(?:run|rerun|execute)\s+(?:the )?(?:npm run )?build\b/i.test(action)) continue;
    if (/\b(?:build|test|lint|check)\s+(?:script|command)\b/i.test(action) && !/\b(?:write|edit|modify|create|update)\b/i.test(action)) continue;
    var files = implementation[1].split(/\s+(?:with|using|from|based on|according to|in order to|and run)\s+/i)[0].match(/[\w./\\-]+\.(?:[cm]?[jt]sx?|py|rs|java|go|html?|css|json|md|txt|ya?ml|cpp|c|cs|vue|svelte|php)\b/gi);
    if (!files && !/\b(?:app|application|website|file|module|feature|project)\b/i.test(implementation[1])) continue;
    if (!targets.length) {
      work.push('No observed workspace changes for requested implementation');
      break;
    }
    for (var file of files || []) {
      var found = false;
      for (var target of targets) if (matches(target, file)) found = true;
      if (!found) work.push('Missing observed change to ' + file);
    }
  }
  return work;
}
