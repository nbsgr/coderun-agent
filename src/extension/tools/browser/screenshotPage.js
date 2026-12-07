// ==========================================
// SCREENSHOT BROWSER PAGE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';

// Capture viewport or full-page screenshot of current browser tab
export async function* screenshotPageTool(args, context) {
  var fullPage = args && args.fullPage ? Boolean(args.fullPage) : false;
  var pageId = args && args.pageId ? String(args.pageId).trim() : null;

  yield { type: 'action', action: 'Capturing screenshot of browser page...' };

  try {
    var sessionId = (context && context.sessionId) ? context.sessionId : 'browser';
    var shot = await bm.captureScreenshot(fullPage, pageId, sessionId);
    yield {
      type: 'result',
      result: 'Screenshot captured successfully.\nFile: ' + shot.filePath + '\nMarkdown: ![Browser Screenshot](' + shot.filePath + ')',
      media: {
        type: 'image',
        filePath: shot.filePath,
        filename: shot.filename,
        url: null
      }
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to capture screenshot: ' + err.message };
  }
}
