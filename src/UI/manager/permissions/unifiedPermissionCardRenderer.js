// ==========================================
// UNIFIED PERMISSION CARD RENDERER
// ==========================================

import * as cx from '../chats/chatContextState.js';
import * as tx from '../tools/toolCardRenderer.js';

var PERMISSION_STATUS_LABELS = {
  'allow': { cls: 'allowed', text: '✓ Allowed' },
  'always-allow': { cls: 'allowed', text: '✓ Always Allowed' },
  'auto-allow': { cls: 'allowed', text: '✓ Auto-allowed (Always Allow)' },
  'deny': { cls: 'denied', text: '✗ Denied' },
  'always-deny': { cls: 'denied', text: '✗ Always Denied' },
  'auto-deny': { cls: 'denied', text: '✗ Auto-denied (Always Deny)' },
  'cancelled': { cls: 'denied', text: '✗ Cancelled' },
  'rejected': { cls: 'denied', text: '✗ Denied' }
};

// Format human-readable permission status markup using an Open/Closed lookup table
function formatPermissionStatusHtml(decision, autoResolved) {
  var key = String(decision || '').toLowerCase();
  if (autoResolved && key === 'allow') key = 'auto-allow';
  if (autoResolved && key === 'deny') key = 'auto-deny';
  var meta = PERMISSION_STATUS_LABELS[key] || { cls: 'denied', text: '✗ Denied' };
  return '<span class="cr-permission-status ' + meta.cls + '">' + cx.esc(meta.text) + '</span>';
}

// Render permission prompt (if pending) or settled decision badge for live and reloaded cards
export function renderUnifiedPermissionCard(chatCtx, targetParent, permRecord, opts) {
  if (!targetParent || !permRecord) return null;
  opts = opts || {};
  var id = permRecord.id || ('perm_' + Date.now());
  var tool = permRecord.tool || '';
  var displayName = tx.formatToolName(tool);
  if (permRecord.subagentName) {
    displayName = '[' + (permRecord.subagentRole ? String(permRecord.subagentRole).toUpperCase() : 'SUBAGENT') + ': ' + permRecord.subagentName + '] ' + displayName;
  }
  var subtitle = permRecord.target || tx.getToolSubtitle(tool, permRecord.args || {});
  var proposal = tool.endsWith('_hook') && permRecord.args?.definition ? permRecord.args : null;
  if (proposal) subtitle = proposal.notice;
  var isPending = !permRecord.decision || permRecord.decision === 'pending';
  var isEmbedded = Boolean(opts.isEmbedded);
  var shieldSvg = '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';

  var d = cx.mk('div', isEmbedded ? 'cr-permission-section' : 'cr-permission-card');
  d.dataset.tool = tool;
  d.dataset.toolDisplayName = displayName;
  d.dataset.permissionId = id;

  var actionContentHtml = isPending
    ? (
        '<button class="cr-btn cr-btn-allow" data-action="allow" data-id="' + cx.esc(id) + '" title="Allow this single call">Allow</button>' +
        '<button class="cr-btn cr-btn-deny" data-action="deny" data-id="' + cx.esc(id) + '" title="Deny this single call">Deny</button>' +
        '<span class="cr-permission-divider"></span>' +
        '<button class="cr-btn cr-btn-always-allow" data-action="always-allow" data-id="' + cx.esc(id) + '" title="Allow this tool with identical arguments in this chat">Always Allow</button>' +
        '<button class="cr-btn cr-btn-always-deny" data-action="always-deny" data-id="' + cx.esc(id) + '" title="Deny this tool for the rest of the session, and remember the choice">Always Deny</button>'
      )
    : formatPermissionStatusHtml(permRecord.decision, permRecord.autoResolved);

  if (isEmbedded) {
    d.innerHTML =
      '<div class="cr-permission-prompt-box">' +
        '<div class="cr-permission-prompt-header">' +
          '<span class="cr-permission-prompt-icon">' + shieldSvg + '</span>' +
          '<span class="cr-permission-prompt-title">' + (isPending ? 'Permission Required' : 'Permission decision') + '</span>' +
          '<span class="cr-perm-tool-badge">' + cx.esc(displayName) + '</span>' +
        '</div>' +
        (subtitle ? '<div class="cr-permission-prompt-desc">' + cx.esc(subtitle) + '</div>' : '<div class="cr-permission-prompt-desc">Allow agent to execute this tool?</div>') +
        (proposal && isPending ? '<pre class="cr-permission-args"><code>' + cx.esc(JSON.stringify(proposal, null, 2)) + '</code></pre>' : '') +
      '</div>' +
      '<div class="cr-permission-actions" id="actions-' + cx.esc(id) + '">' + actionContentHtml + '</div>';
  } else {
    var argsStr = '';
    if (permRecord.args) {
      try {
        argsStr = JSON.stringify(tx.sanitizeToolArgs(permRecord.args), null, 2);
      } catch (serErr) {
        console.debug('[UI PERMISSION] Args serialization fallback:', serErr ? serErr.message : serErr);
        argsStr = String(permRecord.args || '');
      }
    }
    d.innerHTML =
      '<div class="cr-permission-head">' +
        shieldSvg +
        '<span class="cr-permission-title">' + (isPending ? 'Permission Required' : 'Permission decision') + '</span>' +
        '<span class="cr-perm-tool-badge">' + cx.esc(displayName) + '</span>' +
        '<button class="cr-permission-info" title="This tool can modify files or run commands. Choose how to handle future calls of this tool.">ⓘ</button>' +
      '</div>' +
      '<div class="cr-permission-body">' +
        (subtitle ? '<div class="cr-permission-target">' + cx.esc(subtitle) + '</div>' : '') +
        (argsStr && argsStr !== '{}' ? '<pre class="cr-permission-args"><code>' + cx.esc(argsStr) + '</code></pre>' : '') +
      '</div>' +
      '<div class="cr-permission-actions" id="actions-' + cx.esc(id) + '">' + actionContentHtml + '</div>';
  }

  targetParent.appendChild(d);
  var actions = d.querySelector('.cr-permission-actions');
  if (actions) {
    actions.dataset.tool = tool;
    actions.dataset.toolDisplayName = displayName;
    if (isPending && typeof opts.onActionClick === 'function') {
      actions.addEventListener('click', opts.onActionClick);
    }
  }
  cx.syncShortcutHints(d);
  return d;
}
