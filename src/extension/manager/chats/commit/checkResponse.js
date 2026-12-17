// ==========================================
// VERIFY OR RECOVER PROVIDER TEXT AND SIGNATURES
// ==========================================
import * as se from '../../agent/resolveStreamEvidence.js';

// Prefer the live parser for normalized inline calls. Replay interrupted streams once.
export function checkResponse(row, evidence, recover) {
  if (!evidence) return;
  var parsed = se.resolveStreamEvidence(evidence.chunks, evidence.parsed, row.tool_calls, row.iteration);
  if (recover && parsed.alternate) row.normalizedResponse = parsed.alternate;
  for (var key of ['content', 'thinking']) {
    var expected = parsed[key];
    if (!expected || row[key] === expected) continue;
    if (!recover) throw new Error('Assistant ' + key + ' mismatch at iteration ' + row.iteration);
    if (!row[key] || expected.startsWith(row[key])) row[key] = expected;
    else if (!row[key].startsWith(expected)) {
      row.replayed ||= {};
      row.replayed[key] = expected;
    }
  }
  for (var block of Object.keys(evidence.signatures)) {
    var signature = evidence.signatures[block];
    if (row.signatures?.[block] === signature) continue;
    if (!recover) throw new Error('Assistant signature mismatch at iteration ' + row.iteration);
    row.signatures ||= {};
    if (!row.signatures[block] || signature.startsWith(row.signatures[block])) row.signatures[block] = signature;
    else if (!row.signatures[block].startsWith(signature)) throw new Error('Conflicting assistant signatures');
  }
}
