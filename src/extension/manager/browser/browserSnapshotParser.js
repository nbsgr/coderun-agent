// browserSnapshotParser.js
// Parses VS Code browser snapshots, page IDs, aria-ref selectors, and screenshot payloads.
// Pure functions, traditional function declarations only.

import * as fs from 'node:fs';

// ==========================================
// SNAPSHOT, SELECTOR & IMAGE PAYLOAD PARSING
// ==========================================

export var MAX_BROWSER_SNAPSHOT_CHARS = 32000;

export function parseSharedBrowserListEntries(text) {
  if (!text || typeof text !== 'string') return [];
  var lines = text.split(/\r?\n/);
  var candidates = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var m = line.match(/^\s*(?:[-*]|\d+\.)\s+\[([a-zA-Z0-9_\-\.:]+)\]\s+(.+)$/);
    if (!m) continue;
    var entryId = m[1].trim();
    var rest = m[2].trim();
    var isActive = /\(active\)\s*$/i.test(rest);
    var isVisible = /\(visible\)\s*$/i.test(rest);
    var cleaned = rest.replace(/\s*\((?:active|visible|not visible)\)\s*$/i, '').trim();
    var urlMatch = cleaned.match(/\((https?:\/\/[^\s)]+|file:\/\/[^\s)]+|about:blank)\)\s*$/i);
    var entryUrl = urlMatch ? urlMatch[1].trim() : '';
    var entryTitle = urlMatch ? cleaned.slice(0, urlMatch.index).trim() : cleaned;
    if (entryId && (entryUrl || isActive || isVisible || /\b(?:not visible|browser|shared|already open)\b/i.test(text))) {
      candidates.push({ id: entryId, title: entryTitle, url: entryUrl, isActive: isActive, isVisible: isVisible });
    }
  }
  return candidates;
}

export function parseSharedBrowserListEntry(text) {
  var candidates = parseSharedBrowserListEntries(text);
  if (!candidates.length) return null;
  for (var a = 0; a < candidates.length; a++) {
    if (candidates[a].isActive) return candidates[a];
  }
  for (var v = 0; v < candidates.length; v++) {
    if (candidates[v].isVisible) return candidates[v];
  }
  return candidates[0];
}

export function extractPageId(text) {
  if (!text || typeof text !== 'string') return null;
  var m1 = text.match(/Page\s*ID\s*:\s*([^\s\r\n]+)/i);
  if (m1 && m1[1]) return m1[1].trim();
  var m2 = text.match(/page_?id["':\s]+([a-zA-Z0-9_\-\.]+)/i);
  if (m2 && m2[1]) return m2[1].trim();
  var listEntry = parseSharedBrowserListEntry(text);
  return (listEntry && listEntry.id) ? listEntry.id : null;
}

export function extractSummaryField(text, field) {
  if (!text) return '';
  var match = String(text).match(new RegExp('^' + field + '\\s*:\\s*(.+)$', 'im'));
  return match && match[1] ? match[1].trim() : '';
}

export function hasPageSummaryContent(text) {
  if (!text) return false;
  var str = String(text);
  return Boolean(
    extractSummaryField(str, 'URL') ||
    extractSummaryField(str, 'Page Title') ||
    extractSummaryField(str, 'Title') ||
    /\bSnapshot\s*:/i.test(str)
  );
}

export function normalizeBrowserUrlForComparison(url) {
  var value = String(url || '').trim();
  if (!value) return '';
  try {
    return new URL(value).href;
  } catch (urlErr) {
    console.debug('[CODERUN BROWSER] URL normalize fallback:', urlErr ? urlErr.message : urlErr);
    return value;
  }
}

export function isPageNotFoundError(err) {
  var msg = err ? (err.message || String(err)) : String(err || '');
  if (/Tab has not been shared|Failed to open tab|is unavailable/i.test(msg)) return false;
  return Boolean(
    /Page\s+["'][^"']*["']\s+not found/i.test(msg) ||
    /Cannot read properties of undefined \(reading 'toString'\)/i.test(msg) ||
    /Target closed|Page has been closed/i.test(msg)
  );
}

export function isUnsharedPromptDeclinedText(text) {
  var str = String(text || '');
  return /opted not to share|no browser pages are currently shared|open but not shared/i.test(str);
}

export function normalizeReadPageError(err) {
  var msg = err ? (err.message || String(err)) : String(err);
  if (/Cannot read properties of undefined \(reading 'toString'\)/i.test(msg)) {
    return 'VS Code integrated browser did not expose an active shared page ID yet (internal read_page error). Provide a URL to openBrowserPage or click "Share with Agent" on the active browser tab.';
  }
  return msg;
}

export function capBrowserSnapshotText(text, maxChars) {
  var str = String(text || '');
  var limit = (typeof maxChars === 'number' && maxChars > 0) ? maxChars : MAX_BROWSER_SNAPSHOT_CHARS;
  if (str.length <= limit) return str;
  var snapshotMatch = str.match(/(^|\n)Snapshot\s*:\s*/i);
  var omitted = str.length - limit;
  var notice = '\n\n[... Snapshot truncated (' + str.length.toLocaleString() + ' total chars; omitted ~' + omitted.toLocaleString() + ' trailing chars to stay within context budget). Use targeted queries or read specific regions if needed. ...]';
  var budget = Math.max(512, limit - notice.length);
  if (snapshotMatch && typeof snapshotMatch.index === 'number') {
    var headerEnd = snapshotMatch.index + snapshotMatch[0].length;
    if (headerEnd < budget) return str.slice(0, budget) + notice;
  }
  return str.slice(0, budget) + notice;
}

function extractNativeRefValue(selector, ref) {
  var refValue = String(ref || '').trim().replace(/^ref\s*=\s*/i, '').trim();
  if (refValue) return refValue.replace(/^aria-ref=/i, '').trim();
  var selectorStr = String(selector || '').trim();
  if (!selectorStr) return '';
  var refSelector = selectorStr.match(/^\s*[^[]*\[ref=["']?([^\]'"]+)["']?\]\s*$/i);
  if (refSelector) return refSelector[1].trim();
  var explicitRefSelector = selectorStr.match(/^\s*(?:aria-)?ref\s*=\s*["']?([^"']+?)["']?\s*$/i);
  if (explicitRefSelector) return explicitRefSelector[1].trim();
  if (/^\s*e\d+\s*$/i.test(selectorStr)) return selectorStr;
  return '';
}

export function normalizeNativeElementSelector(selector, ref) {
  var refValue = extractNativeRefValue(selector, ref);
  if (refValue) {
    return refValue.indexOf('aria-ref=') === 0 ? refValue : ('aria-ref=' + refValue);
  }
  return String(selector || '').trim();
}

export function resolveNativeTargetOptions(selector, ref) {
  return {
    selector: normalizeNativeElementSelector(selector, ref),
    ref: extractNativeRefValue(selector, ref)
  };
}

export function throwOnNativeLocatorFailure(result) {
  var resultText = String(result || '').trim();
  if (/^(?:locator\.(?:click|dblclick|fill|type|press|hover|dragTo|drag_to)|page\.(?:click|fill|hover)):\s*(?:Timeout|Error)\b/i.test(resultText) ||
      (/\bTimeout\s+\d+ms\s+exceeded\b/i.test(resultText) && /\bwaiting for locator\(/i.test(resultText))) {
    throw new Error(resultText);
  }
}

function parseSerializedToolPart(value) {
  if (typeof value !== 'string' || value.trim().charAt(0) !== '{') return null;
  try {
    return JSON.parse(value);
  } catch (parseErr) {
    console.debug('[CODERUN BROWSER] Serialized tool part ignored:', parseErr ? parseErr.message : parseErr);
    return null;
  }
}

function getImageToolPart(item) {
  var candidates = [];
  if (item && typeof item === 'object') {
    candidates.push(item);
    if (item.value && typeof item.value === 'object') candidates.push(item.value);
    var parsedValue = parseSerializedToolPart(item.value);
    if (parsedValue) candidates.push(parsedValue);
    var parsedText = parseSerializedToolPart(item.text);
    if (parsedText) candidates.push(parsedText);
  } else {
    var parsedItem = parseSerializedToolPart(item);
    if (parsedItem) candidates.push(parsedItem);
  }
  for (var i = 0; i < candidates.length; i++) {
    var candidate = candidates[i];
    var mimeType = String(candidate.mimeType || candidate.mime_type || '').toLowerCase();
    var isBufferJson = candidate.type === 'Buffer' && Array.isArray(candidate.data);
    if ((mimeType.indexOf('image/') === 0 || candidate.type === 'image' || isBufferJson) &&
        candidate.data !== undefined && candidate.data !== null) {
      return candidate;
    }
  }
  return null;
}

export function extractTextFromToolResult(toolResult) {
  if (!toolResult) return '';
  if (typeof toolResult === 'string') return getImageToolPart(toolResult) ? '' : toolResult;
  var text = '';
  if (Array.isArray(toolResult.content)) {
    for (var i = 0; i < toolResult.content.length; i++) {
      var item = toolResult.content[i];
      if (getImageToolPart(item)) continue;
      if (item && typeof item.value === 'string') text += item.value;
      else if (item && typeof item.text === 'string') text += item.text;
      else if (typeof item === 'string') text += item;
      else if (item) text += (item.value !== undefined) ? (typeof item.value === 'object' ? JSON.stringify(item.value) : String(item.value)) : JSON.stringify(item);
    }
  } else if (toolResult.value) {
    text = getImageToolPart(toolResult.value) ? '' : String(toolResult.value);
  }
  return text;
}

export function getToolResultImageData(toolResult) {
  if (!toolResult) return null;
  var parts = typeof toolResult === 'object' && Array.isArray(toolResult.content) ? toolResult.content : [toolResult];
  for (var i = 0; i < parts.length; i++) {
    var item = getImageToolPart(parts[i]);
    if (!item) continue;
    var mimeType = String(item.mimeType || item.mime_type || '').toLowerCase();
    var dataUri;
    if (typeof item.data === 'string') {
      mimeType = mimeType || (item.data.match(/^data:(image\/[^;]+)/i) || [])[1] || 'image/png';
      dataUri = item.data.indexOf('data:image/') === 0 ? item.data : 'data:' + mimeType + ';base64,' + item.data;
    } else {
      var rawImageData = (item.data && item.data.type === 'Buffer' && Array.isArray(item.data.data)) ? Buffer.from(item.data.data) : item.data;
      var imageBuffer = Buffer.isBuffer(rawImageData)
        ? rawImageData
        : (item.type === 'Buffer' && Array.isArray(rawImageData)
          ? Buffer.from(rawImageData)
          : (ArrayBuffer.isView(rawImageData)
            ? Buffer.from(rawImageData.buffer, rawImageData.byteOffset, rawImageData.byteLength)
            : (rawImageData instanceof ArrayBuffer ? Buffer.from(rawImageData) : null)));
      if (!imageBuffer || !imageBuffer.length) throw new Error('VS Code screenshot returned an unsupported image data format.');
      if (!mimeType) {
        mimeType = imageBuffer[0] === 0xff && imageBuffer[1] === 0xd8
          ? 'image/jpeg'
          : (imageBuffer[0] === 0x47 && imageBuffer[1] === 0x49 && imageBuffer[2] === 0x46
            ? 'image/gif'
            : (imageBuffer[0] === 0x52 && imageBuffer[1] === 0x49 && imageBuffer[2] === 0x46 && imageBuffer[3] === 0x46
              ? 'image/webp' : 'image/png'));
      }
      dataUri = 'data:' + mimeType + ';base64,' + imageBuffer.toString('base64');
    }
    if (!dataUri || dataUri === 'data:' + mimeType + ';base64,') throw new Error('VS Code screenshot returned empty image data.');
    var extension = mimeType.indexOf('image/jpeg') === 0 || mimeType.indexOf('image/jpg') === 0
      ? 'jpg' : (mimeType.indexOf('image/webp') === 0 ? 'webp' : (mimeType.indexOf('image/gif') === 0 ? 'gif' : 'png'));
    return { dataUri: dataUri, extension: extension };
  }
  return null;
}

export function getScreenshotFilePath(resultText) {
  if (!resultText) return '';
  var text = String(resultText);
  var candidates = [];
  var labeledPath = text.match(/^\s*(?:File|Path)\s*:\s*(.+?)\s*$/im);
  if (labeledPath) candidates.push(labeledPath[1]);
  var pathPattern = /(?:[a-z]:[\\/]|\\\\[^\\/\r\n]+[\\/][^\\/\r\n]+[\\/]|\/)[^\r\n"'<>]*?\.(?:png|jpe?g|webp|gif)\b/ig;
  var pathMatch;
  while ((pathMatch = pathPattern.exec(text)) !== null) candidates.push(pathMatch[0]);
  for (var i = 0; i < candidates.length; i++) {
    var candidatePath = candidates[i].trim().replace(/^["']|["']$/g, '').replace(/[),.;]+$/, '');
    if (/\.(png|jpe?g|webp|gif)$/i.test(candidatePath) && fs.existsSync(candidatePath)) return candidatePath;
  }
  return '';
}
