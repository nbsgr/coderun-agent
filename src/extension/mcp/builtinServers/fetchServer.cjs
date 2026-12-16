// fetchServer.cjs — Built-in zero-dependency MCP Web Fetcher server
// Communicates via JSON-RPC 2.0 over process.stdin / process.stdout

var readline = require('readline');
var dns = require('dns');
var net = require('net');
var fs = require('fs');
var pa = require('path');

var MAX_FETCH_BYTES = 2 * 1024 * 1024;
var DEFAULT_EXTENSION_VERSION = '2.0.2';

// Read extension version from package.json so User-Agent stays aligned across bumps.
function resolveExtensionVersion() {
  try {
    var pkgPath = pa.resolve(__dirname, '../../../../package.json');
    var parsedPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (parsedPkg && typeof parsedPkg.version === 'string' && parsedPkg.version.trim()) {
      return parsedPkg.version.trim();
    }
  } catch (readErr) {
    process.stderr.write('[WEB-FETCH] Version fallback note: ' + (readErr ? readErr.message : readErr) + '\n');
  }
  return DEFAULT_EXTENSION_VERSION;
}

var EXTENSION_VERSION = resolveExtensionVersion();

function stripIpBrackets(host) {
  var clean = String(host || '').trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  var zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  return clean;
}

function isPrivateIpv4Parts(parts) {
  var a = parts[0];
  var b = parts[1];
  var c = parts[2];
  var d = parts[3];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  if (a === 255 && b === 255 && c === 255 && d === 255) return true;
  return false;
}

function isPrivateIpAddress(ip) {
  if (!ip) return true;
  var cleanIp = stripIpBrackets(ip).toLowerCase();
  if (!cleanIp) return true;
  if (net.isIPv4(cleanIp)) {
    var raw = cleanIp.split('.');
    return isPrivateIpv4Parts([Number(raw[0]), Number(raw[1]), Number(raw[2]), Number(raw[3])]);
  }
  if (net.isIPv6(cleanIp)) {
    var norm = cleanIp;
    var lastColon = norm.lastIndexOf(':');
    var v4Tail = lastColon !== -1 ? norm.slice(lastColon + 1) : '';
    if (v4Tail && v4Tail.indexOf('.') !== -1 && net.isIPv4(v4Tail)) {
      var rp = v4Tail.split('.');
      norm = norm.slice(0, lastColon + 1) +
        (((Number(rp[0]) << 8) | Number(rp[1])).toString(16)) + ':' +
        (((Number(rp[2]) << 8) | Number(rp[3])).toString(16));
    }
    var halves = norm.split('::');
    if (halves.length > 2) return true;
    var head = halves[0] ? halves[0].split(':') : [];
    var tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    var missing = 8 - (head.length + tail.length);
    if (missing < 0) return true;
    var hex = [];
    for (var hi = 0; hi < head.length; hi++) hex.push(parseInt(head[hi], 16) || 0);
    for (var zi = 0; zi < missing; zi++) hex.push(0);
    for (var ti = 0; ti < tail.length; ti++) hex.push(parseInt(tail[ti], 16) || 0);
    if (hex.length !== 8) return true;
    var zero7 = hex[0] === 0 && hex[1] === 0 && hex[2] === 0 && hex[3] === 0 && hex[4] === 0 && hex[5] === 0 && hex[6] === 0;
    if (zero7 && (hex[7] === 0 || hex[7] === 1)) return true;
    if (hex[0] === 0 && hex[1] === 0 && hex[2] === 0 && hex[3] === 0 && hex[4] === 0 && (hex[5] === 0xffff || hex[5] === 0)) {
      return isPrivateIpv4Parts([(hex[6] >> 8) & 0xff, hex[6] & 0xff, (hex[7] >> 8) & 0xff, hex[7] & 0xff]);
    }
    if (hex[0] === 0x0064 && hex[1] === 0xff9b) return true;
    if ((hex[0] & 0xfe00) === 0xfc00) return true;
    if ((hex[0] & 0xffc0) === 0xfe80) return true;
    if ((hex[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

async function validateExternalUrl(urlString) {
  try {
    var parsed = new URL(urlString);
    var protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') {
      return { blocked: true, reason: 'Invalid protocol: ' + protocol };
    }
    var hostname = stripIpBrackets(parsed.hostname).toLowerCase();
    if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '0.0.0.0') {
      return { blocked: true, reason: 'Localhost is blocked' };
    }
    if (net.isIP(hostname)) {
      if (isPrivateIpAddress(hostname)) {
        return { blocked: true, reason: 'Private IP (' + hostname + ') is blocked' };
      }
      return { blocked: false };
    }
    var lookupRes = await dns.promises.lookup(hostname, { all: true });
    if (!lookupRes || lookupRes.length === 0) {
      return { blocked: true, reason: 'DNS resolution failed for ' + hostname };
    }
    for (var i = 0; i < lookupRes.length; i++) {
      if (isPrivateIpAddress(lookupRes[i].address)) {
        return { blocked: true, reason: 'Resolved to private IP (' + lookupRes[i].address + ')' };
      }
    }
    return { blocked: false };
  } catch (err) {
    return { blocked: true, reason: err ? err.message : 'Invalid URL' };
  }
}

function stripSensitiveRedirectHeaders(headersObj, prevUrl, nextUrl) {
  var cloned = Object.assign({}, headersObj || {});
  try {
    if (new URL(prevUrl).origin !== new URL(nextUrl).origin) {
      var keys = Object.keys(cloned);
      for (var i = 0; i < keys.length; i++) {
        var kl = keys[i].toLowerCase();
        if (kl === 'authorization' || kl === 'proxy-authorization' || kl === 'cookie' || kl === 'x-api-key') {
          delete cloned[keys[i]];
        }
      }
    }
  } catch (origErr) {
    console.debug('[FETCH] Redirect header sanitize fallback:', origErr ? origErr.message : origErr);
  }
  return cloned;
}

async function fetchWithSsrfAndLimit(initialUrl, headersObj) {
  var ssrf = await validateExternalUrl(initialUrl);
  if (ssrf.blocked) {
    throw new Error('SSRF Protection: ' + ssrf.reason);
  }
  var currentUrl = initialUrl;
  var curHeaders = Object.assign({}, headersObj || {});
  var hops = 0;
  var resp = null;
  while (hops <= 5) {
    resp = await fetch(currentUrl, {
      headers: curHeaders,
      redirect: 'manual',
      signal: AbortSignal.timeout(15000)
    });
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      if (resp.body && typeof resp.body.cancel === 'function') {
        try { await resp.body.cancel(); } catch (cancelErr) { console.debug('[FETCH] Cancel redirect stream skipped:', cancelErr ? cancelErr.message : cancelErr); }
      }
      hops++;
      var nextUrl = new URL(resp.headers.get('location'), currentUrl).toString();
      var redCheck = await validateExternalUrl(nextUrl);
      if (redCheck.blocked) {
        throw new Error('SSRF Protection on redirect: ' + redCheck.reason);
      }
      curHeaders = stripSensitiveRedirectHeaders(curHeaders, currentUrl, nextUrl);
      currentUrl = nextUrl;
      continue;
    }
    break;
  }
  if (hops > 5) {
    throw new Error('Too many redirects');
  }
  var cl = resp.headers.get('content-length');
  if (cl && Number(cl) > MAX_FETCH_BYTES) {
    throw new Error('Response exceeds ' + MAX_FETCH_BYTES + ' byte limit');
  }
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    var txt = await resp.text();
    if (Buffer.byteLength(txt, 'utf8') > MAX_FETCH_BYTES) {
      throw new Error('Response exceeds ' + MAX_FETCH_BYTES + ' byte limit');
    }
    return { resp: resp, rawText: txt, finalUrl: currentUrl };
  }
  var reader = resp.body.getReader();
  var chunks = [];
  var total = 0;
  try {
    while (true) {
      var step = await reader.read();
      if (step.done) break;
      var buf = Buffer.from(step.value);
      total += buf.length;
      if (total > MAX_FETCH_BYTES) {
        if (typeof reader.cancel === 'function') {
          await reader.cancel().catch(function logCancelErr(cancelErr) {
            console.error('[FETCH] Reader cancel skipped:', cancelErr ? cancelErr.message : cancelErr);
          });
        }
        throw new Error('Response exceeds ' + MAX_FETCH_BYTES + ' byte limit');
      }
      chunks.push(buf);
    }
    return { resp: resp, rawText: Buffer.concat(chunks, total).toString('utf8'), finalUrl: currentUrl };
  } finally {
    if (typeof reader.releaseLock === 'function') {
      try { reader.releaseLock(); } catch (relErr) { console.debug('[FETCH] Reader release skipped:', relErr ? relErr.message : relErr); }
    }
  }
}

function htmlToMarkdown(html) {
  if (!html || typeof html !== 'string') return '';
  var text = html;

  // Remove scripts and styles
  text = text.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');

  // Convert headings
  text = text.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n');
  text = text.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n');
  text = text.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n');
  text = text.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, '\n#### $1\n');

  // Convert links
  text = text.replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)');

  // Convert list items
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n* $1');

  // Convert paragraphs and linebreaks
  text = text.replace(/<p[^>]*>/gi, '\n\n');
  text = text.replace(/<\/p>/gi, '');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<div[^>]*>/gi, '\n');
  text = text.replace(/<\/div>/gi, '');

  // Strip remaining tags
  text = text.replace(/<[^>]+>/g, '');

  // Decode common HTML entities
  text = text.replace(/&nbsp;/g, ' ');
  text = text.replace(/&amp;/g, '&');
  text = text.replace(/&lt;/g, '<');
  text = text.replace(/&gt;/g, '>');
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");

  // Collapse multiple blank lines
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

async function handleFetchWebContent(args) {
  var url = args && args.url;
  if (!url) {
    return { isError: true, content: [{ type: 'text', text: 'Error: url parameter is required' }] };
  }

  try {
    var fetched = await fetchWithSsrfAndLimit(url, {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 CodeRun/' + EXTENSION_VERSION,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    });
    var resp = fetched.resp;
    var rawText = fetched.rawText;

    if (!resp.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'HTTP Error ' + resp.status + ' (' + resp.statusText + ') fetching ' + url }]
      };
    }

    var contentType = resp.headers.get('content-type') || '';

    var output;
    if (args.raw) {
      output = rawText;
    } else if (contentType.includes('json')) {
      try {
        output = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch (_) {
        output = rawText;
      }
    } else if (contentType.includes('html')) {
      output = htmlToMarkdown(rawText);
    } else {
      output = rawText;
    }

    if (output.length > 30000) {
      output = output.substring(0, 30000) + '\n\n... [Content truncated, ' + output.length + ' bytes total]';
    }

    return {
      content: [{ type: 'text', text: output }]
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Failed to fetch ' + url + ': ' + (err.message || String(err)) }]
    };
  }
}

async function handleHttpGet(args) {
  var url = args && args.url;
  if (!url) {
    return { isError: true, content: [{ type: 'text', text: 'Error: url parameter is required' }] };
  }

  var headers = (args && args.headers && typeof args.headers === 'object') ? args.headers : {};
  try {
    var fetched = await fetchWithSsrfAndLimit(url, headers);
    var resp = fetched.resp;
    var body = fetched.rawText;
    if (body.length > 30000) {
      body = body.substring(0, 30000) + '\n\n... [Content truncated, ' + body.length + ' chars total]';
    }
    if (!resp.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'HTTP Error ' + resp.status + ' (' + resp.statusText + ')\n\n' + body }]
      };
    }
    return {
      content: [{ type: 'text', text: 'Status: ' + resp.status + '\n\n' + body }]
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'HTTP GET error: ' + (err.message || String(err)) }]
    };
  }
}

function sendResponse(id, result, error) {
  var msg = {
    jsonrpc: '2.0',
    id: id
  };
  if (error) {
    msg.error = error;
  } else {
    msg.result = result;
  }
  process.stdout.write(JSON.stringify(msg) + '\n');
}

var TOOLS = [
  {
    name: 'fetch_web_content',
    description: 'Fetch a web page or URL, strip HTML tags, and convert contents to clean markdown text.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The HTTP or HTTPS URL of the web page to fetch.' },
        raw: { type: 'boolean', description: 'If true, returns raw unconverted HTML/text instead of clean markdown.' }
      },
      required: ['url']
    }
  },
  {
    name: 'http_get',
    description: 'Make an HTTP GET request to an API endpoint or web address and return the response.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The target API endpoint or URL.' },
        headers: { type: 'object', description: 'Optional request headers dictionary.' }
      },
      required: ['url']
    }
  }
];

var rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

rl.on('line', function onLine(line) {
  var str = line.trim();
  if (!str) return;

  var msg;
  try {
    msg = JSON.parse(str);
  } catch (err) {
    return;
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;

  var method = msg.method;
  var id = msg.id;

  if (method === 'initialize') {
    sendResponse(id, {
      protocolVersion: '2024-11-05',
      capabilities: {
        tools: {}
      },
      serverInfo: {
        name: 'web-fetcher',
        version: '1.0.0'
      }
    });
    return;
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'tools/list') {
    sendResponse(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    var params = msg.params || {};
    var toolName = params.name;
    var toolArgs = params.arguments || {};

    if (toolName === 'fetch_web_content') {
      handleFetchWebContent(toolArgs).then(function onFetchResult(res) {
        sendResponse(id, res);
      });
      return;
    }

    if (toolName === 'http_get') {
      handleHttpGet(toolArgs).then(function onHttpResult(res) {
        sendResponse(id, res);
      });
      return;
    }

    sendResponse(id, null, {
      code: -32601,
      message: 'Unknown tool: ' + toolName
    });
    return;
  }

  if (id !== undefined && id !== null) {
    sendResponse(id, null, {
      code: -32601,
      message: 'Method not found: ' + method
    });
  }
});
