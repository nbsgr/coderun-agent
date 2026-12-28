// MarkdownRenderer.js — Production Markdown to HTML Renderer with Syntax Highlighting
// Attaches to window.renderMarkdown & globalThis.renderMarkdown

var COPY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripControlAndSpaces(str) {
  var out = '';
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    if (code > 32 && code !== 127) {
      out += str.charAt(i);
    }
  }
  return out;
}

function sanitizeUrl(url) {
  if (!url) return '#';
  var clean = String(url).trim();
  var normalized = stripControlAndSpaces(clean).toLowerCase();
  if (!normalized) return '#';

  if (normalized.startsWith('javascript:') ||
      normalized.startsWith('vbscript:') ||
      normalized.startsWith('data:text/') ||
      normalized.startsWith('data:image/svg+xml')) {
    return '#';
  }

  // Dynamic media resolution for webview environment (handles managed local paths and stale cross-session webview URIs)
  var isExternalHttp = (normalized.startsWith('http:') || normalized.startsWith('https:')) &&
    normalized.indexOf('vscode-resource') === -1 && normalized.indexOf('vscode-cdn') === -1;
  if (!isExternalHttp && typeof window !== 'undefined' && window.CODERUN_MEDIA_ROOT_URI) {
    var normClean = clean.replace(/\\/g, '/').toLowerCase();
    var normDir = window.CODERUN_MEDIA_DIR_PATH ? String(window.CODERUN_MEDIA_DIR_PATH).replace(/\\/g, '/').toLowerCase() : '';
    var isManagedRef = (normDir && normClean.indexOf(normDir) !== -1) ||
      normClean.indexOf('/media/') !== -1 ||
      normClean.startsWith('media/');
    if (isManagedRef) {
      var segs = clean.split(/[/\\]/);
      var filename = segs[segs.length - 1];
      if (filename && filename.indexOf('?') !== -1) filename = filename.split('?')[0];
      if (filename && /\.(png|jpg|jpeg|webp|gif|mp4|webm|mov|mkv)$/i.test(filename)) {
        return window.CODERUN_MEDIA_ROOT_URI + '/' + filename;
      }
    }
  }

  if (normalized.startsWith('vscode-webview:') ||
      normalized.indexOf('vscode-resource') !== -1 ||
      normalized.indexOf('vscode-cdn') !== -1 ||
      /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp|ico);/i.test(normalized) ||
      /^data:video\/[a-z0-9.+-]+;/i.test(normalized)) {
    return clean;
  }

  if (normalized.startsWith('http:') ||
      normalized.startsWith('https:') ||
      normalized.startsWith('file:') ||
      normalized.startsWith('vscode:') ||
      normalized.startsWith('mailto:') ||
      normalized.startsWith('/') ||
      normalized.startsWith('./') ||
      normalized.startsWith('../') ||
      normalized.startsWith('#')) {
    return clean;
  }

  var colonIdx = normalized.indexOf(':');
  var slashIdx = normalized.indexOf('/');
  var qIdx = normalized.indexOf('?');
  var hashIdx = normalized.indexOf('#');
  var hasRelativePathOnly = colonIdx === -1 ||
    (slashIdx !== -1 && slashIdx < colonIdx) ||
    (qIdx !== -1 && qIdx < colonIdx) ||
    (hashIdx !== -1 && hashIdx < colonIdx);
  return hasRelativePathOnly ? clean : '#';
}

function replacePlaceholderExact(text, placeholder, replacement) {
  return text.replace(placeholder, function returnExactReplacement() {
    return replacement;
  });
}

function highlightJavaScript(code) {
  var escaped = esc(code);
  var tokens = [];
  function replaceJavaScriptToken(match) {
    var placeholder = '\uE004JS_' + tokens.length + '\uE005';
    var isComment = match.startsWith('//') || match.startsWith('/*');
    var cls = isComment ? 'md-comment' : 'md-str';
    tokens.push('<span class="' + cls + '">' + match + '</span>');
    return placeholder;
  }
  var clean = escaped.replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g, replaceJavaScriptToken);

  clean = clean
    .replace(/\b(function|return|var|let|const|if|else|for|while|switch|case|break|continue|new|this|typeof|instanceof|in|of|async|await|import|export|from|class|extends|super|try|catch|finally|throw|yield|default)\b/g, '<span class="md-kw">$1</span>')
    .replace(/\b(true|false|null|undefined|NaN|Infinity)\b/g, '<span class="md-bool">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="md-num">$1</span>')
    .replace(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*(?=\()/g, '<span class="md-func">$1</span>');

  for (var i = 0; i < tokens.length; i++) {
    clean = replacePlaceholderExact(clean, '\uE004JS_' + i + '\uE005', tokens[i]);
  }
  return clean;
}

function highlightPython(code) {
  var escaped = esc(code);
  var tokens = [];
  function replacePythonToken(match) {
    var placeholder = '\uE004PY_' + tokens.length + '\uE005';
    var isComment = match.startsWith('#');
    var cls = isComment ? 'md-comment' : 'md-str';
    tokens.push('<span class="' + cls + '">' + match + '</span>');
    return placeholder;
  }
  var clean = escaped.replace(/(#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, replacePythonToken);

  clean = clean
    .replace(/\b(def|class|return|if|elif|else|for|while|try|except|finally|with|as|import|from|raise|assert|lambda|yield|pass|break|continue|global|nonlocal|del|in|is|not|and|or|True|False|None|async|await)\b/g, '<span class="md-kw">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="md-num">$1</span>')
    .replace(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*(?=\()/g, '<span class="md-func">$1</span>');

  for (var i = 0; i < tokens.length; i++) {
    clean = replacePlaceholderExact(clean, '\uE004PY_' + i + '\uE005', tokens[i]);
  }
  return clean;
}

function highlightJson(code) {
  var escaped = esc(code);
  var tokens = [];
  function replaceJsonToken(match) {
    var placeholder = '\uE004JSON_' + tokens.length + '\uE005';
    tokens.push('<span class="md-str">' + match + '</span>');
    return placeholder;
  }
  var clean = escaped.replace(/("(?:[^"\\]|\\.)*")/g, replaceJsonToken);

  clean = clean
    .replace(/\b(true|false|null)\b/g, '<span class="md-bool">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="md-num">$1</span>');

  for (var i = 0; i < tokens.length; i++) {
    clean = replacePlaceholderExact(clean, '\uE004JSON_' + i + '\uE005', tokens[i]);
  }
  return clean;
}

function highlightBash(code) {
  var escaped = esc(code);
  var tokens = [];
  function replaceBashToken(match) {
    var placeholder = '\uE004SH_' + tokens.length + '\uE005';
    var isComment = match.startsWith('#');
    var cls = isComment ? 'md-comment' : 'md-str';
    tokens.push('<span class="' + cls + '">' + match + '</span>');
    return placeholder;
  }
  var clean = escaped.replace(/(#[^\n]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, replaceBashToken);

  clean = clean
    .replace(/\b(echo|cd|ls|mkdir|rm|cp|mv|cat|grep|find|chmod|sudo|apt|pip|npm|node|python|python3|curl|wget|git|docker|kubectl)\b/g, '<span class="md-kw">$1</span>');

  for (var i = 0; i < tokens.length; i++) {
    clean = replacePlaceholderExact(clean, '\uE004SH_' + i + '\uE005', tokens[i]);
  }
  return clean;
}

function highlightHtml(code) {
  return esc(code)
    .replace(/(&lt;\/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^&>]*)?&gt;)/g, '<span class="md-tag">$1</span>');
}

function highlightCss(code) {
  return esc(code)
    .replace(/([a-zA-Z-]+)(?=\s*[:{])/g, '<span class="md-attr">$1</span>')
    .replace(/(:\s*)([^;{}]+)/g, '$1<span class="md-val">$2</span>');
}

var HIGHLIGHTERS = {
  javascript: highlightJavaScript,
  js: highlightJavaScript,
  typescript: highlightJavaScript,
  ts: highlightJavaScript,
  python: highlightPython,
  py: highlightPython,
  json: highlightJson,
  bash: highlightBash,
  sh: highlightBash,
  shell: highlightBash,
  zsh: highlightBash,
  powershell: highlightBash,
  ps1: highlightBash,
  html: highlightHtml,
  xml: highlightHtml,
  css: highlightCss
};

function highlightCode(code, lang) {
  if (!lang) return esc(code);
  var highlighter = HIGHLIGHTERS[lang.toLowerCase()];
  if (highlighter) return highlighter(code);
  return esc(code);
}

function buildFencedCodeHtml(language, rawCode) {
  var lang = (language || '').trim();
  var raw = rawCode.replace(/\n$/, '').trim();
  if ((lang.toLowerCase() === 'json' || !lang) && (raw.startsWith('{') || raw.startsWith('['))) {
    try {
      var parsed = JSON.parse(raw);
      raw = JSON.stringify(parsed, null, 2);
      if (!lang) {
        lang = 'json';
      }
    } catch (catchErr) { console.debug('[MARKDOWN] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }
  var highlighted = highlightCode(raw, lang);
  var encoded = encodeURIComponent(raw);
  return '<div class="md-code-block">' +
    '<div class="md-code-header">' +
      '<span class="md-code-lang">' + esc(lang || 'text') + '</span>' +
      '<button class="md-code-copy-btn" data-code="' + encoded + '">' +
        COPY_SVG +
        '<span class="md-copied-label">Copied!</span>' +
      '</button>' +
    '</div>' +
    '<pre><code class="language-' + esc(lang) + '">' + highlighted + '</code></pre>' +
  '</div>';
}

function buildInlineCodeHtml(code) {
  return '<code class="md-inline-code">' + esc(code) + '</code>';
}

function renderTableRow(row, tag) {
  var cells = row.split('|');
  if (cells.length > 2) {
    cells = cells.slice(1, -1);
  }
  var cellHtml = [];
  for (var ci = 0; ci < cells.length; ci++) {
    cellHtml.push('<' + tag + '>' + renderInlineStyles(cells[ci].trim()) + '</' + tag + '>');
  }
  return '<tr>' + cellHtml.join('') + '</tr>';
}

function renderTable(tableBlock) {
  var lines = tableBlock.trim().split('\n');
  if (lines.length < 2) return tableBlock;
  var header = renderTableRow(lines[0], 'th');
  var bodyRows = [];
  var startIdx = 1;
  if (lines.length > 1 && /^\|?[ \t]*:?[-]+:?[ \t]*(\|?[ \t]*:?[-]+:?[ \t]*)*\|?$/.test(lines[1])) {
    startIdx = 2;
  }
  for (var li = startIdx; li < lines.length; li++) {
    if (lines[li].trim()) {
      bodyRows.push(renderTableRow(lines[li], 'td'));
    }
  }
  return '<div class="md-table-wrap"><table>' +
    '<thead>' + header + '</thead>' +
    '<tbody>' + bodyRows.join('') + '</tbody>' +
  '</table></div>';
}

function renderListItems(listText, isOrdered) {
  var lines = listText.trim().split('\n');
  var items = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var itemContent = isOrdered ? line.replace(/^\s*\d+\.\s+/, '') : line.replace(/^\s*[-*+]\s+/, '');
    items.push('<li class="md-li">' + renderInlineStyles(itemContent).replace(/\n/g, '<br>') + '</li>');
  }
  var tag = isOrdered ? 'ol' : 'ul';
  var cls = isOrdered ? 'md-ol' : 'md-ul';
  return '<' + tag + ' class="' + cls + '">' + items.join('') + '</' + tag + '>';
}

function applyEmphasisOnly(s) {
  // Bold & Italic
  s = s.replace(/\*\*\*([^\*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^\*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  s = s.replace(/\*([^\*\n]+?)\*/g, '<em>$1</em>');
  s = s.replace(/(^|\s)_([^_\n]+?)_(\s|$)/g, '$1<em>$2</em>$3');

  // Strikethrough
  s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  return s;
}

function renderInlineStyles(text) {
  var s = esc(text);
  var protectedMedia = [];

  function stashImage(match, alt, src) {
    var ph = '\uE006MDMEDIA_' + protectedMedia.length + '\uE007';
    protectedMedia.push(replaceMarkdownImage(match, alt, src));
    return ph;
  }

  function stashLink(match, label, href) {
    var ph = '\uE006MDMEDIA_' + protectedMedia.length + '\uE007';
    protectedMedia.push(replaceMarkdownLink(match, applyEmphasisOnly(label), href));
    return ph;
  }

  // Extract images and links before emphasis so underscores in URLs are never altered
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, stashImage);
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, stashLink);

  s = applyEmphasisOnly(s);

  for (var i = 0; i < protectedMedia.length; i++) {
    s = replacePlaceholderExact(s, '\uE006MDMEDIA_' + i + '\uE007', protectedMedia[i]);
  }
  return s;
}

function replaceMarkdownImage(match, alt, src) {
  var rawSrc = String(src || '').replace(/&amp;/g, '&').trim();
  var safeSrc = sanitizeUrl(rawSrc);
  var safeRawAttr = safeSrc === '#' ? '#' : rawSrc;
  var managedRoot = typeof window !== 'undefined' && window.CODERUN_MEDIA_ROOT_URI;
  var managedDir = typeof window !== 'undefined' && window.CODERUN_MEDIA_DIR_PATH;
  var copyPath = safeSrc;
  if (managedRoot && managedDir && safeSrc.startsWith(managedRoot + '/')) {
    var filename = safeSrc.slice(managedRoot.length + 1);
    if (/^[\w.-]+\.(png|jpe?g|gif|webp|mp4|webm|mov|mkv)$/i.test(filename)) {
      copyPath = managedDir + (managedDir.includes('\\') ? '\\' : '/') + filename;
    }
  }
  var copyAction = '<button type="button" class="cr-btn-copy-media" data-media-path="' + esc(copyPath) +
    '" data-media-raw-path="' + esc(safeRawAttr) + '">📋 ' + (copyPath === safeSrc ? 'Copy URL' : 'Copy Path') + '</button>';
  var isVideo = /\.(mp4|webm|mov|mkv)(\?.*)?$/i.test(safeSrc) || safeSrc.startsWith('data:video/');
  if (isVideo) {
    return '<div class="cr-media-card cr-video-card" data-video-card="1">' +
      '<div class="cr-media-header">' +
        '<span class="cr-media-badge">🎬 Video</span>' +
        (alt ? '<span class="cr-media-alt">' + esc(alt) + '</span>' : '') +
      '</div>' +
      '<div class="cr-media-preview cr-video-preview">' +
        '<video controls playsinline preload="metadata" class="cr-media-video" src="' + esc(safeSrc) + '" data-media-src="' + esc(safeSrc) + '" data-media-raw-src="' + esc(safeRawAttr) + '"></video>' +
        '<div class="cr-video-overlay-play">▶</div>' +
      '</div>' +
      '<div class="cr-video-controls">' +
        '<button type="button" class="cr-vid-btn cr-vid-play" title="Play / Pause">▶</button>' +
        '<button type="button" class="cr-vid-btn cr-vid-rewind" title="Rewind 10 seconds">⏪ -10s</button>' +
        '<button type="button" class="cr-vid-btn cr-vid-forward" title="Forward 10 seconds">⏩ +10s</button>' +
        '<span class="cr-vid-time cr-vid-time-current">0:00</span>' +
        '<div class="cr-vid-progress-container">' +
          '<input type="range" class="cr-vid-progress" min="0" max="100" step="0.1" value="0" title="Seek video" />' +
          '<div class="cr-vid-progress-fill"></div>' +
        '</div>' +
        '<span class="cr-vid-time cr-vid-time-duration">0:00</span>' +
        '<button type="button" class="cr-vid-btn cr-vid-mute" title="Mute / Unmute">🔊</button>' +
        '<button type="button" class="cr-vid-btn cr-vid-fullscreen" title="Fullscreen">⛶</button>' +
      '</div>' +
      '<div class="cr-media-actions">' +
        '<button type="button" class="cr-btn-save-media" data-media-path="' + esc(safeSrc) + '" data-media-raw-path="' + esc(safeRawAttr) + '">📥 Save to Project</button>' +
        copyAction +
      '</div>' +
    '</div>';
  }

  return '<div class="cr-media-card cr-image-card">' +
    '<div class="cr-media-header">' +
      '<span class="cr-media-badge">🖼️ Image</span>' +
      (alt ? '<span class="cr-media-alt">' + esc(alt) + '</span>' : '') +
    '</div>' +
    '<div class="cr-media-preview">' +
      '<img src="' + esc(safeSrc) + '" alt="' + esc(alt.replace(/&amp;/g, '&')) + '" class="md-img" role="button" tabindex="0" title="Open image" data-media-src="' + esc(safeSrc) + '" data-media-raw-src="' + esc(safeRawAttr) + '" loading="lazy" />' +
    '</div>' +
    '<div class="cr-media-actions">' +
      '<button type="button" class="cr-btn-save-media" data-media-path="' + esc(safeSrc) + '" data-media-raw-path="' + esc(safeRawAttr) + '">📥 Save to Project</button>' +
      copyAction +
    '</div>' +
  '</div>';
}

function replaceMarkdownLink(match, label, href) {
  var decodedHref = String(href || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
  var safeHref = sanitizeUrl(decodedHref);
  return '<a href="' + esc(safeHref) + '" target="_blank" rel="noopener noreferrer" class="md-link">' + label + '</a>';
}

export function renderMarkdown(src) {
  if (!src) return '';
  var text = String(src).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // 1. Extract Fenced Code Blocks into placeholders
  var codeBlocks = [];
  function replaceFencedCodeBlock(match, lang, code) {
    var placeholder = '\uE002CODEBLOCK_' + codeBlocks.length + '\uE003';
    codeBlocks.push(buildFencedCodeHtml(lang, code));
    return '\n\n' + placeholder + '\n\n';
  }
  text = text.replace(/```([a-zA-Z0-9_-]*)[ \t]*\n?([\s\S]*?)```/g, replaceFencedCodeBlock);

  // 2. Extract Inline Code into placeholders
  var inlineCodes = [];
  function replaceInlineCode(match, code) {
    var placeholder = '\uE002INLINECODE_' + inlineCodes.length + '\uE003';
    inlineCodes.push(buildInlineCodeHtml(code));
    return placeholder;
  }
  text = text.replace(/`([^`\n]+)`/g, replaceInlineCode);

  // 3. Process block elements
  var lines = text.split('\n');
  var out = [];
  var inList = false;
  var isOrderedList = false;
  var currentListLines = [];
  var inTable = false;
  var currentTableLines = [];
  var inBlockquote = false;
  var currentQuoteLines = [];

  function flushList() {
    if (currentListLines.length > 0) {
      var renderedList = renderListItems(currentListLines.join('\n'), isOrderedList);
      out.push(renderedList);
      currentListLines = [];
      inList = false;
    }
  }

  function flushTable() {
    if (currentTableLines.length > 0) {
      var renderedTable = renderTable(currentTableLines.join('\n'));
      out.push(renderedTable);
      currentTableLines = [];
      inTable = false;
    }
  }

  function flushQuote() {
    if (currentQuoteLines.length > 0) {
      var quoteContent = renderInlineStyles(currentQuoteLines.join('\n')).replace(/\n/g, '<br>');
      out.push('<blockquote class="md-blockquote">' + quoteContent + '</blockquote>');
      currentQuoteLines = [];
      inBlockquote = false;
    }
  }

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = line.trim();

    // Check code block placeholder
    if (trimmed.startsWith('\uE002CODEBLOCK_') && trimmed.endsWith('\uE003')) {
      flushList();
      flushTable();
      flushQuote();
      out.push(trimmed);
      continue;
    }

    // Check Table
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushList();
      flushQuote();
      inTable = true;
      currentTableLines.push(trimmed);
      continue;
    } else if (inTable) {
      flushTable();
    }

    // Check Blockquote
    if (trimmed.startsWith('>')) {
      flushList();
      flushTable();
      inBlockquote = true;
      currentQuoteLines.push(trimmed.replace(/^>\s?/, ''));
      continue;
    } else if (inBlockquote) {
      flushQuote();
    }

    // Check Headings
    if (/^######\s+(.+)$/.test(trimmed)) {
      flushList();
      var h6Text = trimmed.replace(/^######\s+/, '');
      out.push('<h6 class="md-h6">' + renderInlineStyles(h6Text) + '</h6>');
      continue;
    }
    if (/^#####\s+(.+)$/.test(trimmed)) {
      flushList();
      var h5Text = trimmed.replace(/^#####\s+/, '');
      out.push('<h5 class="md-h5">' + renderInlineStyles(h5Text) + '</h5>');
      continue;
    }
    if (/^####\s+(.+)$/.test(trimmed)) {
      flushList();
      var h4Text = trimmed.replace(/^####\s+/, '');
      out.push('<h4 class="md-h4">' + renderInlineStyles(h4Text) + '</h4>');
      continue;
    }
    if (/^###\s+(.+)$/.test(trimmed)) {
      flushList();
      var h3Text = trimmed.replace(/^###\s+/, '');
      out.push('<h3 class="md-h3">' + renderInlineStyles(h3Text) + '</h3>');
      continue;
    }
    if (/^##\s+(.+)$/.test(trimmed)) {
      flushList();
      var h2Text = trimmed.replace(/^##\s+/, '');
      out.push('<h2 class="md-h2">' + renderInlineStyles(h2Text) + '</h2>');
      continue;
    }
    if (/^#\s+(.+)$/.test(trimmed)) {
      flushList();
      var h1Text = trimmed.replace(/^#\s+/, '');
      out.push('<h1 class="md-h1">' + renderInlineStyles(h1Text) + '</h1>');
      continue;
    }

    // Check Horizontal Rule
    if (/^(---+|\*\*\*+|___+)$/.test(trimmed)) {
      flushList();
      out.push('<hr class="md-hr">');
      continue;
    }

    // Check Unordered List
    if (/^[-*+]\s+(.+)$/.test(trimmed)) {
      if (!inList || isOrderedList) {
        flushList();
        inList = true;
        isOrderedList = false;
      }
      currentListLines.push(trimmed);
      continue;
    }

    // Check Ordered List
    if (/^\d+\.\s+(.+)$/.test(trimmed)) {
      if (!inList || !isOrderedList) {
        flushList();
        inList = true;
        isOrderedList = true;
      }
      currentListLines.push(trimmed);
      continue;
    }

    // Empty line ends lists
    if (!trimmed) {
      flushList();
      flushTable();
      flushQuote();
      continue;
    }

    // If still in list and line is indented, treat as part of list item
    if (inList && (line.startsWith('  ') || line.startsWith('\t'))) {
      if (currentListLines.length > 0) {
        currentListLines[currentListLines.length - 1] += '<br>' + trimmed;
      }
      continue;
    }

    flushList();

    // Standard paragraph line
    out.push('<p class="md-p">' + renderInlineStyles(line) + '</p>');
  }

  flushList();
  flushTable();
  flushQuote();

  var resultHtml = out.join('\n');

  // 4. Restore Inline Code placeholders
  for (var j = 0; j < inlineCodes.length; j++) {
    resultHtml = replacePlaceholderExact(resultHtml, '\uE002INLINECODE_' + j + '\uE003', inlineCodes[j]);
  }

  // 5. Restore Code Block placeholders
  for (var k = 0; k < codeBlocks.length; k++) {
    resultHtml = replacePlaceholderExact(resultHtml, '\uE002CODEBLOCK_' + k + '\uE003', codeBlocks[k]);
  }

  return resultHtml;
}

if (typeof window !== 'undefined') {
  window.renderMarkdown = renderMarkdown;
  window.MarkdownRenderer = {
    render: renderMarkdown
  };
}

if (typeof globalThis !== 'undefined') {
  globalThis.renderMarkdown = renderMarkdown;
  globalThis.MarkdownRenderer = {
    render: renderMarkdown
  };
}
