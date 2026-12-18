// ==========================================
// EXACT TOOL ARGUMENT APPROVAL SCOPE
// ==========================================
import * as cr from 'node:crypto';

// Only the fingerprint survives the prompt. Preserve array order and string bytes.
export function permissionScope(args) {
  return cr.createHash('sha256').update(JSON.stringify(args ?? {}, sortFields)).digest('hex');
}

function sortFields(key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  var sorted = Object.create(null);
  for (var field of Object.keys(value).sort()) sorted[field] = value[field];
  return sorted;
}
