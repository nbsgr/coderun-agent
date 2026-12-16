// ==========================================
// CONSERVATIVE INDEX PAGE MEMBERSHIP FILTER
// ==========================================

// Three independent offsets into a small per-page bitset. Collisions only cause extra reads.
function offsets(value) {
  var a = 2166136261;
  var b = 5381;
  for (var i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ value.charCodeAt(i);
  }
  return [a & 4095, b & 4095, (a + b) & 4095];
}

// Only publish filters for completely described pages with valid monotonic identities.
export function describePage(entries) {
  var bits = Buffer.alloc(512);
  var min = Infinity;
  var max = 0;
  for (var entry of entries) {
    if (!entry || !Number.isSafeInteger(entry.s) || entry.s <= 0) return {};
    min = Math.min(min, entry.s);
    max = Math.max(max, entry.s);
    for (var value of [entry.id, entry.tc]) {
      if (!value) continue;
      for (var bit of offsets(value)) bits[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return { minSeq: min, maxSeq: max, membership: bits.toString('base64') };
}

// Older manifests and rewinds always take the full lookup path.
export function mayMatch(page, seqs, ids) {
  if (!page.membership || !page.minSeq || !page.maxSeq) return true;
  for (var seq of seqs) if (seq >= page.minSeq && seq <= page.maxSeq) return true;
  if (!ids.length) return false;
  var bits = Buffer.from(page.membership, 'base64');
  if (bits.length !== 512) return true;
  for (var id of ids) {
    var found = true;
    for (var bit of offsets(id)) {
      if (!(bits[bit >> 3] & (1 << (bit & 7)))) found = false;
    }
    if (found) return true;
  }
  return false;
}
