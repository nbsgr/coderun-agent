// urlSecurity.js — Centralized URL & SSRF Security Validation
// Validates external HTTP/HTTPS URLs, canonical IPv4/IPv6 private ranges, redirect headers, and response byte bounds.
// Pure functions, traditional function declarations only.

import dns from 'dns';
import net from 'net';

var DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024;

function parseIpv4Parts(ip) {
  if (!net.isIPv4(ip)) return null;
  var rawParts = ip.split('.');
  if (rawParts.length !== 4) return null;
  var parts = [];
  for (var i = 0; i < 4; i++) {
    var num = Number(rawParts[i]);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    parts.push(num);
  }
  return parts;
}

function isPrivateIpv4Parts(parts) {
  if (!parts || parts.length !== 4) return true;
  var a = parts[0];
  var b = parts[1];
  var c = parts[2];
  var d = parts[3];

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved & 255.255.255.255 broadcast
  if (a === 255 && b === 255 && c === 255 && d === 255) return true;
  return false;
}

function expandIpv6ToHextets(rawIpv6) {
  var zoneIdx = rawIpv6.indexOf('%');
  var addr = zoneIdx !== -1 ? rawIpv6.slice(0, zoneIdx) : rawIpv6;
  var lower = addr.toLowerCase();

  // Convert trailing embedded IPv4 dotted quad (e.g. ::ffff:127.0.0.1) into 2 hextets
  var lastColon = lower.lastIndexOf(':');
  var embeddedTail = lastColon !== -1 ? lower.slice(lastColon + 1) : '';
  if (embeddedTail && embeddedTail.indexOf('.') !== -1) {
    var v4 = parseIpv4Parts(embeddedTail);
    if (!v4) return null;
    var h1 = ((v4[0] << 8) | v4[1]).toString(16);
    var h2 = ((v4[2] << 8) | v4[3]).toString(16);
    lower = lower.slice(0, lastColon + 1) + h1 + ':' + h2;
  }

  var doubleSplit = lower.split('::');
  if (doubleSplit.length > 2) return null;

  var head = doubleSplit[0] ? doubleSplit[0].split(':') : [];
  var tail = doubleSplit.length === 2 && doubleSplit[1] ? doubleSplit[1].split(':') : [];
  if (doubleSplit.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;

  var missingZeros = 8 - (head.length + tail.length);
  var full = [];
  for (var hi = 0; hi < head.length; hi++) {
    full.push(parseInt(head[hi], 16));
  }
  for (var zi = 0; zi < missingZeros; zi++) {
    full.push(0);
  }
  for (var ti = 0; ti < tail.length; ti++) {
    full.push(parseInt(tail[ti], 16));
  }
  if (full.length !== 8) return null;
  for (var fi = 0; fi < 8; fi++) {
    if (!Number.isInteger(full[fi]) || full[fi] < 0 || full[fi] > 0xffff) return null;
  }
  return full;
}

export function stripIpBrackets(host) {
  var clean = String(host || '').trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  var zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) {
    clean = clean.slice(0, zoneIdx);
  }
  return clean;
}

export function isPrivateIpAddress(ip) {
  if (!ip) return true;
  var cleanIp = stripIpBrackets(ip).toLowerCase();
  if (!cleanIp) return true;

  var v4Parts = parseIpv4Parts(cleanIp);
  if (v4Parts) {
    return isPrivateIpv4Parts(v4Parts);
  }

  if (net.isIPv6(cleanIp)) {
    var hextets = expandIpv6ToHextets(cleanIp);
    if (!hextets) return true;

    // :: (unspecified) and ::1 (loopback) across any expanded representation (e.g. 0:0:0:0:0:0:0:1)
    var allZeroPrefix = hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0 &&
      hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0 && hextets[6] === 0;
    if (allZeroPrefix && (hextets[7] === 0 || hextets[7] === 1)) {
      return true;
    }

    // IPv4-mapped ::ffff:a.b.c.d / ::ffff:XXYY:ZZWW or IPv4-compatible ::a.b.c.d
    var isV4Mapped = hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0 &&
      hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0xffff;
    var isV4Compatible = hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0 &&
      hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0;
    if (isV4Mapped || isV4Compatible) {
      var mappedV4 = [
        (hextets[6] >> 8) & 0xff,
        hextets[6] & 0xff,
        (hextets[7] >> 8) & 0xff,
        hextets[7] & 0xff
      ];
      return isPrivateIpv4Parts(mappedV4);
    }

    // 64:ff9b::/96 (NAT64 well-known) & 64:ff9b:1::/48
    if (hextets[0] === 0x0064 && hextets[1] === 0xff9b) return true;
    // fc00::/7 Unique Local Addresses
    if ((hextets[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-Local
    if ((hextets[0] & 0xffc0) === 0xfe80) return true;
    // ff00::/8 Multicast
    if ((hextets[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
}

export async function validateExternalUrl(urlString, options) {
  options = options || {};
  try {
    var parsed = new URL(urlString);
    var protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') {
      return { blocked: true, reason: 'Invalid protocol: ' + protocol };
    }

    var hostname = stripIpBrackets(parsed.hostname).toLowerCase();
    if (!hostname) {
      return { blocked: true, reason: 'Empty hostname' };
    }

    var allowLocalhost = Boolean(options.allowLocalhost);
    if (!allowLocalhost && (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '0.0.0.0')) {
      return { blocked: true, reason: 'Localhost is blocked' };
    }

    if (net.isIP(hostname)) {
      if (isPrivateIpAddress(hostname)) {
        if (allowLocalhost && (hostname === '127.0.0.1' || hostname === '::1')) {
          return { blocked: false, parsed: parsed, resolvedAddresses: [{ address: hostname, family: net.isIP(hostname) }] };
        }
        return { blocked: true, reason: 'Private IP (' + hostname + ') is blocked' };
      }
      return { blocked: false, parsed: parsed, resolvedAddresses: [{ address: hostname, family: net.isIP(hostname) }] };
    }

    var lookupRes = await dns.promises.lookup(hostname, { all: true });
    if (!lookupRes || lookupRes.length === 0) {
      return { blocked: true, reason: 'DNS resolution failed for ' + hostname };
    }

    for (var i = 0; i < lookupRes.length; i++) {
      var addr = lookupRes[i].address;
      if (isPrivateIpAddress(addr)) {
        if (allowLocalhost && (addr === '127.0.0.1' || addr === '::1')) {
          continue;
        }
        return { blocked: true, reason: 'Resolved to private IP (' + addr + ')' };
      }
    }

    return { blocked: false, parsed: parsed, resolvedAddresses: lookupRes };
  } catch (err) {
    return { blocked: true, reason: 'URL/DNS validation error: ' + (err ? err.message : String(err)) };
  }
}

export function cloneHeaders(rawHeaders) {
  var out = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return out;
  var keys = Object.keys(rawHeaders);
  for (var i = 0; i < keys.length; i++) {
    out[keys[i]] = rawHeaders[keys[i]];
  }
  return out;
}

export function sanitizeRedirectHeaders(headers, previousUrl, nextUrl) {
  var cloned = cloneHeaders(headers);
  try {
    var prevOrigin = new URL(previousUrl).origin;
    var nextOrigin = new URL(nextUrl).origin;
    if (prevOrigin !== nextOrigin) {
      var sensitive = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key'];
      var keys = Object.keys(cloned);
      for (var i = 0; i < keys.length; i++) {
        if (sensitive.indexOf(keys[i].toLowerCase()) !== -1) {
          delete cloned[keys[i]];
        }
      }
    }
  } catch (_) {
    // Strip sensitive headers defensively on malformed origin comparison
    var fallbackKeys = Object.keys(cloned);
    for (var fi = 0; fi < fallbackKeys.length; fi++) {
      var fl = fallbackKeys[fi].toLowerCase();
      if (fl === 'authorization' || fl === 'proxy-authorization' || fl === 'cookie' || fl === 'x-api-key') {
        delete cloned[fallbackKeys[fi]];
      }
    }
  }
  return cloned;
}

export function isSafeExternalSchemeUrl(urlString) {
  if (!urlString || typeof urlString !== 'string') return false;
  try {
    var parsed = new URL(urlString.trim());
    var protocol = parsed.protocol.toLowerCase();
    return protocol === 'http:' || protocol === 'https:';
  } catch (_) {
    return false;
  }
}

export async function readFetchBodyWithLimit(resp, maxBytes) {
  var limit = (typeof maxBytes === 'number' && maxBytes > 0) ? maxBytes : DEFAULT_MAX_BODY_BYTES;
  var clHeader = resp && resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-length') : null;
  if (clHeader && Number(clHeader) > limit) {
    throw new Error('Response body exceeds maximum allowed size (' + limit + ' bytes)');
  }
  if (!resp || !resp.body || typeof resp.body.getReader !== 'function') {
    var text = await resp.text();
    if (Buffer.byteLength(text, 'utf8') > limit) {
      throw new Error('Response body exceeds maximum allowed size (' + limit + ' bytes)');
    }
    return Buffer.from(text, 'utf8');
  }
  var reader = resp.body.getReader();
  var chunks = [];
  var total = 0;
  try {
    while (true) {
      var step = await reader.read();
      if (step.done) break;
      var chunkBuf = Buffer.from(step.value);
      total += chunkBuf.length;
      if (total > limit) {
        if (typeof reader.cancel === 'function') {
          await reader.cancel().catch(function logCancelErr(cancelErr) {
            console.debug('[URL_SECURITY] Reader cancel skipped:', cancelErr ? cancelErr.message : cancelErr);
          });
        }
        throw new Error('Response body exceeds maximum allowed size (' + limit + ' bytes)');
      }
      chunks.push(chunkBuf);
    }
    return Buffer.concat(chunks, total);
  } finally {
    if (typeof reader.releaseLock === 'function') {
      try { reader.releaseLock(); } catch (relErr) { console.debug('[URL_SECURITY] Reader release skipped:', relErr ? relErr.message : relErr); }
    }
  }
}
