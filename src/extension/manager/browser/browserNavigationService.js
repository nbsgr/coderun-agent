// browserNavigationService.js
// Handles opening browser tabs, navigating pages, preview commands, and reading page snapshots.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as cb from '../cdpBrowserManager.js';
import * as bs from './browserState.js';
import * as bp from './browserSnapshotParser.js';
import * as nl from './nativeLmClient.js';
import * as hf from './browserHttpFallback.js';

// ==========================================
// BROWSER NAVIGATION & PAGE READING
// ==========================================

export async function openVscodeBrowserPreview(targetUrl, options) {
  options = options || {};
  var state = bs.getBrowserState();
  var rawUrl = targetUrl ? String(targetUrl).trim() : '';
  if (!rawUrl || rawUrl === 'about:blank' || !cb.isAllowedBrowserUrl(rawUrl)) return { previewOpened: false, skipped: true };
  if (!vscode || !vscode.commands || typeof vscode.commands.executeCommand !== 'function') return { previewOpened: false, skipped: false };

  if (!options.force && state.lastPreviewUrl === rawUrl && nl.findActiveSharedBrowserTab()) {
    return {
      previewOpened: true,
      reused: true,
      command: state.lastPreviewCommand || 'workbench.action.browser.open',
      url: rawUrl
    };
  }

  try {
    await vscode.commands.executeCommand('workbench.action.browser.open', rawUrl);
    state.lastPreviewUrl = rawUrl;
    state.lastPreviewCommand = 'workbench.action.browser.open';
    return { previewOpened: true, command: 'workbench.action.browser.open', url: rawUrl };
  } catch (primaryErr) {
    console.debug('[CODERUN BROWSER] workbench.action.browser.open fallback:', primaryErr ? primaryErr.message : primaryErr);
  }

  try {
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      await vscode.commands.executeCommand('simpleBrowser.show', rawUrl);
      state.lastPreviewUrl = rawUrl;
      state.lastPreviewCommand = 'simpleBrowser.show';
      return { previewOpened: true, command: 'simpleBrowser.show', url: rawUrl };
    }
    if (rawUrl.startsWith('file://') && vscode.Uri && typeof vscode.Uri.parse === 'function') {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(rawUrl));
      state.lastPreviewUrl = rawUrl;
      state.lastPreviewCommand = 'vscode.open';
      return { previewOpened: true, command: 'vscode.open', url: rawUrl };
    }
  } catch (fallbackErr) {
    console.warn('[CODERUN BROWSER] Could not open VS Code browser preview:', fallbackErr ? fallbackErr.message : fallbackErr);
    return { previewOpened: false, error: fallbackErr ? fallbackErr.message : String(fallbackErr) };
  }
  return { previewOpened: false, skipped: false };
}

export async function listPages(options) {
  options = options || {};
  var state = bs.getBrowserState();
  if (!bs.shouldUseVscodeLmBackend(options)) {
    return await cb.listPages(options);
  }

  var nativeList = nl.resolveNativeLmTool('listBrowserPages');
  if (nativeList) {
    var listing = await nl.listSharedBrowserPages();
    var pages = listing.pages || [];
    var selected = listing.activeEntry;
    for (var page of pages) {
      if (page.id && page.id === state.activePageId) {
        selected = page;
        break;
      }
    }
    if (selected?.id) {
      state.activePageId = selected.id;
      state.currentUrl = selected.url || '';
      state.currentPageTitle = selected.title || '';
      state.isPageLoaded = true;
    } else {
      nl.clearActivePageIfStale(state.activePageId);
      state.currentUrl = '';
      state.currentPageTitle = '';
      state.isPageLoaded = false;
    }
    return {
      backend: 'vscodeLm',
      pages: pages,
      activePageId: state.activePageId || (listing.activeEntry ? listing.activeEntry.id : null),
      hasUnshared: listing.hasUnshared,
      noPagesOpen: listing.noPagesOpen,
      rawText: listing.rawText
    };
  }

  var fallbackTab = nl.findActiveSharedBrowserTab();
  var fallbackPages = [];
  if (state.activePageId || state.currentUrl) {
    fallbackPages.push({
      id: state.activePageId || 'active',
      title: state.currentPageTitle || (fallbackTab && fallbackTab.label) || 'Integrated Browser',
      url: state.currentUrl || 'about:blank',
      isActive: true,
      isVisible: true
    });
  }
  return {
    backend: 'vscodeLm',
    pages: fallbackPages,
    activePageId: state.activePageId || null,
    hasUnshared: Boolean(fallbackTab && !fallbackPages.length),
    noPagesOpen: !fallbackTab && fallbackPages.length === 0,
    rawText: fallbackTab ? ('Active VS Code browser tab: ' + fallbackTab.label) : ''
  };
}

export async function openPage(url, forceNew, options) {
  options = options || {};
  var state = bs.getBrowserState();
  var requestedUrl = url ? String(url).trim() : '';
  var shouldForceNew = Boolean(forceNew);
  state.recentConsoleLogs = [];

  if (!bs.shouldUseVscodeLmBackend(options)) {
    var cdpRes = await cb.openPage(requestedUrl || state.currentUrl, shouldForceNew, { headless: bs.isHeadlessBrowserMode(options) });
    state.currentUrl = cdpRes.url || requestedUrl || 'about:blank';
    state.currentPageTitle = cdpRes.title || state.currentUrl;
    state.isPageLoaded = true;
    var openPreview = await openVscodeBrowserPreview(state.currentUrl, { force: shouldForceNew });
    cdpRes.previewOpened = Boolean(openPreview && openPreview.previewOpened);
    if (openPreview && openPreview.command) cdpRes.previewCommand = openPreview.command;
    cdpRes.backend = 'cdp';
    return cdpRes;
  }

  if (!shouldForceNew && state.activePageId &&
      (!requestedUrl || bp.normalizeBrowserUrlForComparison(requestedUrl) === bp.normalizeBrowserUrlForComparison(state.currentUrl))) {
    var canReuseCached = true;
    if (nl.resolveNativeLmTool('listBrowserPages')) {
      try {
        var liveCheck = await nl.listSharedBrowserPages();
        var liveMatch = false;
        for (var lci = 0; lci < liveCheck.pages.length; lci++) {
          if (liveCheck.pages[lci] && liveCheck.pages[lci].id === state.activePageId) {
            liveMatch = true;
            break;
          }
        }
        if (!liveMatch) {
          nl.clearActivePageIfStale(state.activePageId);
          canReuseCached = false;
        }
      } catch (verifyErr) {
        console.debug('[CODERUN BROWSER] Cached page verification fallback:', bp.normalizeReadPageError(verifyErr));
      }
    }
    if (canReuseCached) {
      return {
        status: 200,
        url: state.currentUrl,
        title: state.currentPageTitle || state.currentUrl,
        pageId: state.activePageId,
        backend: 'vscodeLm',
        message: 'Reusing the active VS Code integrated browser page.'
      };
    }
  }

  if (!requestedUrl) {
    var nativeRead = nl.resolveNativeLmTool('readPage');
    var nativeList = nl.resolveNativeLmTool('listBrowserPages');

    if (nativeList) {
      var sharedEntry;
      try {
        sharedEntry = await nl.discoverActiveSharedBrowserEntry();
      } catch (listConnectErr) {
        throw new Error('Could not connect to the active VS Code browser tab. ' + bp.normalizeReadPageError(listConnectErr));
      }
      if (sharedEntry && sharedEntry.id) {
        state.activePageId = sharedEntry.id;
        state.currentUrl = sharedEntry.url || state.currentUrl;
        state.currentPageTitle = sharedEntry.title || 'Shared VS Code browser tab';
        state.isPageLoaded = true;
        var discoveredSummary = '';
        if (nativeRead) {
          try {
            discoveredSummary = await nl.invokeNativeLmTool(nativeRead, { pageId: state.activePageId });
          } catch (readDiscoveredErr) {
            console.warn('[CODERUN BROWSER] Connected to shared tab but initial read_page failed:', bp.normalizeReadPageError(readDiscoveredErr));
          }
        }
        if (discoveredSummary && discoveredSummary.trim()) {
          state.currentUrl = bp.extractSummaryField(discoveredSummary, 'URL') || state.currentUrl;
          state.currentPageTitle = bp.extractSummaryField(discoveredSummary, 'Page Title') || state.currentPageTitle;
        } else {
          discoveredSummary = 'Page Title: ' + state.currentPageTitle + '\nURL: ' + (state.currentUrl || 'about:blank') + '\nPage ID: ' + state.activePageId;
        }
        return {
          status: 200,
          url: state.currentUrl || 'about:blank',
          title: state.currentPageTitle,
          pageId: state.activePageId,
          backend: 'vscodeLm',
          summary: bp.capBrowserSnapshotText(discoveredSummary, bp.MAX_BROWSER_SNAPSHOT_CHARS),
          message: 'Connected to the existing VS Code browser tab.'
        };
      }
    }

    if (!nativeRead) throw nl.createNativeToolUnavailableError('readPage');
    var activeSummary;
    try {
      activeSummary = await nl.invokeNativeLmTool(nativeRead, {});
    } catch (readErr) {
      throw new Error('Could not connect to the active VS Code browser tab. Share it with the agent and confirm the prompt, or provide a URL to open. Details: ' + bp.normalizeReadPageError(readErr));
    }
    if (!activeSummary || !activeSummary.trim()) {
      throw new Error('VS Code did not return a shared browser page. Share the tab using "Share with Agent", or provide a URL to open.');
    }
    var extractedActiveId = bp.extractPageId(activeSummary);
    if (!extractedActiveId && !bp.hasPageSummaryContent(activeSummary)) {
      throw new Error('VS Code did not return a page ID for the active tab. Verify that the tab is shared with the agent.');
    }
    state.activePageId = extractedActiveId || null;
    state.currentUrl = bp.extractSummaryField(activeSummary, 'URL') || state.currentUrl;
    state.currentPageTitle = bp.extractSummaryField(activeSummary, 'Page Title') || 'Shared VS Code browser tab';
    state.isPageLoaded = true;
    return {
      status: 200,
      url: state.currentUrl || 'about:blank',
      title: state.currentPageTitle,
      pageId: state.activePageId,
      backend: 'vscodeLm',
      summary: bp.capBrowserSnapshotText(activeSummary, bp.MAX_BROWSER_SNAPSHOT_CHARS),
      message: 'Connected to the existing VS Code browser tab.'
    };
  }

  if (!cb.isAllowedBrowserUrl(requestedUrl)) throw new Error('Disallowed browser URL scheme: ' + requestedUrl);
  var nativeOpen = nl.resolveNativeLmTool('openBrowserPage');
  if (!nativeOpen) throw nl.createNativeToolUnavailableError('openBrowserPage');

  try {
    var lmRes = await nl.invokeNativeLmTool(nativeOpen, { url: requestedUrl, forceNew: shouldForceNew });
    if (bp.isUnsharedPromptDeclinedText(lmRes)) {
      throw new Error('VS Code declined or skipped sharing the existing browser tab. Click "Share with Agent" in the browser tab toolbar, then retry.');
    }
    var parsedId = bp.extractPageId(lmRes);
    var listMatch = bp.parseSharedBrowserListEntry(lmRes);
    if (!lmRes || !lmRes.trim() || (!parsedId && !bp.hasPageSummaryContent(lmRes))) {
      throw new Error('VS Code did not return a page ID for the opened browser page.');
    }
    state.activePageId = parsedId || null;
    var finalOpenSummary = lmRes;
    if (listMatch && parsedId) {
      var readAfterOpen = nl.resolveNativeLmTool('readPage');
      if (readAfterOpen) {
        try {
          var liveOpenSnapshot = await nl.invokeNativeLmTool(readAfterOpen, { pageId: parsedId });
          if (liveOpenSnapshot && liveOpenSnapshot.trim()) finalOpenSummary = liveOpenSnapshot;
        } catch (attachReadErr) {
          console.debug('[CODERUN BROWSER] Reused open page snapshot fallback:', bp.normalizeReadPageError(attachReadErr));
        }
      }
    }
    state.isPageLoaded = true;
    state.currentPageTitle = bp.extractSummaryField(finalOpenSummary, 'Page Title') || (listMatch && listMatch.title) || requestedUrl;
    state.currentUrl = bp.extractSummaryField(finalOpenSummary, 'URL') || (listMatch && listMatch.url) || requestedUrl;
    return {
      status: 200,
      url: state.currentUrl,
      title: state.currentPageTitle,
      pageId: state.activePageId,
      backend: 'vscodeLm',
      summary: bp.capBrowserSnapshotText(finalOpenSummary, bp.MAX_BROWSER_SNAPSHOT_CHARS),
      message: 'Connected to VS Code integrated browser page via native tool (' + nativeOpen + ').'
    };
  } catch (e) {
    throw new Error('Failed to connect to the VS Code integrated browser: ' + (e ? e.message : e));
  }
}

export async function navigate(url, options) {
  options = options || {};
  var state = bs.getBrowserState();
  if (!bs.shouldUseVscodeLmBackend(options)) {
    var cdpNav = await cb.navigate(url, options);
    state.currentUrl = cdpNav.url || url;
    state.currentPageTitle = cdpNav.title || state.currentPageTitle;
    var navPreview = await openVscodeBrowserPreview(state.currentUrl);
    cdpNav.previewOpened = Boolean(navPreview && navPreview.previewOpened);
    if (navPreview && navPreview.command) cdpNav.previewCommand = navPreview.command;
    cdpNav.backend = 'cdp';
    return cdpNav;
  }

  if (url && (!options.type || options.type === 'url') && !cb.isAllowedBrowserUrl(url)) {
    throw new Error('Disallowed browser URL scheme: ' + url);
  }
  var nativeNav = nl.resolveNativeLmTool('navigatePage');
  if (!nativeNav) throw nl.createNativeToolUnavailableError('navigatePage');

  try {
    var usedPageId = options.pageId || state.activePageId || '';
    async function invokeNativeNav(pId) {
      usedPageId = pId || usedPageId;
      var params = { type: options.type || 'url', url: url };
      if (pId) params.pageId = pId;
      return await nl.invokeNativeLmToolResult(nativeNav, params);
    }
    var res;
    try {
      res = await nl.invokeWithLivePageId(options.pageId, url, invokeNativeNav, { discoverUpfront: false });
    } catch (navErr) {
      if ((!options.type || options.type === 'url') && url &&
          /Could not access the VS Code browser page/i.test(navErr ? navErr.message : '')) {
        return await openPage(url, false, options);
      }
      throw navErr;
    }
    var resultText = bp.extractTextFromToolResult(res);
    var resultObject = res && typeof res === 'object' ? res : {};
    var parsedId = bp.extractPageId(resultText) || resultObject.pageId || resultObject.page_id || null;
    if (parsedId) state.activePageId = String(parsedId);
    else if (usedPageId) state.activePageId = usedPageId;

    state.currentUrl = resultObject.url || bp.extractSummaryField(resultText, 'URL') || url;
    state.currentPageTitle = resultObject.title || resultObject.pageTitle ||
      bp.extractSummaryField(resultText, 'Page Title') || bp.extractSummaryField(resultText, 'Title') || state.currentPageTitle;
    state.isPageLoaded = true;
    var summary = resultText || resultObject.summary || resultObject.snapshot || resultObject.bodyText || resultObject.text || '';
    if (!summary && (state.currentPageTitle || state.currentUrl || state.activePageId)) {
      summary = 'Page Title: ' + (state.currentPageTitle || 'Unknown') +
        '\nURL: ' + (state.currentUrl || 'Unknown') +
        (state.activePageId ? '\nPage ID: ' + state.activePageId : '');
    }
    summary = bp.capBrowserSnapshotText(summary, bp.MAX_BROWSER_SNAPSHOT_CHARS);
    return { status: 200, url: state.currentUrl, title: state.currentPageTitle, pageId: state.activePageId, result: summary, summary: summary, backend: 'vscodeLm' };
  } catch (e) {
    throw new Error('Failed to navigate the VS Code browser page: ' + (e ? e.message : String(e)));
  }
}

export async function readPageContent(pageId, includeConsole, maxElements, options) {
  var state = bs.getBrowserState();
  if (typeof pageId === 'boolean') {
    options = maxElements;
    maxElements = includeConsole;
    includeConsole = pageId;
    pageId = null;
  }

  if (!bs.shouldUseVscodeLmBackend(options)) {
    if (cb.isBrowserOpen() || cb.getActivePageId()) {
      var cdpData = await cb.readPageContent(pageId, includeConsole, maxElements);
      cdpData.backend = 'cdp';
      return cdpData;
    }
    if (!state.currentUrl) {
      return {
        title: state.currentPageTitle || 'Integrated Browser',
        url: 'about:blank',
        pageId: null,
        elements: [],
        bodyText: 'Shared browser tab active. Inspecting page elements...',
        backend: 'unavailable',
        consoleLogs: state.recentConsoleLogs.slice(-20)
      };
    }
  }

  if (bs.shouldUseVscodeLmBackend(options)) {
    var nativeRead = nl.resolveNativeLmTool('readPage');
    if (!nativeRead) throw nl.createNativeToolUnavailableError('readPage');
    var attemptedPageId = pageId || state.activePageId || '';
    var nativeOutput;
    try {
      async function invokeNativeRead(targetPageId) {
        attemptedPageId = targetPageId || attemptedPageId;
        return await nl.invokeNativeLmTool(nativeRead, targetPageId ? { pageId: targetPageId } : {});
      }
      nativeOutput = await nl.invokeWithLivePageId(pageId, state.currentUrl, invokeNativeRead, { discoverUpfront: false });
    } catch (readErr) {
      throw new Error('Failed to read VS Code browser page: ' + bp.normalizeReadPageError(readErr));
    }
    if (!nativeOutput || !nativeOutput.trim()) {
      throw new Error('VS Code browser read returned no page content; verify that the tab is shared with the agent.');
    }
    var parsedId = bp.extractPageId(nativeOutput);
    if (parsedId) state.activePageId = parsedId;
    else if (pageId || state.activePageId || attemptedPageId) state.activePageId = pageId || state.activePageId || attemptedPageId;
    var observedUrl = bp.extractSummaryField(nativeOutput, 'URL');
    var observedTitle = bp.extractSummaryField(nativeOutput, 'Page Title');
    state.currentUrl = observedUrl || state.currentUrl;
    state.currentPageTitle = observedTitle || state.currentPageTitle || 'Integrated Browser';
    state.isPageLoaded = true;
    return {
      title: state.currentPageTitle,
      url: state.currentUrl || 'about:blank',
      pageId: state.activePageId || pageId || null,
      elements: [],
      bodyText: bp.capBrowserSnapshotText(nativeOutput, bp.MAX_BROWSER_SNAPSHOT_CHARS),
      observedUrl,
      observedTitle,
      truncated: nativeOutput.length > bp.MAX_BROWSER_SNAPSHOT_CHARS,
      backend: 'vscodeLm',
      consoleLogs: state.recentConsoleLogs.slice(-20)
    };
  }

  var activeTabInfo = nl.findActiveSharedBrowserTab();
  if (activeTabInfo) state.currentPageTitle = activeTabInfo.label;
  if (!state.currentUrl) {
    return { title: state.currentPageTitle || 'Integrated Browser', url: 'about:blank', pageId: null, elements: [], bodyText: 'Shared browser tab active. Inspecting page elements...', consoleLogs: state.recentConsoleLogs.slice(-20) };
  }
  try {
    var pageRes = await hf.fetchPageDirectly(state.currentUrl);
    if (pageRes && pageRes.body) {
      var rawHtml = pageRes.body;
      var titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      var cleanText = rawHtml
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .substring(0, 2000);
      return {
        title: titleMatch ? titleMatch[1].trim() : (state.currentPageTitle || state.currentUrl),
        url: state.currentUrl,
        pageId: state.activePageId,
        elements: hf.parseInteractiveElementsFromHtml(rawHtml),
        backend: 'http',
        bodyText: cleanText || ('Loaded HTML from ' + state.currentUrl),
        consoleLogs: state.recentConsoleLogs.slice(-20)
      };
    }
  } catch (fetchErr) {
    console.warn('[CODERUN BROWSER] Direct fetch notice:', fetchErr ? fetchErr.message : fetchErr);
  }
  return { title: state.currentPageTitle || 'Integrated Browser', url: state.currentUrl || 'about:blank', pageId: state.activePageId, elements: [], bodyText: 'Shared browser tab active. Inspecting page elements...', consoleLogs: state.recentConsoleLogs.slice(-20) };
}
