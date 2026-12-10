// ==========================================
// DRAGGABLE CHAT SIDEBAR RESIZER
// ==========================================

import * as cs from './conversationStore.js';
import * as ds from './dashboardState.js';

export var MIN_SIDEBAR_WIDTH = 230;
var DEFAULT_MAX_SIDEBAR_WIDTH = 580;
var MIN_MAIN_PANEL_WIDTH = 200;
export var NARROW_OVERLAY_MAX_WIDTH = 520;
var SIDEBAR_WIDTH_STORAGE_KEY = 'coderun_sidebar_width';
var _isResizingSidebar = false;
var _lastResizeEndedAt = 0;

export function isSidebarResizeActiveOrRecent() {
  return _isResizingSidebar || (_lastResizeEndedAt > 0 && (Date.now() - _lastResizeEndedAt) < 250);
}

// Clamp desired width between current 230px floor and available layout space
export function clampSidebarWidth(requestedWidth, layoutEl) {
  var numeric = Math.round(Number(requestedWidth));
  if (!Number.isFinite(numeric) || numeric < MIN_SIDEBAR_WIDTH) {
    return MIN_SIDEBAR_WIDTH;
  }

  var containerWidth = 0;
  if (layoutEl && typeof layoutEl.getBoundingClientRect === 'function') {
    containerWidth = Number(layoutEl.getBoundingClientRect().width) || 0;
  }
  if (!containerWidth && typeof window !== 'undefined' && typeof window.innerWidth === 'number') {
    containerWidth = window.innerWidth;
  }

  var maxAllowed = DEFAULT_MAX_SIDEBAR_WIDTH;
  if (containerWidth > 0) {
    if (containerWidth <= NARROW_OVERLAY_MAX_WIDTH) {
      maxAllowed = Math.max(MIN_SIDEBAR_WIDTH, Math.floor(containerWidth - 16));
    } else {
      maxAllowed = Math.max(MIN_SIDEBAR_WIDTH, Math.min(DEFAULT_MAX_SIDEBAR_WIDTH, Math.floor(containerWidth - MIN_MAIN_PANEL_WIDTH)));
    }
  }
  return Math.min(maxAllowed, numeric);
}

function applySidebarWidth(sidebarEl, widthPx) {
  var clamped = clampSidebarWidth(widthPx, sidebarEl ? sidebarEl.parentElement : null);
  ds.state.sidebarWidth = clamped;
  if (sidebarEl && sidebarEl.style && typeof sidebarEl.style.setProperty === 'function') {
    sidebarEl.style.setProperty('--cr-sidebar-width', clamped + 'px');
  }
  return clamped;
}

function persistSidebarWidth(widthPx) {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(widthPx));
    }
  } catch (storageErr) {
    console.debug('[SIDEBAR RESIZE] localStorage persist skipped:', storageErr ? storageErr.message : storageErr);
  }
  cs.saveStateToVscode();
}

// Initialize persisted sidebar width and attach pointer drag + double-click reset handlers
export function initSidebarResizer(sidebarEl, resizerEl) {
  if (!sidebarEl) return;

  var initialWidth = applySidebarWidth(sidebarEl, ds.state.sidebarWidth || MIN_SIDEBAR_WIDTH);
  if (!resizerEl) return initialWidth;

  var dragStartX = 0;
  var dragStartWidth = initialWidth;
  var prevBodyCursor = '';

  function handleWindowMouseMove(moveEvent) {
    if (!moveEvent) return;
    var deltaX = moveEvent.clientX - dragStartX;
    applySidebarWidth(sidebarEl, dragStartWidth + deltaX);
  }

  function handleWindowMouseUp() {
    window.removeEventListener('mousemove', handleWindowMouseMove);
    window.removeEventListener('mouseup', handleWindowMouseUp);
    _isResizingSidebar = false;
    _lastResizeEndedAt = Date.now();
    if (sidebarEl.classList) sidebarEl.classList.remove('resizing');
    if (resizerEl.classList) resizerEl.classList.remove('active');
    if (typeof document !== 'undefined' && document.body && document.body.style) {
      document.body.style.cursor = prevBodyCursor;
    }
    persistSidebarWidth(ds.state.sidebarWidth || MIN_SIDEBAR_WIDTH);
  }

  function handleResizerMouseDown(downEvent) {
    if (!downEvent || downEvent.button !== 0) return;
    if (sidebarEl.classList && sidebarEl.classList.contains('closed')) return;
    downEvent.preventDefault();
    _isResizingSidebar = true;

    var measuredWidth = 0;
    if (typeof sidebarEl.getBoundingClientRect === 'function') {
      measuredWidth = sidebarEl.getBoundingClientRect().width;
    }
    dragStartX = downEvent.clientX;
    dragStartWidth = measuredWidth >= MIN_SIDEBAR_WIDTH ? measuredWidth : (ds.state.sidebarWidth || MIN_SIDEBAR_WIDTH);

    if (sidebarEl.classList) sidebarEl.classList.add('resizing');
    if (resizerEl.classList) resizerEl.classList.add('active');
    if (typeof document !== 'undefined' && document.body && document.body.style) {
      prevBodyCursor = document.body.style.cursor || '';
      document.body.style.cursor = 'col-resize';
    }

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
  }

  function handleResizerDoubleClick() {
    var resetWidth = applySidebarWidth(sidebarEl, MIN_SIDEBAR_WIDTH);
    persistSidebarWidth(resetWidth);
  }

  resizerEl.addEventListener('mousedown', handleResizerMouseDown);
  resizerEl.addEventListener('dblclick', handleResizerDoubleClick);
  return initialWidth;
}
