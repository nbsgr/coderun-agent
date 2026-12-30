// ==========================================
// LIVE TOOL INPUT & SUBTITLE UPDATER
// ==========================================

export function isPlanTool(name) {
  return name === 'update_plan' || name === 'create_plan';
}

export function inputMarkup(name, escaped) {
  var pre = '<pre class="cr-tool-card-args-pre"><code>' + escaped + '</code></pre>';
  if (isPlanTool(name)) {
    return '<details><summary class="cr-tool-card-block-label">Requested plan</summary>' + pre + '</details>';
  }
  return '<div class="cr-tool-card-block-label">Tool Input</div>' + pre;
}

// Parse raw streaming or completed tool arguments safely without throwing on partial JSON
function parseToolArgsSafely(rawArgs) {
  if (!rawArgs) return null;
  if (typeof rawArgs === 'object') return rawArgs;
  if (typeof rawArgs === 'string') {
    var trimmed = rawArgs.trim();
    if (!trimmed) return null;
    try {
      var parsed = JSON.parse(trimmed);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (parseErr) {
      console.debug('[UI TOOL] Partial streaming tool args ignored:', parseErr ? parseErr.message : parseErr);
      return null;
    }
  }
  return null;
}

// Update a tool card's Tool Input JSON pre and header subtitle once complete args arrive
export function syncToolCardInputAndSubtitle(card, toolName, rawArgs, sanitizeArgsFn, getSubtitleFn, escapeHtmlFn) {
  if (!card) return;
  var parsedArgs = parseToolArgsSafely(rawArgs);
  if (!parsedArgs) return;

  var sanitized = sanitizeArgsFn(parsedArgs);
  var argsJson = '';
  try {
    argsJson = JSON.stringify(sanitized, null, 2);
  } catch (serErr) {
    console.debug('[UI TOOL] Args JSON formatting skipped:', serErr ? serErr.message : serErr);
    argsJson = '';
  }

  if (argsJson && argsJson !== '{}') {
    var cardBody = card.querySelector('.cr-tool-card-body');
    var argsPre = card.querySelector('.cr-tool-card-args-pre');
    var argsPreCode = argsPre ? (argsPre.querySelector('code') || (argsPre.children && argsPre.children[0])) : null;
    if (argsPreCode) {
      argsPreCode.textContent = argsJson;
    } else if (cardBody) {
      var inputBlock = cardBody.querySelector('.cr-tool-card-input-block');
      if (!inputBlock && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        inputBlock = document.createElement('div');
        inputBlock.className = 'cr-tool-card-input-block';
        cardBody.insertBefore(inputBlock, cardBody.firstChild);
      }
      if (inputBlock && isPlanTool(toolName)) {
        inputBlock.innerHTML = inputMarkup(toolName, escapeHtmlFn(argsJson));
      } else if (inputBlock && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        inputBlock.innerHTML = '';
        var labelEl = document.createElement('div');
        labelEl.className = 'cr-tool-card-block-label';
        labelEl.textContent = 'Tool Input';
        var preEl = document.createElement('pre');
        preEl.className = 'cr-tool-card-args-pre';
        var codeEl = document.createElement('code');
        codeEl.textContent = argsJson;
        preEl.appendChild(codeEl);
        inputBlock.appendChild(labelEl);
        inputBlock.appendChild(preEl);
      } else if (inputBlock) {
        inputBlock.innerHTML =
          '<div class="cr-tool-card-block-label">Tool Input</div>' +
          '<pre class="cr-tool-card-args-pre"><code>' + escapeHtmlFn(argsJson) + '</code></pre>';
      }
    }
  }

  var subtitleText = getSubtitleFn(toolName, sanitized);
  if (subtitleText) {
    var titleGroup = card.querySelector('.cr-tool-card-title-group');
    var subEl = card.querySelector('.cr-tool-card-subtitle');
    if (subEl) {
      subEl.textContent = subtitleText;
    } else if (titleGroup && typeof document !== 'undefined' && typeof document.createElement === 'function') {
      subEl = document.createElement('span');
      subEl.className = 'cr-tool-card-subtitle';
      subEl.textContent = subtitleText;
      titleGroup.appendChild(subEl);
    }
  }
}
