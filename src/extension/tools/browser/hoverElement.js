// ==========================================
// HOVER BROWSER ELEMENT TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Hover the pointer over an element on the active browser page
export async function* hoverElementTool(args) {
  var selector = args && (args.selector || args.ref) ? String(args.selector || args.ref).trim() : '';
  if (!selector) {
    yield { type: 'error', error: 'Missing required parameter: selector or ref' };
    return;
  }

  yield { type: 'action', action: 'Hovering over element: ' + selector };

  try {
    var result = await bm.hover(selector, {
      ref: args && args.ref,
      pageId: args && args.pageId
    });
    yield {
      type: 'result',
      result: bh.capBrowserResult(result.message)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to hover element: ' + err.message };
  }
}
