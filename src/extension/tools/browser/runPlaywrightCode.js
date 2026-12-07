// ==========================================
// RUN PLAYWRIGHT CODE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Evaluate Playwright/JS browser automation snippet against the active page
export async function* runPlaywrightCodeTool(args, context) {
  var code = args && args.code ? String(args.code).trim() : '';
  if (!code) {
    yield { type: 'error', error: 'Missing required parameter: code' };
    return;
  }

  yield { type: 'action', action: 'Executing Playwright automation snippet...' };

  try {
    var sessionId = (context && context.sessionId) ? context.sessionId : 'browser';
    var result = await bm.evaluateCode(code, args && args.pageId, sessionId);
    var evalText = result.evalResult === undefined
      ? 'undefined (completed with no return value)'
      : (typeof result.evalResult === 'string' ? result.evalResult : JSON.stringify(result.evalResult, null, 2));
    yield {
      type: 'result',
      result: bh.capBrowserResult(evalText)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to execute Playwright code: ' + err.message };
  }
}
