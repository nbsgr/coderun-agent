import * as limits from './toolArgumentLimits.js';

// Keep byte counts outside serialized records. Count only the newly received fragment.
var sizes = new WeakMap();
var totals = new WeakMap();

export function appendToolArguments(owner, slot, previous, part, name) {
  var fragment = typeof part === 'string' ? part : limits.validateArguments(part, name);
  var bytes = Buffer.byteLength(fragment);
  // A split surrogate pair takes four UTF-8 bytes instead of two replacement characters.
  var first = fragment.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) {
    var last = previous.charCodeAt(previous.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) bytes -= 2;
  }
  var next = (sizes.get(slot) ?? Buffer.byteLength(previous)) + bytes;
  var total = (totals.get(owner) || 0) + bytes;
  limits.checkBytes(next, limits.argumentLimit(name));
  limits.checkBytes(total, limits.maxTurnBytes);
  sizes.set(slot, next);
  totals.set(owner, total);
  return previous + fragment;
}
