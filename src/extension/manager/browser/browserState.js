// browserState.js
// Manages shared VS Code browser state flags, backend mode config, and disposal.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as cb from '../cdpBrowserManager.js';

// ==========================================
// BROWSER STATE & BACKEND MODE SELECTION
// ==========================================

var state = {
  activePageId: null,
  currentUrl: '',
  currentPageTitle: '',
  isPageLoaded: false,
  recentConsoleLogs: [],
  lastPreviewUrl: '',
  lastPreviewCommand: ''
};

export function getBrowserState() {
  return state;
}

export function getBrowserBackendMode(options) {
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

export function shouldUseVscodeLmBackend(options) {
  return getBrowserBackendMode(options) === 'vscodeLm';
}

export function isHeadlessBrowserMode(options) {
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
  return cb.getActivePageId() || state.activePageId;
}

export function setActivePageId(id) {
  state.activePageId = id || null;
}

export function getCurrentUrl() {
  return cb.getCurrentUrl() || state.currentUrl;
}

export function isBrowserOpen() {
  if (!shouldUseVscodeLmBackend()) {
    return cb.isBrowserOpen();
  }
  return Boolean(state.activePageId && state.isPageLoaded && state.currentUrl);
}

export async function dispose() {
  state.lastPreviewUrl = '';
  state.lastPreviewCommand = '';
  state.activePageId = null;
  state.currentUrl = '';
  state.currentPageTitle = '';
  state.isPageLoaded = false;
  await cb.disposeBrowser();
}
