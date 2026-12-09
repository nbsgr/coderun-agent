// ==========================================
// SELECT OPTION BROWSER PAGE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';

// Select an option in a <select> dropdown element on the active VS Code integrated browser page
export async function* selectOptionTool(args, context) {
  var selector = args && args.selector ? String(args.selector).trim() : '';
  var ref = args && args.ref ? String(args.ref).trim() : '';
  var value = args && args.value !== undefined && args.value !== null ? String(args.value) : '';
  var label = args && args.label !== undefined && args.label !== null ? String(args.label) : '';
  var pageId = args && args.pageId ? String(args.pageId).trim() : '';

  if ((!selector && !ref) || (!value && !label)) {
    yield {
      type: 'error',
      error: 'selectOption requires a selector (or ref) and a value or label to select.'
    };
    return;
  }

  yield { type: 'action', action: 'Selecting option in ' + (selector || ('ref=' + ref)) + '...' };

  try {
    var targetSelector = selector || ('[aria-ref="' + ref + '"]');
    var sessionId = (context && context.sessionId) ? context.sessionId : 'browser';
    var res = await bm.selectDropdownOption(targetSelector, {
      value: value,
      label: label,
      pageId: pageId,
      sessionId: sessionId
    });
    yield {
      type: 'result',
      result: (res && res.message) ? res.message : ('Selected option in ' + targetSelector)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to select option: ' + err.message };
  }
}
