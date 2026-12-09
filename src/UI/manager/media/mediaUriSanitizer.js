// ==========================================
// CONVERSATION STORAGE MEDIA URI SANITIZER
// ==========================================

// Strip ephemeral session-scoped webviewUri properties from a result or media object
function stripTransientWebviewUris(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  var copy = Object.assign({}, obj);
  if (Object.prototype.hasOwnProperty.call(copy, 'webviewUri')) {
    delete copy.webviewUri;
  }
  if (copy.media && typeof copy.media === 'object') {
    var mediaCopy = Object.assign({}, copy.media);
    delete mediaCopy.webviewUri;
    copy.media = mediaCopy;
  }
  if (Array.isArray(copy.mediaList)) {
    var cleanMediaList = [];
    for (var mli = 0; mli < copy.mediaList.length; mli++) {
      var mItem = copy.mediaList[mli];
      if (mItem && typeof mItem === 'object') {
        var mCopy = Object.assign({}, mItem);
        delete mCopy.webviewUri;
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
