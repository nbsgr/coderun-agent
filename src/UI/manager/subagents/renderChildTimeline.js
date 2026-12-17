// ==========================================
// RENDER CHILD EVENTS IN PROVIDER ORDER
// ==========================================
import * as ss from './subagentStorage.js';

// Preserve response boundaries, including text emitted before a tool call.
export function renderChildTimeline(steps, renderTool, renderText) {
  var html = '';
  for (var step of steps) {
    var llm = step.llmCall || {};
    if (llm.thinking) {
      html += '<details class="cr-thinking-block cr-subagent-thinking cr-think-block cr-subagent-think-block"><summary class="cr-thinking-header cr-think-summary"><span class="cr-think-label">Thought process</span><span class="cr-think-chevron"></span></summary>' +
        '<div class="cr-thinking-body"><pre class="cr-think-pre">' + ss.escHtml(llm.thinking) + '</pre></div></details>';
    }
    if (llm.content) html += '<div class="cr-subagent-markdown-output md-content cr-content-block">' + renderText(llm.content) + '</div>';
    for (var tool of step.toolCalls || step.tools || []) html += renderTool(tool);
  }
  return html;
}

// Older traces contain only an aggregate response. Keep any text missing from steps.
export function remainingResponse(steps, text) {
  var rendered = '';
  for (var step of steps || []) rendered += step.llmCall?.content || '';
  if (!rendered || !text) return text;
  if (rendered.endsWith(text)) return '';
  return text.startsWith(rendered) ? text.slice(rendered.length) : text;
}
