// Per-chat controls. The extension owns queued messages and their order.
function button(parent, label, action) {
  var node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.addEventListener('click', action);
  parent.appendChild(node);
  return node;
}

function icon(parent, title, path, action) {
  var node = button(parent, '', action);
  node.title = title;
  node.setAttribute('aria-label', title);
  node.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
  return node;
}

export function mount(chat, send) {
  var input = chat.input;
  var host = input.closest?.('.cr-composer');
  if (!host || !window.VSCODE_API) return;
  var bar = document.createElement('div');
  bar.className = 'cr-inbox-row';
  host.prepend(bar);
  var list = document.createElement('div');
  list.className = 'cr-inbox-list';
  host.prepend(list);
  var feedback = document.createElement('span');
  var project = document.createElement('span');
  chat.projectRoot = localStorage.getItem('project.' + chat.convId) || '';
  project.textContent = chat.projectRoot;
  bar.appendChild(project);
  feedback.setAttribute('role', 'status');
  var drafts = new Map();
  var pieces = [];
  function post(type, fields) {
    var request = crypto.randomUUID();
    window.VSCODE_API.postMessage({ type, conversationId: chat.convId, runId: chat.S.runId, request, ...fields });
    return request;
  }
  function refresh() { input.dispatchEvent(new Event('input')); }
  function attach(event) {
    var match = /(?:^|\s)(@skill [\w.-]+|@[\w.-]*|\/[\w.-]*)(?:\s+([\s\S]*))?$/.exec(input.value);
    var token = match?.[1] || '';
    var args = token.startsWith('/') ? match[2] : '';
    var request = post('composerAction', { workspace: chat.projectRoot || window.getDashboardWorkspace?.(), token, args, direct: event === 'direct' });
    drafts.set(request, { original: input.value, match, token });
  }
  var menu = document.createElement('div');
  menu.className = 'cr-command-menu';
  menu.id = 'commands-' + crypto.randomUUID();
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Chat commands');
  menu.hidden = true;
  host.querySelector('.cr-composer-row').prepend(menu);
  input.setAttribute('aria-controls', menu.id);
  input.setAttribute('aria-autocomplete', 'list');
  var catalog = [];
  var index = 0;
  var submitting;
  var menuRequest;
  chat.learn = localStorage.getItem('learn.' + chat.convId) === 'true';
  bar.appendChild(feedback);

  function close() {
    menu.hidden = true;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'false');
  }
  function submit(action, text) {
    if (submitting || !text.trim()) return;
    if (chat.files?.length || chat.pendingImage) {
      feedback.textContent = 'Send files after this run finishes.';
      return;
    }
    submitting = post('inbox', { action, text, modelRole: chat.roleCommand && text.includes(chat.roleCommand.fragment.trim()) ? chat.roleCommand.role : undefined });
    drafts.set(submitting, { original: input.value });
  }
  function queueDraft() { submit('queue', input.value); }
  chat.queueDraft = queueDraft;
  function expandCommand() {
    var command = /^\/([\w.-]+)(?:\s+([\s\S]*))?$/.exec(input.value);
    if (!command) return false;
    close();
    var name = command[1];
    if (name === 'steer' || name === 'queue') {
      if (!chat.S.isStreaming) feedback.textContent = 'This command needs an active run.';
      else if (!command[2]?.trim()) feedback.textContent = 'Type your instruction after /' + name;
      else submit(name, command[2]);
    } else if (name === 'learn' || name === 'branch') {
      if (name === 'branch' && chat.S.isStreaming) {
        feedback.textContent = 'Finish this turn before branching.';
        return true;
      }
      input.value = command[2] || '';
      if (name === 'branch') post('branchConversation', {});
      else {
        chat.learn = !chat.learn;
        localStorage.setItem('learn.' + chat.convId, String(chat.learn));
        feedback.textContent = chat.learn ? 'Learning explanations on' : 'Learning explanations off';
      }
      refresh();
    } else attach('direct');
    return true;
  }
  chat.expandCommand = expandCommand;
  function select(token) {
    close();
    input.focus();
    if (token.startsWith('@')) {
      input.value = input.value.replace(/@[\w.-]*$/, token);
      attach('direct');
    } else {
      input.value = token + ' ';
      refresh();
      if (['/learn','/branch','/skills','/doctor'].includes(token)) expandCommand();
    }
  }
  function option(token, description) {
    function choose() { select(token); }
    function retain(event) { event.preventDefault(); }
    var row = button(menu, '', choose);
    row.onmousedown = retain;
    row.setAttribute('role', 'option');
    row.id = menu.id + '-' + menu.children.length;
    row.dataset.token = token;
    var label = document.createElement('strong');
    label.textContent = token;
    var detail = document.createElement('span');
    detail.textContent = description;
    row.append(label, detail);
  }
  function mark() {
    for (var row of menu.children) row.setAttribute('aria-selected', String(row === menu.children[index]));
    var active = menu.children[index];
    if (!active) return;
    active.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', active.id);
  }
  function show(reply) {
    var match = /(?:^(\/[\w.-]*)|(?:^|\s)(@[\w.-]*))$/.exec(input.value);
    if (!match || input.selectionStart !== input.value.length || document.activeElement !== input) return close();
    var query = (match[1] || match[2]).toLowerCase();
    if (!reply && (query.length === 1 || !catalog.length && !menuRequest)) {
      menuRequest = post('composerAction', { menu: true, workspace: chat.projectRoot || window.getDashboardWorkspace?.() });
    }
    menu.replaceChildren();
    index = 0;
    var seen = new Set();
    for (var [token, description] of catalog) {
      if (!token.toLowerCase().startsWith(query) || seen.has(token)) continue;
      if (!chat.S.isStreaming && ['/steer','/queue'].includes(token) || chat.S.isStreaming && token === '/branch') continue;
      seen.add(token);
      option(token, description);
    }
    if (!menu.children.length) return close();
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    mark();
  }
  function controls() {
    var active = chat.S.isStreaming;
    var writing = Boolean(input.value.trim());
    var stop = active && !writing;
    chat.stopBtn.style.display = stop ? 'flex' : 'none';
    chat.sendBtn.style.display = stop ? 'none' : 'flex';
    chat.sendBtn.disabled = stop;
    chat.sendBtn.classList.toggle('cr-send-btn--busy', stop);
    chat.sendBtn.classList.toggle('cr-send-btn--active', writing);
    chat.sendBtn.title = active ? 'Queue follow-up' : 'Send';
    chat.sendBtn.setAttribute('aria-label', chat.sendBtn.title);
  }
  var rows = [];
  var activeEntry;
  function renderRows() {
    list.replaceChildren();
    for (var row of rows) if (row.id !== activeEntry) render(row);
  }
  function sync(active) {
    if (active && chat.queuedId) {
      activeEntry = chat.queuedId;
      function waiting(row) { return row.id !== activeEntry; }
      rows = rows.filter(waiting);
    } else if (!active) activeEntry = null;
    renderRows();
    if (!active && list.childNodes.length) post('inbox', { action: 'list' });
    controls();
    close();
  }
  chat.syncActions = sync;
  sync(chat.S.isStreaming);
  function changed() { controls(); show(); }
  function shortcut(event) {
    if (event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!menu.hidden && ['ArrowUp','ArrowDown','Escape','Tab','Enter'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Escape') return close();
      if (event.key === 'Tab' || event.key === 'Enter') return select(menu.children[index].dataset.token);
      index = (index + (event.key === 'ArrowDown' ? 1 : -1) + menu.children.length) % menu.children.length;
      mark();
    } else if (event.key === 'Tab' && /(?:@skill [\w.-]+$)|(?:^|\s)[@/][\w.-]*$/.test(input.value)) {
      event.preventDefault();
      attach();
    }
  }
  input.addEventListener('keydown', shortcut);
  input.addEventListener('input', changed);
  input.addEventListener('blur', close);
  function render(row) {
    var line = document.createElement('div');
    line.className = 'cr-inbox-row';
    var label = document.createElement('span');
    var active = chat.S.isStreaming;
    var sending = active && row.kind === 'steer' && row.runId === chat.S.runId;
    label.textContent = (sending ? 'Sending' : 'Queued') + ' · ' + row.text;
    label.title = row.text;
    line.appendChild(label);
    function change(action, text) { post('inbox', { action, text, id: row.id }); }
    function remove() { change('remove'); }
    function up() { change('up'); }
    function edit() {
      var field = document.createElement('textarea');
      field.value = row.text;
      line.replaceChildren(field);
      function save() { change('edit', field.value); }
      function cancel() { change('list'); }
      icon(line, 'Save', 'M4 12l5 5L20 6', save);
      icon(line, 'Cancel', 'M6 6l12 12M6 18L18 6', cancel);
      field.focus();
    }
    function dispatch() {
      if (!active && (input.value || chat.files?.length || chat.pendingImage)) {
        feedback.textContent = 'Clear the current draft before running a queued message.';
        return;
      }
      change(active ? 'send' : 'resume', row.text);
    }
    if (!sending) {
      if (list.childElementCount) icon(line, 'Move up', 'M5 5h14M12 21V9m-5 5 5-5 5 5', up);
      icon(line, active ? 'Send now' : 'Run', 'M12 20V4m-7 7 7-7 7 7', dispatch);
      icon(line, 'Edit', 'M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4', edit);
    }
    icon(line, 'Remove', 'M6 6l12 12M6 18L18 6', remove);
    list.appendChild(line);
  }
  function receive(event) {
    var data = event.data;
    if (data?.conversationId !== chat.convId || window._chatCtxRegistry?.[chat.convId] !== chat) return;
    if (data.type !== 'composerReply' && data.type !== 'inboxState') return;
    var request = data.request || data.acknowledged;
    if (request === menuRequest && menuRequest) {
      menuRequest = null;
      catalog = data.menu || [];
      show(true);
      return;
    }
    if (request === submitting) submitting = null;
    var draft = drafts.get(request);
    drafts.delete(request);
    feedback.textContent = data.error || data.roleInfo || '';
    if (data.type === 'composerReply') {
      if (data.error && draft?.token?.startsWith('/')) feedback.textContent += ' Prefix with a space to send literally.';
      if (draft?.token === '/skills' && !data.error && draft.original === input.value) { input.value = ''; refresh(); }
      if (!data.item || !draft) return;
      var item = data.item;
      if (item.workspace && chat.S.isStreaming) {
        feedback.textContent = 'Finish this run before changing project folders.';
        return;
      }
      if (input.value === draft.original && draft.match) {
        var remaining = draft.token.startsWith('@') ? draft.match[2] : '';
        input.value = input.value.slice(0, draft.match.index) + (remaining ? ' ' + remaining : '');
      }
      if (item.workspace) {
        chat.projectRoot = item.workspace;
        project.textContent = item.workspace;
        localStorage.setItem('project.' + chat.convId, item.workspace);
        refresh();
        return;
      }
      var fragment = '\n[' + item.label + ']\n' + item.text + '\n';
      if (input.value.includes(fragment.trim())) {
        feedback.textContent = 'Already attached';
        refresh();
        return;
      }
      input.value += fragment;
      if (item.role) chat.roleCommand = { role: item.role, fragment };
      var chip = button(bar, item.label + ' · ' + fragment.length + ' chars · ~' + item.estimatedTokens + ' tokens ×', discard);
      chip.title = 'Remove attached context';
      pieces.push(chip);
      function discard() {
        input.value = input.value.replace(fragment, '');
        chip.remove();
        refresh();
      }
      refresh();
      input.focus();
      return;
    }
    if (data.error) return;
    if (draft && draft.original === input.value) { input.value = ''; clear(); refresh(); }
    if (!data.rows) return;
    rows = [];
    // A recovered journal can precede the final workspace queue write.
    var delivered = new Set();
    if (data.rows.length) {
      for (var item of chat.conversation?.messages || []) {
        if (item.role === 'user' && item.msgId) delivered.add(item.msgId);
      }
    }
    for (var row of data.rows) {
      if (!delivered.has(row.id)) rows.push(row);
    }
    if (data.next && !delivered.has(data.next.id) && !chat.S.isStreaming && !input.value && !chat.files?.length && !chat.pendingImage && window._activeChatCtx === chat) {
      input.value = data.next.text;
      chat.queuedId = data.next.id;
      chat.queuedRole = data.next.modelRole;
      send();
      chat.queuedId = null;
      chat.queuedRole = null;
    }
    renderRows();
  }
  function clear() { drafts.clear(); for (var piece of pieces.splice(0)) piece.remove(); }
  chat.clearContext = clear;
  window.addEventListener('message', receive);
  function detach() { window.removeEventListener('message', receive); drafts.clear(); }
  chat.detachActions = detach;
  post('inbox', { action: 'list' });
}
