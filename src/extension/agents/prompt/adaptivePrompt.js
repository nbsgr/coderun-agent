// ==========================================
// RETAIN ESSENTIAL RULES ACROSS ALL PROFILES
// ==========================================
export function build(base, request, options) {
  var light = options.providerConfig?.resolvedProfile === 'lightweight';
  var browser = /\b(web|website|app|application|frontend|ui|browser|responsive|page|dom)\b/i.test(request);
  var external = browser || options.mcpContext || /\b(mcp|github)\b/i.test(request);
  var parts = [];
  for (var section of base.split(/\n(?=## )/)) {
    if (light && !external && section.startsWith('## MODEL CONTEXT PROTOCOL')) continue;
    if (light && !browser && section.startsWith('## INTEGRATED BROWSER')) continue;
    parts.push(section);
  }
  if (options.providerConfig?.learn) {
    var detail = options.providerConfig.learningDetail;
    var focus = detail === 'errors' ? 'Explain only encountered errors and how to diagnose them' :
      detail === 'detailed' && !light ? 'Walk through the reasoning, important changes and verification with a short example' :
      'Briefly explain significant changes, commands and errors';
    parts.push(focus + ' for a beginner. Ground explanations in observed results, stay within the output budget and respect the current work mode.');
  }
  if (options.providerConfig?.behaviorReasons?.includes('patch matching')) parts.push('Refresh file content before editing and use small unique contextual matches.');
  if (light) parts.push('Choose one concrete action at a time. Use discover_tools for missing tools. Check required arguments. Prefer text observations. Avoid optional delegation.');
  if (options.providerConfig?.resolvedProfile === 'advanced') parts.push('Group independent reads when allowed. Delegate only when authorized and useful. Check child deliverables against each requested behavior.');
  if (browser) parts.push('For requested UI verification, use readPage assertions after interactions. Limit checks to the requested scope. HTTP readiness alone cannot confirm rendered behavior.');
  if (/\b(build|implement|develop|create|fix|repair|test)\b/i.test(request)) {
    parts.push('If planning a multi-step implementation, use one stable #ID per deliverable and separate checks for each acceptance criterion. Map requested behavior to observable checks. Respect all execution limits. Inspect project scripts before choosing checks. Reuse valid results and respect restrictions on repeating checks. Report unavailable checks and outstanding work.');
  }
  return parts.join('\n');
}
