// ==========================================
// VALIDATE ASSIGNED MESSAGE SEQUENCES
// ==========================================
// Unassigned legacy messages are numbered by the host during migration.
export function checkSequence(previous, row) {
  if (row?.seq == null) return previous;
  if (!Number.isSafeInteger(row.seq) || row.seq <= previous) throw new Error('Conversation sequence order changed');
  return row.seq;
}
