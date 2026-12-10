// hostMessageRouter.js
// Open/Closed dispatch table mapping incoming extension host IPC messages to UI managers.
// Pure functions, traditional function declarations only.

import * as dr from '../../manager/diffs/diffResultHandler.js';
import * as cr from '../../manager/diffs/checkpointResultHandler.js';
import * as mm from '../../manager/media/chatMediaManager.js';
import * as bt from '../browser/browserToolsController.js';
import * as sc from '../shortcuts/shortcutsController.js';
import * as dm from '../../manager/voiceMedia/chatDictationManager.js';
import * as tm from '../../manager/voiceMedia/chatTtsManager.js';
import * as tn from './toastNotifier.js';

// ==========================================
// UI HOST MESSAGE ROUTE TABLE
// ==========================================

function routeShortcutAction(message) {
  if (message && message.actionId) {
    sc.executeShortcutAction(message.actionId, null);
  }
}

function routeShowAlert(message) {
  if (message && message.message) {
    tn.showNonBlockingToast(String(message.message));
  }
}

var HOST_MESSAGE_ROUTES = {
  diffResult: dr.handleDiffResult,
  undoComplete: cr.handleUndoComplete,
  mediaDataResult: mm.handleMediaDataResult,
  vscodeBrowserState: bt.handleVscodeBrowserMessage,
  vscodeBrowserEvent: bt.handleVscodeBrowserMessage,
  keybindingsLoaded: sc.handleKeybindingsMessage,
  keybindingsSaved: sc.handleKeybindingsMessage,
  shortcutAction: routeShortcutAction,
  dictationStatus: dm.handleDictationMessage,
  dictationPartial: dm.handleDictationMessage,
  dictationFinal: dm.handleDictationMessage,
  dictationError: dm.handleDictationMessage,
  sttState: dm.handleDictationMessage,
  ttsState: tm.handleTtsMessage,
  ttsStatus: tm.handleTtsMessage,
  showAlert: routeShowAlert
};

export function routeHostMessage(message) {
  if (!message || typeof message !== 'object') return false;
  var msgType = message.type || message.id;
  var handler = HOST_MESSAGE_ROUTES[msgType];
  if (typeof handler === 'function') {
    handler(message);
    return true;
  }
  return false;
}
