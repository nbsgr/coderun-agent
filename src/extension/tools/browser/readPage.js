// ==========================================
// READ BROWSER PAGE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';
import * as ba from '../../manager/browser/evaluateBrowserAssertion.js';

// Read DOM, interactive elements, accessibility tree, and console logs from browser page
export async function* readPageTool(args) {
  var pageId = args && args.pageId ? String(args.pageId).trim() : null;
  var includeConsole = args && args.includeConsole !== undefined ? Boolean(args.includeConsole) : true;
  var maxElements = args && args.maxElements ? Number(args.maxElements) : 50;

  yield { type: 'action', action: 'Reading browser page DOM and live state...' };

  try {
    ba.validateAssertions(args?.assertions);
    var data = await bm.readPageContent(pageId, includeConsole, maxElements);
    var assertion = args?.assertions ? ba.evaluate(data, args.assertions) : null;
    var summary = ba.describe(data, assertion) + 'Page Title: ' + data.title + '\nURL: ' + data.url + '\n';
    if (data.backend) {
      summary += 'Backend: ' + (data.backend === 'cdp' ? 'separate CDP browser session' : data.backend === 'vscodeLm' ? 'VS Code integrated browser' : data.backend) + '\n';
    }
    if (data.pageId) {
      summary += 'Page ID: ' + data.pageId + '\n';
    }
    summary += '\n';

    if (data.bodyText) {
      summary += 'Content / Accessibility Tree:\n' + data.bodyText + '\n\n';
    }

    if (data.elements && data.elements.length > 0) {
      summary += 'Interactive Elements (' + data.elements.length + '):\n';
      for (var i = 0; i < data.elements.length; i++) {
        var el = data.elements[i];
        summary += ' - [' + el.refId + '] <' + el.tag + '> ' + (el.text ? ('"' + el.text + '"') : '') + (el.id ? (' id=' + el.id) : '') +
          (el.visible === false ? ' hidden' : '') + (el.enabled === false ? ' disabled' : '') + '\n';
      }
      summary += '\n';
    }

    if (data.consoleLogs && data.consoleLogs.length > 0) {
      summary += 'Recent Console Messages:\n' + data.consoleLogs.join('\n') + '\n';
    }

    var content = bh.capBrowserResult(summary.trim());
    if (assertion) {
      yield { type: 'tool_result', tool: 'readPage', content, message: 'Browser assertions ' + assertion.status,
        success: assertion.passed || assertion.status === 'partial', browserAssertion: assertion };
    } else yield { type: 'result', result: content };
  } catch (err) {
    yield { type: 'error', error: 'Failed to read page content: ' + err.message };
  }
}
