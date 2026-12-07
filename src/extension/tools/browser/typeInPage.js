// ==========================================
// TYPE IN BROWSER PAGE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Type text into a browser input element by selector or ref
export async function* typeInPageTool(args) {
  var selector = args && (args.selector || args.ref) ? String(args.selector || args.ref).trim() : '';
  var text = args && args.text !== undefined ? String(args.text) : '';
  if (!selector) {
    yield { type: 'error', error: 'Missing required parameter: selector or ref' };
    return;
  }

  yield { type: 'action', action: 'Typing into element: ' + selector };

  try {
    var result = await bm.typeText(selector, text, {
      ref: args && args.ref,
      pageId: args && args.pageId,
      clearFirst: args && args.clearFirst !== undefined ? Boolean(args.clearFirst) : true,
      submit: args && args.submit
    });
    yield {
      type: 'result',
      result: bh.capBrowserResult(result.message)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to type in page: ' + err.message };
  }
}
