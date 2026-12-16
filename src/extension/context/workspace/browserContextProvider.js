// ==========================================
// ACTIVE BROWSER CONTEXT PROVIDER
// ==========================================

import * as bs from '../../manager/browser/browserState.js';
import * as nl from '../../manager/browser/nativeLmClient.js';
import * as mc from '../../manager/mcp/mcpConfigService.js';

// Summarize the active browser tab and running browser stacks for the system prompt
export function getBrowserContextSummary() {
  var lines = [];
  var state = bs.getBrowserState();
  var sharedTab = nl.findActiveSharedBrowserTab();
  var mcpState = mc.getMcpRuntimeState();
  var puppeteerStatus = mcpState && mcpState.serverStatusMap ? mcpState.serverStatusMap.puppeteer : null;
  var puppeteerConnected = Boolean(puppeteerStatus && puppeteerStatus.connected);

  if (sharedTab || (state && (state.activePageId || state.currentUrl))) {
    lines.push('## ACTIVE BROWSER CONTEXT');
    if (sharedTab && sharedTab.label) {
      lines.push('- Active VS Code Integrated Browser tab ("Sharing with Agent"): ' + sharedTab.label);
    }
    if (state && state.currentUrl) {
      lines.push('- Current Integrated Browser URL: ' + state.currentUrl + (state.currentPageTitle ? (' (' + state.currentPageTitle + ')') : ''));
    }
    if (state && state.activePageId) {
      lines.push('- Integrated Browser activePageId: ' + state.activePageId);
    }
    lines.push('- Use `listBrowserPages` to check currently open/shared VS Code browser tabs and acquire a live `pageId`, and `readPage`, `clickElement`, `typeInPage`, `selectOption`, and `screenshotPage` to inspect/interact with that tab.');
  }

  if (puppeteerConnected) {
    if (!lines.length) {
      lines.push('## ACTIVE BROWSER CONTEXT');
    }
    lines.push('- Headless Puppeteer MCP (`mcp__puppeteer__*`) is connected in a SEPARATE isolated Chromium process and cannot see tabs open in the VS Code Integrated Browser.');
  }

  if (lines.length > 0) {
    lines.push('- NEVER describe visible page contents or claim a denied/unvisited URL loaded from memory; verify the live DOM/URL with `readPage` (for VS Code Integrated Browser) or `mcp__puppeteer__evaluate` (for Puppeteer) before reporting state.');
  }

  return lines.join('\n');
}
