// ==========================================
// READ BROWSER PAGE TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Read DOM, interactive elements, accessibility tree, and console logs from browser page
export async function* readPageTool(args) {
  var pageId = args && args.pageId ? String(args.pageId).trim() : null;
  var includeConsole = args && args.includeConsole !== undefined ? Boolean(args.includeConsole) : true;
  var maxElements = args && args.maxElements ? Number(args.maxElements) : 50;

  yield { type: 'action', action: 'Reading browser page DOM and live state...' };

  try {
    var data = await bm.readPageContent(pageId, includeConsole, maxElements);
    var summary = 'Page Title: ' + data.title + '\nURL: ' + data.url + '\n';
    if (data.backend) {
      summary += 'Backend: ' + (data.backend === 'cdp' ? 'separate CDP browser session' : 'VS Code integrated browser') + '\n';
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
        summary += ' - [' + el.refId + '] <' + el.tag + '> ' + (el.text ? ('"' + el.text + '"') : '') + (el.id ? (' id=' + el.id) : '') + '\n';
      }
      summary += '\n';
    }

    if (data.consoleLogs && data.consoleLogs.length > 0) {
      summary += 'Recent Console Messages:\n' + data.consoleLogs.join('\n') + '\n';
    }

    yield {
      type: 'result',
      result: bh.capBrowserResult(summary.trim())
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to read page content: ' + err.message };
  }
}
