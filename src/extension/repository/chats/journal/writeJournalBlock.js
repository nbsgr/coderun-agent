// ==========================================
// DURABLE TURN JOURNAL BLOCK WRITER
// ==========================================

// Append and fsync one queued journal block while latching write failures
export async function writeJournalBlock(handle, block, state) {
  if (state.failure) throw state.failure;
  try {
    await handle.writeFile(block);
    await handle.sync();
  } catch (error) {
    state.failure = error;
    console.error('[JOURNAL] Commit failed:', error && error.message ? error.message : error);
    throw error;
  }
}
