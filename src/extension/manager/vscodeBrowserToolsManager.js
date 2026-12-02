// vscodeBrowserToolsManager.js — Backend Manager for VS Code Integrated Browser
// Supports:
// 1. Native VS Code Language Model Tools API ("Sharing with Agent")
//    - Tool IDs: open_browser_page, read_page, click_element, type_in_page, navigate_page, screenshot_page, hover_element, drag_element, handle_dialog, run_playwright_code
//    - Preserves live cookies and dynamic state of authenticated portals (e.g. ERP, student portal, hall ticket)
// 2. Automated session attachment via activePageId and tab discovery
// 3. Simple Browser and webview coexistence
// Strict JavaScript only. Traditional function declarations. Zero arrow functions, zero classes.

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as http from 'http';
import * as https from 'https';
import * as cdpBrowserManager from './cdpBrowserManager.js';
import * as mediaManager from '../media/mediaManager.js';

// ==========================================
// STATE
// ==========================================

var activePageId = null;
var currentUrl = '';
var currentPageTitle = '';
var isPageLoaded = false;
var recentConsoleLogs = [];
var _lastPreviewUrl = '';
var _lastPreviewCommand = '';

function getBrowserBackendMode(options) {
  if (options && (options.backend === 'cdp' || options.backend === 'vscodeLm')) {
    return options.backend;
  }
  try {
    var cfg = vscode.workspace.getConfiguration('coderun');
    return cfg.get('browserBackend', 'vscodeLm') === 'cdp' ? 'cdp' : 'vscodeLm';
  } catch (cfgErr) {
    console.warn('[CODERUN BROWSER] Could not read browser backend setting:', cfgErr ? cfgErr.message : cfgErr);
  }
  return 'vscodeLm';
}

function shouldUseVscodeLmBackend(options) {
  return getBrowserBackendMode(options) === 'vscodeLm';
}

function isHeadlessBrowserMode(options) {
  if (options && options.headless !== undefined) {
    return Boolean(options.headless);
  }
  try {
    var cfg = vscode.workspace.getConfiguration('coderun');
    return Boolean(cfg.get('browserHeadless', true));
  } catch (cfgErr) {
    console.warn('[CODERUN BROWSER] Could not read CDP headless setting:', cfgErr ? cfgErr.message : cfgErr);
  }
  return true;
}

export function getActivePageId() {
  return cdpBrowserManager.getActivePageId() || activePageId;
}

export function setActivePageId(id) {
  activePageId = id || null;
}

export function getCurrentUrl() {
  return cdpBrowserManager.getCurrentUrl() || currentUrl;
}

export function isBrowserOpen() {
  if (!shouldUseVscodeLmBackend()) {
    return cdpBrowserManager.isBrowserOpen();
  }
  return Boolean(activePageId && isPageLoaded && currentUrl);
}

export async function dispose() {
  _lastPreviewUrl = '';
  _lastPreviewCommand = '';
  activePageId = null;
  currentUrl = '';
  currentPageTitle = '';
  isPageLoaded = false;
  await cdpBrowserManager.disposeBrowser();
}

// ==========================================
// HELPER FUNCTIONS & TEXT EXTRACTION
// ==========================================

function parseSharedBrowserListEntry(text) {
  if (!text || typeof text !== 'string') return null;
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
      candidates.push({
        id: entryId,
        title: entryTitle,
        url: entryUrl,
        isActive: isActive,
        isVisible: isVisible
      });
    }
  }
  if (!candidates.length) return null;
  for (var a = 0; a < candidates.length; a++) {
    if (candidates[a].isActive) return candidates[a];
  }
  for (var v = 0; v < candidates.length; v++) {
    if (candidates[v].isVisible) return candidates[v];
  }
  return candidates[0];
}

function extractPageId(text) {
  if (!text || typeof text !== 'string') return null;
  var m1 = text.match(/Page\s*ID\s*:\s*([^\s\r\n]+)/i);
  if (m1 && m1[1]) return m1[1].trim();
  var m2 = text.match(/page_?id["':\s]+([a-zA-Z0-9_\-\.]+)/i);
  if (m2 && m2[1]) return m2[1].trim();
  var listEntry = parseSharedBrowserListEntry(text);
  if (listEntry && listEntry.id) return listEntry.id;
  return null;
}

function extractSummaryField(text, field) {
  if (!text) return '';
  var match = String(text).match(new RegExp('^' + field + '\\s*:\\s*(.+)$', 'im'));
  return match && match[1] ? match[1].trim() : '';
}

function normalizeBrowserUrlForComparison(url) {
  var value = String(url || '').trim();
  if (!value) return '';
  try {
    return new URL(value).href;
  } catch (urlErr) {
    return value;
  }
}

var MAX_BROWSER_SNAPSHOT_CHARS = 32000;

function extractNativeRefValue(selector, ref) {
  var refValue = String(ref || '').trim();
  refValue = refValue.replace(/^ref\s*=\s*/i, '').trim();
  if (refValue) {
    return refValue.replace(/^aria-ref=/i, '').trim();
  }

  var selectorStr = String(selector || '').trim();
  if (!selectorStr) {
    return '';
  }

  var refSelector = selectorStr.match(/^\s*[^[]*\[ref=["']?([^\]'"]+)["']?\]\s*$/i);
  if (refSelector) {
    return refSelector[1].trim();
  }

  var explicitRefSelector = selectorStr.match(/^\s*(?:aria-)?ref\s*=\s*["']?([^"']+?)["']?\s*$/i);
  if (explicitRefSelector) {
    return explicitRefSelector[1].trim();
  }

  if (/^\s*e\d+\s*$/i.test(selectorStr)) {
    return selectorStr;
  }

  return '';
}

export function normalizeNativeElementSelector(selector, ref) {
  var refValue = extractNativeRefValue(selector, ref);
  if (refValue) {
    if (refValue.indexOf('aria-ref=') === 0) {
      return refValue;
    }
    return 'aria-ref=' + refValue;
  }
  return String(selector || '').trim();
}

function resolveNativeTargetOptions(selector, ref) {
  var extractedRef = extractNativeRefValue(selector, ref);
  return {
    selector: normalizeNativeElementSelector(selector, ref),
    ref: extractedRef
  };
}

export function throwOnNativeLocatorFailure(result) {
  var resultText = String(result || '').trim();
  if (/^(?:locator\.(?:click|dblclick|fill|type|press|hover|dragTo|drag_to)|page\.(?:click|fill|hover)):\s*(?:Timeout|Error)\b/i.test(resultText) ||
      (/\bTimeout\s+\d+ms\s+exceeded\b/i.test(resultText) && /\bwaiting for locator\(/i.test(resultText))) {
    throw new Error(resultText);
  }
}

function hasPageSummaryContent(text) {
  if (!text) return false;
  var str = String(text);
  return Boolean(
    extractSummaryField(str, 'URL') ||
    extractSummaryField(str, 'Page Title') ||
    extractSummaryField(str, 'Title') ||
    /\bSnapshot\s*:/i.test(str)
  );
}

function normalizeReadPageError(err) {
  var msg = err ? (err.message || String(err)) : String(err);
  if (/Cannot read properties of undefined \(reading 'toString'\)/i.test(msg)) {
    return 'VS Code integrated browser did not expose an active shared page ID yet (internal read_page error). Provide a URL to openBrowserPage or click "Share with Agent" on the active browser tab.';
  }
  return msg;
}

export function capBrowserSnapshotText(text, maxChars) {
  var str = String(text || '');
  var limit = (typeof maxChars === 'number' && maxChars > 0) ? maxChars : MAX_BROWSER_SNAPSHOT_CHARS;
  if (str.length <= limit) {
    return str;
  }

  var snapshotMatch = str.match(/(^|\n)Snapshot\s*:\s*/i);
  var omitted = str.length - limit;
  var notice = '\n\n[... Snapshot truncated (' + str.length.toLocaleString() + ' total chars; omitted ~' + omitted.toLocaleString() + ' trailing chars to stay within context budget). Use targeted queries or read specific regions if needed. ...]';
  var budget = Math.max(512, limit - notice.length);

  if (snapshotMatch && typeof snapshotMatch.index === 'number') {
    var headerEnd = snapshotMatch.index + snapshotMatch[0].length;
    if (headerEnd < budget) {
      return str.slice(0, budget) + notice;
    }
  }

  return str.slice(0, budget) + notice;
}

function parseSerializedToolPart(value) {
  if (typeof value !== 'string' || value.trim().charAt(0) !== '{') return null;
  try {
    return JSON.parse(value);
  } catch (parseErr) {
    return null;
  }
}

function getImageToolPart(item) {
  var candidates = [];
  if (item && typeof item === 'object') {
    candidates.push(item);
    if (item.value && typeof item.value === 'object') {
      candidates.push(item.value);
    }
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

function isImageToolPart(item) {
  return Boolean(getImageToolPart(item));
}

function extractTextFromToolResult(toolResult) {
  if (!toolResult) return '';
  if (typeof toolResult === 'string') {
    return isImageToolPart(toolResult) ? '' : toolResult;
  }
  var text = '';
  if (Array.isArray(toolResult.content)) {
    for (var i = 0; i < toolResult.content.length; i++) {
      var item = toolResult.content[i];
      if (isImageToolPart(item)) {
        continue;
      }
      if (item && typeof item.value === 'string') {
        text += item.value;
      } else if (item && typeof item.text === 'string') {
        text += item.text;
      } else if (typeof item === 'string') {
        text += item;
      } else if (item) {
        if (item.value !== undefined) {
          text += typeof item.value === 'object' ? JSON.stringify(item.value) : String(item.value);
        } else {
          text += JSON.stringify(item);
        }
      }
    }
  } else if (toolResult.value) {
    text = isImageToolPart(toolResult.value) ? '' : String(toolResult.value);
  }
  return text;
}

function getToolResultImageData(toolResult) {
  if (!toolResult) return null;
  var parts = typeof toolResult === 'object' && Array.isArray(toolResult.content)
    ? toolResult.content
    : [toolResult];
  for (var i = 0; i < parts.length; i++) {
    var item = getImageToolPart(parts[i]);
    if (!item) continue;

    var mimeType = String(item.mimeType || item.mime_type || '').toLowerCase();
    var dataUri;
    if (typeof item.data === 'string') {
      mimeType = mimeType || (item.data.match(/^data:(image\/[^;]+)/i) || [])[1] || 'image/png';
      dataUri = item.data.indexOf('data:image/') === 0
        ? item.data
        : 'data:' + mimeType + ';base64,' + item.data;
    } else {
      var rawImageData = item.data;
      if (rawImageData && rawImageData.type === 'Buffer' && Array.isArray(rawImageData.data)) {
        rawImageData = Buffer.from(rawImageData.data);
      }
      var imageBuffer = Buffer.isBuffer(rawImageData)
        ? rawImageData
        : (item.type === 'Buffer' && Array.isArray(rawImageData)
          ? Buffer.from(rawImageData)
          : (ArrayBuffer.isView(rawImageData)
            ? Buffer.from(rawImageData.buffer, rawImageData.byteOffset, rawImageData.byteLength)
            : (rawImageData instanceof ArrayBuffer ? Buffer.from(rawImageData) : null)));
      if (!imageBuffer || !imageBuffer.length) {
        throw new Error('VS Code screenshot returned an unsupported image data format.');
      }
      if (!mimeType) {
        mimeType = imageBuffer[0] === 0xff && imageBuffer[1] === 0xd8
          ? 'image/jpeg'
          : (imageBuffer[0] === 0x47 && imageBuffer[1] === 0x49 && imageBuffer[2] === 0x46
            ? 'image/gif'
            : (imageBuffer[0] === 0x52 && imageBuffer[1] === 0x49 && imageBuffer[2] === 0x46 && imageBuffer[3] === 0x46
              ? 'image/webp'
              : 'image/png'));
      }
      dataUri = 'data:' + mimeType + ';base64,' + imageBuffer.toString('base64');
    }

    if (!dataUri || dataUri === 'data:' + mimeType + ';base64,') {
      throw new Error('VS Code screenshot returned empty image data.');
    }
    var extension = mimeType.indexOf('image/jpeg') === 0 || mimeType.indexOf('image/jpg') === 0
      ? 'jpg'
      : (mimeType.indexOf('image/webp') === 0
        ? 'webp'
        : (mimeType.indexOf('image/gif') === 0 ? 'gif' : 'png'));
    return { dataUri: dataUri, extension: extension };
  }
  return null;
}

function getScreenshotFilePath(resultText) {
  if (!resultText) return '';
  var text = String(resultText);
  var candidates = [];
  var labeledPath = text.match(/^\s*(?:File|Path)\s*:\s*(.+?)\s*$/im);
  if (labeledPath) candidates.push(labeledPath[1]);
  var pathPattern = /(?:[a-z]:[\\/]|\\\\[^\\/\r\n]+[\\/][^\\/\r\n]+[\\/]|\/)[^\r\n"'<>]*?\.(?:png|jpe?g|webp|gif)\b/ig;
  var pathMatch;
  while ((pathMatch = pathPattern.exec(text)) !== null) {
    candidates.push(pathMatch[0]);
  }
  for (var i = 0; i < candidates.length; i++) {
    var candidatePath = candidates[i].trim().replace(/^["']|["']$/g, '').replace(/[),.;]+$/, '');
    if (/\.(png|jpe?g|webp|gif)$/i.test(candidatePath) && fs.existsSync(candidatePath)) {
      return candidatePath;
    }
  }
  return '';
}

function getCandidateToolNames(canonicalName) {
  var map = {
    'listBrowserPages': ['list_browser_pages', 'browser/listBrowserPages', 'listBrowserPages', 'browser_listBrowserPages'],
    'openBrowserPage': ['open_browser_page', 'browser/openBrowserPage', 'openBrowserPage', 'browser_openBrowserPage'],
    'readPage': ['read_page', 'browser/readPage', 'readPage', 'browser_readPage'],
    'screenshotPage': ['screenshot_page', 'browser/screenshotPage', 'screenshotPage', 'browser_screenshotPage'],
    'clickElement': ['click_element', 'browser/clickElement', 'clickElement', 'browser_clickElement'],
    'typeInPage': ['type_in_page', 'browser/typeInPage', 'typeInPage', 'browser_typeInPage'],
    'navigatePage': ['navigate_page', 'browser/navigatePage', 'navigatePage', 'browser_navigatePage'],
    'hoverElement': ['hover_element', 'browser/hoverElement', 'hoverElement', 'browser_hoverElement'],
    'dragElement': ['drag_element', 'browser/dragElement', 'dragElement', 'browser_dragElement'],
    'handleDialog': ['handle_dialog', 'browser/handleDialog', 'handleDialog', 'browser_handleDialog'],
    'runPlaywrightCode': ['run_playwright_code', 'browser/runPlaywrightCode', 'runPlaywrightCode', 'browser_runPlaywrightCode']
  };

  var candidates = map[canonicalName] ? map[canonicalName].slice() : [];
  candidates.push(canonicalName);
  return candidates;
}

// ==========================================
// NATIVE VS CODE LM TOOLS RESOLVER ("Sharing with Agent")
// ==========================================

export function listAvailableLmTools() {
  if (!vscode || !vscode.lm || !Array.isArray(vscode.lm.tools)) {
    return [];
  }
  var list = [];
  for (var i = 0; i < vscode.lm.tools.length; i++) {
    var t = vscode.lm.tools[i];
    list.push(t.name);
  }
  return list;
}

function resolveNativeLmTool(canonicalName) {
  if (!vscode || !vscode.lm || !Array.isArray(vscode.lm.tools)) {
    return null;
  }

  var candidates = getCandidateToolNames(canonicalName);

  for (var i = 0; i < vscode.lm.tools.length; i++) {
    var toolItem = vscode.lm.tools[i];
    var tName = (toolItem && toolItem.name) || '';
    var tRef = (toolItem && toolItem.toolReferenceName) || '';
    var tId = (toolItem && toolItem.id) || '';

    for (var j = 0; j < candidates.length; j++) {
      var cand = candidates[j];
      var lowerCand = cand.toLowerCase();

      if (tName === cand || tRef === cand || tId === cand) {
        return tName || tId;
      }
      if (tName.toLowerCase() === lowerCand || tRef.toLowerCase() === lowerCand || tId.toLowerCase() === lowerCand) {
        return tName || tId;
      }
      if (tName.endsWith('/' + cand) || tName.endsWith('_' + cand)) {
        return tName;
      }
    }
  }

  // Fallback fuzzy check
  var lower = canonicalName.toLowerCase();
  for (var k = 0; k < vscode.lm.tools.length; k++) {
    var checkItem = vscode.lm.tools[k];
    var checkName = ((checkItem && checkItem.name) || '').toLowerCase();
    if (checkName.includes(lower)) {
      return checkItem.name;
    }
  }

  return null;
}

async function invokeNativeLmToolResult(resolvedToolName, parameters) {
  if (!vscode || !vscode.lm || typeof vscode.lm.invokeTool !== 'function') {
    throw new Error('vscode.lm.invokeTool is not available');
  }

  var cancelSource = new vscode.CancellationTokenSource();
  var timeoutTimer = setTimeout(function onTimeout() {
    cancelSource.cancel();
  }, 20000);

  try {
    var invokeOptions = {
      input: parameters || {}
    };

    var toolResult = await vscode.lm.invokeTool(resolvedToolName, invokeOptions, cancelSource.token);
    return toolResult;
  } finally {
    clearTimeout(timeoutTimer);
    if (typeof cancelSource.dispose === 'function') {
      cancelSource.dispose();
    }
  }
}

async function invokeNativeLmTool(resolvedToolName, parameters) {
  var toolResult = await invokeNativeLmToolResult(resolvedToolName, parameters);
  return extractTextFromToolResult(toolResult);
}

function createNativeToolUnavailableError(toolName) {
  return new Error(
    'VS Code integrated browser tool "' + toolName +
    '" is unavailable. Ensure VS Code browser tools are enabled. To use an existing tab, select "Share with Agent" in its toolbar and confirm; CodeRun cannot grant that permission automatically. Set coderun.browserBackend to "cdp" only if you want a separate browser session.'
  );
}

// ==========================================
// ACTIVE TAB DISCOVERY & ATTACHMENT
// ==========================================

function findActiveSharedBrowserTab() {
  if (!vscode || !vscode.window || !vscode.window.tabGroups) {
    return null;
  }
  try {
    var groups = vscode.window.tabGroups.all || [];
    for (var gi = 0; gi < groups.length; gi++) {
      var tabs = groups[gi].tabs || [];
      for (var ti = 0; ti < tabs.length; ti++) {
        var tab = tabs[ti];
        var label = tab.label || '';
        if (label.includes('Browser') || label.includes('Simple Browser')) {
          return {
            label: label,
            isActive: tab.isActive,
            tab: tab
          };
        }
      }
    }
  } catch (err) {
    console.debug('[CODERUN BROWSER] Could not inspect VS Code tabs:', err ? err.message : err);
  }
  return null;
}

async function discoverActiveSharedBrowserEntry() {
  var nativeList = resolveNativeLmTool('listBrowserPages');
  if (!nativeList) {
    return null;
  }

  console.log('[CODERUN BROWSER] Listing shared VS Code browser pages via', nativeList);
  var listOutput = await invokeNativeLmTool(nativeList, {});
  var entry = parseSharedBrowserListEntry(listOutput);
  if (entry && entry.id) {
    return entry;
  }

  var trimmed = String(listOutput || '').trim();
  if (/no browser pages are currently open/i.test(trimmed)) {
    throw new Error('No VS Code integrated browser tabs are currently open. Provide a URL to openBrowserPage to open one.');
  }
  if (/no browser pages are currently shared/i.test(trimmed) || /open but not shared/i.test(trimmed)) {
    throw new Error('No VS Code browser tab is currently shared with the agent. Click "Share with Agent" on the browser tab toolbar (or provide a URL to openBrowserPage).');
  }
  throw new Error('VS Code did not list any shared browser page IDs. Provide a URL to openBrowserPage or share the tab with Agent.');
}

async function ensureActivePageId(targetUrl) {
  if (activePageId) {
    return activePageId;
  }

  var nativeList = resolveNativeLmTool('listBrowserPages');
  if (nativeList) {
    try {
      var discovered = await discoverActiveSharedBrowserEntry();
      if (discovered && discovered.id) {
        activePageId = discovered.id;
        currentUrl = discovered.url || targetUrl || currentUrl;
        currentPageTitle = discovered.title || ('Integrated Browser (' + discovered.id + ')');
        isPageLoaded = true;
        console.log('[CODERUN BROWSER] Resolved shared VS Code browser page via list_browser_pages:', activePageId);
        return activePageId;
      }
    } catch (listErr) {
      throw new Error('Could not access the VS Code browser page: ' + normalizeReadPageError(listErr));
    }
  }

  var nativeTool = resolveNativeLmTool('readPage');
  var toolName = 'readPage';
  if (!nativeTool) {
    throw createNativeToolUnavailableError(toolName);
  }

  try {
    console.log('[CODERUN BROWSER] Resolving VS Code browser page via', nativeTool);
    var output = await invokeNativeLmTool(nativeTool, {});

    var extractedId = extractPageId(output);
    if (!extractedId) {
      throw new Error('The VS Code browser tool did not return a page ID.');
    }
    activePageId = extractedId;
    currentUrl = extractSummaryField(output, 'URL') || targetUrl || currentUrl;
    currentPageTitle = extractSummaryField(output, 'Page Title') || ('Integrated Browser (' + extractedId + ')');
    isPageLoaded = true;
    console.log('[CODERUN BROWSER] Resolved VS Code browser page:', activePageId);
    return activePageId;
  } catch (err) {
    throw new Error('Could not access the VS Code browser page: ' + normalizeReadPageError(err));
  }
}

export async function openVscodeBrowserPreview(targetUrl, options) {
  options = options || {};
  var rawUrl = targetUrl ? String(targetUrl).trim() : '';
  if (!rawUrl || rawUrl === 'about:blank' || !cdpBrowserManager.isAllowedBrowserUrl(rawUrl)) {
    return { previewOpened: false, skipped: true };
  }

  if (!vscode || !vscode.commands || typeof vscode.commands.executeCommand !== 'function') {
    return { previewOpened: false, skipped: false };
  }

  if (!options.force && _lastPreviewUrl === rawUrl && findActiveSharedBrowserTab()) {
    return {
      previewOpened: true,
      reused: true,
      command: _lastPreviewCommand || 'workbench.action.browser.open',
      url: rawUrl
    };
  }

  try {
    await vscode.commands.executeCommand('workbench.action.browser.open', rawUrl);
    _lastPreviewUrl = rawUrl;
    _lastPreviewCommand = 'workbench.action.browser.open';
    return { previewOpened: true, command: 'workbench.action.browser.open', url: rawUrl };
  } catch (primaryErr) {
    console.debug('[CODERUN BROWSER] workbench.action.browser.open fallback:', primaryErr ? primaryErr.message : primaryErr);
  }

  try {
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      await vscode.commands.executeCommand('simpleBrowser.show', rawUrl);
      _lastPreviewUrl = rawUrl;
      _lastPreviewCommand = 'simpleBrowser.show';
      return { previewOpened: true, command: 'simpleBrowser.show', url: rawUrl };
    }
    if (rawUrl.startsWith('file://') && vscode.Uri && typeof vscode.Uri.parse === 'function') {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(rawUrl));
      _lastPreviewUrl = rawUrl;
      _lastPreviewCommand = 'vscode.open';
      return { previewOpened: true, command: 'vscode.open', url: rawUrl };
    }
  } catch (fallbackErr) {
    console.warn('[CODERUN BROWSER] Could not open VS Code browser preview:', fallbackErr ? fallbackErr.message : fallbackErr);
    return { previewOpened: false, error: fallbackErr ? fallbackErr.message : String(fallbackErr) };
  }

  return { previewOpened: false, skipped: false };
}

// ==========================================
// CORE MANAGER OPERATIONS
// ==========================================

export async function openPage(url, forceNew, options) {
  options = options || {};
  var requestedUrl = url ? String(url).trim() : '';
  var shouldForceNew = Boolean(forceNew);
  recentConsoleLogs = [];

  if (!shouldUseVscodeLmBackend(options)) {
    var cdpUrl = requestedUrl || currentUrl;
    var cdpRes = await cdpBrowserManager.openPage(cdpUrl, shouldForceNew, {
      headless: isHeadlessBrowserMode(options)
    });
    currentUrl = cdpRes.url || requestedUrl || 'about:blank';
    currentPageTitle = cdpRes.title || currentUrl;
    isPageLoaded = true;
    var openPreview = await openVscodeBrowserPreview(currentUrl, { force: shouldForceNew });
    cdpRes.previewOpened = Boolean(openPreview && openPreview.previewOpened);
    if (openPreview && openPreview.command) {
      cdpRes.previewCommand = openPreview.command;
    }
    cdpRes.backend = 'cdp';
    return cdpRes;
  }

  if (!shouldForceNew && activePageId &&
      (!requestedUrl || normalizeBrowserUrlForComparison(requestedUrl) === normalizeBrowserUrlForComparison(currentUrl))) {
    return {
      status: 200,
      url: currentUrl,
      title: currentPageTitle || currentUrl,
      pageId: activePageId,
      backend: 'vscodeLm',
      message: 'Reusing the active VS Code integrated browser page.'
    };
  }

  if (!requestedUrl) {
    var nativeRead = resolveNativeLmTool('readPage');
    var nativeList = resolveNativeLmTool('listBrowserPages');

    if (nativeList) {
      var sharedEntry;
      try {
        sharedEntry = await discoverActiveSharedBrowserEntry();
      } catch (listConnectErr) {
        throw new Error('Could not connect to the active VS Code browser tab. ' + normalizeReadPageError(listConnectErr));
      }

      if (sharedEntry && sharedEntry.id) {
        activePageId = sharedEntry.id;
        currentUrl = sharedEntry.url || currentUrl;
        currentPageTitle = sharedEntry.title || 'Shared VS Code browser tab';
        isPageLoaded = true;

        var discoveredSummary = '';
        if (nativeRead) {
          try {
            discoveredSummary = await invokeNativeLmTool(nativeRead, { pageId: activePageId });
          } catch (readDiscoveredErr) {
            console.warn('[CODERUN BROWSER] Connected to shared tab but initial read_page failed:', normalizeReadPageError(readDiscoveredErr));
          }
        }
        if (discoveredSummary && discoveredSummary.trim()) {
          currentUrl = extractSummaryField(discoveredSummary, 'URL') || currentUrl;
          currentPageTitle = extractSummaryField(discoveredSummary, 'Page Title') || currentPageTitle;
        } else {
          discoveredSummary = 'Page Title: ' + currentPageTitle + '\nURL: ' + (currentUrl || 'about:blank') + '\nPage ID: ' + activePageId;
        }

        return {
          status: 200,
          url: currentUrl || 'about:blank',
          title: currentPageTitle,
          pageId: activePageId,
          backend: 'vscodeLm',
          summary: capBrowserSnapshotText(discoveredSummary, MAX_BROWSER_SNAPSHOT_CHARS),
          message: 'Connected to the existing VS Code browser tab.'
        };
      }
    }

    if (!nativeRead) {
      throw createNativeToolUnavailableError('readPage');
    }

    var activeSummary;
    try {
      activeSummary = await invokeNativeLmTool(nativeRead, {});
    } catch (readErr) {
      throw new Error('Could not connect to the active VS Code browser tab. Share it with the agent and confirm the prompt, or provide a URL to open. Details: ' + normalizeReadPageError(readErr));
    }
    if (!activeSummary || !activeSummary.trim()) {
      throw new Error('VS Code did not return a shared browser page. Share the tab using "Share with Agent", or provide a URL to open.');
    }

    var extractedActiveId = extractPageId(activeSummary);
    if (!extractedActiveId && !hasPageSummaryContent(activeSummary)) {
      throw new Error('VS Code did not return a page ID for the active tab. Verify that the tab is shared with the agent.');
    }
    activePageId = extractedActiveId || null;
    var cappedActiveSummary = capBrowserSnapshotText(activeSummary, MAX_BROWSER_SNAPSHOT_CHARS);
    currentUrl = extractSummaryField(activeSummary, 'URL') || currentUrl;
    currentPageTitle = extractSummaryField(activeSummary, 'Page Title') || 'Shared VS Code browser tab';
    isPageLoaded = true;
    return {
      status: 200,
      url: currentUrl || 'about:blank',
      title: currentPageTitle,
      pageId: activePageId,
      backend: 'vscodeLm',
      summary: cappedActiveSummary,
      message: 'Connected to the existing VS Code browser tab.'
    };
  }

  if (!cdpBrowserManager.isAllowedBrowserUrl(requestedUrl)) {
    throw new Error('Disallowed browser URL scheme: ' + requestedUrl);
  }
  var nativeOpen = resolveNativeLmTool('openBrowserPage');
  if (!nativeOpen) {
    throw createNativeToolUnavailableError('openBrowserPage');
  }

  try {
    var lmRes = await invokeNativeLmTool(nativeOpen, {
      url: requestedUrl,
      forceNew: shouldForceNew
    });

    var parsedId = extractPageId(lmRes);
    var listMatch = parseSharedBrowserListEntry(lmRes);
    if (!lmRes || !lmRes.trim() || (!parsedId && !hasPageSummaryContent(lmRes))) {
      throw new Error('VS Code did not return a page ID for the opened browser page.');
    }
    activePageId = parsedId || null;

    var finalOpenSummary = lmRes;
    if (listMatch && parsedId) {
      var readAfterOpen = resolveNativeLmTool('readPage');
      if (readAfterOpen) {
        try {
          var liveOpenSnapshot = await invokeNativeLmTool(readAfterOpen, { pageId: parsedId });
          if (liveOpenSnapshot && liveOpenSnapshot.trim()) {
            finalOpenSummary = liveOpenSnapshot;
          }
        } catch (attachReadErr) {
          console.debug('[CODERUN BROWSER] Reused open page snapshot fallback:', normalizeReadPageError(attachReadErr));
        }
      }
    }

    var cappedSummary = capBrowserSnapshotText(finalOpenSummary, MAX_BROWSER_SNAPSHOT_CHARS);
    isPageLoaded = true;
    currentPageTitle = extractSummaryField(finalOpenSummary, 'Page Title') || (listMatch && listMatch.title) || requestedUrl;
    currentUrl = extractSummaryField(finalOpenSummary, 'URL') || (listMatch && listMatch.url) || requestedUrl;

    return {
      status: 200,
      url: currentUrl,
      title: currentPageTitle,
      pageId: activePageId,
      backend: 'vscodeLm',
      summary: cappedSummary,
      message: 'Connected to VS Code integrated browser page via native tool (' + nativeOpen + ').'
    };
  } catch (e) {
    throw new Error('Failed to connect to the VS Code integrated browser: ' + (e ? e.message : e));
  }
}

export async function navigate(url, options) {
  options = options || {};
  if (!shouldUseVscodeLmBackend(options)) {
    var cdpNav = await cdpBrowserManager.navigate(url, options);
    currentUrl = cdpNav.url || url;
    currentPageTitle = cdpNav.title || currentPageTitle;
    var navPreview = await openVscodeBrowserPreview(currentUrl);
    cdpNav.previewOpened = Boolean(navPreview && navPreview.previewOpened);
    if (navPreview && navPreview.command) {
      cdpNav.previewCommand = navPreview.command;
    }
    cdpNav.backend = 'cdp';
    return cdpNav;
  }

  if (url && (!options.type || options.type === 'url') && !cdpBrowserManager.isAllowedBrowserUrl(url)) {
    throw new Error('Disallowed browser URL scheme: ' + url);
  }
  var nativeNav = resolveNativeLmTool('navigatePage');
  if (nativeNav) {
    try {
      var pId = options.pageId || activePageId;
      if (!pId && resolveNativeLmTool('listBrowserPages')) {
        try {
          pId = await ensureActivePageId(url);
        } catch (navDiscoverErr) {
          if ((!options.type || options.type === 'url') && url) {
            return await openPage(url, false, options);
          }
          throw navDiscoverErr;
        }
      }

      var params = {
        type: options.type || 'url',
        url: url
      };
      if (pId) {
        params.pageId = pId;
      }

      var res = await invokeNativeLmToolResult(nativeNav, params);
      var resultText = extractTextFromToolResult(res);
      var resultObject = res && typeof res === 'object' ? res : {};
      var parsedId = extractPageId(resultText) || resultObject.pageId || resultObject.page_id || null;
      if (parsedId) {
        activePageId = String(parsedId);
      } else if (pId) {
        activePageId = pId;
      }
      currentUrl = resultObject.url || extractSummaryField(resultText, 'URL') || url;
      currentPageTitle = resultObject.title || resultObject.pageTitle ||
        extractSummaryField(resultText, 'Page Title') ||
        extractSummaryField(resultText, 'Title') ||
        currentPageTitle;
      isPageLoaded = true;
      var summary = resultText;
      if (!summary) {
        summary = resultObject.summary || resultObject.snapshot || resultObject.bodyText || resultObject.text || '';
        if (!summary && (currentPageTitle || currentUrl || activePageId)) {
          summary = 'Page Title: ' + (currentPageTitle || 'Unknown') +
            '\nURL: ' + (currentUrl || 'Unknown') +
            (activePageId ? '\nPage ID: ' + activePageId : '');
        }
      }
      summary = capBrowserSnapshotText(summary, MAX_BROWSER_SNAPSHOT_CHARS);
      return {
        status: 200,
        url: currentUrl,
        title: currentPageTitle,
        pageId: activePageId,
        result: summary,
        summary: summary,
        backend: 'vscodeLm'
      };
    } catch (e) {
      throw new Error('Failed to navigate the VS Code browser page: ' + (e ? e.message : String(e)));
    }
  }
  throw createNativeToolUnavailableError('navigatePage');
}

// ==========================================
// DOM & INTERACTION OPERATIONS
// ==========================================

export async function readPageContent(pageId, includeConsole, maxElements, options) {
  // Support both (includeConsole, maxElements) and (pageId, includeConsole, maxElements) signatures
  if (typeof pageId === 'boolean') {
    options = maxElements;
    maxElements = includeConsole;
    includeConsole = pageId;
    pageId = null;
  }

  if (!shouldUseVscodeLmBackend(options)) {
    if (cdpBrowserManager.isBrowserOpen() || cdpBrowserManager.getActivePageId()) {
      var cdpData = await cdpBrowserManager.readPageContent(pageId, includeConsole, maxElements);
      cdpData.backend = 'cdp';
      return cdpData;
    }
    if (!currentUrl) {
      return {
        title: currentPageTitle || 'Integrated Browser',
        url: 'about:blank',
        pageId: null,
        elements: [],
        bodyText: 'Shared browser tab active. Inspecting page elements...',
        backend: 'cdp',
        consoleLogs: recentConsoleLogs.slice(-20)
      };
    }
  }

  if (shouldUseVscodeLmBackend(options)) {
    var nativeRead = resolveNativeLmTool('readPage');
    if (!nativeRead) {
      throw createNativeToolUnavailableError('readPage');
    }

    var requestedPageId = pageId || activePageId || '';
    if (!requestedPageId && resolveNativeLmTool('listBrowserPages')) {
      requestedPageId = await ensureActivePageId(currentUrl);
    }
    var nativeParams = requestedPageId ? { pageId: requestedPageId } : {};
    var nativeOutput;
    try {
      nativeOutput = await invokeNativeLmTool(nativeRead, nativeParams);
    } catch (readErr) {
      throw new Error('Failed to read VS Code browser page: ' + normalizeReadPageError(readErr));
    }
    if (!nativeOutput || !nativeOutput.trim()) {
      throw new Error('VS Code browser read returned no page content; verify that the tab is shared with the agent.');
    }

    var parsedId = extractPageId(nativeOutput);
    if (parsedId) {
      activePageId = parsedId;
    } else if (pageId || activePageId) {
      activePageId = pageId || activePageId;
    }
    currentUrl = extractSummaryField(nativeOutput, 'URL') || currentUrl;
    currentPageTitle = extractSummaryField(nativeOutput, 'Page Title') || currentPageTitle || 'Integrated Browser';
    isPageLoaded = true;

    return {
      title: currentPageTitle,
      url: currentUrl || 'about:blank',
      pageId: activePageId || pageId || null,
      elements: [],
      bodyText: capBrowserSnapshotText(nativeOutput, MAX_BROWSER_SNAPSHOT_CHARS),
      backend: 'vscodeLm',
      consoleLogs: recentConsoleLogs.slice(-20)
    };
  }

  // PRIORITY 2: Check active editor tab title in VS Code
  var activeTabInfo = findActiveSharedBrowserTab();
  if (activeTabInfo) {
    currentPageTitle = activeTabInfo.label;
  }

  // If no URL or page has been opened at all, return safe default degraded state (preserves Test 89)
  if (!currentUrl) {
    return {
      title: currentPageTitle || 'Integrated Browser',
      url: 'about:blank',
      pageId: null,
      elements: [],
      bodyText: 'Shared browser tab active. Inspecting page elements...',
      consoleLogs: recentConsoleLogs.slice(-20)
    };
  }

  // PRIORITY 3: Direct HTTP Fetcher with DOM Parser (handles public pre-auth pages)
  try {
    var pageRes = await fetchPageDirectly(currentUrl);
    if (pageRes && pageRes.body) {
      var rawHtml = pageRes.body;
      var titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      var pageTitle = titleMatch ? titleMatch[1].trim() : (currentPageTitle || currentUrl);
      var parsedElems = parseInteractiveElementsFromHtml(rawHtml);
      var cleanText = rawHtml
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .substring(0, 2000);

      return {
        title: pageTitle,
        url: currentUrl,
        pageId: activePageId,
        elements: parsedElems,
        bodyText: cleanText || ('Loaded HTML from ' + currentUrl),
        consoleLogs: recentConsoleLogs.slice(-20)
      };
    }
  } catch (fetchErr) {
    console.warn('[CODERUN BROWSER] Direct fetch notice:', fetchErr ? fetchErr.message : fetchErr);
  }

  return {
    title: currentPageTitle || 'Integrated Browser',
    url: currentUrl || 'about:blank',
    pageId: activePageId,
    elements: [],
    bodyText: 'Shared browser tab active. Inspecting page elements...',
    consoleLogs: recentConsoleLogs.slice(-20)
  };
}

export async function click(selector, options) {
  if (!selector) throw new Error('selector is required');
  options = options || {};
  if (!shouldUseVscodeLmBackend(options)) {
    return await cdpBrowserManager.click(selector, options);
  }
  var nativeClick = resolveNativeLmTool('clickElement');
  if (nativeClick) {
    try {
      var pId = options.pageId || activePageId;
      if (!pId) pId = await ensureActivePageId(currentUrl);

      var target = resolveNativeTargetOptions(selector, options.ref);
      var params = {
        element: options.element || ('Click ' + target.selector),
        selector: target.selector
      };
      if (pId) {
        params.pageId = pId;
      }
      if (target.ref) {
        params.ref = target.ref;
      }
      if (options.dblClick) {
        params.dblClick = true;
      }
      if (options.button) {
        params.button = options.button;
      }

      var res = await invokeNativeLmTool(nativeClick, params);
      throwOnNativeLocatorFailure(res);
      var cappedClickMsg = res ? capBrowserSnapshotText(res, MAX_BROWSER_SNAPSHOT_CHARS) : ('Clicked ' + selector);
      return { message: cappedClickMsg };
    } catch (e) {
      console.warn('[CODERUN BROWSER] Native click notice:', e ? e.message : e);
      throw e;
    }
  }
  throw createNativeToolUnavailableError('clickElement');
}

export async function typeText(selector, text, options) {
  if (!selector) throw new Error('selector is required');
  options = options || {};
  if (typeof options === 'boolean') {
    options = { clearFirst: options };
  }
  if (!shouldUseVscodeLmBackend(options)) {
    return await cdpBrowserManager.typeText(selector, text, options);
  }
  var nativeType = resolveNativeLmTool('typeInPage');
  if (nativeType) {
    try {
      var pId = options.pageId || activePageId;
      if (!pId) pId = await ensureActivePageId(currentUrl);

      var target = resolveNativeTargetOptions(selector, options.ref);
      var params = {
        selector: target.selector,
        text: text || ''
      };
      if (pId) {
        params.pageId = pId;
      }
      if (target.ref) {
        params.ref = target.ref;
      }
      if (options.submit) {
        params.submit = true;
      }

      var res = await invokeNativeLmTool(nativeType, params);
      throwOnNativeLocatorFailure(res);
      var cappedTypeMsg = res ? capBrowserSnapshotText(res, MAX_BROWSER_SNAPSHOT_CHARS) : ('Typed into ' + selector);
      return { message: cappedTypeMsg };
    } catch (e) {
      console.warn('[CODERUN BROWSER] Native type notice:', e ? e.message : e);
      throw e;
    }
  }
  throw createNativeToolUnavailableError('typeInPage');
}

export async function hover(selector, options) {
  if (!selector) throw new Error('selector is required');
  options = options || {};
  if (!shouldUseVscodeLmBackend(options)) {
    return await cdpBrowserManager.hover(selector, options);
  }
  var nativeHover = resolveNativeLmTool('hoverElement');
  if (nativeHover) {
    try {
      var pId = options.pageId || activePageId;
      if (!pId) pId = await ensureActivePageId(currentUrl);

      var target = resolveNativeTargetOptions(selector, options.ref);
      var params = {
        element: options.element || ('Hover ' + target.selector),
        selector: target.selector
      };
      if (pId) {
        params.pageId = pId;
      }
      if (target.ref) {
        params.ref = target.ref;
      }

      var res = await invokeNativeLmTool(nativeHover, params);
      throwOnNativeLocatorFailure(res);
      var cappedHoverMsg = res ? capBrowserSnapshotText(res, MAX_BROWSER_SNAPSHOT_CHARS) : ('Hovered over ' + selector);
      return { message: cappedHoverMsg };
    } catch (e) {
      console.warn('[CODERUN BROWSER] Native hover notice:', e ? e.message : e);
      throw e;
    }
  }
  throw createNativeToolUnavailableError('hoverElement');
}

export async function drag(sourceSelector, targetSelector, pageId, options) {
  if (!sourceSelector || !targetSelector) throw new Error('sourceSelector and targetSelector are required');
  options = options || {};
  if (!shouldUseVscodeLmBackend(options)) {
    return await cdpBrowserManager.drag(sourceSelector, targetSelector, pageId);
  }
  var nativeDrag = resolveNativeLmTool('dragElement');
  if (nativeDrag) {
    try {
      var pId = pageId || activePageId;
      if (!pId) pId = await ensureActivePageId(currentUrl);

      var fromTarget = resolveNativeTargetOptions(sourceSelector, options.fromRef);
      var toTarget = resolveNativeTargetOptions(targetSelector, options.toRef);
      var dragParams = {
        fromElement: options.fromElement || ('Drag ' + fromTarget.selector),
        toElement: options.toElement || ('Drop onto ' + toTarget.selector),
        fromSelector: fromTarget.selector,
        toSelector: toTarget.selector
      };
      if (pId) {
        dragParams.pageId = pId;
      }
      if (fromTarget.ref) {
        dragParams.fromRef = fromTarget.ref;
      }
      if (toTarget.ref) {
        dragParams.toRef = toTarget.ref;
      }

      var res = await invokeNativeLmTool(nativeDrag, dragParams);
      throwOnNativeLocatorFailure(res);
      var cappedDragMsg = res ? capBrowserSnapshotText(res, MAX_BROWSER_SNAPSHOT_CHARS) : ('Dragged to ' + targetSelector);
      return { message: cappedDragMsg };
    } catch (e) {
      console.warn('[CODERUN BROWSER] Native drag notice:', e ? e.message : e);
      throw e;
    }
  }
  throw createNativeToolUnavailableError('dragElement');
}

export async function handleDialogAction(action, promptText, pageId, options) {
  if (!shouldUseVscodeLmBackend(options)) {
    return await cdpBrowserManager.handleDialogAction(action, promptText, pageId);
  }
  var nativeDialog = resolveNativeLmTool('handleDialog');
  if (nativeDialog) {
    try {
      var pId = pageId || activePageId;
      if (!pId) pId = await ensureActivePageId(currentUrl);

      var res = await invokeNativeLmTool(nativeDialog, {
        pageId: pId || '',
        action: action || 'accept',
        promptText: promptText || ''
      });
      return { status: 200, action: action, message: res };
    } catch (e) {
      console.warn('[CODERUN BROWSER] Native dialog notice:', e ? e.message : e);
      throw e;
    }
  }
  throw createNativeToolUnavailableError('handleDialog');
}

export async function evaluateCode(code, pageId, sessionId, options) {
  if (!code) throw new Error('code is required');
  if (!shouldUseVscodeLmBackend(options)) {
    return await cdpBrowserManager.evaluateCode(code, pageId, sessionId);
  }
  var nativeEval = resolveNativeLmTool('runPlaywrightCode');
  if (nativeEval) {
    try {
      var pId = pageId || activePageId;
      if (!pId) pId = await ensureActivePageId(currentUrl);

      var res = await invokeNativeLmTool(nativeEval, {
        pageId: pId || '',
        code: code
      });
      return { evalResult: res };
    } catch (e) {
      console.warn('[CODERUN BROWSER] Native playwright notice:', e ? e.message : e);
      throw e;
    }
  }
  throw createNativeToolUnavailableError('runPlaywrightCode');
}

export async function captureScreenshot(fullPage, pageId, sessionId, options) {
  if (!shouldUseVscodeLmBackend(options)) {
    return await cdpBrowserManager.captureScreenshot(fullPage, pageId, sessionId);
  }
  var nativeShot = resolveNativeLmTool('screenshotPage');
  if (nativeShot) {
    try {
      var pId = pageId || activePageId;
      if (!pId) pId = await ensureActivePageId(currentUrl);

      var nativeResult = await invokeNativeLmToolResult(nativeShot, {
        pageId: pId || '',
        fullPage: Boolean(fullPage)
      });
      var imageData = getToolResultImageData(nativeResult);
      if (imageData) {
        var savedImage = await mediaManager.saveMediaFromDataOrUrl(
          null,
          sessionId || 'browser',
          imageData.dataUri,
          imageData.extension
        );
        if (!savedImage || !savedImage.filePath) {
          var fallbackStoragePath = path.join(os.tmpdir(), 'coderun-agent', 'media');
          if (!mediaManager.getDefaultMediaStoragePath()) {
            mediaManager.setDefaultMediaStoragePath(fallbackStoragePath);
          }
          savedImage = await mediaManager.saveMediaFromDataOrUrl(
            fallbackStoragePath,
            sessionId || 'browser',
            imageData.dataUri,
            imageData.extension
          );
        }
        if (!savedImage || !savedImage.filePath) {
          throw new Error('Could not save the image returned by the VS Code browser screenshot tool.');
        }
        return {
          status: 200,
          filePath: savedImage.filePath,
          filename: savedImage.filename,
          url: currentUrl,
          message: 'Screenshot captured via native VS Code browser: ' + savedImage.filePath
        };
      }
      var resultText = extractTextFromToolResult(nativeResult);
      var screenshotPath = getScreenshotFilePath(resultText);
      if (screenshotPath) {
        return {
          status: 200,
          filePath: screenshotPath,
          filename: path.basename(screenshotPath),
          url: currentUrl,
          message: 'Screenshot captured via native VS Code browser: ' + screenshotPath
        };
      }
      throw new Error('VS Code screenshot returned neither image data nor a valid image file path.');
    } catch (e) {
      console.warn('[CODERUN BROWSER] Native screenshot notice:', e ? e.message : e);
      throw e;
    }
  }
  throw createNativeToolUnavailableError('screenshotPage');
}

// ==========================================
// DIRECT HTTP FALLBACK FETCHER
// ==========================================

function fetchPageDirectly(targetUrl) {
  var MAX_DIRECT_FETCH_BYTES = 5 * 1024 * 1024;
  function fetchPromise(resolve, reject) {
    try {
      var parsed = new URL(targetUrl);
      var proto = (parsed.protocol || '').toLowerCase();
      if (proto !== 'http:' && proto !== 'https:') {
        reject(new Error('Unsupported URL protocol for direct HTTP fetch: ' + parsed.protocol));
        return;
      }
      var client = proto === 'https:' ? https : http;
      var options = {
        hostname: parsed.hostname,
        port: parsed.port || (proto === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CodeRun-Agent/1.8.3',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        timeout: 10000
      };

      var req = client.request(options, function onRes(res) {
        var chunks = [];
        var totalBytes = 0;
        var aborted = false;
        res.on('data', function onChunk(c) {
          if (aborted) return;
          totalBytes += c.length;
          if (totalBytes > MAX_DIRECT_FETCH_BYTES) {
            aborted = true;
            req.destroy();
            reject(new Error('Response exceeds maximum byte limit (' + MAX_DIRECT_FETCH_BYTES + ')'));
            return;
          }
          chunks.push(c);
        });
        res.on('error', function onResErr(resErr) {
          if (!aborted) reject(resErr);
        });
        res.on('end', function onEnd() {
          if (aborted) return;
          var body = Buffer.concat(chunks, totalBytes).toString('utf8');
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: body
          });
        });
      });

      req.on('error', function onErr(e) { reject(e); });
      req.on('timeout', function onTime() { req.destroy(); reject(new Error('Request timed out')); });
      req.end();
    } catch (e) {
      reject(e);
    }
  }

  return new Promise(fetchPromise);
}

function parseInteractiveElementsFromHtml(html) {
  var elements = [];
  if (!html) return elements;

  var inputRegex = /<input[^>]*>/gi;
  var btnRegex = /<button[^>]*>([\s\S]*?)<\/button>/gi;
  var linkRegex = /<a[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;

  var match;
  var idx = 1;

  while ((match = inputRegex.exec(html)) !== null && idx <= 40) {
    var tagStr = match[0];
    var nameMatch = tagStr.match(/name=["']([^"']*)["']/i);
    var typeMatch = tagStr.match(/type=["']([^"']*)["']/i);
    var idMatch = tagStr.match(/id=["']([^"']*)["']/i);
    var placeholderMatch = tagStr.match(/placeholder=["']([^"']*)["']/i);

    elements.push({
      refId: 'elem_' + idx++,
      tag: 'input',
      type: typeMatch ? typeMatch[1] : 'text',
      id: idMatch ? idMatch[1] : null,
      name: nameMatch ? nameMatch[1] : null,
      text: placeholderMatch ? placeholderMatch[1] : (nameMatch ? nameMatch[1] : '')
    });
  }

  while ((match = btnRegex.exec(html)) !== null && idx <= 50) {
    var bText = match[1].replace(/<[^>]+>/g, '').trim();
    elements.push({
      refId: 'elem_' + idx++,
      tag: 'button',
      text: bText || 'Button'
    });
  }

  while ((match = linkRegex.exec(html)) !== null && idx <= 60) {
    var aText = match[2].replace(/<[^>]+>/g, '').trim();
    if (aText) {
      elements.push({
        refId: 'elem_' + idx++,
        tag: 'a',
        text: aText
      });
    }
  }

  return elements;
}
