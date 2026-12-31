import * as endpointUrl from './providerEndpoint.js';
import * as capabilities from './inputCapabilities.js';
import * as timers from 'node:timers/promises';
import * as policy from '../../UI/manager/models/attachmentSupport.js';
import * as gemini from './providerGemini.js';

// Keep temporary identifiers and credentials out of the transcript and journal.
var runs = new WeakMap();

async function request(url, options) {
  var response = await fetch(url, { ...options, redirect: 'error' });
  if (!response.ok) {
    var failure = new Error('File upload failed (HTTP ' + response.status + '). Check provider support or turn off file uploads and send inline.');
    failure.status = response.status;
    failure.attachmentRejected = [400, 404, 405, 413, 415, 422].includes(response.status);
    throw failure;
  }
  return response;
}

async function uploadGemini(config, file, bytes, mime, pool, signal) {
  var base = new URL(gemini.nativeBase(config));
  var upload = new URL(base);
  upload.pathname = upload.pathname.replace(/(\/v[\w.]+)$/, '/upload$1') + '/files';
  var headers = gemini.nativeHeadersFor(config);
  var start = await request(upload, {
    method: 'POST', signal,
    headers: { ...headers, 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.length), 'X-Goog-Upload-Header-Content-Type': mime },
    body: JSON.stringify({ file: { display_name: file.filename } })
  });
  var target = start.headers.get('x-goog-upload-url');
  if (!target || new URL(target).origin !== base.origin) throw new Error('Unexpected Files API upload destination.');
  var completed = await request(target, {
    method: 'POST', signal, body: bytes,
    headers: { 'Content-Type': mime, 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }
  });
  var result = (await completed.json()).file;
  if (!/^files\/[\w-]+$/.test(result?.name || '')) throw new Error('Missing Gemini file name.');
  var url = base.href + '/' + result.name;
  pool.cleanup.push({ url, headers });
  while (result.state === 'PROCESSING') {
    await timers.setTimeout(1000, undefined, { signal });
    result = await (await request(url, { headers, signal })).json();
  }
  if (!result.uri || (result.state && result.state !== 'ACTIVE')) throw new Error('Gemini could not process this file.');
  return { uri: result.uri, mime };
}

async function uploadFile(config, route, file, pool, parentSignal) {
  var timeout = AbortSignal.timeout(120000);
  var signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
  var bytes = Buffer.from(file.file_data.split(',')[1], 'base64');
  var mime = policy.fileMime(file);
  if (route === 'gemini') return uploadGemini(config, file, bytes, mime, pool, signal);
  var anthropic = route === 'anthropic';
  var endpoint = anthropic ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1';
  if (!config.baseUrl && config.provider.startsWith('compatible')) throw new Error('Configure a Files API base URL.');
  var url = endpointUrl.base(config.baseUrl || endpoint) + '/files';
  var headers = {};
  var body = new FormData();
  if (config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey;
  if (anthropic) {
    if (config.apiKey) headers['x-api-key'] = config.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-beta'] = 'files-api-2025-04-14';
  } else body.append('purpose', 'user_data');
  body.append('file', new Blob([bytes], { type: mime }), file.filename);
  var response = await request(url, { method: 'POST', headers, body, signal });
  var id = (await response.json()).id;
  if (!/^[\w-]+$/.test(id || '')) throw new Error('Missing Files API ID.');
  pool.cleanup.push({ url: url + '/' + id, headers });
  return { file_id: id };
}

export async function prepareMessages(config, messages, session, signal, countOperation) {
  if (!session?.uploadAttachments || !session.attachments?.length) return messages;
  if (capabilities.resolve(config).files_api === false) {
    var denied = new Error('This endpoint does not support the Files API. Turn off file uploads and send inline.');
    denied.attachmentRejected = true;
    throw denied;
  }
  var pool = runs.get(session);
  if (!pool) {
    pool = { cache: new Map(), cleanup: [] };
    runs.set(session, pool);
  }
  var route = policy.family(config.provider, config.apiType);
  var wire = messages.slice();
  for (var i = wire.length - 1; i >= 0; i--) {
    var message = wire[i];
    if (message.role !== 'user' || !message.attachments?.length) continue;
    var parts = [];
    for (var file of message.attachments) {
      var current = false;
      for (var item of session.attachments) {
        if (item.filename === file.filename && item.file_data === file.file_data) current = true;
      }
      if (!current || !policy.canUpload(route, policy.kindOf(policy.fileMime(file)))) {
        parts.push(file);
        continue;
      }
      var key = JSON.stringify([config.provider, route, config.baseUrl, config.apiKey, file.filename, file.file_data]);
      if (!pool.cache.has(key)) {
        if (countOperation) countOperation('upload');
        pool.cache.set(key, await uploadFile(config, route, file, pool, signal));
      }
      var reference = pool.cache.get(key);
      capabilities.rememberUpload(reference, policy.fileMime(file));
      parts.push(reference);
    }
    wire[i] = { ...message, attachments: parts };
    break;
  }
  return wire;
}

async function removeFile(entry) {
  try {
    await request(entry.url, { method: 'DELETE', headers: entry.headers, signal: AbortSignal.timeout(10000) });
  } catch {
    console.warn('[FILES] Temporary file cleanup failed. Check the provider’s file storage.');
  }
}

export async function release(session) {
  var pool = runs.get(session);
  if (!pool) return;
  runs.delete(session);
  await Promise.all(pool.cleanup.map(removeFile));
}
