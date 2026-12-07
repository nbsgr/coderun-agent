// ==========================================
// CLICK BROWSER ELEMENT TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Click an element on the active browser page by selector or accessibility ref
export async function* clickElementTool(args) {
  var selector = args && (args.selector || args.ref) ? String(args.selector || args.ref).trim() : '';
  if (!selector) {
    yield { type: 'error', error: 'Missing required parameter: selector or ref' };
    return;
  }

  yield { type: 'action', action: 'Clicking element: ' + selector };

  try {
    var result = await bm.click(selector, {
      element: args && args.element,
      ref: args && args.ref,
      pageId: args && args.pageId,
      dblClick: args && args.dblClick,
      button: args && args.button
    });
    yield {
      type: 'result',
      result: bh.capBrowserResult(result.message)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to click element: ' + err.message };
  }
}
