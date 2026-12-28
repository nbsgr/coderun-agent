import { extractModelModality } from '../../providers/modelClassifier.js';

// A complete new scene should not inherit unrelated details from the last one.
function referencesHistory(text) {
  var request = text.trim().replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:now\s+)?/i, '');
  if (/^(?:draw|create|generate|paint|show|make)\s+(?:me\s+)?(?:a|an)\s+(?:new|different|fresh|unrelated)\b/i.test(request)) return false;
  return /\b(same|previous|above|again|another|instead|earlier|variation)\b/i.test(request) ||
    /^(?:add|remove|replace|change|keep|redo|retry|continue|regenerate|recreate|also|with|without|more|less|brighter|darker|zoom|crop|rotate|resize|edit|modify|adjust)\b/i.test(request) ||
    /^(?:(?:draw|generate|create|make|show|paint|render|use|turn|give|put|place|move|try)\s+(?:me\s+)?)?(?:it|its|this|that|these|those|them)\b/i.test(request) ||
    /\b(?:of|from|using|like|based on|for|to)\s+(?:it|this|that|these|those|them)\b/i.test(request);
}

function visibleText(item) {
  if (item.media || item.tool_calls?.length || item.turnError || item.error || item.isSystemFeedback ||
      item.kind === 'notice' || item.kind === 'checkpoint' || item.source === 'runtime_feedback') return '';
  var text = item._originalUserContent || item.content;
  if (typeof text !== 'string' || /!\[Generated (Image|Video)\]|data:(image|video)\//i.test(text)) return '';
  return text.trim();
}

// Image endpoints accept a single prompt. Reserve space for the original
// subject even when many edits or long chat replies separate it from this turn.
export function buildImagePrompt(prompt, history, promptId, limit = 4000) {
  if (typeof prompt !== 'string' || !referencesHistory(prompt) || !Array.isArray(history)) return prompt;
  var budget = Math.min(2400, limit - 100 - prompt.length);
  if (budget < 64) return prompt;
  var recent = [];
  var subject = '';
  var hasImage = false;
  for (var i = history.length - 1; i >= 0; i--) {
    var item = history[i];
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    if (item.role === 'assistant' && (item.media?.type === 'image' || /^!\[Generated Image\]/.test(item.content))) {
      hasImage = true;
      continue;
    }
    var text = visibleText(item);
    if (item.role === 'user') {
      var imageTurn = hasImage;
      hasImage = false;
      if ((promptId && item.msgId === promptId) || (i === history.length - 1 && text === prompt.trim())) continue;
      // A canceled or failed image request has no generated result to edit.
      if (!imageTurn && extractModelModality(item.model || '') === 'image') continue;
      if (imageTurn && text && !referencesHistory(text)) {
        subject = 'user: ' + text;
        break;
      }
    }
    if (text && recent.length < 8) recent.push(item.role + ': ' + text);
  }
  var lines = [];
  if (subject) {
    subject = subject.slice(0, Math.min(800, budget));
    budget -= subject.length + 1;
  }
  for (var line of recent) {
    if (budget < 64) break;
    var excerpt = line.slice(0, Math.min(800, budget));
    lines.unshift(excerpt);
    budget -= excerpt.length + 1;
  }
  if (subject) lines.unshift(subject);
  if (!lines.length) return prompt;
  return 'Background for the image (use only relevant details):\n' + lines.join('\n') + '\n\nCurrent image request:\n' + prompt;
}
