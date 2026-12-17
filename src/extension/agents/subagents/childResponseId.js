// ==========================================
// STABLE CHILD RESPONSE IDENTIFIERS
// ==========================================
import * as cr from 'node:crypto';

// Keep synthetic call IDs within the provider limit and unique across reused worker names.
export function childResponseId(sessionId) {
  var seed = sessionId || cr.randomUUID();
  return 'call_resp_' + cr.createHash('sha256').update(seed).digest('hex').slice(0, 28);
}
