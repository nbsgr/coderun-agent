// browserInteractionService.js
// Handles click, type, hover, drag, dialogs, Playwright eval, and screenshots across backends.
// Pure functions, traditional function declarations only.

import * as path from 'node:path';
import * as os from 'node:os';
import * as cb from '../cdpBrowserManager.js';
import * as mm from '../../media/mediaManager.js';
import * as bs from './browserState.js';
import * as bp from './browserSnapshotParser.js';
import * as nl from './nativeLmClient.js';

// ==========================================
// DOM INTERACTION, EVAL & SCREENSHOTS
// ==========================================

export async function click(selector, options) {
  if (!selector) throw new Error('selector is required');
  options = options || {};
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.click(selector, options);
  var nativeClick = nl.resolveNativeLmTool('clickElement');
  if (!nativeClick) throw nl.createNativeToolUnavailableError('clickElement');

  var state = bs.getBrowserState();
  var target = bp.resolveNativeTargetOptions(selector, options.ref);
  async function invokeClick(pId) {
    var params = { element: options.element || ('Click ' + target.selector), selector: target.selector };
    if (pId) params.pageId = pId;
    if (target.ref) params.ref = target.ref;
    if (options.dblClick) params.dblClick = true;
    if (options.button) params.button = options.button;
    var out = await nl.invokeNativeLmTool(nativeClick, params);
    bp.throwOnNativeLocatorFailure(out);
    return out;
  }
  var res = await nl.invokeWithLivePageId(options.pageId, state.currentUrl, invokeClick);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Clicked ' + selector) };
}

export async function typeText(selector, text, options) {
  if (!selector) throw new Error('selector is required');
  options = typeof options === 'boolean' ? { clearFirst: options } : (options || {});
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.typeText(selector, text, options);
  var nativeType = nl.resolveNativeLmTool('typeInPage');
  if (!nativeType) throw nl.createNativeToolUnavailableError('typeInPage');

  var state = bs.getBrowserState();
  var target = bp.resolveNativeTargetOptions(selector, options.ref);
  async function invokeType(pId) {
    var params = { selector: target.selector, text: text || '', clearFirst: options.clearFirst !== false };
    if (pId) params.pageId = pId;
    if (target.ref) params.ref = target.ref;
    if (options.submit) params.submit = true;
    var out = await nl.invokeNativeLmTool(nativeType, params);
    bp.throwOnNativeLocatorFailure(out);
    return out;
  }
  var res = await nl.invokeWithLivePageId(options.pageId, state.currentUrl, invokeType);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Typed into ' + selector) };
}

export async function hover(selector, options) {
  if (!selector) throw new Error('selector is required');
  options = options || {};
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.hover(selector, options);
  var nativeHover = nl.resolveNativeLmTool('hoverElement');
  if (!nativeHover) throw nl.createNativeToolUnavailableError('hoverElement');

  var state = bs.getBrowserState();
  var target = bp.resolveNativeTargetOptions(selector, options.ref);
  async function invokeHover(pId) {
    var params = { element: options.element || ('Hover ' + target.selector), selector: target.selector };
    if (pId) params.pageId = pId;
    if (target.ref) params.ref = target.ref;
    var out = await nl.invokeNativeLmTool(nativeHover, params);
    bp.throwOnNativeLocatorFailure(out);
    return out;
  }
  var res = await nl.invokeWithLivePageId(options.pageId, state.currentUrl, invokeHover);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Hovered over ' + selector) };
}

export async function drag(sourceSelector, targetSelector, pageId, options) {
  if (!sourceSelector || !targetSelector) throw new Error('sourceSelector and targetSelector are required');
  options = options || {};
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.drag(sourceSelector, targetSelector, pageId);
  var nativeDrag = nl.resolveNativeLmTool('dragElement');
  if (!nativeDrag) throw nl.createNativeToolUnavailableError('dragElement');

  var state = bs.getBrowserState();
  var fromTarget = bp.resolveNativeTargetOptions(sourceSelector, options.fromRef);
  var toTarget = bp.resolveNativeTargetOptions(targetSelector, options.toRef);
  async function invokeDrag(pId) {
    var dragParams = {
      fromElement: options.fromElement || ('Drag ' + fromTarget.selector),
      toElement: options.toElement || ('Drop onto ' + toTarget.selector),
      fromSelector: fromTarget.selector,
      toSelector: toTarget.selector
    };
    if (pId) dragParams.pageId = pId;
    if (fromTarget.ref) dragParams.fromRef = fromTarget.ref;
    if (toTarget.ref) dragParams.toRef = toTarget.ref;
    var out = await nl.invokeNativeLmTool(nativeDrag, dragParams);
    bp.throwOnNativeLocatorFailure(out);
    return out;
  }
  var res = await nl.invokeWithLivePageId(pageId, state.currentUrl, invokeDrag);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Dragged to ' + targetSelector) };
}

export async function handleDialogAction(action, promptText, pageId, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!bs.shouldUseVscodeLmBackend(opts)) return await cb.handleDialogAction(action, promptText, pageId);
  var nativeDialog = nl.resolveNativeLmTool('handleDialog');
  if (!nativeDialog) throw nl.createNativeToolUnavailableError('handleDialog');
  var state = bs.getBrowserState();
  var acceptModalBool = (typeof opts.acceptModal === 'boolean')
    ? opts.acceptModal
    : (String(action || 'accept').trim().toLowerCase() !== 'dismiss');
  async function invokeDialog(pId) {
    var dialogParams = { acceptModal: acceptModalBool };
    if (promptText !== undefined && promptText !== null && String(promptText) !== '') {
      dialogParams.promptText = String(promptText);
    }
    if (Array.isArray(opts.selectFiles) && opts.selectFiles.length > 0) {
      dialogParams.selectFiles = opts.selectFiles;
    }
    if (pId) dialogParams.pageId = pId;
    return await nl.invokeNativeLmTool(nativeDialog, dialogParams);
  }
  var res = await nl.invokeWithLivePageId(pageId, state.currentUrl, invokeDialog);
  return { status: 200, action: acceptModalBool ? 'accept' : 'dismiss', message: res };
}

export async function evaluateCode(code, pageId, sessionId, options) {
  if (!code) throw new Error('code is required');
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.evaluateCode(code, pageId, sessionId);
  var nativeEval = nl.resolveNativeLmTool('runPlaywrightCode');
  if (!nativeEval) throw nl.createNativeToolUnavailableError('runPlaywrightCode');
  var state = bs.getBrowserState();
  async function invokeEval(pId) {
    var evalParams = { code: code };
    if (pId) evalParams.pageId = pId;
    return await nl.invokeNativeLmTool(nativeEval, evalParams);
  }
  return { evalResult: await nl.invokeWithLivePageId(pageId, state.currentUrl, invokeEval) };
}

// Build Playwright/DOM script that selects a dropdown option and reads back the confirmed state
function buildSelectOptionScript(targetSelector, targetRef, targetValue, targetLabel) {
  return 'return await (async function selectOptionOnPage() {\n' +
    '  var sel = ' + JSON.stringify(targetSelector || '') + ';\n' +
    '  var refAttr = ' + JSON.stringify(targetRef || '') + ';\n' +
    '  var val = ' + JSON.stringify(targetValue || '') + ';\n' +
    '  var lbl = ' + JSON.stringify(targetLabel || '') + ';\n' +
    '  function domSelectAndVerify(el, wantVal, wantLbl) {\n' +
    '    if (!el || String(el.tagName || "").toUpperCase() !== "SELECT") {\n' +
    '      return { ok: false, error: "Target is not a <select> element: " + sel };\n' +
    '    }\n' +
    '    var opts = el.options || [];\n' +
    '    var matchedIdx = -1;\n' +
    '    var wValLow = String(wantVal || "").toLowerCase();\n' +
    '    var wLblLow = String(wantLbl || "").toLowerCase();\n' +
    '    for (var i = 0; i < opts.length; i++) {\n' +
    '      var oVal = String(opts[i].value || "");\n' +
    '      var oTxt = String(opts[i].textContent || "").trim();\n' +
    '      if ((wantVal && oVal === wantVal) || (wantLbl && oTxt === wantLbl)) { matchedIdx = i; break; }\n' +
    '    }\n' +
    '    if (matchedIdx === -1) {\n' +
    '      for (var j = 0; j < opts.length; j++) {\n' +
    '        var oValL = String(opts[j].value || "").toLowerCase();\n' +
    '        var oTxtL = String(opts[j].textContent || "").trim().toLowerCase();\n' +
    '        if ((wValLow && (oValL === wValLow || oTxtL === wValLow)) || (wLblLow && (oTxtL === wLblLow || oValL === wLblLow))) { matchedIdx = j; break; }\n' +
    '      }\n' +
    '    }\n' +
    '    if (matchedIdx === -1) {\n' +
    '      return { ok: false, error: "Matching <option> not found for value=" + wantVal + " label=" + wantLbl };\n' +
    '    }\n' +
    '    var chosenVal = opts[matchedIdx].value;\n' +
    '    el.selectedIndex = matchedIdx;\n' +
    '    el.value = chosenVal;\n' +
    '    el.dispatchEvent(new Event("input", { bubbles: true }));\n' +
    '    el.dispatchEvent(new Event("change", { bubbles: true }));\n' +
    '    var selOpt = el.options[el.selectedIndex];\n' +
    '    return { ok: el.value === chosenVal, value: el.value, label: selOpt ? String(selOpt.textContent || "").trim() : "" };\n' +
    '  }\n' +
    '  if (typeof page !== "undefined" && typeof page.locator === "function") {\n' +
    '    var loc = page.locator(sel).first();\n' +
    '    var matchedOption = await loc.evaluate(function findOpt(el, p) {\n' +
    '      if (!el || String(el.tagName || "").toUpperCase() !== "SELECT") return { ok: false, error: "Element is not a <select>" };\n' +
    '      var opts = el.options || [];\n' +
    '      var wv = String(p.val || "").toLowerCase();\n' +
    '      var wl = String(p.lbl || "").toLowerCase();\n' +
    '      for (var i = 0; i < opts.length; i++) {\n' +
    '        if ((p.val && opts[i].value === p.val) || (p.lbl && String(opts[i].textContent || "").trim() === p.lbl)) return { ok: true, targetValue: opts[i].value };\n' +
    '      }\n' +
    '      for (var j = 0; j < opts.length; j++) {\n' +
    '        var ov = String(opts[j].value || "").toLowerCase();\n' +
    '        var ot = String(opts[j].textContent || "").trim().toLowerCase();\n' +
    '        if ((wv && (ov === wv || ot === wv)) || (wl && (ot === wl || ov === wl))) return { ok: true, targetValue: opts[j].value };\n' +
    '      }\n' +
    '      return { ok: false, error: "No matching option in <select>" };\n' +
    '    }, { val: val, lbl: lbl });\n' +
    '    if (!matchedOption || !matchedOption.ok) return JSON.stringify(matchedOption || { ok: false, error: "Failed to resolve <select>" });\n' +
    '    await loc.selectOption(matchedOption.targetValue);\n' +
    '    var readBack = await loc.evaluate(function verifySel(el, expectedVal) {\n' +
    '      var selOpt = el.options && el.options[el.selectedIndex];\n' +
    '      return { ok: el.value === expectedVal, value: el.value, label: selOpt ? String(selOpt.textContent || "").trim() : "" };\n' +
    '    }, matchedOption.targetValue);\n' +
    '    return JSON.stringify(readBack);\n' +
    '  }\n' +
    '  if (typeof page !== "undefined" && typeof page.evaluate === "function") {\n' +
    '    var cdpOut = await page.evaluate(function runCdpSelect(p) {\n' +
    '      var el = null;\n' +
    '      try { el = document.querySelector(p.sel); } catch (e) { el = null; }\n' +
    '      if (!el && p.refAttr) el = document.querySelector(\'[data-aria-ref="\' + p.refAttr + \'"]\');\n' +
    '      if (!el || String(el.tagName || "").toUpperCase() !== "SELECT") return JSON.stringify({ ok: false, error: "Select element not found: " + p.sel });\n' +
    '      var opts = el.options || [];\n' +
    '      var idx = -1;\n' +
    '      var wv = String(p.val || "").toLowerCase();\n' +
    '      var wl = String(p.lbl || "").toLowerCase();\n' +
    '      for (var i = 0; i < opts.length; i++) {\n' +
    '        if ((p.val && opts[i].value === p.val) || (p.lbl && String(opts[i].textContent || "").trim() === p.lbl)) { idx = i; break; }\n' +
    '      }\n' +
    '      if (idx === -1) {\n' +
    '        for (var j = 0; j < opts.length; j++) {\n' +
    '          var ov = String(opts[j].value || "").toLowerCase();\n' +
    '          var ot = String(opts[j].textContent || "").trim().toLowerCase();\n' +
    '          if ((wv && (ov === wv || ot === wv)) || (wl && (ot === wl || ov === wl))) { idx = j; break; }\n' +
    '        }\n' +
    '      }\n' +
    '      if (idx === -1) return JSON.stringify({ ok: false, error: "Matching option not found in " + p.sel });\n' +
    '      var chosen = opts[idx].value;\n' +
    '      el.selectedIndex = idx;\n' +
    '      el.value = chosen;\n' +
    '      el.dispatchEvent(new Event("input", { bubbles: true }));\n' +
    '      el.dispatchEvent(new Event("change", { bubbles: true }));\n' +
    '      return JSON.stringify({ ok: el.value === chosen, value: el.value, label: String(opts[idx].textContent || "").trim() });\n' +
    '    }, { sel: sel, refAttr: refAttr, val: val, lbl: lbl });\n' +
    '    return typeof cdpOut === "string" ? cdpOut : JSON.stringify(cdpOut);\n' +
    '  }\n' +
    '  if (typeof document !== "undefined") {\n' +
    '    return JSON.stringify(domSelectAndVerify(document.querySelector(sel), val, lbl));\n' +
    '  }\n' +
    '  return JSON.stringify({ ok: false, error: "No Playwright page or DOM context available." });\n' +
    '})();';
}

// Parse JSON confirmation payload from runPlaywrightCode (handling quoted/escaped wrappers) or CDP evaluation text
function parseVerifiedSelectResult(rawEval) {
  if (!rawEval) return null;
  if (typeof rawEval === 'object') return rawEval;
  var text = String(rawEval).trim();
  if (!text) return null;

  // Unwrap Playwright JSON-encoded string results such as: Result: "{\"ok\":true,\"value\":\"b\"}"
  var quotedMatch = text.match(/Result:\s*("(?:\\.|[^"\\])*")/) || text.match(/^("(?:\\.|[^"\\])*")/);
  if (quotedMatch && quotedMatch[1]) {
    try {
      var decoded = JSON.parse(quotedMatch[1]);
      if (typeof decoded === 'string') {
        text = decoded.trim();
      } else if (decoded && typeof decoded === 'object') {
        return decoded;
      }
    } catch (qErr) {
      console.debug('[CODERUN BROWSER] selectOption quoted unwrap fallback:', qErr ? qErr.message : qErr);
    }
  }

  var firstBrace = text.indexOf('{');
  var lastBrace = text.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  var slice = text.slice(firstBrace, lastBrace + 1);
  try {
    return JSON.parse(slice);
  } catch (parseErr) {
    if (slice.indexOf('\\"') !== -1) {
      try {
        var unescaped = slice.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        return JSON.parse(unescaped);
      } catch (unescErr) {
        console.debug('[CODERUN BROWSER] selectOption unescape fallback:', unescErr ? unescErr.message : unescErr);
      }
    }
    console.debug('[CODERUN BROWSER] selectOption verify parse fallback:', parseErr ? parseErr.message : parseErr);
    return null;
  }
}

export async function selectDropdownOption(selector, selectOpts, pageId, options) {
  selectOpts = selectOpts || {};
  var target = bp.resolveNativeTargetOptions(selector, selectOpts.ref);
  if (!target.selector) throw new Error('selector or ref is required');
  var targetValue = selectOpts.value ? String(selectOpts.value) : '';
  var targetLabel = selectOpts.label ? String(selectOpts.label) : '';
  var code = buildSelectOptionScript(target.selector, target.ref, targetValue, targetLabel);
  var evalOut = await evaluateCode(code, pageId || selectOpts.pageId, selectOpts.sessionId || 'browser', options);
  var rawResult = evalOut && evalOut.evalResult;
  bp.throwOnNativeLocatorFailure(rawResult);

  var verified = parseVerifiedSelectResult(rawResult);
  if (!verified || !verified.ok) {
    var failReason = (verified && verified.error) ? verified.error : ('selectOption did not verify change (raw result: ' + String(rawResult) + ')');
    throw new Error(failReason);
  }
  return {
    status: 200,
    selectedValue: verified.value,
    selectedLabel: verified.label || verified.value,
    message: 'Verified selected value="' + verified.value + '" (label="' + (verified.label || verified.value) + '") in ' + target.selector,
    evalResult: rawResult
  };
}

export async function captureScreenshot(fullPage, pageId, sessionId, options) {
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.captureScreenshot(fullPage, pageId, sessionId);
  var nativeShot = nl.resolveNativeLmTool('screenshotPage');
  if (!nativeShot) throw nl.createNativeToolUnavailableError('screenshotPage');

  var state = bs.getBrowserState();
  async function invokeScreenshot(pId) {
    var shotParams = { fullPage: Boolean(fullPage) };
    if (pId) shotParams.pageId = pId;
    return await nl.invokeNativeLmToolResult(nativeShot, shotParams);
  }
  var nativeResult = await nl.invokeWithLivePageId(pageId, state.currentUrl, invokeScreenshot);
  var imageData = bp.getToolResultImageData(nativeResult);
  if (imageData) {
    var savedImage = await mm.saveMediaFromDataOrUrl(null, sessionId || 'browser', imageData.dataUri, imageData.extension);
    if (!savedImage || !savedImage.filePath) {
      var fallbackStoragePath = path.join(os.tmpdir(), 'coderun-agent', 'media');
      if (!mm.getDefaultMediaStoragePath()) mm.setDefaultMediaStoragePath(fallbackStoragePath);
      savedImage = await mm.saveMediaFromDataOrUrl(fallbackStoragePath, sessionId || 'browser', imageData.dataUri, imageData.extension);
    }
    if (!savedImage || !savedImage.filePath) throw new Error('Could not save the image returned by the VS Code browser screenshot tool.');
    return {
      status: 200,
      filePath: savedImage.filePath,
      filename: savedImage.filename,
      url: state.currentUrl,
      message: 'Screenshot captured via native VS Code browser: ' + savedImage.filePath
    };
  }
  var resultText = bp.extractTextFromToolResult(nativeResult);
  var screenshotPath = bp.getScreenshotFilePath(resultText);
  if (screenshotPath) {
    return {
      status: 200,
      filePath: screenshotPath,
      filename: path.basename(screenshotPath),
      url: state.currentUrl,
      message: 'Screenshot captured via native VS Code browser: ' + screenshotPath
    };
  }
  throw new Error('VS Code screenshot returned neither image data nor a valid image file path.');
}
