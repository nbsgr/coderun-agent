// vscodeBrowserToolsManager.js (compatibility barrel - re-exports from manager/browser/)
export {
  getActivePageId,
  setActivePageId,
  getCurrentUrl,
  isBrowserOpen,
  dispose
} from './browser/browserState.js';

export {
  normalizeNativeElementSelector,
  throwOnNativeLocatorFailure,
  capBrowserSnapshotText
} from './browser/browserSnapshotParser.js';

export { listAvailableLmTools } from './browser/nativeLmClient.js';

export {
  openVscodeBrowserPreview,
  listPages,
  openPage,
  navigate,
  readPageContent
} from './browser/browserNavigationService.js';

export {
  click,
  typeText,
  hover,
  drag,
  handleDialogAction,
  evaluateCode,
  selectDropdownOption,
  captureScreenshot
} from './browser/browserInteractionService.js';
