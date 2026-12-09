// ==========================================
// UNIFIED TOOL RESULT & MEDIA RENDERER
// ==========================================

import * as cx from '../chats/chatContextState.js';

// Detect whether tool output includes screenshots, generated images, or video media
function isVisualMediaOutput(toolName, result, resText) {
  if (toolName === 'generate_image' || toolName === 'generate_video' || toolName === 'screenshotPage') {
    return true;
  }
  if (result && result.media) {
    return true;
  }
  var txt = String(resText || '');
  return txt.indexOf('![Generated Image') !== -1 || txt.indexOf('![Generated Video') !== -1 || txt.indexOf('![') !== -1;
}

// Prefer resolved webviewUri inside markdown image tags when present on stored/live media objects
function preferWebviewMediaMarkdown(result, resText) {
  var txt = String(resText || '');
  if (!result || !result.media || !result.media.webviewUri) {
    return txt;
  }
  var rawFilePath = result.media.filePath ? String(result.media.filePath) : '';
  if (rawFilePath && txt.indexOf(rawFilePath) !== -1) {
    return txt.split(rawFilePath).join(result.media.webviewUri);
  }
  return txt;
}

// Render tool output blocks uniformly for both live streaming (updateToolCard) and reload (appendToolCard)
export function renderToolResultContent(resultContainer, toolName, status, result, resText) {
  if (!resultContainer) return false;
  var hasVisualMedia = false;

  if (status === 'error') {
    resultContainer.style.display = 'block';
    var rawErr = (result && (result.message || result.error || result.content)) || (resText || 'Error');
    var errorMsg = (rawErr && typeof rawErr === 'object')
      ? (rawErr.message || rawErr.error || JSON.stringify(rawErr))
      : String(rawErr || 'Error');
    resultContainer.innerHTML =
      '<div class="cr-tool-card-block-label">Tool Output</div>' +
      '<div class="cr-tool-card-error-msg">' + cx.I.err + ' ' + cx.esc(errorMsg) + '</div>';
    if (resText && resText !== errorMsg && !resText.includes(errorMsg)) {
      resultContainer.innerHTML += '<pre class="cr-tool-card-result-pre">' + cx.esc(resText) + '</pre>';
    }
    return false;
  }

  if (resText) {
    resultContainer.style.display = 'block';
    if (isVisualMediaOutput(toolName, result, resText)) {
      hasVisualMedia = true;
      var resolvedMediaText = preferWebviewMediaMarkdown(result, resText);
      resultContainer.dataset.hasVisualMedia = '1';
      resultContainer.innerHTML =
        '<div class="cr-tool-card-block-label">Tool Output</div>' +
        '<div class="cr-tool-card-media-output">' + cx.md(resolvedMediaText) + '</div>';
    } else {
      resultContainer.innerHTML =
        '<div class="cr-tool-card-block-label">Tool Output</div>' +
        '<pre class="cr-tool-card-result-pre">' + cx.esc(resText) + '</pre>';
    }
    return hasVisualMedia;
  }

  var fallbackVal = (result && (result.message || result.output || result.stdout || result.content)) || '';
  if (fallbackVal) {
    resultContainer.style.display = 'block';
    var fallbackStr = typeof fallbackVal === 'string' ? fallbackVal : JSON.stringify(fallbackVal, null, 2);
    if (isVisualMediaOutput(toolName, result, fallbackStr)) {
      hasVisualMedia = true;
      resultContainer.dataset.hasVisualMedia = '1';
      resultContainer.innerHTML =
        '<div class="cr-tool-card-block-label">Tool Output</div>' +
        '<div class="cr-tool-card-media-output">' + cx.md(preferWebviewMediaMarkdown(result, fallbackStr)) + '</div>';
    } else {
      resultContainer.innerHTML =
        '<div class="cr-tool-card-block-label">Tool Output</div>' +
        '<pre class="cr-tool-card-result-pre">' + cx.esc(fallbackStr) + '</pre>';
    }
  }
  return hasVisualMedia;
}
