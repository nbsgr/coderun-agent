// modelClassifier.js — Classifies model modalities (chat, image, video, embedding, audio, decision)
// Implements Strategy 1 (Provider metadata inspection) with deterministic token fallbacks.

export function extractModelModality(rawModelOrId) {
  if (!rawModelOrId) return 'chat';
  var m = typeof rawModelOrId === 'object' ? rawModelOrId : { id: String(rawModelOrId) };
  var id = String(m.id || m.name || '').toLowerCase();

  // Decision and embedding endpoints cannot serve language-model turns, even with text inputs.
  var outputs = m.architecture?.output_modalities || m.output_modalities;
  var fields = [m.type, m.modality, m.task, m.architecture?.modality];
  for (var list of [m.modalities, outputs]) {
    if (!Array.isArray(list)) continue;
    for (var output of list) {
      var kind = String(output).toLowerCase();
      if (kind === 'decision') return kind;
      if (kind === 'embedding' || kind === 'embeddings') return 'embedding';
    }
  }
  for (var field of fields) {
    if (/(?:^|->|^text-to-)embeddings?$/i.test(String(field || '').trim())) return 'embedding';
    if (/(?:^|->|^text-to-)decision(?:[-_]generation)?$/i.test(String(field || '').trim())) return 'decision';
  }
  if (/^(?:subquadratic\/)?subq-snap-1\.3(?:$|:)/i.test(id)) return 'decision';

  // 1. Direct type field from provider (Strategy 1)
  if (m.type) {
    var t = String(m.type).toLowerCase();
    if (t === 'video' || t === 'image' || t === 'embedding' || t === 'audio' || t === 'chat') {
      return t;
    }
  }

  // 2. Modalities array (e.g. ["image"] or ["video"] or ["text"])
  if (Array.isArray(m.modalities) && m.modalities.length > 0) {
    var mods = [];
    for (var i = 0; i < m.modalities.length; i++) {
      mods.push(String(m.modalities[i]).toLowerCase());
    }
    if (mods.indexOf('video') !== -1) return 'video';
    if (mods.indexOf('image') !== -1 && mods.indexOf('text') === -1) return 'image';
    if (mods.indexOf('embedding') !== -1) return 'embedding';
    if (mods.indexOf('audio') !== -1 && mods.indexOf('text') === -1) return 'audio';
  }

  // 3. Architecture / Task / Capabilities metadata
  if (m.architecture && m.architecture.modality) {
    var archMod = String(m.architecture.modality).toLowerCase();
    if (archMod === 'video' || archMod === 'image' || archMod === 'embedding' || archMod === 'audio') {
      return archMod;
    }
  }
  if (m.task) {
    var task = String(m.task).toLowerCase();
    if (task.indexOf('text-to-video') !== -1 || task.indexOf('video') !== -1) return 'video';
    if (task.indexOf('text-to-image') !== -1 || task.indexOf('image') !== -1) return 'image';
    if (task.indexOf('embedding') !== -1) return 'embedding';
    if (task.indexOf('audio') !== -1 || task.indexOf('speech') !== -1) return 'audio';
  }

  // 4. Token heuristics on model ID (Strategy 2 fallback safety)
  if (/(?:^|[-_])video(?:[-_]|$)|sora|kling|runway|cogvideo|luma|pika/i.test(id)) {
    return 'video';
  }
  if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(id)) {
    return 'image';
  }
  if (/(?:^|[-_/])embed(?:dings?)?(?:[-_:/.]|$)|text-similarity|bge-/i.test(id)) {
    return 'embedding';
  }
  if (/(?:^|[-_])whisper(?:[-_]|$)|tts|audio|speech/i.test(id)) {
    return 'audio';
  }

  return 'chat';
}

export function chatModelError(model, modality) {
  if (modality !== 'decision' && modality !== 'embedding') return '';
  var label = modality === 'embedding' ? 'an embedding' : 'a decision';
  return model + ' is ' + label + ' model. Select a language model for chat.';
}

export function isLocalEndpoint(config) {
  if (!config) return true;
  var provider = String(config.provider || '').toLowerCase();
  if (provider === 'ollama') return true;

  var baseUrl = String(config.baseUrl || '').trim();
  if (!baseUrl) {
    if (provider === '' || provider === 'ollama') return true;
    return false;
  }

  try {
    var candidate = /^https?:\/\//i.test(baseUrl) ? baseUrl : ('http://' + baseUrl);
    var parsed = new URL(candidate);
    var host = (parsed.hostname || '').toLowerCase();
    var port = parsed.port || '';
    if (host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]' || host.endsWith('.local') || port === '11434') {
      return true;
    }
    return false;
  } catch (urlErr) {
    console.debug('[CLASSIFIER] Invalid URL in isLocalEndpoint check:', urlErr ? urlErr.message : urlErr);
    return false;
  }
}

export var MIN_PROVIDER_TIMEOUT_MS = 120000; // 2 minutes minimum for all API requests
export var LOCAL_PROVIDER_TIMEOUT_MS = 600000; // 10 minutes default for local runtimes

// Resolve initial request timeout (minimum 2 minutes for cloud APIs, 10 minutes for local endpoints)
export function getProviderTimeout(config) {
  var configured = config && Number(config.requestTimeoutMs);
  if (Number.isFinite(configured) && configured > 0) {
    return Math.max(MIN_PROVIDER_TIMEOUT_MS, Math.floor(configured));
  }
  if (isLocalEndpoint(config)) {
    return LOCAL_PROVIDER_TIMEOUT_MS;
  }
  return MIN_PROVIDER_TIMEOUT_MS;
}

// Resolve between-chunk stream idle timeout (at least 2 minutes across cloud and local streams)
export function getProviderStreamIdleTimeout(config) {
  var configured = config && Number(config.requestTimeoutMs);
  if (Number.isFinite(configured) && configured >= MIN_PROVIDER_TIMEOUT_MS) {
    return Math.min(Math.floor(configured), 300000);
  }
  return MIN_PROVIDER_TIMEOUT_MS;
}
