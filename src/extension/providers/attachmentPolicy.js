import * as capabilities from './inputCapabilities.js';
import * as policy from '../../UI/manager/models/attachmentSupport.js';

export function validate(config, files, images) {
  if (files.length + images.length > 8) throw new Error('Attach up to eight files.');
  var route = policy.family(config.provider, config.apiType);
  var info = capabilities.resolve(config);
  if (images.length > 1 && info.multiple_images === false) throw new Error('Choose one image for this model.');
  var total = 0;
  for (var file of files) {
    var mime = policy.fileMime(file);
    if (!mime || typeof file.file_data !== 'string' || file.file_data.length > 7000000 ||
        typeof file.filename !== 'string' || !file.filename || /[\\/\x00-\x1f]/.test(file.filename) ||
        file.file_id || file.uri) throw new Error('Invalid file attachment.');
    var encoded = file.file_data.slice(file.file_data.indexOf(',') + 1);
    var bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > 5242880 || bytes.toString('base64') !== encoded || !policy.validSignature(mime, bytes)) {
      throw new Error('Invalid file data for ' + file.filename);
    }
    var result = policy.support(route, config.model, policy.kindOf(mime), mime, info);
    if (['convert', 'unsupported'].includes(result)) throw new Error(file.filename + ' is unsupported by this model or API. Switch models or remove the file.');
    total += bytes.length;
  }
  for (var image of images) {
    if (typeof image !== 'string' || image.length > 7000000 ||
        policy.support(route, config.model, 'image', '', info) === 'unsupported') throw new Error('Unsupported image for this model.');
    var match = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(image);
    var data = match ? image.slice(match[0].length) : image;
    var raw = Buffer.from(data, 'base64');
    if (raw.length > 5242880 || raw.toString('base64') !== data ||
        !policy.validSignature(match?.[1] || 'image/png', raw)) throw new Error('Invalid image attachment. Choose a PNG, JPEG or WebP under 5 MiB.');
    total += raw.length;
  }
  if (total > 12 * 1024 * 1024) throw new Error('Attachments exceed 12 MiB.');
}

export function filterHistory(history, config) {
  var oneImage = capabilities.resolve(config).multiple_images === false;
  var retained = false;
  for (var i = history.length - 1; i >= 0; i--) {
    var message = history[i];
    if (!message?.attachments?.length && !message?.images?.length && !message?.image) continue;
    if (message.role !== 'user') continue;
    var same = !message.provider || message.provider === config.provider;
    var copy = { ...message };
    var images = message.images || (message.image ? [message.image] : []);
    var files = message.attachments || [];
    var keptImages = [];
    var keptFiles = [];
    if (same) {
      for (var image of images) {
        try {
          if (oneImage && retained) break;
          validate(config, [], [image]);
          retained = true;
          keptImages.push(image);
        } catch {
          // Keep other supported parts of this turn.
        }
      }
      for (var file of files) {
        try {
          validate(config, [file], []);
          keptFiles.push(file);
        } catch {
          // Retain original bytes only in the source conversation.
        }
      }
    }
    if (keptImages.length === images.length && keptFiles.length === files.length) continue;
    delete copy.images;
    delete copy.image;
    delete copy.attachments;
    if (keptImages.length) copy.images = keptImages;
    if (keptFiles.length) copy.attachments = keptFiles;
    copy.content = (copy.content || '') + '\n[Previous binary attachments omitted for this provider/model: ' +
      (images.length - keptImages.length) + ' images, ' + (files.length - keptFiles.length) + ' files.]';
    history[i] = copy;
  }
}

export function allowChild(parent, child, granted) {
  return granted === true && Boolean(parent?.provider && parent.model) &&
    parent.provider === child.provider && parent.model === child.model &&
    parent.apiType === child.apiType && parent.baseUrl === child.baseUrl && parent.apiKey === child.apiKey;
}

// Filter only earlier inputs on the outbound projection. The current user turn
// and explicit recalls must never silently lose a requested attachment.
export function projectHistory(messages, config, session, rejected) {
  var info = capabilities.resolve(config);
  if (rejected) info[rejected] = false;
  if (!Object.values(info).includes(false)) return messages;
  var current = -1;
  var images = session?.images?.length || 0;
  var resume = session?.isContinuation && !images && !session.attachments?.length;
  for (var i = messages.length - 1; !resume && i >= 0; i--) {
    var turn = messages[i];
    if (turn.role !== 'user' || turn.isSystemFeedback || turn.kind === 'notice' || turn.source === 'tool_visual_observation') continue;
    current = i;
    images = Math.max(images, turn.images?.length || (turn.image ? 1 : 0));
    if ((rejected === 'image' && images) || (rejected === 'multiple_images' && images > 1)) return messages;
    for (var file of turn.attachments || []) {
      if (rejected && policy.format(policy.fileMime(file)) === rejected) return messages;
    }
    break;
  }
  if (rejected && (session?.recalled?.size || rejected === 'attachment' || info[rejected] !== false)) return messages;
  var result = messages;
  for (var j = messages.length - 1; j >= 0; j--) {
    var message = messages[j];
    if (j === current || message.role !== 'user') continue;
    var original = message.images || (message.image ? [message.image] : []);
    var kept = original;
    if (info.image === false) kept = [];
    else if (info.multiple_images === false) kept = original.slice(0, Math.max(0, 1 - images));
    images += kept.length;
    var files = [];
    for (var part of message.attachments || []) {
      var mime = policy.fileMime(part);
      if ((info[policy.format(mime)] ?? info[policy.kindOf(mime)]) !== false) files.push(part);
    }
    if (kept.length === original.length && files.length === (message.attachments?.length || 0)) continue;
    if (result === messages) result = messages.slice();
    var copy = { ...message };
    delete copy.images;
    delete copy.image;
    delete copy.attachments;
    if (kept.length) copy.images = kept;
    if (files.length) copy.attachments = files;
    copy.content = message.source === 'tool_visual_observation' && !kept.length
      ? '[Screenshot unavailable on this model. Use text and DOM observations.]'
      : (message.content || '') + '\n[Unsupported earlier attachments omitted. Use the available text only.]';
    result[j] = copy;
  }
  return result;
}
