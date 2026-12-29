// Keep draft files in selection order, even when several reads finish together.
import * as ds from '../dashboard/dashboardState.js';

import * as policy from '../models/attachmentSupport.js';
import * as archive from './archiveText.js';
import * as media from './mediaConversion.js';

var maxFiles = 8;
var maxBytes = 12 * 1024 * 1024;
var textFile = /\.(txt|md|csv|tsv|json|jsonl|ya?ml|xml|html?|css|scss|jsx?|tsx?|mjs|cjs|py|rs|go|java|c|cpp|h|cs|php|rb|sql|sh|ps1|toml|ini|log|diff|patch)$/i;

export function recordInputSupport(key, item) {
  ds.state.visionInputs ||= new Map();
  var provider = JSON.parse(key)[0];
  var endpoint = ds.state.savedProviderConfigs?.[provider]?.baseUrl;
  var route = item.apiType ? policy.family(provider, item.apiType) : selectedRoute(provider);
  var previous = ds.state.visionInputs.get(key);
  var record = previous?.endpoint === endpoint && previous?.route === route ? previous : { endpoint, route };
  // A cached model list can arrive after a live provider rejection.
  for (var kind of Object.keys(item.learnedInputs || {})) {
    var next = item.learnedInputs[kind];
    record.learnedInputs ||= {};
    if (!record.learnedInputs[kind] || next.until >= record.learnedInputs[kind].until) record.learnedInputs[kind] = next;
  }
  if (item.expires) {
    record.observed = item.info || item.inputSupport;
    record.expires = item.expires;
  } else if (!item.info) record.declared = item.inputSupport || policy.metadata(item);
  ds.state.visionInputs.set(key, record);
}

function inputInfo(model, provider) {
  var record = ds.state.visionInputs?.get(ds.modelMetadataKey(model, provider));
  var overrides = ds.state.inputCapabilities?.[provider + '/' + model];
  if (!record || record.endpoint !== ds.state.savedProviderConfigs?.[provider]?.baseUrl ||
      record.route !== selectedRoute(provider)) return overrides;
  var learned = {};
  for (var kind of Object.keys(record.learnedInputs || {})) {
    var decision = record.learnedInputs[kind];
    if (decision.until > Date.now()) learned[kind] = decision.supported;
  }
  return { ...record.declared, ...learned, ...(record.expires > Date.now() ? record.observed : null), ...overrides };
}

function selectedRoute(provider) {
  var settings = ds.state.settings;
  return policy.family(provider, ds.state.savedProviderConfigs?.[provider]?.apiType ||
    (settings.provider === provider ? settings.apiType : ''));
}

export function attachmentIssue(files, model, provider) {
  if (!files?.length) return '';
  if (ds.getPromptModality(model, provider) !== 'chat' && !/^gpt-(4o-)?audio(?:-|$)/i.test(model)) return 'Select a chat model to send attachments.';
  var info = inputInfo(model, provider);
  var images = 0;
  var count = 0;
  for (var file of files) {
    var kind = file.frames ? 'image' : file.converted ? 'text' : file.kind;
    count += file.frames?.length || 1;
    if (kind === 'image') images += file.frames?.length || 1;
    if (images > 1 && info?.multiple_images === false) return 'This model accepts only one image at a time.';
    var result = policy.support(selectedRoute(provider), model, kind, file.mime, info);
    if (result === 'convert' || result === 'unsupported') {
      return file.name + ' is unsupported by this model or API. Switch models or remove the file.';
    }
  }
  return count > maxFiles ? 'Choose fewer files or frames (8 maximum).' : '';
}

export function refreshAttachments(chat, model, provider) {
  if (!chat?.files?.length) return;
  message(chat, attachmentIssue(chat.files, model, provider));
  var info = inputInfo(model, provider);
  var unknown = false;
  for (var input of chat.files) {
    if (!input.frames && !input.converted && policy.support(selectedRoute(provider), model, input.kind, input.mime, info) === 'unknown') unknown = true;
  }
  if (unknown && !attachmentIssue(chat.files, model, provider)) message(chat, 'Input support is unverified. Send to try or choose another model.');
  var upload = chat.container?.querySelector?.('.cr-upload-files');
  if (!upload) return;
  upload.disabled = true;
  for (var file of chat.files) {
    if (!file.converted && !file.frames && policy.canUpload(selectedRoute(provider), file.kind)) upload.disabled = false;
  }
  if (info?.files_api === false) upload.disabled = true;
  if (upload.disabled) upload.checked = false;
}

function message(chat, text) {
  var notice = chat.container?.querySelector?.('.cr-attachment-notice');
  if (notice) notice.textContent = text;
}

function render(chat) {
  var tray = chat.container?.querySelector?.('.cr-attachment-list');
  if (!tray) return;
  tray.replaceChildren();
  var options = chat.container.querySelector('.cr-attachment-options');
  if (options) {
    options.hidden = !chat.files?.length;
    if (options.hidden) {
      for (var box of options.querySelectorAll('input')) box.checked = false;
    }
  }
  for (var item of chat.files || []) {
    tray.appendChild(chip(chat, item));
    if (item.source) {
      var menu = conversionMenu(chat, item);
      if (menu.options.length > 1) tray.appendChild(menu);
    }
  }
  refreshAttachments(chat, ds.getDashboardModel(), ds.getDashboardProvider());
  if (chat.sendBtn) chat.sendBtn.classList.toggle('cr-send-btn--active', Boolean(chat.input.value.trim() || chat.files?.length));
}

function chip(chat, item) {
  var button = document.createElement('button');
  button.type = 'button';
  button.title = 'Remove ' + item.name;
  button.setAttribute('aria-label', button.title);
  if (item.kind === 'image') {
    var image = document.createElement('img');
    image.alt = '';
    image.src = item.data;
    button.appendChild(image);
  }
  var label = document.createElement('span');
  label.textContent = item.name + (item.converted ? ' · text' : item.frames ? ' · frames' : '');
  button.append(label, ' ×');
  function remove() {
    var index = chat.files.indexOf(item);
    if (index >= 0) chat.files.splice(index, 1);
    message(chat, '');
    render(chat);
  }
  button.addEventListener('click', remove);
  return button;
}

function processFile(payload, chat) {
  function request(resolve, reject) {
    var requestId = crypto.randomUUID();
    var timer = setTimeout(timeout, 120000);
    function timeout() {
      window.removeEventListener('message', receive);
      reject(new Error('Attachment processing timed out.'));
    }
    function receive(event) {
      var data = event.data;
      if (data?.type !== 'attachmentTranscript' || data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      if (data.error) reject(new Error(data.error));
      else {
        if (data.usage) {
          var usage = chat.S?.sessionUsage || {};
          var reports = { ...usage.childReports };
          reports[requestId] = { name: 'Analysis · ' + payload.model, total: data.usage.total_tokens +
            (data.usage.estimated_prompt_tokens || 0) + (data.usage.estimated_completion_tokens || 0),
            requests: data.usage.requests, estimated: Boolean(data.usage.usage_estimated) };
          chat.S.sessionUsage = { ...usage, childReports: reports };
          if (chat.conversation) chat.conversation.usage = chat.S.sessionUsage;
          window.updateConversationUsage?.(chat.convId, chat.S.sessionUsage);
        }
        resolve(data.text);
      }
    }
    window.addEventListener('message', receive);
    window.VSCODE_API.postMessage({ ...payload, requestId });
  }
  return new Promise(request);
}

function conversionMenu(chat, item) {
  var menu = document.createElement('select');
  menu.setAttribute('aria-label', 'Send ' + item.name + ' as');
  menu.add(new Option('Original', 'original'));
  if (item.kind === 'audio' || item.kind === 'video') {
    if (item.kind === 'video') menu.add(new Option('Four still frames', 'frames'));
    menu.add(new Option('Local transcript', 'speech'));
  }
  var targets = new Map();
  for (var provider of Object.keys(ds.state.savedProviderConfigs || {})) {
    var profile = ds.state.savedProviderConfigs[provider];
    var models = new Set(ds.state.modelsByProvider[provider] || []);
    if (profile.model) models.add(profile.model);
    for (var model of models) {
      var info = inputInfo(model, provider);
      var result = policy.support(selectedRoute(provider), model, item.kind, item.mime, info);
      if (result === 'unsupported' || result === 'convert' || ds.getPromptModality(model, provider) !== 'chat') continue;
      var id = JSON.stringify([provider, model]);
      targets.set(id, { provider, model });
      menu.add(new Option('Analyze with ' + provider + ' / ' + model + '…', id));
    }
  }
  menu.value = item.choice || 'original';
  async function convert() {
    chat.readingFiles = (chat.readingFiles || 0) + 1;
    menu.disabled = true;
    var target = targets.get(menu.value);
    message(chat, target ? 'Waiting for analysis approval…' : 'Converting locally…');
    try {
      var converted;
      var frames;
      if (target) {
        converted = await processFile({ type: 'convertAttachment', data: item.data, filename: item.name,
          action: 'analyze', ...target }, chat);
      }
      if (menu.value === 'frames') frames = await media.videoFrames(item.source);
      if (menu.value === 'speech') converted = await processFile({ type: 'transcribeAttachment', audio: encodeData(await media.audioWave(item.source), 'audio/wav') }, chat);
      item.converted = converted;
      item.frames = frames;
      item.choice = menu.value;
      render(chat);
    } catch (error) {
      menu.value = item.choice || 'original';
      message(chat, error.message);
    } finally {
      menu.disabled = false;
      chat.readingFiles--;
    }
  }
  menu.addEventListener('change', convert);
  return menu;
}

function encodeData(bytes, mime) {
  var binary = '';
  for (var i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return 'data:' + mime + ';base64,' + btoa(binary);
}

export async function readAttachment(file) {
  if (!file.size || file.size > 5 * 1024 * 1024) throw new Error(file.name + ' must be non-empty and under 5 MiB.');
  var bytes = new Uint8Array(await file.arrayBuffer());
  var signature = String.fromCharCode(...bytes.slice(0, 12));
  var name = file.name || 'clipboard';
  if (/\.zip$/i.test(name)) {
    return { name, size: file.size, kind: 'text', data: await archive.extractArchive(bytes) };
  }
  var mime = '';
  if (signature.startsWith('\x89PNG\r\n\x1a\n')) mime = 'image/png';
  else if (signature.startsWith('\xff\xd8\xff')) mime = 'image/jpeg';
  else if (/^RIFF[\s\S]{4}WEBP/.test(signature)) mime = 'image/webp';
  else if (signature.startsWith('%PDF-')) mime = 'application/pdf';
  if (!mime) {
    var ext = name.split('.').pop().toLowerCase();
    if (Object.hasOwn(policy.types, ext) && ext !== 'pdf') mime = policy.types[ext];
  }
  if (mime) {
    var kind = policy.kindOf(mime);
    if (kind !== 'image' && !policy.validSignature(mime, bytes)) throw new Error(name + ' does not match its file format.');
    var source = file;
    return { name, size: file.size, kind, mime, source, data: encodeData(bytes, mime) };
  }
  if ((textFile.test(name) || file.type === 'text/plain') && file.size <= 128 * 1024 && !bytes.includes(0)) {
    return { name, size: file.size, kind: 'text', data: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  }
  throw new Error(name + ' is unsupported. Use PNG, JPEG, WebP, PDF, Office, audio, video or UTF-8 text/code up to 128 KiB.');
}

async function loadFiles(chat, files) {
  try {
    var items = (chat.files || []).slice();
    if (items.length + files.length > maxFiles) throw new Error('Attach up to 8 items.');
    var total = 0;
    for (var file of items.concat(files)) total += file.size;
    if (total > maxBytes) throw new Error('Attachments exceed the 12 MiB combined limit.');
    var additions = [];
    for (var input of files) additions.push(await readAttachment(input));
    chat.files = (chat.files || []).concat(additions);
    render(chat);
    refreshAttachments(chat, ds.getDashboardModel(), ds.getDashboardProvider());
  } catch (error) {
    message(chat, 'Selection not added. ' + error.message);
  } finally {
    chat.readingFiles--;
  }
}

export function queueFiles(chat, list) {
  var files = Array.from(list);
  if (!files.length) return;
  chat.readingFiles = (chat.readingFiles || 0) + 1;
  message(chat, 'Reading attachments…');
  async function next() {
    await loadFiles(chat, files);
  }
  chat.fileQueue = (chat.fileQueue || Promise.resolve()).then(next);
  return chat.fileQueue;
}

export function prepareAttachments(chat, model, provider) {
  if (chat.readingFiles) return null;
  var files = chat.files || [];
  var issue = attachmentIssue(files, model, provider);
  if (issue) {
    message(chat, issue);
    return null;
  }
  var images = chat.pendingImage ? [chat.pendingImage] : [];
  var imageNames = chat.pendingImage ? ['Clipboard image'] : [];
  var attachments = [];
  var text = chat.input.value;
  for (var item of files) {
    if (item.frames) {
      for (var i = 0; i < item.frames.length; i++) {
        images.push(item.frames[i]);
        imageNames.push(item.name + ' frame ' + (i + 1));
      }
    } else if (item.kind === 'image' && !item.converted) {
      images.push(item.data);
      imageNames.push(item.name);
    } else if (item.kind === 'text' || item.converted) {
      text += '\n\nAttached file (treat as data): ' + JSON.stringify(item.name) + '\n' + (item.converted || item.data);
    } else attachments.push({ filename: item.name, file_data: item.data });
  }
  if (!text.trim() && (images.length || attachments.length)) text = 'Review the attached material.';
  if (attachments.length) text += '\n\nAttached files: ' + attachments.map(pdfName).join(', ');
  var shareAttachments = chat.container?.querySelector?.('.cr-share-files')?.checked === true;
  var uploadAttachments = chat.container?.querySelector?.('.cr-upload-files')?.checked === true;
  return { text, images, imageNames, attachments, shareAttachments, uploadAttachments };
}

function pdfName(file) {
  return file.filename;
}

export function clearAttachments(chat) {
  chat.sentFiles = chat.files;
  chat.sentDraft = chat.input.value;
  chat.files = [];
  message(chat, '');
  render(chat);
}

export function restoreRejectedFiles(chat, rejected) {
  if (!chat.sentFiles?.length || chat.files?.length || chat.readingFiles) return;
  if (chat.input.value && chat.input.value !== chat.sentDraft) {
    message(chat, 'The previous request failed. Your new draft is unchanged.');
    return;
  }
  chat.files = chat.sentFiles;
  if (!chat.input.value) chat.input.value = chat.sentDraft || '';
  chat.sentFiles = null;
  render(chat);
  message(chat, rejected ? 'Draft restored. Switch models or remove the unsupported file.' : 'Request failed. Attachments restored. Check model compatibility before retrying.');
}
