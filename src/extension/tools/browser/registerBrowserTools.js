// ==========================================
// BROWSER TOOLS REGISTRATION
// ==========================================

import { getVscodeBrowserToolDefinitions, getVscodeBrowserToolAliases } from '../vscodeBrowserToolsDefinitions.js';
import { listBrowserPagesTool } from './listBrowserPages.js';
import { openBrowserPageTool } from './openBrowserPage.js';
import { navigatePageTool } from './navigatePage.js';
import { readPageTool } from './readPage.js';
import { screenshotPageTool } from './screenshotPage.js';
import { clickElementTool } from './clickElement.js';
import { typeInPageTool } from './typeInPage.js';
import { hoverElementTool } from './hoverElement.js';
import { dragElementTool } from './dragElement.js';
import { handleDialogTool } from './handleDialog.js';
import { runPlaywrightCodeTool } from './runPlaywrightCode.js';
import { selectOptionTool } from './selectOption.js';

var BROWSER_HANDLERS = {
  listBrowserPages: listBrowserPagesTool,
  openBrowserPage: openBrowserPageTool,
  navigatePage: navigatePageTool,
  readPage: readPageTool,
  screenshotPage: screenshotPageTool,
  clickElement: clickElementTool,
  typeInPage: typeInPageTool,
  hoverElement: hoverElementTool,
  dragElement: dragElementTool,
  handleDialog: handleDialogTool,
  runPlaywrightCode: runPlaywrightCodeTool,
  selectOption: selectOptionTool
};

// Register all VS Code integrated / CDP browser tools via declarative schema definitions
export function registerVscodeBrowserTools(reg) {
  var defs = getVscodeBrowserToolDefinitions();
  var aliases = getVscodeBrowserToolAliases();
  var canonicalAliasLists = {};
  for (var alias in aliases) {
    var canonical = aliases[alias];
    if (!canonicalAliasLists[canonical]) {
      canonicalAliasLists[canonical] = [];
    }
    canonicalAliasLists[canonical].push(alias);
  }

  for (var i = 0; i < defs.length; i++) {
    var def = defs[i];
    var fn = BROWSER_HANDLERS[def.name];
    if (fn) {
      reg(def.name, fn, {
        aliases: canonicalAliasLists[def.name] || [],
        category: def.category || 'browser',
        dangerous: def.dangerous || false,
        needsPermission: def.dangerous || false,
        readOnly: def.readOnly || false,
        concurrency: def.readOnly ? 'parallel-safe' : 'serialized',
        description: def.description,
        parameters: def.parameters,
        required: def.required
      });
    }
  }
}
