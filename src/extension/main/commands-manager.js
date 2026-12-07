// commands-manager.js (extension side)
// Registers and handles VS Code command palette actions
// Strict traditional function declarations only

import * as vscode from 'vscode';
import { getWorkspaceFolder } from '../context/workspace/workspaceContext.js';
import * as checkpointManager from '../tools/checkpointManager.js';

export var VSCODE_SHORTCUT_COMMANDS = [
  { command: 'coderun.shortcut.attachImage', actionId: 'chat.attachImage', key: 'alt+shift+t', title: 'CodeRun: Attach Image' },
  { command: 'coderun.shortcut.clearAttachment', actionId: 'chat.clearAttachment', key: 'alt+shift+x', title: 'CodeRun: Clear Attached Image' },
  { command: 'coderun.shortcut.toggleUsageInfo', actionId: 'chat.toggleUsageInfo', key: 'alt+shift+u', title: 'CodeRun: Toggle Session Info' },
  { command: 'coderun.shortcut.compact', actionId: 'chat.compact', key: 'alt+shift+k', title: 'CodeRun: Compact Conversation' },
  { command: 'coderun.shortcut.panelChat', actionId: 'nav.panelChat', key: 'ctrl+shift+1', title: 'CodeRun: Switch to Chat' },
  { command: 'coderun.shortcut.panelSettings', actionId: 'nav.panelSettings', key: 'ctrl+shift+2', title: 'CodeRun: Switch to Settings' },
  { command: 'coderun.shortcut.panelRules', actionId: 'nav.panelRules', key: 'ctrl+shift+3', title: 'CodeRun: Switch to Rules' },
  { command: 'coderun.shortcut.panelMcp', actionId: 'nav.panelMcp', key: 'ctrl+shift+4', title: 'CodeRun: Switch to MCP' },
  { command: 'coderun.shortcut.panelSubagents', actionId: 'nav.panelSubagents', key: 'ctrl+shift+5', title: 'CodeRun: Switch to Subagents' },
  { command: 'coderun.shortcut.panelShortcuts', actionId: 'nav.panelShortcuts', key: 'ctrl+shift+6', title: 'CodeRun: Switch to Shortcuts' },
  { command: 'coderun.shortcut.prevSubView', actionId: 'nav.prevSubView', key: 'alt+shift+[', title: 'CodeRun: Previous Chat Sub-View' },
  { command: 'coderun.shortcut.nextSubView', actionId: 'nav.nextSubView', key: 'alt+shift+]', title: 'CodeRun: Next Chat Sub-View' },
  { command: 'coderun.shortcut.openModelPicker', actionId: 'nav.openModelPicker', key: 'alt+shift+p', title: 'CodeRun: Open Model Selector' },
  { command: 'coderun.shortcut.refreshModels', actionId: 'nav.refreshModels', key: 'alt+shift+g', title: 'CodeRun: Refresh Models' }
];

export function handleOpenSidebarCommand(currentWebviewRef) {
  vscode.commands.executeCommand('coderun.chatView.focus');
  if (currentWebviewRef && typeof currentWebviewRef.postMessage === 'function') {
    currentWebviewRef.postMessage({ type: 'shortcutAction', actionId: 'chat.focusInput' });
  }
}

export function handleOpenPanelCommand(context, createOrShowPanelFn, statusBarItem) {
  if (typeof createOrShowPanelFn === 'function') {
    createOrShowPanelFn(context, statusBarItem);
  }
}

export function handleNewChatCommand(currentWebviewRef, revealFn) {
  if (typeof revealFn === 'function') {
    revealFn();
  }
  if (currentWebviewRef && typeof currentWebviewRef.postMessage === 'function') {
    currentWebviewRef.postMessage({ type: 'newChat' });
    return;
  }
  vscode.commands.executeCommand('coderun.chatView.focus');
}

export function handleShortcutActionCommand(actionId, currentWebviewRef, revealFn) {
  if (!actionId) return;
  if (typeof revealFn === 'function') {
    revealFn();
  }
  if (currentWebviewRef && typeof currentWebviewRef.postMessage === 'function') {
    currentWebviewRef.postMessage({ type: 'shortcutAction', actionId: actionId });
  }
}

function registerShortcutActionCommand(context, shortcut, getWebviewFn, revealFn) {
  function onShortcutActionCommand() {
    var webview = typeof getWebviewFn === 'function' ? getWebviewFn() : null;
    handleShortcutActionCommand(shortcut.actionId, webview, revealFn);
  }
  context.subscriptions.push(vscode.commands.registerCommand(shortcut.command, onShortcutActionCommand));
}

export function registerShortcutActionCommands(context, getWebviewFn, revealFn) {
  if (!context || !Array.isArray(context.subscriptions)) {
    throw new Error('Extension context subscriptions are required to register shortcut commands');
  }
  for (var i = 0; i < VSCODE_SHORTCUT_COMMANDS.length; i++) {
    registerShortcutActionCommand(context, VSCODE_SHORTCUT_COMMANDS[i], getWebviewFn, revealFn);
  }
}

export async function handleUndoLastEditCommand(currentWebviewRef) {
  var ws = getWorkspaceFolder();
  if (!ws) {
    vscode.window.showInformationMessage('No workspace folder open');
    return;
  }
  var result = await checkpointManager.undoLast(ws, null);
  if (result && result.success) {
    vscode.window.showInformationMessage(result.message);
    if (currentWebviewRef && typeof currentWebviewRef.postMessage === 'function') {
      currentWebviewRef.postMessage({ type: 'undoComplete', message: result.message });
    }
  } else {
    vscode.window.showInformationMessage((result && result.message) || 'Nothing to undo');
  }
}
