// ==========================================
// NAVIGATE BROWSER PAGE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Navigate active browser page to URL or history direction
export async function* navigatePageTool(args) {
  var url = args && args.url ? String(args.url).trim() : '';
  if (!url) {
    yield { type: 'error', error: 'Missing required parameter: url' };
    return;
  }

  yield { type: 'action', action: 'Navigating browser page to: ' + url };

  try {
    var result = await bm.navigate(url, {
      pageId: args && args.pageId,
      type: args && args.type
    });
    var navMsg = 'Navigated ' + (result.backend === 'cdp' ? 'the separate CDP browser session' : 'the VS Code integrated browser') + ' to ' + result.url;
    if (result.backend === 'cdp' && result.previewOpened === true) {
      navMsg += ' (VS Code opened a separate preview via ' + (result.previewCommand || 'workbench.action.browser.open') + ')';
    } else if (result.backend === 'cdp' && result.previewOpened === false) {
      navMsg += ' (VS Code preview unavailable)';
    }
    if (result.backend === 'vscodeLm' && result.summary) {
      navMsg += '\n\nBrowser response:\n' + result.summary;
    }
    yield {
      type: 'result',
      result: bh.capBrowserResult(navMsg)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to navigate page: ' + err.message };
  }
}
