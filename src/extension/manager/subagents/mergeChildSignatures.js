// ==========================================
// PRESERVE COMPLETE REASONING SIGNATURE BLOCKS
// ==========================================

// Extend prefixes only. Never concatenate incompatible cryptographic values.
export function mergeChildSignatures(target, original) {
  var merged = Object.assign({}, original.signatures);
  for (var [index, value] of Object.entries(target.signatures || {})) {
    var previous = merged[index];
    if (!previous || value.startsWith(previous)) merged[index] = value;
    else if (!previous.startsWith(value)) {
      target.signatureConflicts ||= {};
      target.signatureConflicts[index] = value;
    }
  }
  target.signatures = merged;
}
