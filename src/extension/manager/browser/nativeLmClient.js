// nativeLmClient.js
// Resolves and invokes VS Code built-in Language Model browser tools and discovers shared tabs.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as bs from './browserState.js';
import * as bp from './browserSnapshotParser.js';

// ==========================================
// NATIVE VS CODE LM BROWSER TOOLS CLIENT
// ==========================================

var TOOL_NAME_CANDIDATES = {
  listBrowserPages: ['list_browser_pages', 'browser/listBrowserPages', 'listBrowserPages', 'browser_listBrowserPages'],
  openBrowserPage: ['open_browser_page', 'browser/openBrowserPage', 'openBrowserPage', 'browser_openBrowserPage'],
  readPage: ['read_page', 'browser/readPage', 'readPage', 'browser_readPage'],
  screenshotPage: ['screenshot_page', 'browser/screenshotPage', 'screenshotPage', 'browser_screenshotPage'],
  clickElement: ['click_element', 'browser/clickElement', 'clickElement', 'browser_clickElement'],
  typeInPage: ['type_in_page', 'browser/typeInPage', 'typeInPage', 'browser_typeInPage'],
  navigatePage: ['navigate_page', 'browser/navigatePage', 'navigatePage', 'browser_navigatePage'],
  hoverElement: ['hover_element', 'browser/hoverElement', 'hoverElement', 'browser_hoverElement'],
  dragElement: ['drag_element', 'browser/dragElement', 'dragElement', 'browser_dragElement'],
  handleDialog: ['handle_dialog', 'browser/handleDialog', 'handleDialog', 'browser_handleDialog'],
  runPlaywrightCode: ['run_playwright_code', 'browser/runPlaywrightCode', 'runPlaywrightCode', 'browser_runPlaywrightCode']
};

export function listAvailableLmTools() {
  if (!vscode || !vscode.lm || !Array.isArray(vscode.lm.tools)) return [];
  var list = [];
  for (var i = 0; i < vscode.lm.tools.length; i++) {
    list.push(vscode.lm.tools[i].name);
  }
  return list;
}

export function resolveNativeLmTool(canonicalName) {
  if (!vscode || !vscode.lm || !Array.isArray(vscode.lm.tools)) return null;
  var candidates = (TOOL_NAME_CANDIDATES[canonicalName] ? TOOL_NAME_CANDIDATES[canonicalName].slice() : []).concat([canonicalName]);

  for (var i = 0; i < vscode.lm.tools.length; i++) {
    var toolItem = vscode.lm.tools[i];
    var tName = (toolItem && toolItem.name) || '';
    var tRef = (toolItem && toolItem.toolReferenceName) || '';
    var tId = (toolItem && toolItem.id) || '';
    for (var j = 0; j < candidates.length; j++) {
      var cand = candidates[j];
      var lowerCand = cand.toLowerCase();
      if (tName === cand || tRef === cand || tId === cand) return tName || tId;
      if (tName.toLowerCase() === lowerCand || tRef.toLowerCase() === lowerCand || tId.toLowerCase() === lowerCand) return tName || tId;
      if (tName.endsWith('/' + cand) || tName.endsWith('_' + cand)) return tName;
    }
  }

  var lower = canonicalName.toLowerCase();
  for (var k = 0; k < vscode.lm.tools.length; k++) {
    var checkItem = vscode.lm.tools[k];
    if (((checkItem && checkItem.name) || '').toLowerCase().includes(lower)) return checkItem.name;
  }
  return null;
}

export async function invokeNativeLmToolResult(resolvedToolName, parameters) {
  if (!vscode || !vscode.lm || typeof vscode.lm.invokeTool !== 'function') {
    throw new Error('vscode.lm.invokeTool is not available');
  }
  var cancelSource = new vscode.CancellationTokenSource();
  var timeoutTimer = setTimeout(function onTimeout() {
    cancelSource.cancel();
  }, 20000);
  try {
    return await vscode.lm.invokeTool(resolvedToolName, { input: parameters || {} }, cancelSource.token);
  } finally {
    clearTimeout(timeoutTimer);
    if (typeof cancelSource.dispose === 'function') cancelSource.dispose();
  }
}

export async function invokeNativeLmTool(resolvedToolName, parameters) {
  return bp.extractTextFromToolResult(await invokeNativeLmToolResult(resolvedToolName, parameters));
}

export function createNativeToolUnavailableError(toolName) {
  return new Error(
    'VS Code integrated browser tool "' + toolName +
    '" is unavailable. Ensure VS Code browser tools are enabled. To use an existing tab, select "Share with Agent" in its toolbar and confirm; CodeRun cannot grant that permission automatically. Set coderun.browserBackend to "cdp" only if you want a separate browser session.'
  );
}

export function findActiveSharedBrowserTab() {
  if (!vscode || !vscode.window || !vscode.window.tabGroups) return null;
  try {
    var groups = vscode.window.tabGroups.all || [];
    for (var gi = 0; gi < groups.length; gi++) {
      var tabs = groups[gi].tabs || [];
      for (var ti = 0; ti < tabs.length; ti++) {
        var tab = tabs[ti];
        var label = tab.label || '';
        if (label.includes('Browser') || label.includes('Simple Browser')) {
          return { label: label, isActive: tab.isActive, tab: tab };
        }
      }
    }
  } catch (err) {
    console.debug('[CODERUN BROWSER] Could not inspect VS Code tabs:', err ? err.message : err);
  }
  return null;
}

export async function listSharedBrowserPages() {
  var nativeList = resolveNativeLmTool('listBrowserPages');
  if (!nativeList) {
    return { supported: false, pages: [], activeEntry: null, rawText: '', hasUnshared: false, noPagesOpen: false };
  }
  var listOutput = await invokeNativeLmTool(nativeList, {});
  var rawText = String(listOutput || '').trim();
  var pages = bp.parseSharedBrowserListEntries(rawText);
  var activeEntry = bp.parseSharedBrowserListEntry(rawText);
  var noPagesOpen = /no browser pages are currently open/i.test(rawText);
  var hasUnshared = /no browser pages are currently shared|open but not shared/i.test(rawText);
  return {
    supported: true,
    pages: pages,
    activeEntry: activeEntry,
    rawText: rawText,
    hasUnshared: hasUnshared,
    noPagesOpen: noPagesOpen
  };
}

export async function discoverActiveSharedBrowserEntry() {
  var listing = await listSharedBrowserPages();
  if (!listing.supported) return null;
  if (listing.activeEntry && listing.activeEntry.id) return listing.activeEntry;
  if (listing.noPagesOpen) {
    throw new Error('No VS Code integrated browser tabs are currently open. Provide a URL to openBrowserPage to open one.');
  }
  if (listing.hasUnshared) {
    throw new Error('No VS Code browser tab is currently shared with the agent. Click "Share with Agent" on the browser tab toolbar (or provide a URL to openBrowserPage).');
  }
  throw new Error('VS Code did not list any shared browser page IDs. Provide a URL to openBrowserPage or share the tab with Agent.');
}

export function clearActivePageIfStale(failedPageId) {
  var state = bs.getBrowserState();
  if (!state.activePageId) return false;
  if (!failedPageId || state.activePageId === failedPageId) {
    state.activePageId = null;
    state.isPageLoaded = false;
    return true;
  }
  return false;
}

export async function ensureActivePageId(targetUrl) {
  var state = bs.getBrowserState();
  if (state.activePageId) return state.activePageId;

  var nativeList = resolveNativeLmTool('listBrowserPages');
  if (nativeList) {
    try {
      var discovered = await discoverActiveSharedBrowserEntry();
      if (discovered && discovered.id) {
        state.activePageId = discovered.id;
        state.currentUrl = discovered.url || targetUrl || state.currentUrl;
        state.currentPageTitle = discovered.title || ('Integrated Browser (' + discovered.id + ')');
        state.isPageLoaded = true;
        return state.activePageId;
      }
    } catch (listErr) {
      throw new Error('Could not access the VS Code browser page: ' + bp.normalizeReadPageError(listErr));
    }
  }

  var nativeTool = resolveNativeLmTool('readPage');
  if (!nativeTool) throw createNativeToolUnavailableError('readPage');

  try {
    var output = await invokeNativeLmTool(nativeTool, {});
    var extractedId = bp.extractPageId(output);
    if (!extractedId) throw new Error('The VS Code browser tool did not return a page ID.');
    state.activePageId = extractedId;
    state.currentUrl = bp.extractSummaryField(output, 'URL') || targetUrl || state.currentUrl;
    state.currentPageTitle = bp.extractSummaryField(output, 'Page Title') || ('Integrated Browser (' + extractedId + ')');
    state.isPageLoaded = true;
    return state.activePageId;
  } catch (err) {
    throw new Error('Could not access the VS Code browser page: ' + bp.normalizeReadPageError(err));
  }
}

export async function invokeWithLivePageId(explicitPageId, targetUrl, invokeFn, opts) {
  var state = bs.getBrowserState();
  var o = opts || {};
  var hasList = Boolean(resolveNativeLmTool('listBrowserPages'));
  var shouldDiscoverUpfront = o.discoverUpfront !== false || hasList;
  var pId = explicitPageId || state.activePageId || (shouldDiscoverUpfront ? await ensureActivePageId(targetUrl) : '');
  try {
    return await invokeFn(pId);
  } catch (err) {
    if (!bp.isPageNotFoundError(err) || !hasList) {
      throw err;
    }
    clearActivePageIfStale(pId);
    var recoveredId = await ensureActivePageId(targetUrl);
    if (!recoveredId || recoveredId === pId) {
      throw err;
    }
    return await invokeFn(recoveredId);
  }
}
