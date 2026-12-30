// ==========================================
// PROJECT AUTOMATION DASHBOARD
// ==========================================
export function request(action, args) {
  window.VSCODE_API?.postMessage({ type: 'hookDashboard', action, args, conversationId: window._activeChatCtx?.convId });
}

function add(parent, tag, text, style) {
  var node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (style) node.className = style;
  parent.appendChild(node);
  return node;
}

function button(parent, label, action, args) {
  var node = add(parent, 'button', label);
  node.type = 'button';
  function run() {
    node.disabled = true;
    request(action, args);
  }
  node.onclick = run;
  return node;
}

function field(form, title, value, options) {
  var label = add(form, 'label', title);
  var input = add(label, options ? 'select' : title.includes('per line') ? 'textarea' : 'input');
  if (options) {
    for (var item of options) add(input, 'option', item).value = item;
  }
  input.value = value;
  return input;
}

function editor(panel, events, hook) {
  panel.replaceChildren();
  add(panel, 'h2', hook.id ? 'Edit hook' : 'New project hook');
  var name = field(panel, 'Name', hook.name || '');
  var event = field(panel, 'Run on', hook.event || 'afterFileEdit', events.executable);
  var command = field(panel, 'Executable', hook.command || '');
  var args = field(panel, 'Arguments · one per line', (hook.args || []).join('\n'));
  add(panel, 'small', 'Use ${file} for the absolute file path. Available variables: ' + events.variables.join(', '));
  var include = field(panel, 'Include globs · one per line', (hook.include || []).join('\n'));
  var exclude = field(panel, 'Exclude globs · one per line', (hook.exclude || []).join('\n'));
  var timeout = field(panel, 'Timeout in milliseconds', hook.timeoutMs || 30000);
  timeout.type = 'number';
  var failure = field(panel, 'On failure', hook.onFailure || 'warn', events.policies);
  var actions = add(panel, 'div', '', 'cr-hook-actions');
  function lines(input) { return input.value.split('\n').filter(Boolean); }
  function save() {
    if (!name.value.trim() || !command.value.trim() || !Number.isInteger(Number(timeout.value)) || Number(timeout.value) < 100 || Number(timeout.value) > 600000) {
      error.textContent = 'Enter a name, executable and timeout between 100 and 600000 ms.';
      return;
    }
    error.textContent = '';
    submit.disabled = true;
    var data = { name: name.value, command: command.value, args: lines(args), event: event.value,
      include: lines(include), exclude: lines(exclude), onFailure: failure.value, timeoutMs: Number(timeout.value) };
    if (hook.id) request('update_hook', { hookId: hook.id, changes: data });
    else request('create_hook', data);
  }
  var error = add(panel, 'small', '', 'cr-hook-error');
  error.setAttribute('role', 'alert');
  var submit = button(actions, 'Review changes');
  submit.onclick = save;
  button(actions, 'Cancel', 'refresh');
}

function row(panel, hook, data) {
  var item = add(panel, 'article');
  var active = hook.enabled && hook.approved;
  add(item, 'small', hook.paused ? 'Paused' : active ? 'Enabled' : hook.enabled ? 'Review required' : 'Disabled', active ? 'cr-hook-active' : '');
  add(item, 'h3', hook.name);
  add(item, 'div', hook.event + ' · ' + hook.onFailure + ' · ' + hook.timeoutMs / 1000 + 's');
  add(item, 'pre', [hook.command, ...hook.args].join(' '));
  if (hook.include.length) add(item, 'small', 'Include · ' + hook.include.join(', '));
  if (hook.exclude?.length) add(item, 'small', 'Exclude · ' + hook.exclude.join(', '));
  var actions = add(item, 'div', '', 'cr-hook-actions');
  var id = { hookId: hook.id };
  button(actions, 'Edit').onclick = function edit() { editor(panel, data.events, hook); };
  button(actions, active ? 'Disable' : 'Enable', active ? 'disable_hook' : 'enable_hook', id);
  button(actions, 'Delete', 'delete_hook', id);
  var test = add(item, 'details');
  add(test, 'summary', 'Test hook');
  var file = field(test, 'Workspace file, if applicable', '');
  function preview() { request('test_hook', { ...id, file: file.value, dryRun: true }); }
  function execute() { request('test_hook', { ...id, file: file.value, dryRun: false }); }
  button(test, 'Preview').onclick = preview;
  button(test, 'Run once').onclick = execute;
  var logs = add(item, 'details');
  add(logs, 'summary', 'Execution history');
  for (var log of data.logs || []) {
    if (log.hookId === hook.id) add(logs, 'pre', [log.timestamp, log.status, log.durationMs === undefined ? '' : log.durationMs + ' ms', log.output].join('\n'));
  }
  item.dataset.search = [hook.name, hook.event, hook.command].join(' ').toLowerCase();
}

function researchRow(panel, entry) {
  button(panel, (entry.enabled ? 'Remove · ' : 'Allow · ') + entry.name, 'research', { name: entry.name, enable: !entry.enabled });
}

export function render(data) {
  var panel = document.querySelector('.cr-hook-dashboard');
  if (!panel) return;
  var pending = panel.querySelector('.cr-hook-actions button:disabled');
  if (data.error && pending && panel.querySelector('textarea')) {
    pending.disabled = false;
    panel.querySelector('.cr-hook-error').textContent = data.error;
    return;
  }
  panel.replaceChildren();
  add(panel, 'h2', 'Project hooks');
  add(panel, 'small', data.workspace || 'Open a folder to configure hooks.');
  var actions = add(panel, 'div', '', 'cr-hook-actions');
  button(actions, 'Refresh', 'refresh');
  if (data.error) add(panel, 'pre', data.error, 'cr-hook-error');
  if (!data.hooks) return;
  if (data.result) add(panel, 'pre', JSON.stringify(data.result, null, 2));
  button(actions, '+ New hook').onclick = function create() { editor(panel, data.events, {}); };
  button(actions, 'Import', 'import');
  button(actions, 'Export', 'export');
  var search = field(panel, 'Filter hooks', '');
  search.oninput = function filter() {
    for (var item of panel.querySelectorAll('article')) item.hidden = !item.dataset.search.includes(search.value.toLowerCase());
  };
  if (!data.hooks.length) add(panel, 'p', 'Ask in Act chat to format Python files after edits or run tests before finishing.');
  for (var hook of data.hooks) row(panel, hook, data);
  var research = add(panel, 'details');
  add(research, 'summary', 'Plan · MCP research access');
  add(research, 'p', 'Only explicitly trusted read-only tools are eligible. Reconnects reset access.');
  for (var entry of data.research || []) researchRow(research, entry);
}
