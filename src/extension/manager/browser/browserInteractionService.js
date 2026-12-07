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
  var pId = options.pageId || state.activePageId || (await nl.ensureActivePageId(state.currentUrl));
  var target = bp.resolveNativeTargetOptions(selector, options.ref);
  var params = { element: options.element || ('Click ' + target.selector), selector: target.selector };
  if (pId) params.pageId = pId;
  if (target.ref) params.ref = target.ref;
  if (options.dblClick) params.dblClick = true;
  if (options.button) params.button = options.button;

  var res = await nl.invokeNativeLmTool(nativeClick, params);
  bp.throwOnNativeLocatorFailure(res);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Clicked ' + selector) };
}

export async function typeText(selector, text, options) {
  if (!selector) throw new Error('selector is required');
  options = typeof options === 'boolean' ? { clearFirst: options } : (options || {});
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.typeText(selector, text, options);
  var nativeType = nl.resolveNativeLmTool('typeInPage');
  if (!nativeType) throw nl.createNativeToolUnavailableError('typeInPage');

  var state = bs.getBrowserState();
  var pId = options.pageId || state.activePageId || (await nl.ensureActivePageId(state.currentUrl));
  var target = bp.resolveNativeTargetOptions(selector, options.ref);
  var params = { selector: target.selector, text: text || '' };
  if (pId) params.pageId = pId;
  if (target.ref) params.ref = target.ref;
  if (options.submit) params.submit = true;

  var res = await nl.invokeNativeLmTool(nativeType, params);
  bp.throwOnNativeLocatorFailure(res);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Typed into ' + selector) };
}

export async function hover(selector, options) {
  if (!selector) throw new Error('selector is required');
  options = options || {};
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.hover(selector, options);
  var nativeHover = nl.resolveNativeLmTool('hoverElement');
  if (!nativeHover) throw nl.createNativeToolUnavailableError('hoverElement');

  var state = bs.getBrowserState();
  var pId = options.pageId || state.activePageId || (await nl.ensureActivePageId(state.currentUrl));
  var target = bp.resolveNativeTargetOptions(selector, options.ref);
  var params = { element: options.element || ('Hover ' + target.selector), selector: target.selector };
  if (pId) params.pageId = pId;
  if (target.ref) params.ref = target.ref;

  var res = await nl.invokeNativeLmTool(nativeHover, params);
  bp.throwOnNativeLocatorFailure(res);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Hovered over ' + selector) };
}

export async function drag(sourceSelector, targetSelector, pageId, options) {
  if (!sourceSelector || !targetSelector) throw new Error('sourceSelector and targetSelector are required');
  options = options || {};
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.drag(sourceSelector, targetSelector, pageId);
  var nativeDrag = nl.resolveNativeLmTool('dragElement');
  if (!nativeDrag) throw nl.createNativeToolUnavailableError('dragElement');

  var state = bs.getBrowserState();
  var pId = pageId || state.activePageId || (await nl.ensureActivePageId(state.currentUrl));
  var fromTarget = bp.resolveNativeTargetOptions(sourceSelector, options.fromRef);
  var toTarget = bp.resolveNativeTargetOptions(targetSelector, options.toRef);
  var dragParams = {
    fromElement: options.fromElement || ('Drag ' + fromTarget.selector),
    toElement: options.toElement || ('Drop onto ' + toTarget.selector),
    fromSelector: fromTarget.selector,
    toSelector: toTarget.selector
  };
  if (pId) dragParams.pageId = pId;
  if (fromTarget.ref) dragParams.fromRef = fromTarget.ref;
  if (toTarget.ref) dragParams.toRef = toTarget.ref;

  var res = await nl.invokeNativeLmTool(nativeDrag, dragParams);
  bp.throwOnNativeLocatorFailure(res);
  return { message: res ? bp.capBrowserSnapshotText(res, bp.MAX_BROWSER_SNAPSHOT_CHARS) : ('Dragged to ' + targetSelector) };
}

export async function handleDialogAction(action, promptText, pageId, options) {
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.handleDialogAction(action, promptText, pageId);
  var nativeDialog = nl.resolveNativeLmTool('handleDialog');
  if (!nativeDialog) throw nl.createNativeToolUnavailableError('handleDialog');
  var state = bs.getBrowserState();
  var pId = pageId || state.activePageId || (await nl.ensureActivePageId(state.currentUrl));
  var res = await nl.invokeNativeLmTool(nativeDialog, { pageId: pId || '', action: action || 'accept', promptText: promptText || '' });
  return { status: 200, action: action, message: res };
}

export async function evaluateCode(code, pageId, sessionId, options) {
  if (!code) throw new Error('code is required');
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.evaluateCode(code, pageId, sessionId);
  var nativeEval = nl.resolveNativeLmTool('runPlaywrightCode');
  if (!nativeEval) throw nl.createNativeToolUnavailableError('runPlaywrightCode');
  var state = bs.getBrowserState();
  var pId = pageId || state.activePageId || (await nl.ensureActivePageId(state.currentUrl));
  return { evalResult: await nl.invokeNativeLmTool(nativeEval, { pageId: pId || '', code: code }) };
}

export async function captureScreenshot(fullPage, pageId, sessionId, options) {
  if (!bs.shouldUseVscodeLmBackend(options)) return await cb.captureScreenshot(fullPage, pageId, sessionId);
  var nativeShot = nl.resolveNativeLmTool('screenshotPage');
  if (!nativeShot) throw nl.createNativeToolUnavailableError('screenshotPage');

  var state = bs.getBrowserState();
  var pId = pageId || state.activePageId || (await nl.ensureActivePageId(state.currentUrl));
  var nativeResult = await nl.invokeNativeLmToolResult(nativeShot, { pageId: pId || '', fullPage: Boolean(fullPage) });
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
