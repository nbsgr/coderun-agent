// ==========================================
// FALLBACK IS ONLY FOR FAILED GENERATION REQUESTS
// ==========================================
export function retryDelay(headers, now = Date.now()) {
  var value = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (value == null) return 0;
  var delay = /^\d+(\.\d+)?$/.test(String(value)) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.max(0, Math.ceil(delay)) : 0;
}

export function classify(error, response) {
  var message = String(error?.message || '');
  var status = Number(response?.status || error?.status || error?.statusCode || error?.response?.status ||
    message.match(/\bHTTP\s+(\d{3})\b/i)?.[1]);
  if (status === 401 || status === 403 || error?.preflight || error?.attachmentRejected) return;
  var delay = response?.delay || retryDelay(error?.headers || error?.response?.headers);
  if (status === 402 || /insufficient[_ ](?:quota|credits)|daily quota|quota exceeded|billing limit|per day/i.test(message)) {
    return { reason: 'quota exhausted', delay: delay || 60000 };
  }
  if (status === 429 || /rate limit|too many requests|resource_exhausted/i.test(message)) {
    return { reason: 'rate limited', delay: delay || 30000 };
  }
  if (status === 404 && /model/i.test(message)) return { reason: 'model unavailable', delay: 60000 };
  if ([408, 500, 502, 503, 504].includes(status) ||
      /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT)$/.test(error?.cause?.code || error?.code)) {
    return { reason: 'provider unavailable', delay: delay || 3000 };
  }
}
