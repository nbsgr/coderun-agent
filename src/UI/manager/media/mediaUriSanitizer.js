// ==========================================
// CONVERSATION STORAGE MEDIA URI SANITIZER
// ==========================================

// Convert extension media absolute paths into relative 'media/<filename>' refs for portable storage (R9)
function toRelativeMediaPathIfManaged(filePath) {
  if (!filePath || typeof filePath !== 'string') return filePath;
  var norm = filePath.replace(/\\/g, '/');
  var idx = norm.lastIndexOf('/media/');
  if (idx !== -1 && idx + 7 < norm.length) {
    var cleanTail = norm.slice(idx + 7).split('?')[0].split('#')[0];
    try {
      cleanTail = decodeURIComponent(cleanTail);
    } catch (err) {
      console.debug('[MEDIA SANITIZER] Tail decode note:', err ? err.message : err);
    }
    return 'media/' + cleanTail;
  }
  return filePath;
}

// Convert session-scoped webview URIs and OS media paths inside markdown image links into relative media/<filename> refs
function sanitizeMarkdownMediaPaths(text) {
  if (!text || typeof text !== 'string' || text.indexOf('![') === -1) return text;
  function normalizeMarkdownImageSrc(match, alt, src) {
    var cleanSrc = String(src || '').trim();
    var low = cleanSrc.toLowerCase();
    var isManagedWebviewUri = low.indexOf('vscode-resource') !== -1 || low.indexOf('vscode-cdn') !== -1 || low.startsWith('vscode-webview:');
    var isManagedDiskMedia = !low.startsWith('http://') && !low.startsWith('https://') && cleanSrc.replace(/\\/g, '/').indexOf('/media/') !== -1;
    if ((isManagedWebviewUri && low.indexOf('/media/') !== -1) || isManagedDiskMedia) {
      return '![' + alt + '](' + toRelativeMediaPathIfManaged(cleanSrc) + ')';
    }
    return match;
  }
  return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, normalizeMarkdownImageSrc);
}

// Strip ephemeral session-scoped webviewUri properties from a result or media object
function stripTransientWebviewUris(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  var copy = Object.assign({}, obj);
  if (Object.prototype.hasOwnProperty.call(copy, 'webviewUri')) {
    delete copy.webviewUri;
  }
  if (typeof copy.filePath === 'string') {
    copy.filePath = toRelativeMediaPathIfManaged(copy.filePath);
  }
  if (copy.media && typeof copy.media === 'object') {
    var mediaCopy = Object.assign({}, copy.media);
    delete mediaCopy.webviewUri;
    if (typeof mediaCopy.filePath === 'string') {
      mediaCopy.filePath = toRelativeMediaPathIfManaged(mediaCopy.filePath);
    }
    copy.media = mediaCopy;
  }
  if (Array.isArray(copy.mediaList)) {
    var cleanMediaList = [];
    for (var mli = 0; mli < copy.mediaList.length; mli++) {
      var mItem = copy.mediaList[mli];
      if (mItem && typeof mItem === 'object') {
        var mCopy = Object.assign({}, mItem);
        delete mCopy.webviewUri;
        if (typeof mCopy.filePath === 'string') {
          mCopy.filePath = toRelativeMediaPathIfManaged(mCopy.filePath);
        }
        cleanMediaList.push(mCopy);
      } else {
        cleanMediaList.push(mItem);
      }
    }
    copy.mediaList = cleanMediaList;
  }
  if (copy.result && typeof copy.result === 'object') {
    copy.result = stripTransientWebviewUris(copy.result);
  }
  if (copy.message && typeof copy.message === 'object') {
    copy.message = stripTransientWebviewUris(copy.message);
  }
  var textKeys = ['content', 'message', 'result', 'output'];
  for (var tki = 0; tki < textKeys.length; tki++) {
    var key = textKeys[tki];
    if (typeof copy[key] === 'string') {
      copy[key] = sanitizeMarkdownMediaPaths(copy[key]);
    }
  }
  return copy;
}

// Sanitize conversation payloads before writing to globalState so canonical disk paths stay portable
export function sanitizeConversationsForStorage(conversations) {
  if (!Array.isArray(conversations)) return [];
  var out = [];
  for (var ci = 0; ci < conversations.length; ci++) {
    var conv = conversations[ci];
    if (!conv || typeof conv !== 'object') {
      out.push(conv);
      continue;
    }
    var convCopy = Object.assign({}, conv);
    if (Array.isArray(conv.messages)) {
      var cleanMsgs = [];
      for (var mi = 0; mi < conv.messages.length; mi++) {
        cleanMsgs.push(stripTransientWebviewUris(conv.messages[mi]));
      }
      convCopy.messages = cleanMsgs;
    }
    out.push(convCopy);
  }
  return out;
}
