// ==========================================
// TEST ENVIRONMENT HELPERS
// ==========================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as toolRegistry from '../../src/extension/tools/toolRegistry.js';
import { registerAllTools } from '../../src/extension/tools/tools.js';

export function noopResolve() {}

export function resolveAfter10(resolve) {
  setTimeout(resolve, 10);
}

export function resolveAfter30(resolve) {
  setTimeout(resolve, 30);
}

export function resolveAfter80(resolve) {
  setTimeout(resolve, 80);
}

// Create isolated temporary workspace folders under os.tmpdir()
export function createTestContext() {
  var rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coderun-test-suite-'));
  var testDir = path.join(rootDir, 'adv_suite');
  var wsRoot = path.join(rootDir, 'ws_sec');
  var mcpConfigDir = path.join(rootDir, 'mcp_config');
  fs.mkdirSync(testDir, { recursive: true });
  fs.mkdirSync(wsRoot, { recursive: true });
  fs.mkdirSync(mcpConfigDir, { recursive: true });
  var hadMcpEnv = Object.prototype.hasOwnProperty.call(process.env, 'CODERUN_MCP_CONFIG_DIR');
  var prevMcpEnv = hadMcpEnv ? process.env.CODERUN_MCP_CONFIG_DIR : '';
  process.env.CODERUN_MCP_CONFIG_DIR = mcpConfigDir;
  return {
    rootDir: rootDir,
    testDir: testDir,
    wsRoot: wsRoot,
    mcpConfigDir: mcpConfigDir,
    _hadMcpEnv: hadMcpEnv,
    _prevMcpEnv: prevMcpEnv
  };
}

// Remove temporary test folders after suite completion
export function cleanupTestContext(ctx) {
  if (ctx) {
    if (ctx._hadMcpEnv) {
      process.env.CODERUN_MCP_CONFIG_DIR = ctx._prevMcpEnv;
    } else if (Object.prototype.hasOwnProperty.call(process.env, 'CODERUN_MCP_CONFIG_DIR')) {
      delete process.env.CODERUN_MCP_CONFIG_DIR;
    }
  }
  if (ctx && ctx.rootDir && fs.existsSync(ctx.rootDir)) {
    try {
      fs.rmSync(ctx.rootDir, { recursive: true, force: true });
    } catch (cleanErr) {
      console.warn('[TEST ENV] Cleanup warning:', cleanErr ? cleanErr.message : cleanErr);
    }
  }
}

// Ensure built-in tools are registered once across modular test suites
export function ensureToolsRegistered() {
  if (typeof toolRegistry.has === 'function' && toolRegistry.has('read_file')) {
    return;
  }
  registerAllTools();
}

// Create a lightweight DOM element mock for VM webview tests
export function createVmMockElement(tagName, className) {
  var children = [];
  var listeners = {};
  function dispatchMockEvent(event) {
    for (var listener of listeners[event.type] || []) listener({ ...event, currentTarget: el });
  }
  var el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    className: className || '',
    dataset: {},
    style: { display: '' },
    value: '',
    textContent: '',
    innerHTML: '',
    scrollTop: 0,
    scrollHeight: 100,
    disabled: false,
    open: false,
    children: children,
    parentNode: null,
    classList: {
      add: function addCls() {},
      remove: function remCls() {},
      toggle: function togCls() {}
    },
    dispatchEvent: dispatchMockEvent,
    addEventListener: function addEv(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    removeEventListener: function remEv() {},
    appendChild: function appChild(child) {
      if (child) {
        child.parentNode = el;
        children.push(child);
      }
      return child;
    },
    removeChild: function remChild(child) {
      var idx = children.indexOf(child);
      if (idx !== -1) children.splice(idx, 1);
      if (child) child.parentNode = null;
    },
    remove: function removeSelf() {
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      }
    },
    insertBefore: function insBefore(child) {
      return el.appendChild(child);
    },
    getAttribute: function getAttr(name) {
      if (name === 'data-val') return el.dataset.val || 'opt';
      return '';
    },
    setAttribute: function setAttr() {},
    focus: function focusEl() {},
    scrollTo: function scrollToEl() {},
    closest: function closestEl() { return null; },
    querySelector: function qSel(sel) {
      if (el._selectorMap && el._selectorMap[sel]) return el._selectorMap[sel];
      for (var ci = 0; ci < children.length; ci++) {
        var ch = children[ci];
        if (ch && ch.className && sel.charAt(0) === '.' && ch.className.indexOf(sel.slice(1)) !== -1) {
          return ch;
        }
      }
      return null;
    },
    querySelectorAll: function qSelAll(sel) {
      if (el._selectorAllMap && el._selectorAllMap[sel]) return el._selectorAllMap[sel];
      var out = [];
      for (var ci = 0; ci < children.length; ci++) {
        var ch = children[ci];
        if (ch && ch.className && sel.charAt(0) === '.' && ch.className.indexOf(sel.slice(1)) !== -1) {
          out.push(ch);
        }
      }
      return out;
    },
    _selectorMap: {},
    _selectorAllMap: {}
  };
  return el;
}
