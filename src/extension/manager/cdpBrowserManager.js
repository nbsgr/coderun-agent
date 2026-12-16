// cdpBrowserManager.js (compatibility barrel — re-exports from manager/browser/)
export {
  isAllowedBrowserUrl,
  getActivePageId,
  getCurrentUrl,
  isBrowserOpen
} from './browser/cdpState.js';

export {
  disposeBrowser
} from './browser/cdpLifecycle.js';

export {
  openPage,
  navigate,
  readPageContent,
  captureScreenshot,
  handleDialogAction,
  listPages
} from './browser/cdpPageManager.js';

export {
  buildElementResolutionExpression,
  click,
  typeText,
  hover,
  drag,
  evaluateCode
} from './browser/cdpDomOperations.js';
