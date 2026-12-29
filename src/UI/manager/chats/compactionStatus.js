// Manual clicks and automatic checkpoints can overlap. Keep only operation IDs.
var operations = new Map();

export function render(chat) {
  if (!chat?.container) return;
  var busy = operations.has(chat.convId);
  var status = chat.container.querySelector('.cr-compacting');
  if (status) status.hidden = !busy;
  var button = chat.container.querySelector('#cr-compact-btn');
  if (!button) return;
  button.disabled = busy;
  button.setAttribute('aria-busy', String(busy));
  var label = button.querySelector('.cr-compact-label');
  if (label) label.textContent = busy ? 'Compacting conversation' : 'Compact chat';
}

export function update(message, chat) {
  var id = message.conversationId || message.sessionId;
  if (!id || !message.operationId || message.agentType === 'subagent') return;
  var tasks = operations.get(id) || new Set();
  if (message.active) tasks.add(message.operationId);
  else tasks.delete(message.operationId);
  if (tasks.size) operations.set(id, tasks);
  else operations.delete(id);
  if (chat?.convId === id) render(chat);
}
