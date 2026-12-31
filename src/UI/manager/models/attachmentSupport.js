// Shared, dependency-free contract for the webview and extension host.
export var types = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword', ppt: 'application/vnd.ms-powerpoint', xls: 'application/vnd.ms-excel',
  odt: 'application/vnd.oasis.opendocument.text', odp: 'application/vnd.oasis.opendocument.presentation',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mpeg: 'video/mpeg', avi: 'video/x-msvideo'
};

export var documents = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'odp', 'ods'];
export var inputKeys = ['image', 'multiple_images', 'pdf', 'office', ...documents, 'audio', 'video', 'files_api', 'tools'];

export function format(mime) {
  for (var key of documents) {
    if (types[key] === mime) return key;
  }
  return kindOf(mime);
}

export function family(provider, apiType) {
  if (apiType === 'gemini-chat' && (provider === 'gemini' || provider?.startsWith('compatible'))) return 'gemini-chat';
  if (provider === 'gemini' || provider === 'anthropic') return provider;
  if (provider === 'bedrock') return 'bedrock';
  if (provider === 'openai') return apiType === 'openai-responses' ? 'responses' : 'openai';
  if (/^compatible(:|$)/.test(provider)) {
    if (apiType === 'openai-responses') return 'responses';
    if (['gemini', 'anthropic'].includes(apiType)) return apiType;
    return 'openai';
  }
  return 'gateway';
}

export function kindOf(mime) {
  if (mime === types.pdf) return 'pdf';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  return 'office';
}

export function metadata(item) {
  var raw = item?.raw || item || {};
  var inputs = raw.architecture?.input_modalities || raw.input_modalities || raw.inputModalities;
  var info = {};
  if (Array.isArray(inputs) && inputs.length) {
    var names = new Set();
    for (var input of inputs) names.add(String(input).toLowerCase());
    for (var kind of ['image', 'audio', 'video', 'pdf', 'office']) info[kind] = names.has(kind);
    if (names.has('file') || names.has('document')) {
      if (!info.pdf) delete info.pdf;
      if (!info.office) delete info.office;
    }
  }
  if (Array.isArray(raw.capabilities) && raw.capabilities.includes('vision')) info.image = true;
  for (var field of ['vision', ...inputKeys]) {
    var flag = raw['supports_' + field] ?? raw.capabilities?.[field];
    if (typeof flag === 'boolean') info[field === 'vision' ? 'image' : field] = flag;
  }
  return info;
}

export function support(route, model, kind, mime, metadata) {
  if (kind === 'text') return 'supported';
  if (kind === 'office' && typeof metadata?.[format(mime)] === 'boolean') {
    metadata = { ...metadata, office: metadata[format(mime)] };
  }
  if (metadata?.[kind] === false) return 'unsupported';
  if (['image', 'pdf'].includes(kind)) {
    if (kind === 'pdf' && ['gateway', 'gemini-chat'].includes(route)) return 'unsupported';
    if (metadata?.[kind] === true) return 'supported';
    return 'unknown';
  }
  if (kind === 'office') return route === 'responses' && !mime.includes('opendocument')
    ? (metadata?.office ? 'supported' : 'unknown') : 'convert';
  if (route === 'gemini') return metadata?.[kind] ? 'supported' : 'unknown';
  if (route === 'gemini-chat' && kind === 'audio' && mime === types.wav) return 'supported';
  if (kind === 'audio' && route === 'openai' && [types.wav, types.mp3].includes(mime) &&
      (metadata?.audio || /audio/i.test(model))) return 'supported';
  return 'convert';
}

export function fileMime(file) {
  return /^data:([^;]+);base64,/.exec(file?.file_data || '')?.[1] || '';
}

export function validSignature(mime, bytes) {
  var head = String.fromCharCode(...bytes.slice(0, 16));
  if (mime === 'image/png') return head.startsWith('\x89PNG\r\n\x1a\n');
  if (mime === 'image/jpeg') return head.startsWith('\xff\xd8\xff');
  if (mime === 'image/webp') return /^RIFF....WEBP/s.test(head);
  if (mime === types.pdf) return head.startsWith('%PDF-');
  if (mime === types.wav) return /^RIFF....WAVE/s.test(head);
  if (mime === types.mp3) return head.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224);
  if (mime === types.aac) return head.startsWith('ADIF') || (bytes[0] === 255 && (bytes[1] & 240) === 240);
  if (mime === types.ogg) return head.startsWith('OggS');
  if (mime === types.flac) return head.startsWith('fLaC');
  if (mime === types.webm) return head.startsWith('\x1a\x45\xdf\xa3');
  if (mime === types.avi) return /^RIFF....AVI /s.test(head);
  if (mime === types.mpeg) return head.startsWith('\x00\x00\x01');
  if ([types.m4a, types.mp4, types.mov].includes(mime)) return head.slice(4, 8) === 'ftyp';
  if ([types.doc, types.xls, types.ppt].includes(mime)) return head.startsWith('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1');
  return Object.values(types).includes(mime) && head.startsWith('PK\x03\x04');
}

export function canUpload(route, kind) {
  return (kind === 'pdf' && !['gateway', 'gemini-chat', 'bedrock'].includes(route)) || (route === 'responses' && kind === 'office') ||
    (route === 'gemini' && ['audio', 'video'].includes(kind));
}
