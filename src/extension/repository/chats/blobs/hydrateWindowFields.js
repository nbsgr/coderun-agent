// ==========================================
// RESTORE ARCHIVED UI WINDOW FIELDS
// ==========================================
import * as mf from './messageFields.js';
import * as tb from '../toolBlobStore.js';

// Preserve lazy tool previews while restoring fields with no UI placeholder.
export async function hydrateWindowFields(directory, messages) {
  for (var index = 0; index < messages.length; index++) {
    var row = messages[index];
    if (row?.fieldRefs) messages[index] = await mf.hydrateFields(directory, row, tb.readToolTextBlob);
  }
  return messages;
}
