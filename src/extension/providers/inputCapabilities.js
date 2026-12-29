import * as policy from '../../UI/manager/models/attachmentSupport.js';

import * as store from './inputCapabilityStore.js';

export function resolve(config) {
  var record = store.entry(config);
  var info = { ...record.declared };
  for (var kind of Object.keys(record.observed)) {
    var value = record.observed[kind];
    if (value.until > Date.now()) info[kind] = value.supported;
    else delete record.observed[kind];
  }
  return { ...info, ...config.inputOverrides };
}

export function registerModels(config, models) {
  var changed = false;
  for (var item of models || []) {
    if (!item) continue;
    var model = typeof item === 'string' ? item : item.id || item.name || item.model;
    if (!model) continue;
    var cfg = { ...config, model };
    var record = store.entry(cfg);
    var declared = policy.metadata(item);
    if (Object.keys(declared).length && JSON.stringify(record.declared) !== JSON.stringify(declared)) {
      record.declared = declared;
      changed = true;
    }
    if (typeof item === 'object' && Object.isExtensible(item)) {
      item.inputSupport = { ...record.declared };
      item.learnedInputs = { ...record.observed };
      item.apiType = config.apiType;
    }
  }
  if (changed) store.save();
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

export function observe(config, messages, error) {
  var kinds = new Set();
  var images = 0;
  for (var message of messages) {
    if (message.role !== 'user') continue;
    images += message.images?.length || (message.image ? 1 : 0);
    for (var file of message.attachments || []) kinds.add(policy.kindOf(policy.fileMime(file)));
  }
  if (images) kinds.add('image');
  if (!kinds.size) return null;
  var reason = error ? [error.message || error, error.error?.message, error.code, error.error?.code].join(' ') : '';
  var status = Number(error?.status || error?.statusCode);
  if (status && ![400, 415, 422].includes(status)) return null;
  var failed = rejection(reason.replace(/_/g, ' ')) || rejection(reason);
  if (failed === 'file') {
    var files = new Set(kinds);
    files.delete('image');
    if (files.size === 1) failed = files.values().next().value;
  }
  if (failed === 'single' && kinds.size === 1) failed = kinds.values().next().value;
  if (images > 1) kinds.add('multiple_images');
  if (error && !kinds.has(failed)) {
    if ((failed === 'file' && kinds.size > 1) || failed === 'single') return { info: null, failed: 'attachment' };
    return null;
  }
  var record = store.entry(config);
  var changed = false;
  for (var kind of error ? [failed] : kinds) {
    var prior = record.observed[kind];
    if (prior?.supported === !error && prior.until > Date.now() + 6 * 86400000) continue;
    changed = true;
    record.observed[kind] = { supported: !error, until: Date.now() + 7 * 86400000 };
  }
  if (changed) store.save();
  return { info: resolve(config), learnedInputs: { ...record.observed }, failed };
}

export function attachmentError(config, kind) {
  var names = { pdf: 'PDF documents', office: 'Office documents', image: 'images',
    multiple_images: 'multiple images', video: 'video', audio: 'audio', attachment: 'this attachment combination' };
  var hint = kind === 'multiple_images' ? 'Send one image or switch models.' : 'Choose another model or remove the unsupported attachment.';
  var failure = new Error(config.model + ' rejected ' + names[kind] + ' on this endpoint. ' + hint);
  failure.attachmentRejected = true;
  failure.rejectedKind = kind;
  failure.status = 400;
  return failure;
}
