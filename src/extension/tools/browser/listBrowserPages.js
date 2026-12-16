// ==========================================
// LIST BROWSER PAGES TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// List currently open/shared VS Code Integrated Browser or CDP pages
export async function* listBrowserPagesTool() {
  yield { type: 'action', action: 'Listing open shared browser pages...' };

  try {
    var data = await bm.listPages();
    var pages = Array.isArray(data && data.pages) ? data.pages : [];
    var backendLabel = data && data.backend === 'cdp' ? 'CDP browser session' : 'VS Code integrated browser';
    var lines = ['Browser Backend: ' + backendLabel];

    if (pages.length > 0) {
      lines.push('Open Shared Pages (' + pages.length + '):');
      for (var i = 0; i < pages.length; i++) {
        var p = pages[i];
        var flags = [];
        if (p.isActive) flags.push('active');
        if (p.isVisible) flags.push('visible');
        var flagSuffix = flags.length ? (' [' + flags.join(', ') + ']') : '';
        lines.push(' - [' + p.id + '] ' + (p.title || 'Untitled') + ' (' + (p.url || 'about:blank') + ')' + flagSuffix);
      }
      if (data.activePageId) {
        lines.push('Active Page ID: ' + data.activePageId);
      }
    } else if (data && data.hasUnshared) {
      lines.push('No browser pages are currently shared with the agent.');
      lines.push('At least one VS Code browser tab is open but not shared yet. Ask the user to click "Share with Agent" on that tab toolbar, or call openBrowserPage with a URL.');
    } else {
      lines.push('No shared browser pages are currently open.');
    }

    if (data && data.rawText && pages.length === 0) {
      lines.push('');
      lines.push('Details:');
      lines.push(data.rawText);
    }

    yield {
      type: 'result',
      result: bh.capBrowserResult(lines.join('\n').trim())
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to list browser pages: ' + (err ? err.message : err) };
  }
}
