import * as policy from '../../UI/manager/models/attachmentSupport.js';

import * as store from './inputCapabilityStore.js';

export function preferences(config) {
  var state = store.entry(config).state;
  var manual = {};
  if (!state.ignoreLegacy) {
    for (var input of policy.inputKeys) {
      if (typeof config?.inputOverrides?.[input] === 'boolean') manual[input] = config.inputOverrides[input];
    }
  }
  for (var [key, value] of Object.entries(state.overrides)) {
    if (value === null) delete manual[key];
    else manual[key] = value;
  }
  return manual;
}

export function resolve(config) {
  var selected = store.entry(config);
  var info = { ...selected.state.declared, ...selected.metadata?.declared };
  for (var kind of Object.keys(selected.state.observed)) info[kind] = true;
  var manual = preferences(config);
  if (typeof manual.office === 'boolean') {
    for (var key of policy.documents) info[key] = manual.office;
  }
  return { ...info, ...manual };
}

export function registerModels(config, models) {
  return store.track(store.register(config, models)).catch(discoveryFailed);
}

function discoveryFailed() {
  console.warn('[INPUTS] Model list available without persisted metadata');
}

function rejection(reason) {
  if (/timeout|quota|billing|insufficient credits|image (?:format|size|dimensions|resolution)|image\/(?:png|jpeg|webp|gif)|authenticat|rate limit|too large|too long|encoding|invalid (image|file)|too many tokens|context length/i.test(reason)) return '';
  if (/only supports? (?:one|1|a single) image|at most (?:one|1) image/i.test(reason)) return 'multiple_images';
  if (/image.{0,35}only supported by certain models|model.{0,60}(?:cannot|can't) (?:see|read|understand) images|image input.{0,25}not available/i.test(reason)) return 'image';
  if (/only (?:supports?|accepts?) (?:a |application\/)?pdf|only pdf|must be (?:a )?pdf/i.test(reason)) return 'office';
  if (!/does not support|doesn't support|not supported|unsupported|only supports text|text.only model|cannot process|does not accept|not allowed|not permitted|only accepts text|invalid value.{0,50}(?:input_file|image_url)|unknown (?:field|parameter)/i.test(reason)) return '';
  if (/multiple images|more than one image/i.test(reason)) return 'multiple_images';
  if (/pdf/i.test(reason)) return 'pdf';
  if (/audio/i.test(reason)) return 'audio';
  if (/video/i.test(reason)) return 'video';
  if (/office|pptx?|xlsx?|\bdocx?\b|msword|wordprocessingml|word document/i.test(reason)) return 'office';
  if (/input_file|file input|file type|mime.?type|document|attachment|\bfiles?\b/i.test(reason)) return 'file';
  if (/image|vision/i.test(reason)) return 'image';
  if (/text.only model|only (?:supports|accepts) text|multimodal/i.test(reason)) return 'single';
  return '';
}

// Temporary file IDs do not carry MIME types on every API.
var uploadedFormats = new WeakMap();

export function rememberUpload(reference, mime) {
  uploadedFormats.set(reference, mime);
}

export function observe(config, messages, error) {
  var kinds = new Set();
  var images = 0;
  var uploaded = false;
  for (var message of messages) {
    if (message.role !== 'user') continue;
    images += message.images?.length || (message.image ? 1 : 0);
    for (var file of message.attachments || []) {
      var mime = policy.fileMime(file) || file.mime || uploadedFormats.get(file);
      if (uploadedFormats.has(file)) uploaded = true;
      if (mime) kinds.add(policy.format(mime));
    }
  }
  if (images) kinds.add('image');
  if (!kinds.size) return null;
  var reason = error ? [error.message || error, error.error?.message, error.code, error.error?.code].join(' ') : '';
  var status = Number(error?.status || error?.statusCode);
  if (status && ![400, 415, 422].includes(status)) return null;
  var failed = rejection(reason.replace(/_/g, ' ')) || rejection(reason);
  if (failed === 'office') {
    var docs = [];
    for (var key of policy.documents) {
      if (kinds.has(key)) docs.push(key);
    }
    failed = docs.length === 1 ? docs[0] : docs.length ? 'attachment' : failed;
  }
  if (failed === 'file') {
    var files = new Set(kinds);
    files.delete('image');
    if (files.size === 1) failed = files.values().next().value;
  }
  if (failed === 'single' && kinds.size === 1) failed = kinds.values().next().value;
  if (images > 1) kinds.add('multiple_images');
  var current = messages.at(-1);
  var freshImages = current?.images?.length || (current?.image ? 1 : 0);
  if (freshImages > 1 && failed === 'image' && !/text.only|only (?:supports|accepts) text/i.test(reason)) failed = 'multiple_images';
  if (error && !kinds.has(failed)) {
    if (failed === 'single' || failed === 'attachment' || (failed === 'file' && kinds.size > 1)) failed = 'attachment';
    else return null;
  }
  if (error) {
    var choices = failed === 'attachment' ? [...kinds] : [failed];
    var result = { info: null, failed, choices, images, status, reason: String(error.message || error).slice(0, 300) };
    store.ask({ provider: config.provider, model: config.model, baseUrl: config.baseUrl, apiType: config.apiType }, result);
    return result;
  }
  if (uploaded) kinds.add('files_api');
  var changes = {};
  var observed = store.entry(config).state.observed;
  for (var input of kinds) {
    if (!observed[input]?.supported) changes[input] = true;
  }
  if (!Object.keys(changes).length) return null;
  var saved = store.track(store.edit(config, 'accepted', changes));
  return { saved, kinds: [...kinds] };
}

export function attachmentError(config, kind) {
  var names = { pdf: 'PDF documents', office: 'Office documents', image: 'images',
    multiple_images: 'multiple images', video: 'video', audio: 'audio', attachment: 'this attachment combination' };
  var hint = kind === 'multiple_images' ? 'Send one image or switch models.' : 'Choose another model or remove the unsupported attachment.';
  var failure = new Error(config.model + ' rejected ' + (names[kind] || kind.toUpperCase()) + ' on this endpoint. ' + hint);
  failure.attachmentRejected = true;
  failure.rejectedKind = kind;
  failure.status = 400;
  return failure;
}
