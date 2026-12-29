import * as ds from '../dashboard/dashboardState.js';

var sequence = 0;

export function requestBase(chat, hidden) {
  if (!chat?.convId || typeof window === 'undefined' || !window.VSCODE_API) return;
  var badge = chat.container?.querySelector?.('.cr-base-usage');
  if (!badge) return;
  if (hidden !== undefined) badge.hidden = hidden;
  var detail = chat.container.querySelector('.cr-base-detail');
  if (detail) detail.hidden = badge.hidden;
  clearTimeout(chat.baseTimer);
  chat.baseRequest = ++sequence;
  if (badge.hidden) return;
  function send() {
    window.VSCODE_API.postMessage({
      type: 'getBaseUsage', conversationId: chat.convId, requestId: chat.baseRequest,
      provider: ds.getDashboardProvider(), model: ds.getDashboardModel() || chat.model
    });
  }
  chat.baseTimer = setTimeout(send, 60);
}

export function displayBase(chat, message) {
  if (!chat || chat.convId !== message.conversationId || chat.baseRequest !== message.requestId) return;
  var badge = chat.container.querySelector('.cr-base-usage');
  var detail = chat.container.querySelector('.cr-base-detail');
  if (!badge || !detail) return;
  if (message.pending && chat.baseComplete === message.requestId) return;
  if (!message.pending) chat.baseComplete = message.requestId;
  var usage = message.estimate;
  if (!usage) {
    badge.title = detail.title = '';
    badge.textContent = 'Base unavailable';
    detail.textContent = 'Base estimate unavailable';
    return;
  }
  var count = usage.total >= 1000 ? (usage.total / 1000).toFixed(1) + 'K' : String(usage.total);
  var prefix = usage.source && !usage.approximate ? 'Base ' : 'Base ~';
  var method = usage.source || (message.pending ? 'Checking provider…' : 'Local estimate');
  if (usage.approximate) method += ' (estimated)';
  badge.textContent = prefix + count;
  detail.textContent = method + '\n' + prefix + usage.total.toLocaleString() + ' tokens · ' + usage.count + ' tools (' + usage.mcp + ' MCP)';
  if (!usage.source) {
    detail.textContent += '\nSystem & MCP ~' + usage.system.toLocaleString() + ' · Tool schemas ~' + usage.schemas.toLocaleString();
  }
  badge.title = detail.title = detail.textContent + '\nExcludes chat history, attachments, dynamic project context and your message.';
}
