// ==========================================
// OPEN BROWSER PAGE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Open or attach to a browser page via configured browser backend
export async function* openBrowserPageTool(args) {
  var url = args && args.url ? String(args.url).trim() : '';
  var forceNew = args && args.forceNew ? Boolean(args.forceNew) : false;

  yield { type: 'action', action: 'Connecting to browser page: ' + (url || 'Active shared tab') };

  try {
    var result = await bm.openPage(url, forceNew);
    var backendLabel = result.backend === 'cdp' ? 'separate CodeRun Chromium session' : 'VS Code integrated browser';
    var summaryText = 'Connected to ' + backendLabel + '.\nURL: ' + result.url + '\nTitle: ' + result.title;
    if (result.pageId) {
      summaryText += '\nPage ID: ' + result.pageId;
    }
    if (result.previewOpened === true) {
      summaryText += '\nVS Code Browser Tab: Opened as a separate preview (' + (result.previewCommand || 'workbench.action.browser.open') + '); automation remains in the CDP session.';
    } else if (result.previewOpened === false) {
      summaryText += '\nVS Code Browser Tab: Not opened yet (open or navigate to an http/https/file URL to view it inside VS Code)';
    }
    if (result.summary) {
      summaryText += '\n\nPage Summary:\n' + result.summary;
    }
    yield {
      type: 'result',
      result: bh.capBrowserResult(summaryText)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to open browser page: ' + err.message };
  }
}
