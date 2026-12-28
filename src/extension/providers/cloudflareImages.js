import { getProviderTimeout } from './modelClassifier.js';

var schnell = '@cf/black-forest-labs/flux-1-schnell';

// Workers AI exposes chat at /ai/v1, but native inference at /ai/run/{model}.
// Only rewrite the direct account endpoint, never a third-party proxy.
export function workersImageEndpoint(config) {
  var base = String(config?.baseUrl || '').trim().replace(/\/+$/, '');
  var match = /^(?:https:\/\/)?api\.cloudflare\.com\/client\/v4\/accounts\/([a-z0-9_-]+)\/ai(?:\/v1|\/run)?$/i.exec(base);
  if (!match || !/^@(?:cf|hf)\/[\w-]+\/[\w][\w.-]*$/.test(config.model)) return '';
  return 'https://api.cloudflare.com/client/v4/accounts/' + match[1] + '/ai/run/' + config.model;
}

export function workersPromptLimit(config) {
  if (config?.model === schnell && workersImageEndpoint(config)) return 2048;
}

function imageData(bytes) {
  var mime;
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mime = 'jpeg';
  else if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') mime = 'png';
  else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') mime = 'webp';
  else throw new Error('Cloudflare Workers AI returned invalid or unsupported image data.');
  return 'data:image/' + mime + ';base64,' + bytes.toString('base64');
}

function workersError(message, status) {
  var error = new Error(message);
  error.status = status;
  error.isAuthError = status === 401 || status === 403;
  return error;
}

export async function generateWorkersImage(endpoint, config, prompt, options) {
  var limit = workersPromptLimit(config);
  if (limit && Array.from(prompt).length > limit) {
    throw workersError('FLUX.1 Schnell accepts up to 2048 characters. Shorten the image prompt and try again.', 400);
  }
  var timeout = AbortSignal.timeout(getProviderTimeout(config));
  var signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  var headers = { Authorization: 'Bearer ' + config.apiKey };
  var body;
  if (config.model.startsWith('@cf/black-forest-labs/flux-2-')) {
    body = new FormData();
    body.append('prompt', prompt);
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ prompt });
  }
  var response = await fetch(endpoint, { method: 'POST', headers, body, signal, redirect: 'error' });
  if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
    return imageData(Buffer.from(await response.arrayBuffer()));
  }
  var data;
  try {
    data = await response.json();
  } catch (error) {
    if (signal.aborted) throw error;
    throw workersError('Cloudflare Workers AI returned an unexpected response (HTTP ' + response.status + ').', response.status);
  }
  if (!response.ok || data?.success === false || data?.errors?.length) {
    var issue = data?.errors?.[0];
    var code = issue?.code ? ', code ' + issue.code : '';
    var detail = issue?.message || data?.error?.message || response.statusText || 'Generation failed';
    throw workersError('Cloudflare Workers AI (HTTP ' + response.status + code + '): ' + detail, response.status);
  }
  var value = data?.result?.image || data?.image;
  if (typeof value !== 'string' || !value) throw new Error('Cloudflare Workers AI returned no image.');
  var encoded = value.replace(/^data:image\/(?:jpeg|png|webp)(?:;charset=utf-8)?;base64,/i, '');
  return imageData(Buffer.from(encoded, 'base64'));
}
