// cdpDomOperations.js
// Executes element resolution, mouse/keyboard interactions, and sandboxed VM code evaluation via CDP.
// Pure functions, traditional function declarations only.

import vm from 'vm';
import * as cs from './cdpState.js';
import * as cp from './cdpProtocol.js';
import * as pm from './cdpPageManager.js';

// ==========================================
// CDP ELEMENT INTERACTION & SANDBOXED EVAL
// ==========================================

export function buildElementResolutionExpression(selector, ref) {
  var selJson = JSON.stringify(selector || '');
  var refJson = JSON.stringify(ref || '');
  return '(function(){' +
    'var sel=' + selJson + ',ref=' + refJson + ';' +
    'function findEl(){' +
      'if(ref){var cleanRef=String(ref).replace(/^aria-ref=/,"");var r=document.querySelector("[data-coderun-ref=\\""+cleanRef+"\\"]");if(r)return r;}' +
      'if(sel){' +
        'if(sel.indexOf("aria-ref=")===0||sel.indexOf("elem_")===0){var c=sel.replace(/^aria-ref=/,"");var r2=document.querySelector("[data-coderun-ref=\\""+c+"\\"]");if(r2)return r2;}' +
        'try{var q=document.querySelector(sel);if(q)return q;}catch(_e){}' +
        'var lower=sel.toLowerCase();' +
        'var cands=document.querySelectorAll("a,button,input,select,textarea,[role=button],[role=link]");' +
        'for(var i=0;i<cands.length;i++){var t=(cands[i].innerText||cands[i].value||cands[i].getAttribute("aria-label")||cands[i].getAttribute("placeholder")||"").trim().toLowerCase();if(t&&t.indexOf(lower)!==-1)return cands[i];}' +
      '}' +
      'return null;' +
    '}' +
    'var el=findEl();' +
    'if(!el)return JSON.stringify({found:false});' +
    'el.scrollIntoView({block:"center",inline:"center"});' +
    'var rect=el.getBoundingClientRect();' +
    'if(!rect||rect.width<=0||rect.height<=0)return JSON.stringify({found:false,invisible:true});' +
    'return JSON.stringify({found:true,tag:el.tagName.toLowerCase(),x:rect.left+rect.width/2,y:rect.top+rect.height/2,width:rect.width,height:rect.height});' +
  '})()';
}

export async function click(selector, options) {
  if (!selector && !(options && options.ref)) {
    throw new Error('selector or ref is required');
  }
  options = options || {};
  var pageState = cs.getPageStateOrThrow(options.pageId);
  var evalRes = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(selector, options.ref),
    returnByValue: true
  }, 6000);

  var box = evalRes && evalRes.result && evalRes.result.value ? cs.safeJsonParse(evalRes.result.value, { found: false }) : { found: false };
  if (!box.found) {
    throw new Error('Element not found: ' + (selector || options.ref));
  }

  var btn = options.button || 'left';
  var clickCount = options.dblClick ? 2 : 1;
  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  for (var ci = 1; ci <= clickCount; ci++) {
    await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: box.x,
      y: box.y,
      button: btn,
      clickCount: ci
    });
    await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: box.x,
      y: box.y,
      button: btn,
      clickCount: ci
    });
  }
  await cs.sleep(120);
  return { message: 'Clicked ' + (selector || options.ref) };
}

export async function typeText(selector, text, options) {
  if (!selector && !(options && options.ref)) {
    throw new Error('selector or ref is required');
  }
  options = options || {};
  if (typeof options === 'boolean') {
    options = { clearFirst: options };
  }
  var pageState = cs.getPageStateOrThrow(options.pageId);
  var shouldClear = options.clearFirst !== false;
  var valueText = text !== undefined && text !== null ? String(text) : '';

  var evalRes = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(selector, options.ref),
    returnByValue: true
  }, 6000);
  var box = evalRes && evalRes.result && evalRes.result.value ? cs.safeJsonParse(evalRes.result.value, { found: false }) : { found: false };
  if (!box.found) {
    throw new Error('Input element not found: ' + (selector || options.ref));
  }

  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });

  if (shouldClear) {
    var clearExpr = '(function(){' +
      'var el=document.activeElement;' +
      'if(el&&"value"in el){el.value="";el.dispatchEvent(new Event("input",{bubbles:true}));}' +
    '})()';
    await cp.sendCdpCommand(pageState, 'Runtime.evaluate', { expression: clearExpr, returnByValue: true });
  }

  if (valueText) {
    await cp.sendCdpCommand(pageState, 'Input.insertText', { text: valueText });
  }

  if (options.submit) {
    await cp.sendCdpCommand(pageState, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await cp.sendCdpCommand(pageState, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }

  return { message: 'Typed into ' + (selector || options.ref) };
}

export async function hover(selector, options) {
  if (!selector && !(options && options.ref)) {
    throw new Error('selector or ref is required');
  }
  options = options || {};
  var pageState = cs.getPageStateOrThrow(options.pageId);
  var evalRes = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(selector, options.ref),
    returnByValue: true
  }, 6000);
  var box = evalRes && evalRes.result && evalRes.result.value ? cs.safeJsonParse(evalRes.result.value, { found: false }) : { found: false };
  if (!box.found) {
    throw new Error('Element not found for hover: ' + (selector || options.ref));
  }
  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  return { message: 'Hovered over ' + (selector || options.ref) };
}

export async function drag(sourceSelector, targetSelector, pageId) {
  if (!sourceSelector || !targetSelector) {
    throw new Error('sourceSelector and targetSelector are required');
  }
  var pageState = cs.getPageStateOrThrow(pageId);
  var srcEval = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(sourceSelector, ''),
    returnByValue: true
  }, 6000);
  var dstEval = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(targetSelector, ''),
    returnByValue: true
  }, 6000);

  var srcBox = srcEval && srcEval.result && srcEval.result.value ? cs.safeJsonParse(srcEval.result.value, { found: false }) : { found: false };
  var dstBox = dstEval && dstEval.result && dstEval.result.value ? cs.safeJsonParse(dstEval.result.value, { found: false }) : { found: false };
  if (!srcBox.found || !dstBox.found) {
    throw new Error('Drag source or target element not found.');
  }

  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: srcBox.x, y: srcBox.y });
  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: srcBox.x, y: srcBox.y, button: 'left', clickCount: 1 });
  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: dstBox.x, y: dstBox.y });
  await cp.sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: dstBox.x, y: dstBox.y, button: 'left', clickCount: 1 });
  return { message: 'Dragged ' + sourceSelector + ' to ' + targetSelector };
}

export async function evaluateCode(code, pageId, sessionId) {
  if (!code || typeof code !== 'string') throw new Error('code is required');
  var pageState = cs.getPageStateOrThrow(pageId);

  async function dispatchPageRpc(op) {
    var m = op && op.method;
    var a = (op && Array.isArray(op.args)) ? op.args : [];
    if (m === 'goto') return await pm.navigate(a[0], { pageId: pageState.id });
    if (m === 'click') return await click(a[0], Object.assign({ pageId: pageState.id }, (a[1] && typeof a[1] === 'object') ? a[1] : {}));
    if (m === 'fill') return await typeText(a[0], a[1], { pageId: pageState.id, clearFirst: true });
    if (m === 'type') return await typeText(a[0], a[1], Object.assign({ pageId: pageState.id, clearFirst: false }, (a[2] && typeof a[2] === 'object') ? a[2] : {}));
    if (m === 'hover') return await hover(a[0], { pageId: pageState.id });
    if (m === 'title') {
      var rt = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'document.title || ""', returnByValue: true });
      return rt && rt.result ? rt.result.value : '';
    }
    if (m === 'url') {
      return pageState.url || '';
    }
    if (m === 'content') {
      var rc = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'document.documentElement.outerHTML', returnByValue: true });
      return rc && rc.result ? rc.result.value : '';
    }
    if (m === 'evaluate') {
      var fnOrStr = a[0];
      var expr = typeof fnOrStr === 'string' ? fnOrStr : String(fnOrStr || '');
      if (a[1] !== undefined && a[0]) {
        expr = '(' + expr + ')(' + JSON.stringify(a[1]) + ')';
      }
      var re = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      return re && re.result ? re.result.value : undefined;
    }
    if (m === 'waitForSelector') {
      var sel = a[0];
      var opts = (a[1] && typeof a[1] === 'object') ? a[1] : {};
      var parsedTimeout = opts.timeout !== undefined ? Number(opts.timeout) : NaN;
      var maxWait = Number.isFinite(parsedTimeout) ? Math.min(Math.max(parsedTimeout, 100), 30000) : 5000;
      var t0 = Date.now();
      while (Date.now() - t0 < maxWait) {
        var chk = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', {
          expression: buildElementResolutionExpression(sel, ''),
          returnByValue: true
        });
        var box = { found: false };
        try {
          if (chk && chk.result && chk.result.value) box = JSON.parse(chk.result.value);
        } catch (parseErr) {
          console.debug('[CDP] Element check parse fallback:', parseErr ? parseErr.message : parseErr);
        }
        if (box.found) return true;
        await cs.sleep(150);
      }
      throw new Error('Timeout waiting for selector: ' + sel);
    }
    if (m === 'screenshot') {
      return await pm.captureScreenshot(Boolean(a[0] && a[0].fullPage), pageState.id, sessionId);
    }
    if (m === 'selectOption') {
      // Load lazily to avoid a cycle through the browser backend selector.
      var bi = await import('./browserInteractionService.js');
      var choice = a[1] && typeof a[1] === 'object' ? a[1] : { value: a[1] };
      var selected = await bi.selectDropdownOption(a[0], choice, pageState.id, { backend: 'cdp' });
      return [selected.selectedValue];
    }
    throw new Error('Unsupported page method: ' + m);
  }

  function hostDispatch(opJson, vmResolve, vmReject) {
    try {
      var op = JSON.parse(String(opJson || '{}'));
      dispatchPageRpc(op).then(function onRpcDone(resVal) {
        var serialized = resVal === undefined ? 'null' : JSON.stringify(resVal);
        vmResolve(serialized === undefined ? 'null' : serialized);
      }, function onRpcErr(err) {
        vmReject(String(err ? (err.message || err) : 'Playwright call failed'));
      });
    } catch (parseErr) {
      vmReject(String(parseErr ? parseErr.message : parseErr));
    }
  }

  var sandbox = vm.createContext({
    __hostDispatch: hostDispatch,
    __scriptSource: code
  }, {
    codeGeneration: { strings: false, wasm: false }
  });

  var vmBootstrap =
    'var __dispatch = globalThis.__hostDispatch;\n' +
    'var __code = globalThis.__scriptSource;\n' +
    'delete globalThis.__hostDispatch;\n' +
    'delete globalThis.__scriptSource;\n' +
    'function __call(method, args) {\n' +
    '  return new Promise(function __vmPromise(resolve, reject) {\n' +
    '    __dispatch(JSON.stringify({ method: method, args: args }), function __onOk(jsonStr) {\n' +
    '      try { resolve(JSON.parse(jsonStr)); } catch (e) { resolve(undefined); }\n' +
    '    }, function __onFail(msg) {\n' +
    '      reject(new Error(String(msg || "Playwright operation failed")));\n' +
    '    });\n' +
    '  });\n' +
    '}\n' +
    'var page = {\n' +
    '  goto: function gotoPage(u) { return __call("goto", [u]); },\n' +
    '  click: function clickSel(sel, opts) { return __call("click", [sel, opts || {}]); },\n' +
    '  fill: function fillSel(sel, val) { return __call("fill", [sel, val]); },\n' +
    '  type: function typeSel(sel, val, opts) { return __call("type", [sel, val, opts || {}]); },\n' +
    '  selectOption: function selectOption(sel, option) { return __call("selectOption", [sel, option]); },\n' +
    '  hover: function hoverSel(sel) { return __call("hover", [sel]); },\n' +
    '  title: function getTitle() { return __call("title", []); },\n' +
    '  url: function getUrl() { return __call("url", []); },\n' +
    '  content: function getContent() { return __call("content", []); },\n' +
    '  evaluate: function evalInPage(fnOrStr, arg) { return __call("evaluate", [typeof fnOrStr === "function" ? fnOrStr.toString() : String(fnOrStr || ""), arg]); },\n' +
    '  waitForSelector: function waitForSel(sel, opts) { return __call("waitForSelector", [sel, opts || {}]); },\n' +
    '  screenshot: function takeShot(opts) { return __call("screenshot", [opts || {}]); }\n' +
    '};\n' +
    'Promise.resolve().then(function __execUserCode() {\n' +
    '  return (async function __userSnippet(page) {\n' + code + '\n  })(page);\n' +
    '});';

  var outPromise = vm.runInContext(vmBootstrap, sandbox, { timeout: 15000 });
  var timer;
  function onVmTimeout(_, reject) {
    function onVmTimeElapsed() {
      reject(new Error('runPlaywrightCode execution timed out after 30s'));
    }
    timer = setTimeout(onVmTimeElapsed, 30000);
  }
  try {
    var out = await Promise.race([
      outPromise,
      new Promise(onVmTimeout)
    ]);
  } finally {
    clearTimeout(timer);
  }
  return { evalResult: out !== undefined ? out : 'Executed Playwright snippet successfully.' };
}
