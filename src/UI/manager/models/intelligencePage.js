import * as ds from '../dashboard/dashboardState.js';
import * as ca from '../chats/composerAttachments.js';
import * as policy from './attachmentSupport.js';

var version = 0;
var activeKey;
var activeRequest;
var page;
var labels = {
  image: 'Single image', multiple_images: 'Multiple images', office: 'Office default',
  audio: 'Audio', video: 'Video', files_api: 'Files API', tools: 'Tool calling'
};

function request(action, provider, model, extra) {
  var requestId = ++version;
  window.VSCODE_API.postMessage({ type: 'modelIntelligence', requestId, action, provider, model, ...extra });
  return requestId;
}

export function sync(force) {
  if (typeof window === 'undefined' || !window.VSCODE_API?.postMessage) return;
  var model = ds.getDashboardModel();
  var provider = ds.getDashboardProvider();
  var profile = ds.state.savedProviderConfigs?.[provider];
  var key = JSON.stringify([provider, model, profile?.baseUrl, profile?.apiType]);
  if (!force && key === activeKey) return;
  activeKey = key;
  ds.state.inputCapabilities = {};
  if (provider && model) activeRequest = request('active', provider, model);
}

function node(tag, text, parent) {
  var element = document.createElement(tag);
  element.textContent = text;
  parent.appendChild(element);
  return element;
}

function button(parent, text, click) {
  var control = node('button', text, parent);
  control.type = 'button';
  control.onclick = click;
  return control;
}

function select(parent, title, values, current, change) {
  var label = node('label', title, parent);
  var field = node('select', '', label);
  for (var value of values) {
    if (value) field.add(new Option(value, value));
  }
  if (current) field.value = current;
  field.onchange = change;
  return field;
}

export function close() {
  page?.root.replaceChildren();
  page = null;
}

export function open(root) {
  root.replaceChildren();
  var provider = ds.getDashboardProvider();
  var providers = new Set([provider, ...Object.keys(ds.state.savedProviderConfigs || {}), ...Object.keys(ds.state.modelsByProvider || {})]);
  var content = node('div', '', root);
  content.className = 'cr-mi-scroll';
  var heading = node('header', '', content);
  node('h2', 'Model Intelligence', heading);
  var reload = button(heading, '↻', chooseProvider);
  reload.title = 'Reload settings';
  reload.setAttribute('aria-label', reload.title);
  var profile = node('section', '', content);
  page = { root, content, reload };
  page.provider = select(profile, 'Provider', providers, provider, chooseProvider);
  page.picker = node('div', '', profile);
  page.body = node('div', '', content);
  page.history = node('div', '', content);
  page.history.hidden = true;
  var footer = node('footer', '', root);
  page.status = node('div', '', footer);
  page.status.setAttribute('role', 'status');
  var actions = node('div', '', footer);
  actions.className = 'cr-intelligence-actions';
  page.save = button(actions, 'Save changes', save);
  page.save.className = 'cr-save-btn';
  page.toggle = button(actions, 'Learning history', toggleHistory);
  page.reset = button(actions, 'Reset model', reset);
  chooseProvider();
}

function feedback(text, state) {
  page.status.textContent = text;
  page.status.dataset.state = state || '';
}

function busy(action) {
  page.content.inert = Boolean(action);
  page.save.disabled = Boolean(action) || !page.identity || !Object.keys(changes()).length;
  page.save.textContent = action === 'save' ? 'Saving…' : 'Save changes';
  page.toggle.disabled = Boolean(action) || !page.identity;
  page.reset.disabled = Boolean(action) || !page.identity;
  page.reload.disabled = Boolean(action);
  if (!action) page.save.disabled ||= !page.history.hidden;
}

function clearHistory() {
  page.body.hidden = false;
  page.history.hidden = true;
  page.history.replaceChildren();
  page.toggle.textContent = 'Learning history';
  page.cursor = undefined;
}

function chooseProvider() {
  clearHistory();
  page.picker.replaceChildren();
  page.body.replaceChildren();
  page.identity = null;
  busy('catalog');
  feedback('Loading models…');
  page.id = request('catalog', page.provider.value, '');
}

function chooseModel() {
  clearHistory();
  page.body.replaceChildren();
  page.identity = null;
  page.reset.textContent = 'Reset model';
  busy('read');
  feedback('Loading settings…');
  page.id = request('read', page.provider.value, page.model.value);
}

function submit(action, update, cursor) {
  feedback(action === 'history' ? 'Loading history…' : 'Saving…');
  busy(action);
  page.id = request(action, page.provider.value, page.model.value, { identity: page.identity, seq: page.seq, changes: update, cursor });
}

function changes() {
  var update = {};
  for (var field of page.body.querySelectorAll('select[data-key]')) {
    if (field.dataset.initial === field.value) continue;
    update[field.dataset.key] = field.value === 'Auto' ? null : field.value === 'Yes';
  }
  return update;
}

function edited() {
  var count = Object.keys(changes()).length;
  page.reset.textContent = 'Reset model';
  busy();
  feedback(count ? count + (count === 1 ? ' unsaved change' : ' unsaved changes') : 'No pending changes', count ? 'pending' : '');
  for (var field of page.body.querySelectorAll('select[data-key]')) {
    var note = field.closest('.cr-mi-row').querySelector('small');
    note.textContent = field.value === field.dataset.initial ? note.dataset.saved : 'Unsaved';
  }
}

function save() {
  var update = changes();
  if (Object.keys(update).length) submit('save', update);
}

function reset() {
  if (this.textContent === 'Reset model') {
    this.textContent = 'Confirm reset';
    feedback('Clear learned inputs and overrides? History is retained.', 'pending');
    return;
  }
  submit('reset', {});
}

function toggleHistory() {
  if (!page.history.hidden) {
    clearHistory();
    edited();
    return;
  }
  page.body.hidden = true;
  page.history.hidden = false;
  page.toggle.textContent = 'Back to settings';
  node('h3', 'Learning history', page.history);
  node('p', page.provider.value + ' / ' + page.model.value, page.history);
  node('p', 'Load a revision to edit its settings. Saving creates a new entry and keeps the original.', page.history);
  page.entries = node('section', '', page.history);
  page.more = button(page.history, 'Load older entries', history);
  page.more.hidden = true;
  page.content.scrollTop = 0;
  history();
}

function revision(item) {
  var row = node('div', '', page.entries);
  row.className = 'cr-mi-row';
  var copy = node('div', '', row);
  var op = item.operation;
  var titles = { import: 'Imported', accepted: 'Learned', save: 'Saved', confirm: 'Confirmed', reset: 'Reset' };
  var type = typeof op === 'string' ? op : op.op;
  node('strong', titles[type] + ' · #' + item.seq, copy);
  node('small', new Date(item.at).toLocaleString(), copy);
  for (var input of op.inputs || []) {
    var parts = input.split(' ');
    node('small', (labels[parts[0]] || parts[0].toUpperCase()) + ' · ' + parts[1], copy);
  }
  var load = button(row, 'Load & edit', loadRevision);
  function loadRevision() {
    if (Object.keys(changes()).length && load.textContent !== 'Replace draft') {
      load.textContent = 'Replace draft';
      feedback('Load this revision over your unsaved changes?', 'pending');
      return;
    }
    for (var field of page.body.querySelectorAll('select[data-key]')) {
      var value = item.values[field.dataset.key];
      field.value = value == null ? 'Auto' : value ? 'Yes' : 'No';
      var details = field.closest('details');
      if (details && field.value !== field.dataset.initial) details.open = true;
    }
    clearHistory();
    edited();
    page.content.scrollTop = 0;
    feedback('Loaded #' + item.seq + ' · ' + page.status.textContent, 'pending');
  }
}

function history() {
  submit('history', {}, page.cursor);
}

function capability(group, key, data) {
  var row = node('div', '', group);
  row.className = 'cr-mi-row';
  var copy = node('div', '', row);
  var title = labels[key] || key.toUpperCase();
  node('span', title, copy);
  var manual = data.manual[key];
  var value = manual === undefined ? 'Auto' : manual ? 'Yes' : 'No';
  var observed = data.observed[key];
  var source = manual !== undefined ? 'Manual' : observed ? 'Learned' : 'Provider';
  if (policy.documents.includes(key) && manual === undefined && data.manual.office !== undefined) source = 'Office default';
  var status = data.info[key] === undefined ? 'Unverified' : (data.info[key] ? 'Supported' : 'Disabled') + ' · ' + source;
  if (data.unconfirmed?.includes(key) && !observed && manual === undefined) status = 'Previous rejection unconfirmed';
  if (key === 'pdf' || policy.documents.includes(key)) {
    var support = policy.support(data.route, data.model, key === 'pdf' ? key : 'office', policy.types[key], {});
    if (support === 'convert' || support === 'unsupported') status = 'Conversion required';
  }
  var note = node('small', status, copy);
  note.dataset.saved = status;
  if (observed?.at) note.title = 'Last accepted ' + new Date(observed.at).toLocaleString();
  var field = node('select', '', row);
  field.setAttribute('aria-label', title);
  for (var choice of ['Auto', 'Yes', 'No']) field.add(new Option(choice, choice));
  field.dataset.initial = value;
  field.dataset.key = key;
  field.value = value;
  field.onchange = edited;
}

function showSettings(data) {
  clearHistory();
  var body = page.body;
  var expanded = body.querySelector('details')?.open;
  body.replaceChildren();
  page.identity = data.identity;
  if (data.behavior?.length) {
    var stats = node('details', '', body);
    node('summary', 'Local tool behavior', stats);
    for (var observation of data.behavior) node('p', observation.capability + ' · ' + observation.failures + ' failures in ' + observation.attempts + ' attempts · ' + observation.unresolved + ' consecutive failures', stats);
    function clearBehavior() { submit('resetBehavior', {}); }
    node('button', 'Reset tool behavior', stats).onclick = clearBehavior;
  }
  page.seq = data.seq;
  page.cursor = undefined;
  page.reset.textContent = 'Reset model';
  var header = node('header', '', body);
  node('h3', 'Input capabilities', header);
  node('small', data.modality + ' · ' + data.route, header);
  node('p', 'Auto uses provider information and successful requests. Yes and No override Auto.', body);
  var inputs = node('section', '', body);
  if (data.modality === 'chat') {
    var text = node('div', 'Text', inputs);
    text.className = 'cr-mi-row';
    node('small', 'Supported', text);
  }
  var group = inputs;
  for (var key of policy.inputKeys) {
    if (key === 'office') {
      group = node('details', '', inputs);
      group.open = expanded || false;
      node('summary', 'Office documents', group);
    }
    if (key === 'audio') group = inputs;
    if (key === 'files_api') {
      node('h3', 'Additional capabilities', body);
      group = node('section', '', body);
    }
    capability(group, key, data);
  }
  node('p', 'Converted files count as the format sent. API restrictions still apply.', body);
  busy();
}

export function receive(data) {
  if (data.action === 'active') {
    if (data.requestId !== activeRequest || data.model !== ds.getDashboardModel() || data.provider !== ds.getDashboardProvider()) return;
    if (data.error) {
      activeKey = null;
      return;
    }
    ds.state.inputCapabilities = { [data.provider + '/' + data.model]: data.info };
    ca.refreshAttachments(window._activeChatCtx, data.model, data.provider);
    return;
  }
  if (!page || data.requestId !== page.id) return;
  busy();
  feedback('');
  if (data.error) {
    if (data.action === 'history') clearHistory();
    busy();
    feedback(data.error, 'error');
    return;
  }
  if (data.action === 'catalog') {
    var provider = data.provider;
    var saved = ds.state.savedProviderConfigs?.[provider]?.model;
    var current = provider === ds.getDashboardProvider() ? ds.getDashboardModel() : saved;
    var models = new Set([current, saved, ...(ds.state.modelsByProvider[provider] || []), ...data.models]);
    page.model = select(page.picker, 'Model', models, current, chooseModel);
    if (page.model.value) chooseModel();
    else page.status.textContent = 'Refresh this provider’s models in Settings.';
  } else if (data.action === 'history') {
    for (var item of data.history) revision(item);
    page.cursor = data.cursor;
    page.more.hidden = !data.cursor;
    if (!page.entries.children.length) node('p', 'No history yet.', page.history);
    feedback(page.entries.children.length + ' entries loaded');
  } else {
    showSettings(data);
    if (data.action === 'read') feedback('No pending changes');
    else feedback('Saved for ' + data.model, 'success');
  }
}
