// ==========================================
// CREATE A NEW FILE ON VOLUMES WITHOUT HARD LINKS
// ==========================================
import * as fs from 'node:fs';

// O_EXCL preserves the no-overwrite contract even when linking is unavailable.
export async function createExclusiveFile(destination, content, recheck) {
  recheck();
  var handle = await fs.promises.open(destination, 'wx', 0o600);
  var identity;
  try {
    identity = await handle.stat({ bigint: true });
    recheck();
    await handle.writeFile(content);
    await handle.sync();
    recheck();
    var current = fs.lstatSync(destination, { bigint: true });
    if (current.dev !== identity.dev || current.ino !== identity.ino) throw new Error('File replaced during creation');
  } catch (error) {
    try {
      recheck();
      var remaining = fs.lstatSync(destination, { bigint: true });
      if (identity && remaining.dev === identity.dev && remaining.ino === identity.ino) fs.unlinkSync(destination);
    } catch (cleanupError) {
      console.warn('[TOOLS] Exclusive file cleanup skipped', cleanupError.message);
    }
    throw error;
  } finally {
    await handle.close();
  }
}
