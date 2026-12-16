// browserHttpFallback.js
// Provides direct bounded HTTP fetching and minimal HTML interactive element parsing.
// Pure functions, traditional function declarations only.

import * as http from 'node:http';
import * as https from 'node:https';
import * as ev from '../../tools/shared/getExtensionVersion.js';

// ==========================================
// DIRECT HTTP FALLBACK FETCHER & HTML PARSER
// ==========================================

export function fetchPageDirectly(targetUrl) {
  var MAX_DIRECT_FETCH_BYTES = 5 * 1024 * 1024;
  function fetchPromise(resolve, reject) {
    try {
      var parsed = new URL(targetUrl);
      var proto = (parsed.protocol || '').toLowerCase();
      if (proto !== 'http:' && proto !== 'https:') {
        reject(new Error('Unsupported URL protocol for direct HTTP fetch: ' + parsed.protocol));
        return;
      }
      var client = proto === 'https:' ? https : http;
      var options = {
        hostname: parsed.hostname,
        port: parsed.port || (proto === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CodeRun-Agent/' + ev.getExtensionVersion(),
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        timeout: 10000
      };

      var req = client.request(options, function onRes(res) {
        var chunks = [];
        var totalBytes = 0;
        var aborted = false;
        res.on('data', function onChunk(c) {
          if (aborted) return;
          totalBytes += c.length;
          if (totalBytes > MAX_DIRECT_FETCH_BYTES) {
            aborted = true;
            req.destroy();
            reject(new Error('Response exceeds maximum byte limit (' + MAX_DIRECT_FETCH_BYTES + ')'));
            return;
          }
          chunks.push(c);
        });
        res.on('error', function onResErr(resErr) {
          if (!aborted) reject(resErr);
        });
        res.on('end', function onEnd() {
          if (aborted) return;
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks, totalBytes).toString('utf8')
          });
        });
      });
      req.on('error', function onErr(e) { reject(e); });
      req.on('timeout', function onTime() { req.destroy(); reject(new Error('Request timed out')); });
      req.end();
    } catch (e) {
      reject(e);
    }
  }
  return new Promise(fetchPromise);
}

export function parseInteractiveElementsFromHtml(html) {
  var elements = [];
  if (!html) return elements;
  var inputRegex = /<input[^>]*>/gi;
  var btnRegex = /<button[^>]*>([\s\S]*?)<\/button>/gi;
  var linkRegex = /<a[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  var match;
  var idx = 1;

  while ((match = inputRegex.exec(html)) !== null && idx <= 40) {
    var tagStr = match[0];
    var nameMatch = tagStr.match(/name=["']([^"']*)["']/i);
    var typeMatch = tagStr.match(/type=["']([^"']*)["']/i);
    var idMatch = tagStr.match(/id=["']([^"']*)["']/i);
    var placeholderMatch = tagStr.match(/placeholder=["']([^"']*)["']/i);
    elements.push({
      refId: 'elem_' + idx++,
      tag: 'input',
      type: typeMatch ? typeMatch[1] : 'text',
      id: idMatch ? idMatch[1] : null,
      name: nameMatch ? nameMatch[1] : null,
      text: placeholderMatch ? placeholderMatch[1] : (nameMatch ? nameMatch[1] : '')
    });
  }
  while ((match = btnRegex.exec(html)) !== null && idx <= 50) {
    elements.push({ refId: 'elem_' + idx++, tag: 'button', text: match[1].replace(/<[^>]+>/g, '').trim() || 'Button' });
  }
  while ((match = linkRegex.exec(html)) !== null && idx <= 60) {
    var aText = match[2].replace(/<[^>]+>/g, '').trim();
    if (aText) elements.push({ refId: 'elem_' + idx++, tag: 'a', text: aText });
  }
  return elements;
}
