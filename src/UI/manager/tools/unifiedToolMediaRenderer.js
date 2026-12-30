// ==========================================
// UNIFIED TOOL RESULT & MEDIA RENDERER
// ==========================================

import * as cx from '../chats/chatContextState.js';
import * as tor from './toolOutputReader.js';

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

// Extract normalized basename from a file path or webview URI without query/fragment noise
function extractMediaBasename(srcPath) {
  if (!srcPath || typeof srcPath !== 'string') return '';
  var clean = srcPath.split('?')[0].split('#')[0].replace(/\\/g, '/');
  var parts = clean.split('/');
  var tail = parts.length > 0 ? parts[parts.length - 1] : '';
  try {
    return decodeURIComponent(tail).toLowerCase();
  } catch (err) {
    console.debug('[MEDIA RENDER] Basename decode note:', err ? err.message : err);
    return tail.toLowerCase();
  }
}

// Prefer resolved webviewUri inside markdown image tags without double-nesting substrings
function preferWebviewMediaMarkdown(result, resText) {
  var txt = String(resText || '');
  if (!result || txt.indexOf('![') === -1) {
    return txt;
  }
  var mediaItems = [];
  if (result.media && typeof result.media === 'object' && result.media.webviewUri) {
    mediaItems.push(result.media);
  }
  if (Array.isArray(result.mediaList)) {
    for (var i = 0; i < result.mediaList.length; i++) {
      if (result.mediaList[i] && typeof result.mediaList[i] === 'object' && result.mediaList[i].webviewUri) {
        mediaItems.push(result.mediaList[i]);
      }
    }
  }
  if (mediaItems.length === 0) {
    return txt;
  }

  function replaceMarkdownSrcWithWebviewUri(match, alt, src) {
    var srcStr = String(src || '').trim();
    var srcBase = extractMediaBasename(srcStr);
    for (var mi = 0; mi < mediaItems.length; mi++) {
      var item = mediaItems[mi];
      var itemPath = item.filePath ? String(item.filePath) : '';
      var itemName = item.filename ? String(item.filename).toLowerCase() : extractMediaBasename(itemPath);
      if ((itemName && srcBase && srcBase === itemName) || (itemPath && srcStr === itemPath)) {
        return '![' + alt + '](' + item.webviewUri + ')';
      }
    }
    return match;
  }

  return txt.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, replaceMarkdownSrcWithWebviewUri);
}

// Render tool output blocks uniformly for both live streaming (updateToolCard) and reload (appendToolCard)
export function renderToolResultContent(resultContainer, toolName, status, result, resText) {
  if (!resultContainer) return false;
  var hasVisualMedia = false;

  if ((toolName === 'create_plan' || toolName === 'update_plan') && result?.success && result.plan && status !== 'error') {
    var notice = result.pending_evidence?.length ? result.message || 'Pending evidence for ' + result.pending_evidence.join(', ') : '';
    resultContainer.style.display = 'block';
    resultContainer.innerHTML =
      '<div class="cr-tool-card-block-label">Applied plan</div>' +
      (notice ? '<div>' + cx.esc(notice) + '</div>' : '') +
      '<pre class="cr-tool-card-result-pre">' + cx.esc(resText) + '</pre>';
    return false;
  }

  if (status === 'error') {
    resultContainer.style.display = 'block';
    var errorMsg = tor.getToolErrorText(result, resText);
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

  var fallbackVal = tor.getToolOutputText(result, (result && result.stdout) || '');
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
