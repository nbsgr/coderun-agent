// terminalManager.js (compatibility barrel - re-exports from manager/terminal/)
export {
  getSession,
  removeSession,
  setSendEventCallback,
  getCurrentCwd,
  setCurrentCwd,
  getBackgroundTaskStatus,
  onTerminalClosed,
  registerTerminalListeners,
  disposeSession,
  dispose
} from '../manager/terminal/sessionStore.js';

export {
  getShellName,
  getPlatformName,
  getTerminal,
  getBackgroundTerminal
} from '../manager/terminal/shellDetector.js';

export {
  isBlockingTtyCommand,
  isInteractiveCommand,
  isPrompt
} from '../manager/terminal/interactiveDetector.js';

export { executeCommand } from '../manager/terminal/commandExecutor.js';

export {
  sendTerminalInput,
  checkTerminalOutput,
  getTerminalState,
  stopTerminal,
  resetTerminal,
  stopBackgroundTask
} from '../manager/terminal/terminalControls.js';
